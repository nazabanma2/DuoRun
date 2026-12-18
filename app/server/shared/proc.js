'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {WIN:win}=require('./constants');
const {clean}=require('./redact');
let cachedStoreCodex;
function resolveTool(name){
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
    if(fs.existsSync(file)&&fs.statSync(file).isFile())return [file];
    if(win&&name==='codex'){
      const js=path.join(d,'node_modules','@openai','codex','bin','codex.js');
      if(fs.existsSync(js))return [process.execPath,js];
      const cmd=path.join(d,'codex.cmd');
      if(fs.existsSync(cmd)){
        try{
          const txt=fs.readFileSync(cmd,'utf8');
          const m=txt.match(/"([^"]*?codex\.js)"/i);
          if(m){
            const resolved=path.resolve(d,m[1].replace(/^(?:%~dp0|%dp0%)[\\/]?/i,''));
            if(fs.statSync(resolved).isFile())return [process.execPath,resolved];
          }
        }catch{}
      }
    }
  }
  if(win&&name==='codex'&&cachedStoreCodex&&fs.existsSync(cachedStoreCodex))return [cachedStoreCodex];
  return null;
}

async function resolveStoreCodex(){
  if(!win)return null;
  if(cachedStoreCodex&&fs.existsSync(cachedStoreCodex))return [cachedStoreCodex];
  try{
    const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {out}=await runProcess([ps],['-NoProfile','-Command','(Get-AppxPackage OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1).InstallLocation'],{cwd:os.homedir(),timeoutMs:6000});
    const loc=out.trim();
    if(loc){
      const exe=path.join(loc,'app','resources','codex.exe');
      if(fs.existsSync(exe)){cachedStoreCodex=exe;return [exe]}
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
module.exports = { runProcess, resolveTool, resolveStoreCodex, killTree };
