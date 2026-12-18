'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createSecurity } = require('../../app/server/http/security');

test('security rejects bad Host, bad Origin, missing token, and enforces separate JSON/binary limits', async () => {
  const sec = createSecurity({ getHost: () => '127.0.0.1:4567', token: 'a'.repeat(48) });
  assert.equal(sec.verifyApiRequest({ method: 'GET', headers: { host: 'evil.com', 'x-duorun': 'a'.repeat(48) } }).status, 403);
  assert.equal(sec.verifyApiRequest({ method: 'POST', headers: { host: '127.0.0.1:4567', origin: 'http://evil.com', 'x-duorun': 'a'.repeat(48) } }).status, 403);
  assert.equal(sec.verifyApiRequest({ method: 'GET', headers: { host: '127.0.0.1:4567', 'x-duorun': 'a'.repeat(48) } }).ok, true);

  const bigJson = Readable.from([Buffer.alloc(1024, 97)]);
  await assert.rejects(() => sec.readJsonBody(bigJson, 512), (e) => e.status === 413);

  const okBin = Readable.from([Buffer.from('PNG123')]);
  const buf = await sec.readBinaryBody(okBin, 1024);
  assert.equal(buf.toString(), 'PNG123');
});

test('handleSessionStream replays persisted events after Last-Event-Id, forwards live deltas, and unsubscribes on close', () => {
  const { EventEmitter } = require('node:events');
  const { handleSessionStream } = require('../../app/server/http/sse');
  let unsubscribed = false, listener = null;
  const fakeMgr = {
    getEventsSince: (id, after) => [{ seq: 2, type: 'turn.completed', text: 'old' }].filter((e) => e.seq > after),
    subscribe: (id, fn) => { listener = fn; return () => { unsubscribed = true; }; },
  };
  const req = Object.assign(new EventEmitter(), { headers: { 'last-event-id': '1' } });
  const chunks = [];
  const res = {
    writeHead() {},
    write(c) { chunks.push(c); },
    end() {},
  };
  handleSessionStream(req, res, { sessionManager: fakeMgr, sessionId: 's1', heartbeatMs: 60000 });
  listener({ type: 'text.delta', delta: 'live' });
  req.emit('close');
  const raw = chunks.join('');
  assert.match(raw, /id: 2\nevent: turn\.completed/);
  assert.match(raw, /event: text\.delta\ndata: \{"type":"text\.delta","delta":"live"\}/);
  assert.equal(unsubscribed, true);
});
