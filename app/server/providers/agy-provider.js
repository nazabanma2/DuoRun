'use strict';
const { clean } = require('../shared/redact');
const { buildAgyArgs, buildSystemPrompt } = require('./permissions');
const { createDeltaStream, createCli, catalogBuilder, parseLine, warning } = require('./cli');
// Only link rows when both the CLI slug and display name identify the same family and level.
function families(items){
  const groups=new Map();
  for(const row of items){
    const m=row.name.match(/^(.+?) \((minimal|low|medium|high|xhigh|max|ultra)\)$/i);
    if(!m)continue;
    const level=m[2].toLowerCase();
    if(!row.id.endsWith('-'+level))continue;
    const stem=row.id.slice(0,-level.length-1);
    if(!stem)continue;
    if(!groups.has(stem))groups.set(stem,[]);
    groups.get(stem).push({row,level,name:m[1]});
  }
  for(const [stem,rows] of groups){
    const name=rows[0].name,base=items.find(x=>x.id===stem);
    if(rows.some(x=>x.name!==name)|| (base?base.name!==name:rows.length<2))continue;
    if(base)base.family={stem,name,level:''};
    for(const {row,level} of rows)row.family={stem,name,level};
  }
  return items;
}
function stripAnsi(raw){
  return String(raw||'').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/).map(l=>l.split('\r').pop()).join('\n');
}

function parseAgyUsage(raw){
  const text=stripAnsi(raw);
  const res={
    ok:false,
    gemini:{fiveHourRemaining:null,fiveHourResetsAt:null,weeklyRemaining:null,weeklyResetsAt:null},
    claude:{fiveHourRemaining:null,fiveHourResetsAt:null,weeklyRemaining:null,weeklyResetsAt:null}
  };
  for(const line of text.split('\n').map(x=>x.trim()).filter(Boolean)){
    const m=line.match(/^(Gemini Models|Claude and GPT models)\s+(Weekly Limit Remaining|Five Hour Limit Remaining)\s+(\d+(?:\.\d+)?)%(?:\s+(.+))?$/i);
    if(!m)continue;
    res.ok=true;
    const pool=m[1].toLowerCase().startsWith('gemini')?'gemini':'claude';
    const pct=Number.parseFloat(m[3]);
    const reset=m[4]?m[4].trim():null;
    if(m[2].toLowerCase().startsWith('weekly')){
      res[pool].weeklyRemaining=pct;res[pool].weeklyResetsAt=reset;
    }else{
      res[pool].fiveHourRemaining=pct;res[pool].fiveHourResetsAt=reset;
    }
  }
  return res;
}


function createAgyProvider(deps = {}) {
  const cli = createCli('agy', deps);
  async function listModels() {
    const catalog = catalogBuilder();
    for (const line of stripAnsi(await cli.query(['models'])).split('\n')) {
      const m = line.trim().match(/^(\S+)(?:\t+| {2,})(.+)$/);
      if (m && !/^(id|slug|model|error|warning|info)$/i.test(m[1])) catalog.add(m[1],m[2]);
    }
    return { items: families(catalog.values()), at: Date.now() };
  }
  async function getQuota() { return parseAgyUsage(clean(await cli.query(['usage']))); }
  async function runTurn(req, onEvent = () => {}, signal) {
    const caps = await cli.caps();
    let threadId = req.threadId || null;
    const noResume = threadId && caps.supportsResume === false;
    let effectiveReq = req;
    if (noResume) {
      threadId = null;
      if (typeof req.resolveFallbackHandoff === 'function') {
        const fb = await req.resolveFallbackHandoff();
        if (fb) effectiveReq = { ...req, ...fb };
      }
    }
    const { args, warnings } = buildAgyArgs({ ...effectiveReq, threadId }, caps);
    if (noResume) warnings.push('当前版本无法续聊，已使用会话交接记录');
    warnings.forEach(msg => warning(onEvent, msg));
    const stdin = JSON.stringify({ event:'user', message:{ content:buildSystemPrompt(effectiveReq) } }) + '\n';
    let final, text = '', tool;
    const answers = createDeltaStream(delta=>onEvent({ type:'text.delta',delta }));
    const summaries = createDeltaStream(delta=>onEvent({ type:'thinking.delta',delta }));
    const commands = [];
    let lastEdit = -1, readySent = false;
    function onLine(line) {
      const e = parseLine(line);
      if (!e.event) return;
      if (final) throw Error('Antigravity 返回多个回合');
      if (e.event === 'error') throw Error(clean(e.error?.message || e.message || '调用失败'));
      if (e.event === 'init' && !readySent) {
        readySent = true;
        onEvent({ type:'turn.ready' });
      }
      const id = e.conversation_id || e.result?.conversation_id;
      if (id && id !== threadId) {
        threadId = clean(id);
        onEvent({ type:'thread.bound', threadId });
      }
      if (e.event === 'result') final = e.result;
      const s = e.step_update;
      if (!s) return;
      if (s.step_type === 'tool') {
        const name = clean(s.tool_name || s.tool_info?.name || 'tool');
        if (/write|replace_file|sed_file|notebook_edit|delete_file/i.test(name)) lastEdit = commands.length;
        if (tool !== name) {
          if (tool) onEvent({ type:'tool.completed', name:tool });
          tool = name;
          onEvent({ type:'tool.started', name });
        }
        if (s.command) {
          const command = clean(s.command);
          if (Number.isInteger(s.exit_code)) {
            const item = { command, code:s.exit_code, tail:clean(s.output), invalid:command !== s.command };
            commands.push(item);
            onEvent({ type:'command.completed', ...item });
          } else onEvent({ type:'command.started', command });
        }
      }
      if (s.step_type === 'agent_response' && s.text_delta) {
        text += s.text_delta;
        answers.push(s.text_delta);
      }
      if (s.summary_delta) summaries.push(s.summary_delta);
    }
    await cli.run(await cli.bin(), args, { cwd:req.workDir, env:req.env, signal, stdin, onLine });
    if (tool) onEvent({ type:'tool.completed', name:tool });
    summaries.flush();
    answers.flush();
    if (typeof (final?.response ?? text) !== 'string') throw Error('Antigravity 答复格式无效');
    text = clean(final?.response ?? text).trim();
    if (final?.status !== 'SUCCESS' || !text) throw Error(clean(final?.error || '未收到 Antigravity 的完整答复'));
    return { text, threadId, commands, usage:final.usage || null, lastEdit, changedAfterTest:lastEdit === commands.length, warnings };
  }
  return { id:'agy', probe:cli.probe, getBinMeta:cli.binMeta, syncFingerprint:cli.syncFingerprint,
    seedCapabilities:cli.seedCapabilities, listModels, getQuota, runTurn };
}
module.exports = { createAgyProvider, parseAgyUsage, families };
