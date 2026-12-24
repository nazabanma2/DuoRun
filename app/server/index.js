'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { WIN, VERSION, DATA_ROOT } = require('./shared/constants');
const { acquire } = require('./platform/instance');
const { createProviderRegistry } = require('./providers/registry');
const { createWorkspaceManager } = require('./workspace/manager');
const { createSessionStore } = require('./session/store');
const { createSessionManager } = require('./session/manager');
const { createHttpServer } = require('./http/server');

function createApp(opts = {}) {
  const offline = process.env.DUORUN_OFFLINE === '1' || !!opts.offline;
  const dataDir = opts.dataDir || DATA_ROOT;
  const uiDir = opts.uiDir || path.join(__dirname,'../ui');
  const token = randomBytes(24).toString('hex');
  const cacheFile = opts.cacheFile ?? ((!offline && !opts.providers) ? path.join(dataDir, 'provider-cache.json') : '');
  let sm;
  const registry = createProviderRegistry({
    providers: opts.providers,
    offline,
    cacheFile,
    onProvidersUpdated: () => sm?.notifyProviders(),
  });
  const wm = createWorkspaceManager({workspacesDir:path.join(dataDir,'workspaces')});
  const store = createSessionStore(path.join(dataDir,'sessions'));
  const legacyReader = opts.legacyReader || require('./session/legacy-reader');
  sm = createSessionManager({store,registry,workspaceManager:wm,legacyReader});
  const deps = {token,offline,uiDir,providerRegistry:registry,workspaceManager:wm,sessionManager:sm,legacyReader};
  const server = createHttpServer(deps);
  async function startListen() {
    await new Promise((resolve,reject) => {
      server.once('error',reject);
      server.listen(0,'127.0.0.1',resolve);
    });
    const host = server.getHost();
    return {host,url:'http://'+host+'/#'+token};
  }
  function shutdown() {
    sm.shutdownAll();
    server.close();
    server.closeAllConnections?.();
  }
  return {...deps,server,startListen,shutdown};
}
function handleDesktopCommand(command,handlers) {
  if (command === 'open') handlers.open();
  if (command === 'exit' && !handlers.hasActiveRuns()) handlers.shutdown();
}
function start() {
  const desktop = WIN && process.argv.includes('--desktop');
  let app, guard, url, closing = false;
  function showPage() {
    if (!WIN || process.env.DUORUN_NO_OPEN) return Promise.resolve();
    return new Promise((resolve,reject) => {
      const p = spawn(path.join(process.env.SystemRoot,'System32','rundll32.exe'),
        ['url.dll,FileProtocolHandler',url],{windowsHide:true,detached:true,stdio:'ignore'});
      p.once('error',reject);
      p.once('spawn',()=>{p.unref();resolve();});
    });
  }
  function shutdown() {
    if (closing) return;
    closing = true;
    if (guard?.listening) guard.close();
    app?.shutdown();
    process.stdin.pause();
    setTimeout(()=>process.exit(process.exitCode || 0),2000).unref();
  }
  function fail(code) {
    console.error(code===2 ? '未能确认现有 DuoRun，请检查旧版窗口或离线模式。' :
      code===3 ? '无法打开浏览器，请检查系统默认浏览器。' : '本机服务启动失败，请检查安装文件与本机目录权限。');
    process.exitCode = code;
    shutdown();
  }
  async function launch() {
    try {
      app = createApp();
      fs.accessSync(path.join(app.uiDir,'index.html'),fs.constants.R_OK);
      ({url} = await app.startListen());
      app.providerRegistry.warmup();
      if (!desktop) console.log('DuoRun v'+VERSION+' · 保持此窗口打开。若浏览器未自动打开，请复制下面的完整地址。\n'+url);
      if (desktop) {
        const commands = require('node:readline').createInterface({input:process.stdin});
        const handlers = {hasActiveRuns:app.sessionManager.hasActiveRuns,shutdown,
          open:()=>showPage().catch(()=>console.error('打开浏览器失败'))};
        commands.on('line',cmd=>handleDesktopCommand(cmd,handlers));
        commands.on('close',()=>handleDesktopCommand('exit',handlers));
      }
    } catch { fail(1); return false; }
    try { await showPage(); return true; } catch { fail(3); return false; }
  }
  for (const sig of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP']) process.on(sig,shutdown);
  if (WIN) guard = acquire(process.env.DUORUN_OFFLINE === '1' ? 'offline':'normal',launch,showPage,fail);
  else launch();
}
module.exports = {createApp,handleDesktopCommand,start};
