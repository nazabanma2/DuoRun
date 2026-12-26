'use strict';
const { clean } = require('../shared/redact');
const { mergeUsage } = require('../shared/usage');
const { validateModelId, validateEffort } = require('../providers/permissions');
const { writeHandoffFile, syncSessionAttachments } = require('./handoff');

function modelOptions(input = {}) {
  validateModelId(input.model);
  validateEffort(input.effort);
  return {model:input.model || '',effort:input.effort || ''};
}

function progress(agent,transient) {
  const start = Date.now();
  let launch,ready,first;
  const stage = (stage,label) => transient('turn.stage',{agent,stage,label});
  const elapsed = (a,b) => Math.max(0,(b ?? a)-a);
  stage('preparing','检查环境');
  return {
    launch() { launch = Date.now(); stage('launching','启动助手'); },
    ready() {
      ready ??= Date.now();
      if (!first) stage('waiting','等待首字');
    },
    record(type) {
      if (['text.delta','thinking.delta','tool.started','command.started'].includes(type)) first ??= Date.now();
    },
    timing() {
      return {prepMs:elapsed(start,launch),launchMs:elapsed(launch,ready),
        firstTokenMs:elapsed(start,first),totalMs:elapsed(start,Date.now())};
    }
  };
}

async function attachHistory(req,{meta,store,wm,signal,input,canResume}) {
  const {agent,roleHint,threadId} = req;
  const {id,workspace:ws,lastAgent,relayState} = meta;
  if (!lastAgent && !input.handoffFromLast && !roleHint) return;

  async function build(since) {
    signal.throwIfAborted();
    const messages = store.readEvents(id,since,e=>e.seq !== input.excludeSeq &&
      ['user.message','turn.completed','relay.note'].includes(e.type));
    const diff = await wm.getDiff(ws,{namesOnly:true});
    signal.throwIfAborted();
    if (since && !messages.length && !diff.files.length && !relayState?.planText &&
        !relayState?.reviewFeedback && !relayState?.evidenceText) return {};
    const {relPath,summary} = writeHandoffFile(wm,ws,{
      title:meta.title,incremental:since > 0,
      recentMessages:messages.map(e=>({who:e.agent || 'user',text:e.text})),
      diffSummary:diff.files.map(f=>f.status+' '+f.path).join('\n'),
      planText:relayState?.planText,reviewFeedback:relayState?.reviewFeedback,evidenceText:relayState?.evidenceText
    });
    return {handoffFileRel:relPath,handoffSummary:summary};
  }

  // A provider may fall back after failing to resume. Reuse a full handoff
  // already built for this turn, but never reuse an incremental one.
  let full;
  req.resolveFallbackHandoff = () => full ??= build(0);
  const resume = threadId && canResume;
  if (resume && lastAgent === agent && !roleHint && !input.handoffFromLast) return;
  const since = resume && meta.seenSeq?.[agent];
  Object.assign(req,await (since ? build(since) : req.resolveFallbackHandoff()));
}

function createTurnRunner({meta,store,registry,wm,event,transient,save}) {
  const {id,workspace:ws} = meta;

  async function prepare(agent,mode,prompt,input,roleHint,signal) {
    const config = modelOptions(input.models?.[agent] || input);
    const access = {mode,allowMcp:input.allowMcp === true,allowInstall:input.allowInstall === true};
    await registry.prepareTurn(agent,{...access,...config},signal);
    signal.throwIfAborted();
    const req = {agent,prompt,roleHint,...access,...config,workspaceType:ws.type,
      threadId:meta.threads[agent],workDir:ws.workDir,env:wm.buildEnv(ws),
      attachments:syncSessionAttachments(wm,ws,store,id,input.attachmentIds)};
    const canResume = registry.getSnapshot()[agent]?.capabilities?.supportsResume === true;
    await attachHistory(req,{meta,store,wm,signal,input,canResume});
    return req;
  }

  async function complete({agent,mode,roleHint},result,clock,signal) {
    const text = clean(result.text);
    if (!text.trim()) throw Error('未收到完整答复');
    if (mode === 'dev') {
      const {summary} = await wm.getDiff(ws,{namesOnly:true});
      signal.throwIfAborted();
      event('diff.updated',{summary});
    }
    signal.throwIfAborted();
    meta.threads[agent] = result.threadId ? clean(result.threadId) : null;
    meta.lastAgent = agent;
    const completed = event('turn.completed',{agent,mode,roleHint,text,usage:result.usage,timing:clock.timing()});
    if (!meta.seenSeq || typeof meta.seenSeq !== 'object') meta.seenSeq = {agy:0,codex:0};
    meta.seenSeq[agent] = completed.seq;
    if (roleHint && meta.relayState) {
      meta.relayState.turnCount = (meta.relayState.turnCount || 0) + 1;
      meta.relayState.usageTotals = mergeUsage(meta.relayState.usageTotals,result.usage);
    }
    save();
    return {...result,text};
  }

  return async function runTurn(signal,agent,mode,prompt,input,roleHint) {
    const provider = registry.get(agent);
    meta.activeAgent = agent;
    meta.activeMode = mode;
    save();
    event('turn.started',{agent,mode,roleHint,previous:meta.lastAgent});
    const clock = progress(agent,transient);
    const req = await prepare(agent,mode,prompt,input,roleHint,signal);
    signal.throwIfAborted();
    clock.launch();
    signal.throwIfAborted();
    registry.checkTurn(agent,req);
    const result = await provider.runTurn(req,ev=>{
      if (signal.aborted) return;
      if (ev.type === 'turn.ready') return clock.ready();
      clock.record(ev.type);
      if (ev.type === 'thread.bound' && ev.threadId) {
        meta.threads[agent] = clean(ev.threadId);
        save();
      }
      event(ev.type,{...ev,agent});
    },signal);
    signal.throwIfAborted();
    return complete(req,result,clock,signal);
  };
}
module.exports = { createTurnRunner, modelOptions };
