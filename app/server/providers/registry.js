'use strict';
const { createAgyProvider } = require('./agy-provider');
const { createCodexProvider } = require('./codex-provider');
const { createMockProvider } = require('./mock-provider');
const { clean } = require('../shared/redact');

function createProviderRegistry({ providers, offline = process.env.DUORUN_OFFLINE === '1' } = {}) {
  const ids = ['agy','codex'];
  const engines = providers || (offline ?
    { agy:createMockProvider('agy'), codex:createMockProvider('codex') } :
    { agy:createAgyProvider(), codex:createCodexProvider() });
  const pending = new Map(), cache = new Map();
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
  const probeAll = force => cached('probe', 300000, force, () => both('probe',force));
  const getSnapshot = () => cache.get('probe')?.value || {};
  const getQuota = refresh => cached('quota', 180000, refresh, () => both('getQuota',refresh));
  function listModels(id, refresh) {
    const provider = get(id);
    return cached('models:'+id, 300000, refresh, async () => {
      try { return await provider.listModels(refresh); }
      catch (e) { return { items:[], at:Date.now(), error:clean(e.message) }; }
    });
  }
  function supports(id, model, effort) {
    const row = cache.get('models:'+id)?.value.items.find(x => x.id === model);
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
  return { get, probeAll, getSnapshot, getQuota, listModels, supports, permission };
}
module.exports = { createProviderRegistry };
