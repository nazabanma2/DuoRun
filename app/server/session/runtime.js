'use strict';
const { LIMITS } = require('../shared/constants');
const { clean } = require('../shared/redact');
const { mergeUsage } = require('../shared/usage');
const { MODES, validateModelId, validateEffort } = require('../providers/permissions');
const { writeHandoffFile, syncSessionAttachments, parseStructuredVerdict } = require('./handoff');
const { testEvidence } = require('./evidence');

function message(text,optional=false) {
  if (typeof text !== 'string' || (!optional && !text.trim())) throw Error('请输入消息');
  if (text.length > LIMITS.MAX_MESSAGE_CHARS) throw Error('消息最多 50000 字符');
  return clean(text);
}
function permissions(input) {
  return {allowMcp:input.allowMcp === true,allowInstall:input.allowInstall === true,attachmentIds:input.attachmentIds ?? []};
}
function modelOptions(input = {}) {
  validateModelId(input.model);
  validateEffort(input.effort);
  return { model:input.model || '', effort:input.effort || '' };
}
function createSessionRuntime({meta,store,registry,workspaceManager:wm,onBroadcast=()=>{}}) {
  const {id,workspace:ws} = meta;
  let controller = null;
  const isRunning = () => !!controller;
  const event = (type,data={}) => {
    const saved = store.appendEvent(id,{...data,type});
    onBroadcast(saved);
    return saved;
  };
  const transient = (type,data={}) => {
    onBroadcast({...data,type,sessionId:id});
  };
  function save() {
    meta.updatedAt = Date.now();
    store.saveMeta(meta);
  }
  function checkStopped() {
    if (controller.signal.aborted) throw Error('已停止');
  }
  function busy() {
    if (controller) throw Object.assign(Error('当前会话正在运行中'),{status:409});
  }
  function execute(fn) {
    busy();
    controller = new AbortController();
    meta.status = 'running';
    return (async () => {
      try {
        save();
        await fn();
        checkStopped();
      } catch (e) {
        const stopped = controller.signal.aborted;
        event(stopped ? 'turn.cancelled':'turn.error',{message:stopped ? '已停止' : clean(e.message)});
        if (!stopped) throw e;
      } finally {
        controller = null;
        meta.activeAgent = null;
        meta.status = meta.pendingGate ? 'waiting' : 'idle';
        save();
        event('session.updated',{status:meta.status,pendingGate:meta.pendingGate});
      }
    })();
  }

  async function turn(agent,mode,prompt,input,roleHint) {
    const provider = registry.get(agent);
    const config = modelOptions(input.models?.[agent] || input);
    const previous = meta.lastAgent;
    meta.activeAgent = agent;
    meta.activeMode = mode;
    save();
    const turnStartAt = Date.now();
    let launchAt = 0, readyAt = 0, firstTokenAt = 0;
    event('turn.started',{agent,mode,roleHint,previous});
    transient('turn.stage',{agent,stage:'preparing',label:'检查环境'});
    await (typeof registry.probeOne === 'function' ? registry.probeOne(agent) : registry.probeAll());
    checkStopped();
    const access = registry.permission(agent,{mode,...permissions(input)});
    if (access.hardBlocked) throw Error(access.reason);
    if (config.effort) {
      await registry.listModels(agent);
      if (!registry.supports(agent,config.model,config.effort)) throw Error('模型不支持所选思考程度');
    }
    const req = { agent,mode,prompt,roleHint,...config,workspaceType:ws.type,allowMcp:input.allowMcp === true,allowInstall:input.allowInstall === true,
      threadId:meta.threads[agent],workDir:ws.workDir,env:wm.buildEnv(ws),
      attachments:syncSessionAttachments(wm,ws,store,id,input.attachmentIds) };
    const hasHistory = !!(previous || input.handoffFromLast || roleHint);
    const excludeSeq = input.excludeSeq || 0;
    async function buildHandoff(fullRebuild) {
      const sinceSeq = (!fullRebuild && meta.threads[agent]) ? (meta.seenSeq?.[agent] || 0) : 0;
      const recentMessages = store.readEvents(id, sinceSeq)
        .filter(e => e.seq !== excludeSeq && ['user.message','turn.completed','relay.note'].includes(e.type))
        .map(e => ({who:e.agent || 'user', text:e.text}));
      const diff = await wm.getDiff(ws,{namesOnly:true});
      const diffSummary = diff.files.map(f => f.status+' '+f.path).join('\n');
      const incremental = sinceSeq > 0;
      if (incremental && !recentMessages.length && !diffSummary && !meta.relayState?.planText &&
          !meta.relayState?.reviewFeedback && !meta.relayState?.evidenceText) {
        return { relPath:'', summary:'' };
      }
      return writeHandoffFile(wm,ws,{title:meta.title,recentMessages,diffSummary,...meta.relayState,incremental});
    }
    if (hasHistory) {
      const caps = registry.getSnapshot()[agent]?.capabilities;
      const canSkipHandoff = !!(previous === agent && !roleHint && !input.handoffFromLast &&
        meta.threads[agent] && caps?.supportsResume !== false);
      if (!canSkipHandoff) {
        const handoff = await buildHandoff(false);
        req.handoffFileRel = handoff.relPath;
        req.handoffSummary = handoff.summary;
      }
      req.resolveFallbackHandoff = async () => {
        const h = await buildHandoff(true);
        return { handoffFileRel: h.relPath, handoffSummary: h.summary };
      };
    }
    checkStopped();
    const signal = controller.signal;
    launchAt = Date.now();
    transient('turn.stage',{agent,stage:'launching',label:'启动助手'});
    const result = await provider.runTurn(req,ev=>{
      if (signal.aborted) return;
      if (ev.type === 'turn.ready') {
        if (!readyAt) readyAt = Date.now();
        if (!firstTokenAt) transient('turn.stage',{agent,stage:'waiting',label:'等待首字'});
        return;
      }
      if (!firstTokenAt && ['text.delta','thinking.delta','tool.started','command.started'].includes(ev.type)) {
        firstTokenAt = Date.now();
      }
      if (ev.type === 'thread.bound' && ev.threadId) {
        meta.threads[agent] = clean(ev.threadId);
        save();
      }
      event(ev.type,{...ev,agent});
    },signal);
    checkStopped();
    result.text = clean(result.text);
    if (!result.text.trim()) throw Error('未收到完整答复');
    meta.threads[agent] = result.threadId ? clean(result.threadId) : null;
    meta.lastAgent = agent;
    if (mode === 'dev') {
      const {summary} = await wm.getDiff(ws,{namesOnly:true});
      event('diff.updated',{summary});
    }
    checkStopped();
    const now = Date.now();
    const timing = {
      prepMs: Math.max(0, Math.round(launchAt - turnStartAt)),
      launchMs: readyAt ? Math.max(0, Math.round(readyAt - launchAt)) : 0,
      firstTokenMs: firstTokenAt ? Math.max(0, Math.round(firstTokenAt - turnStartAt)) : 0,
      totalMs: Math.max(0, Math.round(now - turnStartAt)),
    };
    const completedEv = event('turn.completed',{agent,mode,roleHint,text:result.text,usage:result.usage,timing});
    if (!meta.seenSeq || typeof meta.seenSeq !== 'object') meta.seenSeq = { agy:0, codex:0 };
    meta.seenSeq[agent] = completedEv.seq;
    if (roleHint && meta.relayState) {
      meta.relayState.turnCount = (meta.relayState.turnCount || 0) + 1;
      meta.relayState.usageTotals = mergeUsage(meta.relayState.usageTotals, result.usage);
    }
    save();

    return result;
  }

  function sendDirectTurn(input) {
    busy();
    if (meta.pendingGate === 'plan') throw Error('请先处理方案审批');
    const text = message(input.text), agent = input.agent ?? meta.defaultAgent ?? 'agy';
    const mode = input.mode ?? meta.defaultMode ?? 'research';
    registry.get(agent);
    if (!MODES.includes(mode)) throw Error('无效权限模式');
    const opts = {...permissions(input),...modelOptions(input),handoffFromLast:input.handoffFromLast === true};
    return execute(async () => {
      const userEv = event('user.message',{text,attachmentIds:opts.attachmentIds});
      await turn(agent,mode,text,{...opts,excludeSeq:userEv.seq});
    });
  }

  function gate(kind,reason) {
    meta.pendingGate = kind;
    meta.relayState.reason = reason;
    save();
    event(kind === 'plan' ? 'plan.awaiting_approval':'relay.awaiting_decision',{reason,round:meta.relayState.round});
  }
  function finish(outcome) {
    const turns = meta.relayState?.turnCount || 0;
    const usage = meta.relayState?.usageTotals || null;
    meta.pendingGate = null;
    meta.relayState = null;
    event('relay.completed',{outcome,turns,usage});
  }
  async function plan() {
    const r = meta.relayState;
    const result = await turn(r.planner,'research',r.text,{...r,excludeSeq:r.startUserSeq || 0},'planner');
    r.planText = result.text;
    wm.syncInternalFile(ws,'plan.md',r.planText);
    if (r.requirePlanApproval) return gate('plan','请审核方案后再实施');
    await implement();
  }
  async function implement(oneRound=false) {
    const r = meta.relayState;
    for (;;) {
      checkStopped();
      const work = await turn(r.implementer,'dev',r.text,{...r,excludeSeq:r.startUserSeq || 0},'implementer');
      const evidence = testEvidence(work);
      r.evidenceText = clean(evidence.evidence);
      const review = await turn(r.reviewer,'review',r.text,{...r,excludeSeq:r.startUserSeq || 0},'reviewer');
      const verdict = parseStructuredVerdict(review.text);
      r.reviewFeedback = review.text;
      if (r.verifyPolicy === 'manual') return gate('decision','已审查，等待人工验收');
      if (!['PASS','FIX'].includes(verdict)) return gate('decision',verdict === 'BLOCKED' ? '审查发现阻塞项' : '审查结论不明确');
      const passed = r.verifyPolicy !== 'auto-test' || evidence.passed;
      if (verdict === 'PASS' && passed) return finish('passed');
      if (oneRound || r.round >= r.maxRounds) return gate('decision',passed ? '已到返修上限' : evidence.reason);
      r.round++;
      event('relay.retry',{round:r.round,reason:passed ? '审查建议返修':evidence.reason});
    }
  }
  function startRelay(input) {
    busy();
    if (meta.pendingGate) throw Error('请先处理挂起的接力');
    const text = message(input.text), planner = input.planner ?? 'agy';
    const implementer = input.implementer ?? (planner === 'agy' ? 'codex':'agy');
    const reviewer = input.reviewer ?? planner;
    const maxRounds = input.maxRounds ?? 1, verifyPolicy = input.verifyPolicy ?? 'none';
    for (const agent of [planner,implementer,reviewer]) registry.get(agent);
    if (implementer === reviewer || implementer === planner) throw Error('接力需要两个独立助手');
    if (!Number.isInteger(maxRounds) || maxRounds < 0 || maxRounds > 5) throw Error('返修轮次应为 0 到 5');
    if (!['manual','none','auto-test'].includes(verifyPolicy)) throw Error('验收策略无效');
    const models = {agy:modelOptions(input.models?.agy),codex:modelOptions(input.models?.codex)};
    return execute(async () => {
      meta.relayState = {text,planner,implementer,reviewer,models,verifyPolicy,maxRounds,round:0,
        turnCount:0,usageTotals:null,requirePlanApproval:input.requirePlanApproval !== false,...permissions(input)};
      const userEv = event('user.message',{text,relay:true,attachmentIds:meta.relayState.attachmentIds});
      meta.relayState.startUserSeq = userEv.seq;
      await plan();
    });
  }
  function respond(kind,{action,note=''}) {
    busy();
    if (meta.pendingGate !== kind) throw Object.assign(Error('当前没有此审批'),{status:409});
    const actions = kind === 'plan' ? ['approve','revise','cancel'] : ['fix','accept','cancel'];
    if (!actions.includes(action)) throw Error('无效审批操作');
    const text = message(note,true);
    return execute(async () => {
      event('relay.note',{action,text});
      meta.pendingGate = null;
      if (action === 'cancel' || action === 'accept') return finish(action);
      if (text) meta.relayState.reviewFeedback = text;
      if (action === 'revise') return plan();
      if (action === 'fix') meta.relayState.round++;
      return implement(action === 'fix');
    });
  }
  function cancel() {
    if (controller) controller.abort();
    else if (meta.pendingGate) {
      finish('cancel');
      meta.status = 'idle';
      save();
      event('session.updated',{status:'idle',pendingGate:null});
    }
  }
  return {isRunning,getMeta:()=>meta,sendDirectTurn,startRelay,
    approvePlan:opts=>respond('plan',opts),resolveDecision:opts=>respond('decision',opts),cancel};
}
module.exports = { createSessionRuntime };
