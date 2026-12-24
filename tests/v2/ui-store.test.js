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

test('transient turn.stage updates liveTurn without entering events or breaking seq deduplication', async () => {
  const { createStore } = await import(pathToFileURL(path.resolve('app/ui/modules/store.js')).href);
  const store = createStore();
  store.setSessions([{ id: 's1', title: 'A', status: 'idle', pendingGate: null }]);
  store.selectSession('s1');
  store.loadSessionDetail({ meta: { id: 's1', title: 'A', status: 'idle', pendingGate: null }, events: [], attachments: [], backups: [] });

  store.applyStreamEvent('s1', { seq: 1, type: 'turn.started', agent: 'agy', mode: 'research' });
  store.applyStreamEvent('s1', { type: 'turn.stage', agent: 'agy', stage: 'waiting', label: '等待首字' });
  assert.equal(store.getState().liveTurn.stage, 'waiting');
  assert.equal(store.getState().liveTurn.stageLabel, '等待首字');
  assert.equal(store.getState().events.length, 1);

  // Duplicate seq 1 must still be rejected even after a seq-less turn.stage arrived
  store.applyStreamEvent('s1', { seq: 1, type: 'text.delta', delta: 'dup' });
  assert.equal(store.getState().events.length, 1);
  store.applyStreamEvent('s1', { seq: 2, type: 'text.delta', delta: 'ok' });
  assert.equal(store.getState().events.length, 2);
});

test('fetch stream parses split UTF-8, reconnects by sequence and filters replay duplicates', async t=>{
  const {createApiClient}=await import(pathToFileURL(path.resolve('app/ui/modules/api.js')).href);
  const original=global.fetch;
  t.after(()=>{ global.fetch=original; });
  const ac=new AbortController(), seen=[], cursors=[];
  t.after(()=>ac.abort());
  const timeout=setTimeout(()=>ac.abort(),3000);
  t.after(()=>clearTimeout(timeout));
  global.fetch=async(url,opts)=>{
    assert.equal(url,'/api/events/stream');
    assert.equal(opts.headers['X-DuoRun'],'test');
    cursors.push(opts.headers['Last-Event-Id']);
    const frame=Buffer.from('id: 2\nevent: text.delta\ndata: {"delta":"方案"}\n\n');
    const pos=frame.indexOf(Buffer.from('方'))+1;
    return new Response(new ReadableStream({start(controller){
      controller.enqueue(frame.subarray(0,pos));
      controller.enqueue(frame.subarray(pos));
      if (cursors.length>1) controller.enqueue(Buffer.from('id: 3\nevent: turn.completed\ndata: {}\n\n'));
      controller.close();
    }}));
  };
  await createApiClient({token:'test'}).openStream('/api/events/stream',{signal:ac.signal,lastEventId:1,
    onEvent:e=>{seen.push(e); if(e.type==='turn.completed') ac.abort();}});
  assert.deepEqual(cursors,['1','2']);
  assert.deepEqual(seen,[{delta:'方案',type:'text.delta'},{type:'turn.completed'}]);
});
