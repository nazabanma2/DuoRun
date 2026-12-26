'use strict';
const { LIMITS } = require('../shared/constants');
const { clean } = require('../shared/redact');
const { MODES } = require('../providers/permissions');
const { createTurnRunner, modelOptions } = require('./turn');
const { parseStructuredVerdict } = require('./handoff');
const { testEvidence } = require('./evidence');

function message(text,optional=false) {
  if (typeof text !== 'string' || (!optional && !text.trim())) throw Error('请输入消息');
  if (text.length > LIMITS.MAX_MESSAGE_CHARS) throw Error('消息最多 50000 字符');
  return clean(text);
}
function permissions(input) {
  return {allowMcp:input.allowMcp === true,allowInstall:input.allowInstall === true,attachmentIds:input.attachmentIds ?? []};
}
function settleRun(meta) {
  meta.activeAgent = null;
  meta.activeMode = null;
  meta.status = meta.pendingGate ? 'waiting' : 'idle';
  if (!meta.pendingGate) meta.relayState = null;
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
        settleRun(meta);
        save();
        event('session.updated',{status:meta.status,pendingGate:meta.pendingGate});
      }
    })();
  }

  const runTurn = createTurnRunner({meta,store,registry,wm,event,transient,save});
  const turn = (...args) => runTurn(controller.signal,...args);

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
module.exports = { createSessionRuntime, settleRun };
