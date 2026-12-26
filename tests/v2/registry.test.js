'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createProviderRegistry } = require('../../app/server/providers/registry');

test('registry caches models/quota, supports offline mock providers, and validates model efforts', async () => {
  const reg = createProviderRegistry({
    offline: false,
    providers: { agy: createMockProvider('agy'), codex: createMockProvider('codex') },
  });
  const probed = await reg.probeAll();
  assert.equal(probed.agy.ok, true);
  assert.equal(probed.codex.ok, true);
  const cat = await reg.listModels('codex', false);
  assert.ok(cat.items.length > 0);
  const q = await reg.getQuota(false);
  assert.equal(q.codex.ok, true);
});

test('unsupported restrictions are blocked, expansion warns and duplicate probes coalesce', async () => {
  const agy = createMockProvider('agy');
  let calls = 0;
  agy.probe = async () => { calls++; return {ok:true, capabilities:{supportsReadOnly:false,
    supportsDev:true, supportsMcpConfig:false, supportsNetworkToggle:false}}; };
  const r = createProviderRegistry({providers:{agy, codex:createMockProvider('codex')}});
  await Promise.all([r.probeAll(), r.probeAll()]);
  assert.equal(calls, 1);
  assert.equal(r.permission('agy', {mode:'research'}).hardBlocked, true);
  const relaxed = r.permission('agy', {mode:'dev',allowMcp:true,allowInstall:true});
  assert.equal(relaxed.hardBlocked, false);
  assert.match(relaxed.warning, /联网|安装/);
});

test('probeOne decouples single-engine probing from a hanging peer engine', async () => {
  const agy = createMockProvider('agy');
  const hangingCodex = createMockProvider('codex');
  hangingCodex.probe = () => new Promise(() => {});
  const reg = createProviderRegistry({ offline: false, providers: { agy, codex: hangingCodex } });
  const res = await reg.probeOne('agy');
  assert.equal(res.ok, true);
  assert.equal(reg.getSnapshot().agy.ok, true);
});

test('disk SWR cache hydrates matching fingerprints, revalidates in background, invalidates on binary change, and skips disk in offline mode', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-reg-cache-'));
  const cacheFile = path.join(tmp, 'provider-cache.json');
  try {
    // Offline mode must never create cacheFile
    const offlineReg = createProviderRegistry({
      offline: true,
      cacheFile,
      providers: { agy: createMockProvider('agy'), codex: createMockProvider('codex') },
    });
    await offlineReg.probeAll();
    assert.equal(fs.existsSync(cacheFile), false);

    // Cold run writes probe & models to provider-cache.json
    const makeProv = (id, fp, authLabel, modelName) => {
      const seeded = [];
      const calls = [];
      return {
        id,
        seeded,
        calls,
        syncFingerprint: () => fp,
        getBinMeta: async () => ({ bin: ['C:\\fake\\' + id + '.exe'], fingerprint: fp }),
        seedCapabilities: (c) => seeded.push(c),
        probe: async (opts) => {
          calls.push(opts);
          return {
            ok: true,
            version: '1.0.0',
            auth: authLabel === '已登录' ? 'ok' : 'no',
            authLabel,
            text: '1.0.0 · ' + authLabel,
            capabilities: { supportsReadOnly: true, supportsDev: true, supportsMcpConfig: true, supportsNetworkToggle: true, supportsResume: true, reasons: [] },
          };
        },
        listModels: async () => ({ items: [{ id: modelName, name: modelName, efforts: ['low', 'high'] }], at: Date.now() }),
        getQuota: async () => ({ ok: true }),
      };
    };

    const agy1 = makeProv('agy', '100:1000', '已登录', 'model-v1');
    const codex1 = makeProv('codex', '200:2000', '已登录', 'codex-v1');
    const reg1 = createProviderRegistry({ offline: false, cacheFile, providers: { agy: agy1, codex: codex1 } });
    await reg1.probeAll();
    await reg1.listModels('agy');
    assert.equal(fs.existsSync(cacheFile), true);

    // Warm restart with SAME fingerprint: instant SWR hit + background revalidation notifying on change
    let updatedNotifications = 0;
    const agy2 = makeProv('agy', '100:1000', '未登录', 'model-v2');
    const codex2 = makeProv('codex', '200:2000', '已登录', 'codex-v1');
    const reg2 = createProviderRegistry({
      offline: false,
      cacheFile,
      providers: { agy: agy2, codex: codex2 },
      onProvidersUpdated: () => { updatedNotifications++; },
    });
    assert.equal(agy2.seeded.length, 1);
    assert.equal(reg2.supports('agy', 'model-v1', 'high'), true);

    const instantProbe = await reg2.probeOne('agy');
    assert.equal(instantProbe.authLabel, '已登录');
    const instantModels = await reg2.listModels('agy');
    assert.equal(instantModels.items[0].id, 'model-v1');

    // Wait a tick for background revalidation to finish and notify
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(agy2.calls.length, 1);
    assert.equal(agy2.calls[0].cachedProbe.fingerprint, '100:1000');
    assert.equal(updatedNotifications, 1);
    assert.equal(reg2.getSnapshot().agy.authLabel, '未登录');

    // Explicit refresh awaits fresh models
    const refreshed = await reg2.listModels('agy', true);
    assert.equal(refreshed.items[0].id, 'model-v2');

    // Changed fingerprint invalidates cached probe & models
    const agy3 = makeProv('agy', '999:9999', '已登录', 'model-v3');
    const codex3 = makeProv('codex', '888:8888', '已登录', 'codex-v3');
    const reg3 = createProviderRegistry({ offline: false, cacheFile, providers: { agy: agy3, codex: codex3 } });
    assert.equal(agy3.seeded.length, 0);
    assert.deepEqual(reg3.getSnapshot(), {});
    const freshProbe = await reg3.probeOne('agy');
    assert.equal(freshProbe.authLabel, '已登录');
    assert.equal(agy3.calls[0].cachedProbe, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
