'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { VERSION } = require('../shared/constants');
const { clean } = require('../shared/redact');
const { buildCodexArgs, buildSystemPrompt } = require('./permissions');
const { createDeltaStream, createCli, catalogBuilder, parseLine, warning } = require('./cli');
const { callStdioJsonRpc } = require('./jsonrpc-client');
function collectJsonl(dir,out=[]){
  if(!fs.existsSync(dir))return out;
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue;
    const full=path.join(dir,entry.name);
    if(entry.isDirectory())collectJsonl(full,out);
    else if(entry.isFile()&&entry.name.endsWith('.jsonl')){
      try{out.push({path:full,mtimeMs:fs.lstatSync(full).mtimeMs})}catch{}
    }
  }
  return out;
}

function parseSlot(slot,nowMs){
  if(!slot||typeof slot!=='object')return {pct:null,resetsAt:null};
  const resets=typeof slot.resetsAt==='number'?slot.resetsAt:typeof slot.resets_at==='number'?slot.resets_at:null;
  if(resets!==null&&resets*1000<=nowMs)return {pct:100,resetsAt:null};
  const used=typeof slot.usedPercent==='number'?slot.usedPercent:typeof slot.used_percent==='number'?slot.used_percent:null;
  if(used===null||!Number.isFinite(used))return {pct:null,resetsAt:null};
  return {
    pct:Math.max(0,Math.min(100,Math.round((100-used)*10)/10)),
    resetsAt:resets!==null?new Date(resets*1000).toISOString():null
  };
}

function parseCodexRateLimits(raw,nowMs=Date.now()){
  const rl=raw?.rateLimitsByLimitId?.codex||raw?.rateLimits||raw;
  if(!rl||typeof rl!=='object')return null;
  const primary=parseSlot(rl.primary,nowMs);
  const secondary=parseSlot(rl.secondary,nowMs);
  if(primary.pct===null&&secondary.pct===null)return null;
  return {
    ok:true,
    remainingPercent:primary.pct,
    secondaryRemainingPercent:secondary.pct,
    resetsAt:primary.resetsAt,
    secondaryResetsAt:secondary.resetsAt,
    planType:rl.planType||rl.plan_type||null,
    error:''
  };
}

function readCodexQuota(homeDir=os.homedir(),nowMs=Date.now()){
  const empty={ok:false,remainingPercent:null,secondaryRemainingPercent:null,resetsAt:null,secondaryResetsAt:null,planType:null,error:''};
  const root=path.join(homeDir,'.codex','sessions');
  const files=collectJsonl(root).sort((a,b)=>b.mtimeMs-a.mtimeMs);
  let fallback=null;
  for(const f of files.slice(0,10)){
    try{
      const lines=fs.readFileSync(f.path,'utf8').split('\n');
      for(let i=lines.length-1;i>=0;i--){
        const line=lines[i];
        if(!line||!line.includes('rate_limits'))continue;
        const rl=JSON.parse(line)?.payload?.rate_limits;
        const parsed=parseCodexRateLimits(rl,nowMs);
        if(!parsed)continue;
        if(!rl.limit_id||rl.limit_id==='codex')return {...parsed,source:'session'};
        if(!fallback)fallback={...parsed,source:'session'};
      }
    }catch{}
  }
  if(fallback)return fallback;
  return {...empty,error:files.length?'近期会话无额度采样':'暂无本地会话采样'};
}


function createCodexProvider(deps = {}) {
  const cli = createCli('codex', deps);
  async function rpc(method) {
    const pages = [];
    let id = 1;
    await (deps.rpc || callStdioJsonRpc)(await cli.bin(), ['app-server','--listen','stdio://'], (send,msg) => {
      if (msg.id !== id) return;
      if (id === 1) send({ method:'initialized', params:{} });
      else {
        pages.push(msg.result);
        if (!msg.result?.nextCursor) return 'done';
        if (pages.length >= 20) throw Error('模型目录分页超限');
      }
      const params = method === 'model/list' ? { limit:50, includeHidden:false, cursor:pages.at(-1)?.nextCursor } : {};
      send({ id:++id, method, params });
    }, { cwd:os.homedir(), initMessage:{ id:1, method:'initialize',
      params:{ clientInfo:{ name:'duorun', title:'DuoRun', version:VERSION }, capabilities:{ experimentalApi:false } } } });
    return pages;
  }
  async function listModels() {
    const catalog = catalogBuilder();
    for (const page of await rpc('model/list')) for (const m of page.data)
      if (!m.hidden) catalog.add(m.model ?? m.id, m.displayName, m.supportedReasoningEfforts);
    return { items:catalog.values(), at:Date.now() };
  }
  async function getQuota() {
    try {
      const data = parseCodexRateLimits((await rpc('account/rateLimits/read'))[0]);
      if (data) return { ...data, source:'rpc' };
    } catch {}
    if (process.env.DUORUN_OFFLINE === '1' && !deps.homeDir) return { ok:false };
    return readCodexQuota(deps.homeDir);
  }
  async function runTurn(req, emit = () => {}, signal) {
    const caps = await cli.caps();
    const { args, warnings } = buildCodexArgs(req, caps);
    warnings.forEach(msg => warning(emit, msg));
    const messages = [], commands = [], pending = new Set(), chunks = new Map();
    const streams = new Map();
    function stream(key, raw, end, send) {
      if (!streams.has(key)) streams.set(key,createDeltaStream(send));
      const prior = chunks.get(key) || '';
      if (raw && raw !== prior) {
        streams.get(key).push(raw.startsWith(prior) ? raw.slice(prior.length) : raw);
        chunks.set(key,raw);
      }
      if (end) {
        streams.get(key).flush();
        streams.delete(key);
        chunks.delete(key);
      }
    }
    let done = false, started = false, readySent = false, failure, usage, lastEdit = -1;
    let threadId = req.threadId || null;
    function onLine(line) {
      const e = parseLine(line);
      if (!e.type) return;
      if (done || (started && e.type === 'turn.started')) throw Error('Codex 返回多个回合');
      if ((e.type === 'thread.started' || e.type === 'turn.started') && !readySent) {
        readySent = true;
        emit({ type:'turn.ready' });
      }
      if (e.type === 'turn.started') started = true;
      if (e.type === 'thread.started') {
        threadId = clean(e.thread_id);
        emit({ type:'thread.bound', threadId });
      }
      if (e.type === 'turn.failed' || e.type === 'error') failure = clean(e.error?.message || e.message || '调用失败');
      if (e.type === 'turn.completed') { done = true; usage = e.usage; }
      const i = e.item;
      if (!i) return;
      started = true;
      const begin = e.type === 'item.started', end = e.type === 'item.completed';
      const key = i.id ?? i.type;
      if (begin) pending.add(key);
      if (end) pending.delete(key);
      const command = clean(i.command);
      if (i.type === 'command_execution') {
        if (begin) emit({ type:'command.started', command });
        const raw = String(i.aggregated_output ?? chunks.get(key) ?? '');
        stream(key,raw,end,chunk=>emit({ type:'command.output',chunk }));
        if (end) {
          const output = clean(raw);
          const entry = { command, code:Number.isInteger(i.exit_code) ? i.exit_code : null, tail:output,
            invalid:command !== i.command || !!(i.status && i.status !== 'completed') };
          commands.push(entry);
          emit({ type:'command.completed', ...entry });
        }
      } else if (i.type === 'agent_message' || i.type === 'reasoning') {
        const answer = i.type === 'agent_message';
        const raw = String((answer ? i.text : i.summary ?? i.text) ?? chunks.get(key) ?? '');
        stream(key,raw,end,delta=>emit({ type:answer ? 'text.delta' : 'thinking.delta',delta }));
        if (answer && end && raw.trim()) messages.push(clean(raw));
      } else {
        if (i.type === 'file_change') lastEdit = commands.length;
        if (begin || end) emit({ type:begin ? 'tool.started' : 'tool.completed', name:clean(i.tool || i.type) });
      }
    }
    try {
      await cli.run(await cli.bin(), args, { cwd:req.workDir, env:req.env, signal, stdin:buildSystemPrompt(req), onLine });
      if (failure) throw Error(failure);
    } catch (e) {
      const reason = failure || clean(e.message);
      if (!signal?.aborted && !started && req.threadId &&
          /(?:session|thread|rollout).{0,120}(?:not found|does not exist|incompatible)|no (?:saved )?(?:session|rollout) found/i.test(reason)) {
        const msg = '旧线程无法恢复，已带交接记录开启新线程';
        warning(emit,msg);
        const fb = typeof req.resolveFallbackHandoff === 'function' ? await req.resolveFallbackHandoff() : null;
        const result = await runTurn({ ...req, ...(fb || {}), threadId:null, resolveFallbackHandoff:null }, emit, signal);
        result.warnings.unshift(msg);
        return result;
      }
      throw Error(reason);
    }
    if (!done || pending.size || !messages.length) throw Error('Codex 没有返回完整结果');
    return { text:clean(messages.join('\n\n')), threadId, commands, usage:usage || null,
      changedAfterTest:lastEdit === commands.length, lastEdit, warnings };
  }
  return { id:'codex', probe:cli.probe, getBinMeta:cli.binMeta, syncFingerprint:cli.syncFingerprint,
    seedCapabilities:cli.seedCapabilities, listModels, getQuota, runTurn };
}
module.exports = { createCodexProvider, parseCodexRateLimits, readCodexQuota };
