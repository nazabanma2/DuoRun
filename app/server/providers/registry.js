'use strict';
const { createAgyProvider } = require('./agy-provider');
const { createCodexProvider } = require('./codex-provider');
const { createMockProvider } = require('./mock-provider');
const { createProviderCache } = require('./cache');
const { clean } = require('../shared/redact');
const { resolveTool, fileFingerprint, primeStoreCodex, clearToolCache } = require('../shared/proc');

const DISK_TTL_MS = 24 * 60 * 60 * 1000;
const PROBE_TTL_MS = 300000;
const QUOTA_TTL_MS = 180000;
const MODELS_TTL_MS = 300000;

function createProviderRegistry({ providers, offline = process.env.DUORUN_OFFLINE === '1', cacheFile = '', onProvidersUpdated = null } = {}) {
  const ids = ['agy','codex'];
  const engines = providers || (offline ?
    { agy:createMockProvider('agy'), codex:createMockProvider('codex') } :
    { agy:createAgyProvider(), codex:createCodexProvider() });
  const disk = (!offline && cacheFile) ? createProviderCache(cacheFile) : null;
  const pending = new Map(), cache = new Map(), snapshots = new Map();
  const swrProbes = new Map(), swrModels = new Map(), bgTasks = new Map();
  const probeEpochs = new Map(), modelEpochs = new Map();

  if (disk) {
    const saved = disk.read();
    if (!providers && Array.isArray(saved.codex?.bin) && saved.codex.bin[0]) {
      primeStoreCodex(saved.codex.bin[0]);
    }
    const now = Date.now();
    for (const id of ids) {
      const entry = saved[id], provider = engines[id];
      if (!entry?.fingerprint || !provider) continue;
      const currentFp = typeof provider.syncFingerprint === 'function'
        ? provider.syncFingerprint()
        : (!providers ? fileFingerprint(resolveTool(id)) : '');
      if (!currentFp || currentFp !== entry.fingerprint) continue;
      if (entry.probe?.ok && entry.probeAt && now - entry.probeAt < DISK_TTL_MS) {
        swrProbes.set(id, { probe: entry.probe, fingerprint: entry.fingerprint });
        snapshots.set(id, entry.probe);
        provider.seedCapabilities?.(entry.probe.capabilities);
      }
      if (entry.models?.items?.length && entry.models.at && now - entry.models.at < DISK_TTL_MS) {
        swrModels.set(id, { value: entry.models, fingerprint: entry.fingerprint });
      }
    }
  }

  function get(id) {
    if (!ids.includes(id) || !engines[id]) throw Error('未知助手');
    return engines[id];
  }
  function cached(key, ttl, refresh, load) {
    if (pending.has(key)) return pending.get(key);
    const entry = cache.get(key);
    if (!refresh && entry && Date.now() - entry.at < ttl) return Promise.resolve(entry.value);
    const p = Promise.resolve().then(load).then(value => {
      cache.set(key, { value, at:Date.now() });
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  }
  function both(method, refresh) {
    return Promise.all(ids.map(async id => {
      try { return [id, await get(id)[method](refresh)]; }
      catch (e) { return [id,{ok:false, text:clean(e.message)}]; }
    })).then(Object.fromEntries);
  }
  async function persist(id, fields) {
    if (!disk) return;
    const provider = engines[id];
    const meta = typeof provider?.getBinMeta === 'function'
      ? await provider.getBinMeta().catch(() => null)
      : null;
    if (!meta?.fingerprint) return;
    disk.writeProvider(id, { bin: meta.bin, fingerprint: meta.fingerprint, ...fields });
  }
  async function runProbe(id, opts, myEpoch) {
    const provider = get(id);
    let value;
    try { value = await provider.probe(opts); }
    catch (e) { value = { ok:false, text:clean(e.message) }; }
    if ((probeEpochs.get(id) || 0) !== myEpoch) return value;
    cache.set('probe:' + id, { value, at: Date.now() });
    snapshots.set(id, value);
    if (value?.ok) await persist(id, { probe: value, probeAt: Date.now() });
    return value;
  }
  function probeOne(id, force = false) {
    get(id);
    const key = 'probe:' + id;
    if (force) {
      swrProbes.delete(id);
      cache.delete(key);
      if (!providers) clearToolCache();
    }
    if (pending.has(key)) return pending.get(key);
    const entry = cache.get(key);
    if (!force && entry && Date.now() - entry.at < PROBE_TTL_MS) return Promise.resolve(entry.value);
    const swr = swrProbes.get(id);
    if (!force && swr) {
      swrProbes.delete(id);
      cache.set(key, { value: swr.probe, at: Date.now() });
      snapshots.set(id, swr.probe);
      if (!bgTasks.has(key)) {
        const myEpoch = probeEpochs.get(id) || 0;
        const prevJson = JSON.stringify(swr.probe);
        const bg = runProbe(id, { force: false, cachedProbe: { ...swr.probe, fingerprint: swr.fingerprint } }, myEpoch)
          .then(fresh => {
            if ((probeEpochs.get(id) || 0) === myEpoch && JSON.stringify(fresh) !== prevJson) {
              onProvidersUpdated?.();
            }
          })
          .catch(() => {})
          .finally(() => bgTasks.delete(key));
        bgTasks.set(key, bg);
      }
      return Promise.resolve(swr.probe);
    }
    const myEpoch = (probeEpochs.get(id) || 0) + 1;
    probeEpochs.set(id, myEpoch);
    const p = Promise.resolve().then(() => runProbe(id, { force }, myEpoch)).finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  }
  function probeAll(force = false) {
    if (force && !providers) clearToolCache();
    return Promise.all(ids.map(async id => [id, await probeOne(id, force)])).then(Object.fromEntries);
  }
  function getSnapshot() {
    const out = {};
    for (const id of ids) {
      const value = snapshots.get(id) || cache.get('probe:' + id)?.value;
      if (value) out[id] = value;
    }
    return out;
  }
  const getQuota = refresh => cached('quota', QUOTA_TTL_MS, refresh, () => both('getQuota',refresh));
  function listModels(id, refresh = false) {
    const provider = get(id);
    const key = 'models:' + id;
    if (refresh) {
      swrModels.delete(id);
      cache.delete(key);
    }
    if (pending.has(key)) return pending.get(key);
    const entry = cache.get(key);
    if (!refresh && entry && Date.now() - entry.at < MODELS_TTL_MS) return Promise.resolve(entry.value);
    const swr = swrModels.get(id);
    if (!refresh && swr) {
      swrModels.delete(id);
      cache.set(key, { value: swr.value, at: Date.now() });
      if (!bgTasks.has(key)) {
        const myEpoch = modelEpochs.get(id) || 0;
        const bg = Promise.resolve().then(() => provider.listModels(false))
          .then(async fresh => {
            if ((modelEpochs.get(id) || 0) !== myEpoch) return;
            if (fresh?.items?.length) {
              cache.set(key, { value: fresh, at: Date.now() });
              await persist(id, { models: fresh });
            }
          })
          .catch(() => {})
          .finally(() => bgTasks.delete(key));
        bgTasks.set(key, bg);
      }
      return Promise.resolve(swr.value);
    }
    const myEpoch = (modelEpochs.get(id) || 0) + 1;
    modelEpochs.set(id, myEpoch);
    const p = Promise.resolve().then(async () => {
      try {
        const value = await provider.listModels(refresh);
        if ((modelEpochs.get(id) || 0) === myEpoch) {
          cache.set(key, { value, at: Date.now() });
          if (value?.items?.length) await persist(id, { models: value });
        }
        return value;
      } catch (e) {
        const errVal = { items:[], at:Date.now(), error:clean(e.message) };
        if ((modelEpochs.get(id) || 0) === myEpoch) cache.set(key, { value: errVal, at: Date.now() });
        return errVal;
      }
    }).finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  }
  function supports(id, model, effort) {
    const items = cache.get('models:'+id)?.value?.items || swrModels.get(id)?.value?.items || [];
    const row = items.find(x => x.id === model);
    return !!(row && (!effort || row.family?.level === effort || row.efforts?.includes(effort)));
  }
  function permission(id, req) {
    const probe = getSnapshot()[id], caps = probe?.capabilities;
    let reason = '';
    if (!probe?.ok || !caps) reason = probe?.text || '未确认助手权限能力';
    else if (req.mode !== 'dev' && !caps.supportsReadOnly) reason = '无法保证只读权限';
    else if (req.mode === 'dev' && caps.supportsDev === false) reason = '缺少开发沙箱';
    else if (req.allowMcp !== true && !caps.supportsMcpConfig) reason = '无法保证关闭 MCP';
    const warning = req.allowInstall && !caps?.supportsNetworkToggle ? '无法确认沙箱联网能力，安装仅通过提示词授权' : '';
    return { hardBlocked:!!reason, reason, warning };
  }
  function warmup() {
    return probeAll(false).catch(() => {});
  }
  return { get, probeOne, probeAll, getSnapshot, getQuota, listModels, supports, permission, warmup };
}
module.exports = { createProviderRegistry };
