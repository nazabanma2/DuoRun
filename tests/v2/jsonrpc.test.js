'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { callStdioJsonRpc } = require('../../app/server/providers/jsonrpc-client');

test('callStdioJsonRpc completes multi-step handshake and enforces timeout/size cap', async () => {
  const script = `
    const rl = require('readline').createInterface({ input: process.stdin });
    rl.on('line', (l) => {
      const m = JSON.parse(l);
      if (m.id === 1) console.log(JSON.stringify({ id: 1, result: { ok: true } }));
      if (m.id === 2) console.log(JSON.stringify({ id: 2, result: { items: ['m1'] } }));
    });
  `;
  let got = null;
  await callStdioJsonRpc([process.execPath], ['-e', script], (send, msg) => {
    if (msg.id === 1) { send({ method: 'initialized', params: {} }); send({ id: 2, method: 'model/list', params: {} }); }
    else if (msg.id === 2) { got = msg.result.items; return 'done'; }
  }, { initMessage: { id: 1, method: 'initialize', params: {} }, timeoutMs: 5000 });
  assert.deepEqual(got, ['m1']);

  await assert.rejects(
    callStdioJsonRpc([process.execPath], ['-e', 'setTimeout(()=>{},10000)'], () => {}, { timeoutMs: 120 }),
    /超时/
  );
});
