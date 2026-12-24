'use strict';
const { setTimeout: delay } = require('node:timers/promises');

function createMockProvider(id, responder) {
  let seq = 0;
  const probe = async () => ({ ok:true, mock:true, text:'离线模式', authLabel:'模拟', capabilities:{
    supportsReadOnly:true, supportsDev:true, supportsMcpConfig:true, supportsNetworkToggle:true, supportsResume:true, reasons:[] } });
  const listModels = async () => ({ items:[{ id:'mock-'+id, name:'离线模拟', efforts:['low','high'] }], at:Date.now() });
  const getQuota = async () => ({ ok:true, mock:true });
  async function runTurn(req, emit = () => {}, signal) {
    if (signal?.aborted) throw Error('任务已停止');
    const threadId = req.threadId || 'mock-' + id + '-' + (++seq);
    const base = { threadId, commands:[], changedAfterTest:false, warnings:[],
      usage:{ input_tokens:1240, cached_input_tokens:680, output_tokens:320 } };
    emit({ type:'thread.bound', threadId });
    emit({ type:'turn.ready' });
    if (responder) return { ...base, ...await responder(req, emit, signal) };
    emit({ type:'thinking.delta', delta:'正在模拟本地协作流程…' });
    const text = ({
      planner:'### 实施方案\n1. 核对目标与工作区范围\n2. 实施并执行测试\n3. 交给另一个助手审查\n\n这是离线演示，等待你的批准。',
      implementer:'已模拟实施与验证，未执行真实命令或修改源码。\n\nTESTED',
      reviewer:'模拟审查完成，仅演示流程。\n\nPASS'
    })[req.roleHint] || '这是 **' + (id === 'agy' ? 'Antigravity' : 'Codex') + '** 的离线模拟答复。可以继续追问或切换助手。';
    if (req.roleHint === 'implementer') {
      const item = { command:'node --test', code:0, tail:'1 passed' };
      base.commands.push(item);
      emit({ type:'command.started', command:item.command });
      emit({ type:'command.output', chunk:item.tail });
      emit({ type:'command.completed', ...item });
    }
    for (const delta of text.match(/[\s\S]{1,8}/gu)) {
      await delay(65, undefined, { signal });
      emit({ type:'text.delta', delta });
    }
    return { ...base, text };
  }
  return { id, probe, listModels, getQuota, runTurn };
}
module.exports = { createMockProvider };
