'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {WIN:win}=require('./constants');
const {clean}=require('./redact');
let cachedStoreCodex;
const toolCache = new Map();
function isRegularFile(file){
  try{return fs.statSync(file).isFile()}catch{return false}
}
function fileFingerprint(bin){
  if(!Array.isArray(bin)||!bin.length||typeof bin[0]!=='string'||!bin[0])return '';
  const statPart=f=>{
    try{
      const st=fs.statSync(f);
      return st.isFile()?st.size+':'+Math.round(st.mtimeMs):'';
    }catch{return ''}
  };
  const first=statPart(bin[0]);
  if(!first)return '';
  if(bin.length>=2&&typeof bin[1]==='string'&&bin[1]){
    const looksLikeScript=path.isAbsolute(bin[1])||/[\\/]|\.(?:c?js|mjs|exe|cmd)$/i.test(bin[1]);
    const second=statPart(bin[1]);
    if(second)return first+'|'+second;
    if(looksLikeScript)return '';
  }
  return first;
}
function primeStoreCodex(exePath,opts={}){
  const isWin=opts.platform?opts.platform==='win32':win;
  if(!isWin||typeof exePath!=='string'||!exePath)return false;
  if(/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(exePath))return false;
  const normalized=path.win32.normalize(exePath);
  if(!path.win32.isAbsolute(normalized))return false;
  const progFiles=path.win32.normalize(opts.programFiles||process.env.ProgramFiles||'C:\\Program Files').replace(/[\\/]+$/,'');
  const appsDir=path.win32.join(progFiles,'WindowsApps');
  const prefix=(appsDir+'\\OpenAI.Codex_').toLowerCase();
  const suffix='\\app\\resources\\codex.exe';
  const lower=normalized.toLowerCase();
  if(!lower.startsWith(prefix)||!lower.endsWith(suffix))return false;
  const pkgSegment=normalized.slice(appsDir.length+1,normalized.length-suffix.length);
  if(!pkgSegment||/[\\/]/.test(pkgSegment))return false;
  try{
    const st=fs.lstatSync(normalized);
    if(!st.isFile()||st.isSymbolicLink())return false;
    const real=fs.realpathSync(normalized);
    const realApps=fs.realpathSync(appsDir);
    const rel=path.relative(realApps,real);
    if(!rel||rel.startsWith('..')||path.isAbsolute(rel))return false;
    cachedStoreCodex=real;
    toolCache.delete('codex');
    return true;
  }catch{return false}
}
function clearToolCache(){
  toolCache.clear();
  cachedStoreCodex=undefined;
}
function resolveTool(name){
  const cached=toolCache.get(name);
  if(cached){
    if(fileFingerprint(cached))return [...cached];
    toolCache.delete(name);
  }
  const raw=(process.env.PATH||'').split(path.delimiter).map(d=>d.replace(/^"|"$/g,'')).filter(d=>path.isAbsolute(d));
  if(win){
    if(process.env.LOCALAPPDATA){
      raw.push(path.join(process.env.LOCALAPPDATA,'agy','bin'));
      raw.push(path.join(process.env.LOCALAPPDATA,'pnpm'));
      raw.push(path.join(process.env.LOCALAPPDATA,'Volta','bin'));
    }
    if(process.env.APPDATA)raw.push(path.join(process.env.APPDATA,'npm'));
    raw.push(path.join(os.homedir(),'.local','bin'),path.join(os.homedir(),'scoop','shims'),path.join(os.homedir(),'.bun','bin'));
  }
  const dirs=[...new Set(raw)];
  for(const d of dirs){
    const file=path.join(d,name+(win?'.exe':''));
    if(isRegularFile(file)){const found=[file];toolCache.set(name,found);return [...found]}
    if(win&&name==='codex'){
      const js=path.join(d,'node_modules','@openai','codex','bin','codex.js');
      if(isRegularFile(js)){const found=[process.execPath,js];toolCache.set(name,found);return [...found]}
      const cmd=path.join(d,'codex.cmd');
      if(fs.existsSync(cmd)){
        try{
          const txt=fs.readFileSync(cmd,'utf8');
          const m=txt.match(/"([^"]*?codex\.js)"/i);
          if(m){
            const resolved=path.resolve(d,m[1].replace(/^(?:%~dp0|%dp0%)[\\/]?/i,''));
            if(isRegularFile(resolved)){const found=[process.execPath,resolved];toolCache.set(name,found);return [...found]}
          }
        }catch{}
      }
    }
  }
  if(win&&name==='codex'&&cachedStoreCodex&&isRegularFile(cachedStoreCodex))return [cachedStoreCodex];
  return null;
}

async function resolveStoreCodex(){
  if(!win)return null;
  if(cachedStoreCodex&&isRegularFile(cachedStoreCodex))return [cachedStoreCodex];
  try{
    const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {out}=await runProcess([ps],['-NoProfile','-Command','(Get-AppxPackage OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1).InstallLocation'],{cwd:os.homedir(),timeoutMs:6000});
    const loc=out.trim();
    if(loc){
      const exe=path.join(loc,'app','resources','codex.exe');
      if(isRegularFile(exe)){cachedStoreCodex=exe;return [exe]}
    }
  }catch{}
  return null;
}

function killTree(p){
  if(p.exitCode!==null||!p.pid)return;
  if(win){
    const k=spawn(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    k.on('error',()=>p.kill());k.on('exit',code=>{if(code&&p.exitCode===null)p.kill()});
  }else{try{process.kill(-p.pid,'SIGKILL')}catch{p.kill()}}
}


function runProcess(bin, args, opts = {}) {
  const { cwd, stdin = '', signal, timeoutMs = 1200000, env, maxBytes = 32 * 1024 * 1024 } = opts;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('任务已停止'));
    const p = spawn(bin[0], [...bin.slice(1), ...args], { cwd, env, detached: !win, windowsHide: true });
    let failure, bytes = 0;
    const result = { out: '', err: '' };
    function stop(message) {
      if (!failure) {
        failure = Error(clean(message));
        killTree(p);
      }
    }
    const abort = () => stop('任务已停止');
    const timer = setTimeout(() => stop('单次调用超时，已停止'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    function capture(stream, key, callback) {
      let pending = '';
      function deliver(line) {
        if (!line || failure) return;
        try { callback(line); } catch (e) { stop(e.message); }
      }
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        if (failure) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > maxBytes) return stop('输出过大，已停止');
        result[key] += chunk;
        if (!callback) return;
        const lines = (pending + chunk).split(/\r?\n/);
        pending = lines.pop();
        lines.forEach(deliver);
      });
      stream.on('end', () => deliver(pending));
    }
    capture(p.stdout, 'out', opts.onLine);
    capture(p.stderr, 'err', opts.onStderrLine);
    p.stdin.on('error', () => {});
    p.stdin.end(stdin);
    p.on('error', e => { failure ||= e; });
    p.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code !== 0 && !opts.allowNonZero) reject(Error('退出码 ' + code + ' · ' + clean(result.err || result.out).slice(-1000)));
      else resolve({ ...result, code });
    });
  });
}
module.exports = { runProcess, resolveTool, resolveStoreCodex, primeStoreCodex, fileFingerprint, clearToolCache, killTree };
