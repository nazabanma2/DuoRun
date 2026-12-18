'use strict';
const { timingSafeEqual } = require('node:crypto');
const { LIMITS } = require('../shared/constants');

function applyHeaders(res) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
}
async function readBinaryBody(req, maxBytes = LIMITS.MAX_ATTACHMENT_BYTES) {
  const chunks = [];
  let bytes = 0;
  // Drain the request so a 413 can still reach the client on Windows.
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= maxBytes) chunks.push(chunk);
  }
  if (bytes > maxBytes) throw Object.assign(Error('内容过长'),{status:413});
  return Buffer.concat(chunks);
}
async function readJsonBody(req, maxBytes = LIMITS.MAX_JSON_BYTES) {
  const raw = await readBinaryBody(req,maxBytes);
  try {
    const body = raw.length ? JSON.parse(raw.toString()) : {};
    if (!body || Array.isArray(body) || typeof body !== 'object') throw Error();
    return body;
  } catch { throw Object.assign(Error('需要有效的 JSON 对象'),{status:400}); }
}
function replyJson(res,status,payload) {
  const data = JSON.stringify(payload);
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(data);
}
function createSecurity({getHost,token}) {
  if (!/^[0-9a-f]{48}$/.test(token)) throw Error('访问令牌无效');
  const expected = Buffer.from(token);
  function verifyApiRequest({headers,method}) {
    const host = getHost(), origin = 'http://'+host;
    const received = Buffer.from(headers['x-duorun'] || '');
    if (!host || headers.host !== host || ((headers.origin || method !== 'GET') && headers.origin !== origin) ||
        received.length !== expected.length || !timingSafeEqual(received,expected))
      return {ok:false,status:403,error:'访问被拒绝，请从 DuoRun 重新打开页面'};
    return {ok:true};
  }
  return {applyHeaders,verifyApiRequest,readJsonBody,readBinaryBody,replyJson};
}
module.exports = {createSecurity};
