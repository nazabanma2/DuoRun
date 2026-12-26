'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../../app/server/session/store');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-events-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const id = '9'.repeat(32);
  const store = createSessionStore(root);
  store.create({id,title:'历史',status:'idle'});
  return {root,id,store,file:path.join(root,id,'events.jsonl')};
}

test('JSONL recovery skips invalid and repeated rows without editing a torn tail', t => {
  const {root,id,file,store} = setup(t);
  const partial = '{"seq":1}\r\nnull\n[]\n{"seq":"2"}\n{"seq":1}\n{"seq":3}\n{"seq":2}\n{"seq":4';
  fs.writeFileSync(file,partial);
  assert.deepEqual(store.readEvents(id).map(e=>e.seq),[1,3]);
  assert.equal(store.appendEvent(id,{type:'warning'}).seq,4);
  assert.ok(fs.readFileSync(file,'utf8').startsWith(partial+'\n'));
  const reopened = createSessionStore(root);
  assert.deepEqual(reopened.readEvents(id,1).map(e=>e.seq),[3,4]);
  assert.equal(reopened.appendEvent(id,{type:'test'}).seq,5);
});

test('a log changed outside the store is reindexed before append, even after truncation', t => {
  const {id,file,store} = setup(t);
  store.appendEvent(id,{type:'test'});
  fs.appendFileSync(file,'{"seq":27,"text":"保留🚀"}');
  assert.equal(store.appendEvent(id,{type:'test'}).seq,28);
  assert.equal(store.readEvents(id,1)[0].text,'保留🚀');
  fs.writeFileSync(file,'{"seq":3}\n');
  assert.equal(store.appendEvent(id,{type:'test'}).seq,4);
  assert.deepEqual(store.readEvents(id).map(e=>e.seq),[3,4]);
});

test('repeated tail reads skip old bytes and preserve UTF-8 across chunk boundaries and restart', t => {
  const {root,id,file,store} = setup(t);
  const rows = Array.from({length:3200},(_,i) => ({seq:i+1,text:'你好🚀'.repeat(i===1 ? 20000 : 40)}));
  fs.writeFileSync(file,rows.map(r=>JSON.stringify(r)).join('\r\n'));
  assert.deepEqual(store.readEvents(id),rows);
  const reopened = createSessionStore(root);
  assert.deepEqual(reopened.readEvents(id,3188),rows.slice(-12));
  const read = t.mock.method(fs,'readSync');
  const full = t.mock.method(fs,'readFileSync');
  assert.deepEqual(reopened.readEvents(id,3198),rows.slice(-2));
  assert.equal(full.mock.callCount(),0);
  const bytes = read.mock.calls.reduce((n,c)=>n+c.result,0);
  assert.ok(bytes < 160 * 1024, 'incremental replay read ' + bytes + ' bytes');
  read.mock.resetCalls();
  assert.deepEqual(reopened.readEvents(id,3200),[]);
  assert.equal(read.mock.callCount(),0);
  assert.equal(reopened.appendEvent(id,{type:'test'}).seq,3201);
  assert.deepEqual(reopened.readEvents(id,3199).map(r=>r.seq),[3200,3201]);
});

test('incremental checkpoints also cover events appended by a live session', t => {
  const {id,store} = setup(t);
  for (let i=1;i<=45;i++) store.appendEvent(id,{type:'text.delta',delta:'调试'.repeat(1700)});
  const full = t.mock.method(fs,'readFileSync');
  const read = t.mock.method(fs,'readSync');
  assert.deepEqual(store.readEvents(id,44).map(e=>e.seq),[45]);
  assert.equal(full.mock.callCount(),0);
  assert.ok(read.mock.calls.reduce((n,c)=>n+c.result,0) < 160 * 1024);
});
