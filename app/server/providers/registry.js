'use strict';
const { createAgyProvider } = require('./agy-provider');
const { createCodexProvider } = require('./codex-provider');
const { createMockProvider } = require('./mock-provider');
const { createProviderCache } = require('./cache');
const { createRefreshSlot, waitForRefresh } = require('./refresh-slot');
const { clean } = require('../shared/redact');
const { primeStoreCodex, clearToolCache } = require('../shared/proc');

const IDS = ['agy','codex'];
const DISK_TTL_MS = 24 * 60 * 60 * 1000;
const PROBE_TTL_MS = 300000;
const QUOTA_TTL_MS = 180000;
const MODELS_TTL_MS = 300000;

function hydrate(provider,saved) {
  if (!saved?.fingerprint || provider?.syncFingerprint?.() !== saved.fingerprint) return {};
  const now = Date.now();
  const fresh = at => at > 0 && at <= now && now-at < DISK_TTL_MS;
  const probe = saved.probe?.ok && fresh(saved.probeAt) ? saved.probe : undefined;
  if (probe) provider.seedCapabilities?.(probe.capabilities);
  return {probe,models:fresh(saved.models?.at) ? saved.models : undefined,fingerprint:saved.fingerprint};
}

function resources(id,provider,saved,disk,onChange) {
  const initial = hydrate(provider,saved);
  async function persist(fields,current) {
    if (!disk || !provider?.getBinMeta) return;
    try {
      const meta = await provider.getBinMeta();
      if (current() && meta?.fingerprint) {
        disk.writeProvider(id,{bin:meta.bin,fingerprint:meta.fingerprint,...fields});
      }
    } catch { /* Cache failures must not change the result of a live query. */ }
  }
  const probe = createRefreshSlot({
    initial:initial.probe,ttl:PROBE_TTL_MS,onChange,
    async load(force,prior) {
      const cachedProbe = prior && {...prior,fingerprint:initial.fingerprint};
      try { return await provider.probe({force,cachedProbe}); }
      catch (e) { return {ok:false,text:clean(e.message)}; }
    },
    save:(value,current)=>persist({probe:value?.ok ? value : null,probeAt:Date.now()},current)
  });
  const models = createRefreshSlot({
    initial:initial.models,ttl:MODELS_TTL_MS,
    async load(force) {
      try { return await provider.listModels(force); }
      catch (e) { return {items:[],at:Date.now(),error:clean(e.message)}; }
    },
    save:(value,current)=>persist({models:value?.items?.length ? value : null},current)
  });
  return {probe,models};
}

function createProviderRegistry({providers,offline=process.env.DUORUN_OFFLINE==='1',cacheFile='',onProvidersUpdated=null}={}) {
  const engines = providers || (offline ?
    {agy:createMockProvider('agy'),codex:createMockProvider('codex')} :
    {agy:createAgyProvider(),codex:createCodexProvider()});
  const disk = !offline && cacheFile ? createProviderCache(cacheFile) : null;
  const saved = disk?.read() || {};
  if (!providers && saved.codex?.bin?.[0]) primeStoreCodex(saved.codex.bin[0]);
  const slots = Object.fromEntries(IDS.map(id=>[id,resources(id,engines[id],saved[id],disk,onProvidersUpdated)]));

  function get(id) {
    if (!IDS.includes(id) || !engines[id]) throw Error('未知助手');
    return engines[id];
  }
  function probeOne(id,force=false) {
    get(id);
    if (force && !providers) clearToolCache();
    return slots[id].probe.read({force});
  }
  function both(fn) {
    return Promise.all(IDS.map(async id=>[id,await fn(id)])).then(Object.fromEntries);
  }
  const probeAll = (force=false) => both(id=>probeOne(id,force));
  const quota = createRefreshSlot({ttl:QUOTA_TTL_MS,load:force=>both(async id=>{
    try { return await get(id).getQuota(force); }
    catch (e) { return {ok:false,text:clean(e.message)}; }
  })});
  const getQuota = (force=false) => quota.read({force});
  function getSnapshot() {
    const out = {};
    for (const id of IDS) {
      const value = slots[id].probe.peek();
      if (value) out[id] = value;
    }
    return out;
  }
  function listModels(id,force=false) {
    get(id);
    return slots[id].models.read({force});
  }
  function supports(id,model,effort) {
    get(id);
    const row = slots[id].models.peek()?.items?.find(x=>x.id === model);
    return !!(row && (!effort || row.family?.level === effort || row.efforts?.includes(effort)));
  }
  function permission(id,req) {
    get(id);
    const slot = slots[id].probe, probe = slot.peek(), caps = probe?.capabilities;
    let reason = '';
    if (!slot.verified()) reason = '助手状态尚未复核，请稍后重试';
    else if (probe?.ok !== true || !caps) reason = probe?.text || '未确认助手权限能力';
    else if (probe.auth === 'no' || probe.auth === 'none') reason = '助手未登录，请登录后重新检测';
    else if (req.mode !== 'dev' && caps.supportsReadOnly !== true) reason = '无法保证只读权限';
    else if (req.mode === 'dev' && caps.supportsDev !== true) reason = '缺少开发沙箱';
    else if (req.allowMcp !== true && caps.supportsMcpConfig !== true) reason = '无法保证关闭 MCP';
    const warning = req.allowInstall && caps?.supportsNetworkToggle !== true ? '无法确认沙箱联网能力，安装仅通过提示词授权' : '';
    return {hardBlocked:!!reason,reason,warning};
  }
  function checkTurn(id,req) {
    const access = permission(id,req);
    if (access.hardBlocked) throw Error(access.reason);
    if (req.effort && (!slots[id].models.verified() || !supports(id,req.model,req.effort))) {
      throw Error('模型不支持所选思考程度，请刷新模型后重试');
    }
  }
  async function prepareTurn(id,req,signal) {
    get(id);
    signal?.throwIfAborted();
    await waitForRefresh(slots[id].probe.read({verified:true}),signal);
    signal?.throwIfAborted();
    const access = permission(id,req);
    if (access.hardBlocked) throw Error(access.reason);
    if (req.effort) {
      await waitForRefresh(slots[id].models.read({verified:true}),signal);
      signal?.throwIfAborted();
      checkTurn(id,req);
    }
  }
  const warmup = () => probeAll().catch(()=>{});
  return {get,probeOne,probeAll,getSnapshot,getQuota,listModels,supports,permission,prepareTurn,checkTurn,warmup};
}
module.exports = { createProviderRegistry };
