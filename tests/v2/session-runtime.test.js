'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../../app/server/session/store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { createProviderRegistry } = require('../../app/server/providers/registry');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createSessionRuntime } = require('../../app/server/session/runtime');

test('direct multi-turn preserves provider threadId, streams deltas, and supports manual workspace edits between turns', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-rt-'));
  try {
    const store = createSessionStore(path.join(base, 'sessions'));
    const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const ws = await wm.provision({ sessionId: 'b'.repeat(32) });
    const meta = store.create({ id: 'b'.repeat(32), title: '对话', status: 'idle', pendingGate: null, threads: { agy: null, codex: null }, workspace: ws });
    const seenReqs = [];
    const reg = createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', (req, emit) => {
          seenReqs.push(req);
          emit({ type: 'text.delta', delta: '回复' });
          return { text: '完整回复', threadId: req.threadId || 'agy-t1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
        }),
        codex: createMockProvider('codex'),
      },
    });
    const events = [];
    const rt = createSessionRuntime({ meta, store, registry: reg, workspaceManager: wm, onBroadcast: (ev) => events.push(ev) });

    await rt.sendDirectTurn({ text: '第一轮问题', agent: 'agy', mode: 'research' });
    assert.equal(rt.getMeta().threads.agy, 'agy-t1');
    // Simulate manual user edit in workspace — must NOT block next turn
    fs.writeFileSync(path.join(ws.workDir, 'manual.txt'), 'user edit\n');
    await rt.sendDirectTurn({ text: '第二轮追问', agent: 'agy', mode: 'dev' });
    assert.equal(seenReqs[1].threadId, 'agy-t1');
    assert.ok(events.some((e) => e.type === 'diff.updated'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a provider without resume gets one full handoff and reuses it on fallback',async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-full-ho-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store = createSessionStore(path.join(root,'sessions'));
  const wm = createWorkspaceManager({workspacesDir:path.join(root,'ws')});
  const id = '7'.repeat(32), workspace = await wm.provision({sessionId:id});
  const meta = store.create({id,title:'no resume',workspace,threads:{},status:'idle'});
  const writes = t.mock.method(wm,'syncInternalFile');
  const agy = createMockProvider('agy',async req=>{
    if (!req.threadId) return {text:'first answer'};
    const fallback = await req.resolveFallbackHandoff();
    assert.equal(fallback.handoffFileRel,req.handoffFileRel);
    assert.equal(fallback.handoffSummary,req.handoffSummary);
    return {text:'second answer'};
  });
  const probe = await agy.probe();
  probe.capabilities.supportsResume = false;
  agy.probe = async () => probe;
  const registry = createProviderRegistry({providers:{agy,codex:createMockProvider('codex')}});
  const rt = createSessionRuntime({meta,store,registry,workspaceManager:wm});
  await rt.sendDirectTurn({text:'first request'});
  await rt.sendDirectTurn({text:'current request'});
  assert.equal(writes.mock.calls.filter(c=>c.arguments[1]==='handoff.md').length,1);
  const full = fs.readFileSync(path.join(workspace.workDir,'.duorun','handoff.md'),'utf8');
  assert.match(full,/first request/);
  assert.match(full,/first answer/);
  assert.doesNotMatch(full,/current request|增量交接记录/);
});

test('relay pauses for plan approval, supports role swap, and enters gentle awaiting_decision on ambiguous verdict', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-relay-'));
  try {
    const store = createSessionStore(path.join(base, 'sessions'));
    const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    const ws = await wm.provision({ sessionId: 'c'.repeat(32) });
    const meta = store.create({ id: 'c'.repeat(32), title: '接力', status: 'idle', pendingGate: null, threads: { agy: null, codex: null }, workspace: ws });
    let reviewCalls = 0;
    const reg = createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', (req) => ({ text: '实施方案完成', threadId: 'a1', commands: [], usage: null, changedAfterTest: false, warnings: [] })),
        codex: createMockProvider('codex', (req) => {
          if (req.roleHint === 'planner') return { text: '1. 规划方案', threadId: 'c1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
          reviewCalls++;
          // First review omits structured verdict -> must pause gently, NOT throw!
          return { text: reviewCalls === 1 ? '我看了代码觉得差不多' : '确认无误\n<verdict>PASS</verdict>', threadId: 'c1', commands: [], usage: null, changedAfterTest: false, warnings: [] };
        }),
      },
    });
    const broadcast = [];
    const rt = createSessionRuntime({ meta, store, registry: reg, workspaceManager: wm, onBroadcast: (e) => broadcast.push(e) });

    // Role swap: Codex plans & reviews, Antigravity implements!
    await rt.startRelay({ text: '实现特性', planner: 'codex', implementer: 'agy', reviewer: 'codex', maxRounds: 2, verifyPolicy: 'none', requirePlanApproval: true });
    assert.equal(rt.getMeta().pendingGate, 'plan');
    assert.ok(broadcast.some((e) => e.type === 'plan.awaiting_approval'));

    await rt.approvePlan({ action: 'approve' });
    assert.equal(rt.getMeta().pendingGate, 'decision');
    assert.ok(broadcast.some((e) => e.type === 'relay.awaiting_decision'));

    await rt.resolveDecision({ action: 'fix', note: '再补个校验' });
    assert.equal(rt.getMeta().pendingGate, null);
    assert.equal(rt.getMeta().status, 'idle');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('approval survives restart, manual and exhausted verification wait, cancellation never triggers review',async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-gates-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const id = 'f'.repeat(32);
  const store = createSessionStore(path.join(root,'sessions'));
  const wm = createWorkspaceManager({workspacesDir:path.join(root,'work')});
  store.create({id,workspace:await wm.provision({sessionId:id}),threads:{},status:'idle'});
  let reviews = 0;
  const registry = createProviderRegistry({ providers:{
    agy:createMockProvider('agy',req => {
      if (req.roleHint === 'reviewer') reviews++;
      return {text:req.roleHint === 'planner' ? '方案' : 'PASS'};
    }),
    codex:createMockProvider('codex',() => ({text:'TESTED',commands:[{command:'node --test',code:0,tail:'0 passed'}]}))
  }});
  const boot = () => createSessionRuntime({meta:store.readMeta(id),store,workspaceManager:wm,registry});
  for (const verifyPolicy of ['manual','auto-test']) {
    await boot().startRelay({text:'x',verifyPolicy,maxRounds:0});
    assert.equal(boot().getMeta().pendingGate,'plan');
    await boot().approvePlan({action:'approve'});
    assert.equal(boot().getMeta().pendingGate,'decision');
    await boot().resolveDecision({action:'accept'});
    assert.equal(boot().getMeta().pendingGate,null);
  }
  const rt = boot();
  const p = rt.startRelay({text:'x',requirePlanApproval:false});
  rt.cancel();
  await p;
  assert.equal(reviews,2);
  assert.equal(rt.getMeta().status,'idle');
  assert.equal(boot().getMeta().relayState,null);
});

test('same-agent resume skips handoff, cross-agent handoff sends only incremental unseen turns without duplicating current prompt, and relay aggregates usage with default maxRounds=1', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-quota-rt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'd'.repeat(32);
  const store = createSessionStore(path.join(root, 'sessions'));
  const wm = createWorkspaceManager({ workspacesDir: path.join(root, 'work') });
  const ws = await wm.provision({ sessionId: id });
  // Intentionally omit seenSeq to verify legacy session compatibility
  const meta = store.create({ id, title: '省流验证', workspace: ws, threads: { agy: null, codex: null }, status: 'idle', pendingGate: null });
  const agyReqs = [], codexReqs = [];
  const registry = createProviderRegistry({
    providers: {
      agy: createMockProvider('agy', (req) => {
        agyReqs.push(req);
        return { text: 'AGY_REPLY_' + agyReqs.length, threadId: req.threadId || 'agy-t1', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 200 } };
      }),
      codex: createMockProvider('codex', (req) => {
        codexReqs.push(req);
        return { text: 'CODEX_REPLY_' + codexReqs.length, threadId: req.threadId || 'codex-t1', usage: { input_tokens: 800, cached_input_tokens: 200, output_tokens: 150 } };
      }),
    },
  });
  const events = [];
  const rt = createSessionRuntime({ meta, store, registry, workspaceManager: wm, onBroadcast: (e) => events.push(e) });

  // Turn 1 (agy): first turn -> no handoff
  await rt.sendDirectTurn({ text: '问题1', agent: 'agy', mode: 'research' });
  assert.equal(agyReqs[0].handoffSummary, undefined);

  // Turn 2 (agy): same agent with valid threadId -> MUST skip handoff
  await rt.sendDirectTurn({ text: '问题2', agent: 'agy', mode: 'research' });
  assert.equal(agyReqs[1].handoffSummary, undefined);
  assert.equal(agyReqs[1].handoffFileRel, undefined);
  assert.equal(typeof agyReqs[1].resolveFallbackHandoff, 'function');

  // Turn 3 (codex): first time codex joins -> receives history excluding current prompt '问题3'
  await rt.sendDirectTurn({ text: '问题3', agent: 'codex', mode: 'research' });
  assert.equal(codexReqs[0].handoffFileRel, '.duorun/handoff.md');
  const firstHandoff = fs.readFileSync(path.join(ws.workDir, '.duorun/handoff.md'), 'utf8');
  assert.match(firstHandoff, /AGY_REPLY_2/);
  assert.doesNotMatch(firstHandoff, /问题3/);

  // Turn 4 (agy): switching back to agy with existing threadId -> incremental handoff only (unseen codex turn, NOT old 问题1)
  await rt.sendDirectTurn({ text: '问题4', agent: 'agy', mode: 'research' });
  assert.match(agyReqs[2].handoffSummary, /增量交接记录/);
  const incHandoff = fs.readFileSync(path.join(ws.workDir, '.duorun/handoff.md'), 'utf8');
  assert.match(incHandoff, /CODEX_REPLY_1/);
  assert.doesNotMatch(incHandoff, /问题1/);
  assert.doesNotMatch(incHandoff, /问题4/);

  // Relay default maxRounds should be 1 and relay.completed must aggregate turns & usage
  const relayEvents = [];
  const id2 = 'e'.repeat(32);
  const ws2 = await wm.provision({ sessionId: id2 });
  const meta2 = store.create({ id: id2, title: '接力用量', workspace: ws2, threads: { agy: null, codex: null }, status: 'idle', pendingGate: null });
  const rt2 = createSessionRuntime({
    meta: meta2, store, workspaceManager: wm, onBroadcast: (e) => relayEvents.push(e),
    registry: createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', (req) => ({
          text: req.roleHint === 'planner' ? '方案' : 'PASS',
          threadId: 'a-rel',
          usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 100 },
        })),
        codex: createMockProvider('codex', () => ({
          text: 'TESTED',
          threadId: 'c-rel',
          usage: { input_tokens: 2000, cached_input_tokens: 800, output_tokens: 300 },
        })),
      },
    }),
  });
  await rt2.startRelay({ text: '接力任务', requirePlanApproval: false });
  const doneEv = relayEvents.find((e) => e.type === 'relay.completed');
  assert.ok(doneEv);
  assert.equal(doneEv.turns, 3);
  assert.deepEqual(doneEv.usage, { inputTokens: 4000, cachedInputTokens: 1800, outputTokens: 500, totalTokens: 4500 });
});

test('runtime decouples turn probing via probeOne, emits transient turn.stage off events.jsonl, and attaches timing to turn.completed', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-stage-rt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = '9'.repeat(32);
  const store = createSessionStore(path.join(root, 'sessions'));
  const wm = createWorkspaceManager({ workspacesDir: path.join(root, 'work') });
  const ws = await wm.provision({ sessionId: id });
  const meta = store.create({ id, title: '阶段与计时', workspace: ws, threads: { agy: null, codex: null }, status: 'idle', pendingGate: null });
  const hangingCodex = createMockProvider('codex');
  hangingCodex.probe = () => new Promise(() => {});
  const registry = createProviderRegistry({
    providers: {
      agy: createMockProvider('agy', async (req, emit) => {
        await new Promise((r) => setTimeout(r, 15));
        emit({ type: 'text.delta', delta: '快速回复' });
        return { text: '快速回复', threadId: 'a-fast' };
      }),
      codex: hangingCodex,
    },
  });
  const broadcast = [];
  const rt = createSessionRuntime({ meta, store, registry, workspaceManager: wm, onBroadcast: (e) => broadcast.push(e) });
  await rt.sendDirectTurn({ text: '你好', agent: 'agy', mode: 'research' });

  const stages = broadcast.filter((e) => e.type === 'turn.stage');
  assert.deepEqual(stages.map((s) => s.stage), ['preparing', 'launching', 'waiting']);
  assert.ok(stages.every((s) => s.seq === undefined));

  const persisted = store.readEvents(id);
  assert.equal(persisted.some((e) => e.type === 'turn.stage' || e.type === 'turn.ready'), false);
  const completed = persisted.find((e) => e.type === 'turn.completed');
  assert.ok(completed?.timing);
  assert.equal(typeof completed.timing.prepMs, 'number');
  assert.equal(typeof completed.timing.launchMs, 'number');
  assert.equal(typeof completed.timing.firstTokenMs, 'number');
  assert.equal(typeof completed.timing.totalMs, 'number');
  assert.ok(completed.timing.firstTokenMs >= 0 && completed.timing.totalMs >= completed.timing.firstTokenMs);
});
