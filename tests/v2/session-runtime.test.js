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
});
