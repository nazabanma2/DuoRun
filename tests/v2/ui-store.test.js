'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('store isolates parallel session streams, tracks active connection conduit state, and handles plan/decision gates', async () => {
  const { createStore } = await import(pathToFileURL(path.resolve('app/ui/modules/store.js')).href);
  const store = createStore();
  store.setSessions([
    { id: 's1', title: 'A', status: 'idle', pendingGate: null },
    { id: 's2', title: 'B', status: 'idle', pendingGate: null },
  ]);
  store.selectSession('s1');
  store.loadSessionDetail({ meta: { id: 's1', title: 'A', status: 'idle', pendingGate: null }, events: [], attachments: [], backups: [] });

  // Stream event for s2 must NOT pollute s1's active timeline, only update s2 badge
  store.applyStreamEvent('s2', { type: 'turn.started', agent: 'codex', mode: 'dev' });
  assert.equal(store.getState().sessions.find((x) => x.id === 's2').status, 'running');
  assert.equal(store.getState().liveTurn, null);

  // Stream events for active s1 accumulate deltas and reflect conduit agent/direction
  store.applyStreamEvent('s1', { type: 'turn.started', agent: 'agy', mode: 'research', direction: 'down' });
  store.applyStreamEvent('s1', { type: 'text.delta', delta: '规划方案' });
  assert.equal(store.getState().liveTurn.text, '规划方案');
  assert.equal(store.getState().conduit.agent, 'agy');
  assert.equal(store.getState().conduit.direction, 'down');

  store.applyStreamEvent('s1', { type: 'plan.awaiting_approval', planText: '规划方案' });
  assert.equal(store.getState().activeMeta.pendingGate, 'plan');
});
