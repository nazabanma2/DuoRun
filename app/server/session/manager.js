'use strict';
const { randomBytes } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { clean } = require('../shared/redact');
const { createSessionRuntime, settleRun } = require('./runtime');
const { syncSessionAttachments } = require('./handoff');

function createSessionManager({store,registry,workspaceManager:wm,legacyReader}) {
  const runtimes = new Map(), mutations = new Set(), bus = new EventEmitter();
  let creating = 0;
  const active = () => [...runtimes.values()].filter(r => r.isRunning());
  function runtime(id) {
    const rt = runtimes.get(id);
    if (!rt) throw Object.assign(Error('会话不存在'),{status:404});
    return rt;
  }
  function idle(id) {
    const rt = runtime(id);
    if (rt.isRunning() || mutations.has(id)) throw Object.assign(Error('会话正在运行中'),{status:409});
    return rt;
  }
  function summary(meta) {
    const {id,title,status,pendingGate,updatedAt,activeAgent,lastAgent,activeMode} = meta;
    return {id,title,status,pendingGate,updatedAt,activeAgent,lastAgent,activeMode,workspaceType:meta.workspace.type};
  }
  function publish(meta,event) {
    if (event) bus.emit(meta.id,event);
    if (!event || ['turn.started','session.updated','session.created'].includes(event.type))
      bus.emit('global',{type:'session.updated',sessionId:meta.id,session:summary(meta)});
  }
  function register(meta) {
    if (meta.status === 'running') {
      settleRun(meta);
      store.saveMeta(meta);
      store.appendEvent(meta.id,{type:'warning',message:'上次运行中断，请核对工作区后继续'});
    } else if (!meta.pendingGate && meta.relayState) {
      // Older interrupted sessions may already be idle. Leave disk untouched
      // until the next user action and never attach their stale relay state.
      meta.relayState = null;
    }
    const rt = createSessionRuntime({meta,store,registry,workspaceManager:wm,onBroadcast:ev=>publish(meta,ev)});
    runtimes.set(meta.id,rt);
  }
  for (const meta of store.listMetas()) if (meta.workspace) register(meta);

  async function createSession({title,sourceDir,bringDirty,workspaceMode='isolated',defaultAgent='agy',defaultMode='research'}={}) {
    const id = randomBytes(16).toString('hex');
    registry.get(defaultAgent);
    if (!['research','dev','review'].includes(defaultMode)) throw Error('无效权限模式');
    creating++;
    try {
      const workspace = await wm.provision({sessionId:id,sourceDir,bringDirty:bringDirty===true,workspaceMode});
      const meta = store.create({id,title:clean(title).trim().slice(0,100) || '新会话',workspace,
        status:'idle',threads:{agy:null,codex:null},seenSeq:{agy:0,codex:0},pendingGate:null,defaultAgent,defaultMode});
      register(meta);
      publish(meta,store.appendEvent(id,{type:'session.created',title:meta.title}));
      if (workspace.isDirty) store.appendEvent(id,{type:'warning',message:workspace.bringDirty ?
        '已带入当前未提交的普通文件改动。' : '原仓库有未提交改动。此工作区从 HEAD 创建，请在回写前核对原文件。'});
      return meta;
    } finally { creating--; }
  }
  function listSessions() {
    return [...runtimes.values()].map(rt=>summary(rt.getMeta())).sort((a,b)=>b.updatedAt-a.updatedAt);
  }
  function getSession(id) {
    const meta = runtime(id).getMeta();
    return {meta,events:store.readEvents(id),attachments:store.listAttachments(id),backups:wm.listBackups(store.getBackupsDir(id))};
  }
  async function exclusive(id,fn) {
    const meta = idle(id).getMeta();
    mutations.add(id);
    try { return await fn(meta); } finally { mutations.delete(id); }
  }
  function deleteSession(id,{cleanupWorkspace='keep'}={}) {
    return exclusive(id,async meta=>{
      if (!['keep','delete'].includes(cleanupWorkspace)) throw Error('无效清理模式');
      const {cleaned} = await wm.cleanup(meta.workspace,{mode:cleanupWorkspace});
      store.deleteSessionDir(id);
      runtimes.delete(id);
      bus.emit(id,{type:'session.deleted',sessionId:id});
      bus.emit('global',{type:'session.deleted',sessionId:id});
      bus.removeAllListeners(id);
      return {deleted:true,workspaceCleaned:cleaned};
    });
  }
  function saveAttachment(id,input) {
    const meta = idle(id).getMeta();
    const att = store.saveAttachment(id,input);
    syncSessionAttachments(wm,meta.workspace,store,id,[att.id]);
    return att;
  }
  function subscribe(id,fn) {
    if (id !== 'global') runtime(id);
    bus.on(id,fn);
    return () => bus.off(id,fn);
  }
  function dispatch(id,method,input) {
    if (!['sendDirectTurn','startRelay','approvePlan','resolveDecision'].includes(method)) throw Error('未知操作');
    return idle(id)[method](input);
  }
  function change(id,kind,input) {
    return exclusive(id,async meta => {
      const args = {backupsRoot:store.getBackupsDir(id),files:input.files,previewId:input.previewId,applyId:input.applyId};
      const result = await wm[kind](meta.workspace,args);
      publish(meta,store.appendEvent(id,{type:'workspace.'+kind,applyId:result.applyId,conflicts:result.conflicts,
        count:result.applied?.length ?? result.restored?.length}));
      return result;
    });
  }
  return {createSession,listSessions,getSession,deleteSession,saveAttachment,legacyReader,dispatch,
    sendDirectTurn:async(id,input)=>dispatch(id,'sendDirectTurn',input),
    startRelay:async(id,input)=>dispatch(id,'startRelay',input),
    approvePlan:async(id,input)=>dispatch(id,'approvePlan',input),
    resolveDecision:async(id,input)=>dispatch(id,'resolveDecision',input),
    cancelSession:id=>runtime(id).cancel(),
    workspace:id=>runtime(id).getMeta().workspace,
    async getDiff(id,opts={}) {
      const ws = runtime(id).getMeta().workspace;
      const diff = await wm.getDiff(ws,{...opts,preview:true});
      if (opts.file) return diff;
      const canUndo = !!ws.sourceDir && !diff.direct && wm.listBackups(store.getBackupsDir(id)).some(b=>!b.rolledBack);
      return {...diff,canUndo};
    },
    apply:(id,input)=>change(id,'apply',input),rollback:(id,input)=>change(id,'rollback',input),
    notifyProviders:()=>bus.emit('global',{type:'providers.updated'}),
    subscribe,subscribeGlobal:fn=>subscribe('global',fn),
    getEventsSince(id,seq) { runtime(id); return store.readEvents(id,seq); },
    hasActiveRuns:()=>!!(creating || mutations.size || active().length),
    shutdownAll() { for (const rt of active()) rt.cancel(); }
  };
}
module.exports = { createSessionManager };
