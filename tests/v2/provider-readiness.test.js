'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setImmediate:tick} = require('node:timers/promises');
const {createProviderRegistry} = require('../../app/server/providers/registry');
const {createProviderCache} = require('../../app/server/providers/cache');
const {createMockProvider} = require('../../app/server/providers/mock-provider');
const {createCli} = require('../../app/server/providers/cli');
const {createWorkspaceManager} = require('../../app/server/workspace/manager');
const {createSessionStore} = require('../../app/server/session/store');
const {createSessionManager} = require('../../app/server/session/manager');
const {routeMeta} = require('../../app/server/http/routes-meta');

const capabilities = {supportsDev:true,supportsReadOnly:true,supportsMcpConfig:true,supportsResume:true};
const ok = {ok:true,auth:'ok',version:'1',capabilities};
const denied = {...ok,auth:'no',authLabel:'未登录'};
const fingerprint = 'fake-binary';
const models = id => ({items:[{id,efforts:['high']}],at:Date.now()});
function delayed() {
  let resolve;
  const promise = new Promise(r=>{ resolve=r; });
  return {promise,resolve};
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-ready-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cacheFile = path.join(root,'cache.json');
  const disk = createProviderCache(cacheFile);
  disk.writeProvider('agy',{fingerprint,probe:ok,models:models('cached')});
  const calls = [];
  const agy = createMockProvider('agy',req=>{ calls.push(req); return {text:'done'}; });
  const codex = createMockProvider('codex',()=>({text:'ok'}));
  agy.syncFingerprint = () => fingerprint;
  agy.getBinMeta = async () => ({fingerprint});
  const registry = createProviderRegistry({offline:false,cacheFile,providers:{agy,codex}});
  const store = createSessionStore(path.join(root,'sessions'));
  const workspaceManager = createWorkspaceManager({workspacesDir:path.join(root,'ws')});
  const sm = createSessionManager({registry,store,workspaceManager});
  return {agy,codex,calls,sm,registry,disk};
}

test('warm UI never authorizes a turn before login verification, even when another provider hangs',async t=>{
  const {agy,codex,calls,sm,registry} = fixture(t);
  const probe = delayed();
  let probes = 0;
  agy.probe = () => { probes++; return probe.promise; };
  codex.probe = () => new Promise(()=>{});
  const {id} = await sm.createSession();
  const ui = await registry.probeOne('agy');
  assert.equal(ui.auth,'ok');
  const sent = sm.sendDirectTurn(id,{text:'offline'}).catch(e=>e);
  await tick();
  const before = calls.length;
  probe.resolve(denied);
  const error = await sent;
  await tick();
  assert.equal(before,0);
  assert.equal(calls.length,0);
  assert.match(error.message,/未登录/);
  assert.equal(registry.permission('agy',{mode:'research'}).hardBlocked,true);
  assert.equal(probes,1);
});

test('cancelling one session detaches it from a shared verification without cancelling another',async t=>{
  const {agy,calls,sm,registry} = fixture(t);
  const probe = delayed();
  let probes = 0;
  agy.probe = () => { probes++; return probe.promise; };
  await registry.probeOne('agy');
  const a = await sm.createSession(), b = await sm.createSession();
  const pending = sm.sendDirectTurn(a.id,{text:'cancel me'});
  const other = sm.sendDirectTurn(b.id,{text:'keep me'});
  await tick();
  sm.cancelSession(a.id);
  await tick();
  const status = [a.status,b.status];
  probe.resolve(ok);
  await Promise.all([pending,other]);
  assert.deepEqual(status,['idle','running']);
  assert.deepEqual(calls.map(req=>req.prompt),['keep me']);
  assert.equal(probes,1);
  assert.equal(sm.getEventsSince(a.id,0).filter(e=>e.type==='turn.cancelled').length,1);
});

test('a forced probe wins over a late background disk write in memory and after restart',async t=>{
  const {agy,disk,registry} = fixture(t);
  const late = delayed(), started = delayed();
  agy.probe = async ({force}) => force ? denied : ok;
  let calls = 0;
  agy.getBinMeta = async () => {
    if (!calls++) { started.resolve(); await late.promise; }
    return {fingerprint};
  };
  await registry.probeOne('agy');
  await started.promise;
  await registry.probeOne('agy',true);
  late.resolve();
  await tick();
  assert.equal(registry.getSnapshot().agy.auth,'no');
  assert.equal(disk.read().agy.probe.auth,'no');
});

test('late model metadata cannot revert a manually refreshed catalog',async t=>{
  const {agy,disk,registry} = fixture(t);
  const late = delayed(), started = delayed();
  agy.listModels = async force => models(force ? 'new' : 'old');
  let calls = 0;
  agy.getBinMeta = async () => {
    if (!calls++) { started.resolve(); await late.promise; }
    return {fingerprint};
  };
  assert.equal((await registry.listModels('agy')).items[0].id,'cached');
  await started.promise;
  await registry.listModels('agy',true);
  late.resolve();
  await tick();
  assert.equal(registry.supports('agy','new','high'),true);
  assert.equal(disk.read().agy.models.items[0].id,'new');
});

test('warm model choices are checked against fresh efforts before sending',async t=>{
  const {agy,sm,calls} = fixture(t);
  const catalog = delayed();
  agy.probe = async () => ok;
  agy.listModels = () => catalog.promise;
  const {id} = await sm.createSession();
  const sent = sm.sendDirectTurn(id,{text:'offline',model:'cached',effort:'high'}).catch(e=>e);
  await tick();
  catalog.resolve(models('different'));
  const error = await sent;
  assert.equal(calls.length,0);
  assert.match(error.message,/思考程度/);
});

test('missing or malformed capabilities cannot authorize development or read-only mode',async t=>{
  const {agy,disk,registry} = fixture(t);
  const probe = {...ok,capabilities:{supportsReadOnly:'true',supportsMcpConfig:'false'}};
  agy.probe = async () => probe;
  await registry.probeOne('agy',true);
  assert.equal(registry.permission('agy',{mode:'dev',allowMcp:true}).hardBlocked,true);
  assert.equal(registry.permission('agy',{mode:'review'}).hardBlocked,true);
  const caps = disk.read().agy.probe.capabilities;
  assert.equal(caps.supportsReadOnly,false);
  assert.equal(caps.supportsMcpConfig,false);
});

test('a slow CLI probe cannot restore outdated sandbox capabilities after a forced refresh',async()=>{
  const late = delayed(), started = delayed();
  let helpCalls = 0;
  const cli = createCli('agy',{resolveBin:()=>['mock'],runProcess:async (_,args)=>{
    if (args[0] !== '--help') return {out:'ok'};
    if (!helpCalls++) { started.resolve(); return late.promise; }
    return {out:'--mode --settings'};
  }});
  const original = cli.probe();
  await started.promise;
  await cli.probe({force:true});
  late.resolve({out:'--mode --sandbox --settings'});
  await original;
  assert.equal((await cli.caps()).supportsDev,false);
});

test('provider endpoints exclude binary paths and fingerprints from probe responses',async()=>{
  const registry = {probeAll:async()=>({agy:{...ok,bin:['local-private-path'],fingerprint}})};
  const result = await routeMeta({key:'GET /api/providers',req:{method:'GET'},providerRegistry:registry,
    reply:x=>x,desktop:{detectDesktopApps:()=>({})}});
  assert.equal(result.tools.agy.ok,true);
  assert.doesNotMatch(JSON.stringify(result),/local-private-path|fake-binary/);
});

test('forced recheck switches all existing waiters to the newest result',async t=>{
  const {agy,registry} = fixture(t);
  const stale = delayed(), fresh = delayed(), started = delayed();
  agy.probe = async ({force}) => {
    if (force) return fresh.promise;
    started.resolve();
    return stale.promise;
  };
  const waiting = registry.prepareTurn('agy',{mode:'research'}).catch(e=>e);
  await started.promise;
  const manual = registry.probeOne('agy',true);
  stale.resolve(denied);
  await tick();
  fresh.resolve(ok);
  assert.equal((await manual).auth,'ok');
  assert.equal(await waiting,undefined);
  assert.equal(registry.permission('agy',{mode:'research'}).hardBlocked,false);
});
