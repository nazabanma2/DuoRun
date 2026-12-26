'use strict';
const os = require('node:os');
const { WIN } = require('../shared/constants');
const { clean } = require('../shared/redact');
const { runProcess, resolveTool, resolveStoreCodex, fileFingerprint } = require('../shared/proc');
const { validateModelId: modelArgs } = require('./permissions');

function parseAuth(name,ok,raw){
  const txt=clean(raw).trim();
  if(/not (?:logged|signed) in|unauthenticated|未登录/i.test(txt))return {auth:'no',authLabel:'未登录'};
  if(ok)return {auth:'ok',authLabel:'已登录'};
  if(/unknown command|unrecognized|invalid subcommand|flag provided but not defined/i.test(txt))
    return {auth:'unknown',authLabel:'登录状态未知'};
  return {auth:'no',authLabel:'未登录'};
}


function catalogBuilder() {
  const items = new Map();
    function add(key,label,levels){
      if(typeof key!=='string'||!key||clean(key)!==key||/^(sk-|ghp_|github_pat_)/i.test(key))return;
      try{modelArgs(key)}catch{return}
      if(items.size>=1000)throw Error();
      const efforts=Array.isArray(levels)?[...new Set(levels.map(x=>x?.reasoningEffort)
        .filter(x=>typeof x==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(x)))]:[];
      items.set(key,{id:key,...(efforts.length?{efforts}:{}),name:typeof label==='string'?clean(label).trim().slice(0,120)||key:key});
    }

  return { add, values: () => [...items.values()] };
}

function createCli(id, deps) {
  const agy = id === 'agy';
  const run = deps.runProcess || runProcess;
  async function bin() {
    if (process.env.DUORUN_OFFLINE === '1' && !deps.runProcess)
      throw Error('离线模式禁用真实 CLI');
    const command = deps.resolveBin ? await deps.resolveBin() : resolveTool(id) || (!agy && await resolveStoreCodex());
    if (!command) throw Error('未检测到 ' + id);
    return command;
  }
  async function queryWithBin(command, args) {
    const { out, err } = await run(command, args, { cwd: os.homedir(), timeoutMs: 12000, maxBytes: 2097152 });
    return out || err || '';
  }
  async function query(args) {
    return queryWithBin(await bin(), args);
  }
  function syncFingerprint() {
    if (deps.resolveBin) return '';
    const cmd = resolveTool(id);
    return cmd ? fileFingerprint(cmd) : '';
  }
  async function binMeta() {
    const command = await bin();
    return { bin: [...command], fingerprint: fileFingerprint(command) };
  }
  let capabilities, generation = 0;
  function seedCapabilities(caps) {
    if (caps && typeof caps === 'object' && !capabilities) capabilities = caps;
  }
  async function probe(opts = {}) {
    const current = ++generation;
    const result = await inspect(opts);
    if (current === generation) capabilities = result.capabilities;
    return result;
  }
  async function inspect(opts) {
    const force = typeof opts === 'boolean' ? opts : opts?.force === true;
    const cachedProbe = typeof opts === 'object' && opts ? opts.cachedProbe : null;
    const failed = { supportsReadOnly:false, supportsMcpConfig:false, supportsDev:false,
      supportsNetworkToggle:false, supportsResume:false, reasons:['无法确认 CLI 权限'] };
    if (force) capabilities = undefined;
    try {
      const command = await bin();
      const fp = fileFingerprint(command);
      if (!force && cachedProbe?.ok && cachedProbe.capabilities && fp && cachedProbe.fingerprint === fp) {
        const status = await queryWithBin(command, ['login', agy ? '--status' : 'status'])
          .then(x => parseAuth(id, true, x), e => parseAuth(id, false, e.message));
        const version = clean(cachedProbe.version || '').trim().slice(0, 80);
        return { ok:true, version, ...status, text:version + ' · ' + status.authLabel, capabilities:cachedProbe.capabilities };
      }
      const tasks = [
        queryWithBin(command, ['--version']),
        queryWithBin(command, ['login', agy ? '--status' : 'status'])
          .then(x => parseAuth(id, true, x), e => parseAuth(id, false, e.message)),
        queryWithBin(command, agy ? ['--help'] : ['exec', '--help']),
      ];
      if (!agy) tasks.push(queryWithBin(command, ['sandbox', '--help']));
      const [rawVersion, status, help, sandbox = ''] = await Promise.all(tasks);
      const version = clean(rawVersion).trim().split(/\r?\n/)[0].slice(0, 80);
      const safe = help.includes('--sandbox') && (agy ? help.includes('--mode') :
        !WIN || /restricted token sandbox|windows sandbox/i.test(sandbox));
      const supportsMcpConfig = help.includes(agy ? '--settings' : '--config');
      const supportsReadOnly = safe && (agy ? supportsMcpConfig : help.includes('read-only'));
      const supportsDev = safe && (agy || help.includes('workspace-write'));
      const reasons = [];
      if (!supportsReadOnly) reasons.push('无法保证只读沙箱');
      if (!supportsDev) reasons.push('缺少工作区沙箱');
      if (!supportsMcpConfig) reasons.push('无法保证关闭 MCP');
      const capabilities = { supportsReadOnly, supportsDev, supportsMcpConfig, reasons,
        supportsNetworkToggle: !agy && /network_access/.test(help + sandbox), supportsResume: /\bresume\b/.test(help) };
      return { ok:true, version, ...status, text:version + ' · ' + status.authLabel, capabilities };
    } catch (e) {
      return { ok:false, version:'', auth:'none', authLabel:'', text:clean(e.message), capabilities:failed };
    }
  }
  async function caps() {
    if (!capabilities && !deps.runProcess) await probe();
    return capabilities || deps.capabilities || {};
  }
  return { id, run, bin, binMeta, syncFingerprint, seedCapabilities, query, probe, caps };
}
function parseLine(line) {
  if (!line.trim().startsWith('{')) return {};
  try { return JSON.parse(line); } catch { throw Error('CLI 事件不完整'); }
}
function warning(onEvent, message) { onEvent({ type:'warning', message }); }
// A CLI can split a field name, its value or a PEM block across several
// callbacks. Hold the unfinished record until it can be redacted as a unit.
function createDeltaStream(emit) {
  let pending = '';
  function flush() {
    if (pending) emit(clean(pending));
    pending = '';
  }
  function push(chunk) {
    pending += chunk;
    if (!/[A-Za-z0-9@:_=\x1b-]/.test(pending)) return flush();
    if (!pending.includes('\n')) return;
    let end = pending.lastIndexOf('\n') + 1;
    const key = pending.lastIndexOf('-----BEGIN ');
    if (key >= 0 && pending.indexOf('PRIVATE KEY-----',key) !== -1 &&
        pending.indexOf('-----END ',key) === -1) end = Math.min(end,key);
    const lines = pending.slice(0,end);
    if (/[:=][ \t]*\r?\n$/.test(lines)) return;
    if (lines) {
      emit(clean(lines));
      pending = pending.slice(end);
    }
  }
  return {push,flush};
}
module.exports = { createDeltaStream, createCli, catalogBuilder, parseLine, warning };
