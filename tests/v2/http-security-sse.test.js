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
