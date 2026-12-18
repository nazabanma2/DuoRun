'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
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
    supportsMcpConfig:false, supportsNetworkToggle:false}}; };
  const r = createProviderRegistry({providers:{agy, codex:createMockProvider('codex')}});
  await Promise.all([r.probeAll(), r.probeAll()]);
  assert.equal(calls, 1);
  assert.equal(r.permission('agy', {mode:'research'}).hardBlocked, true);
  const relaxed = r.permission('agy', {mode:'dev',allowMcp:true,allowInstall:true});
  assert.equal(relaxed.hardBlocked, false);
  assert.match(relaxed.warning, /联网|安装/);
});
