'use strict';
const { spawn } = require('node:child_process');
const { killTree } = require('../shared/proc');
const { WIN, LIMITS } = require('../shared/constants');

function callStdioJsonRpc(bin, args, handler, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin[0], [...bin.slice(1), ...args], {
      cwd: opts.cwd, windowsHide: true, detached: !WIN
    });
    let done = false, buffer = '', size = 0;
    const timer = setTimeout(() => finish(Error('元数据查询超时')), opts.timeoutMs ?? 15000);
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      killTree(child);
      if (error) reject(error);
      else resolve();
    }
    function send(msg) {
      if (!done) child.stdin.write(JSON.stringify(msg) + '\n');
    }
    function receive(line) {
      if (done || !line.trim()) return;
      try {
        const msg = JSON.parse(line);
        if (msg.method && msg.id === undefined) return;
        if (msg.error) throw Error('元数据请求失败');
        const result = handler(send, msg);
        if (result === 'done' || result === true) finish();
      } catch { finish(Error('元数据响应无效')); }
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('error', finish);
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        size += Buffer.byteLength(chunk);
        if (size > (opts.maxBytes ?? LIMITS.MAX_JSON_BYTES)) return finish(Error('元数据输出超限'));
        if (stream !== child.stdout || done) return;
        const lines = (buffer + chunk).split('\n');
        buffer = lines.pop();
        lines.forEach(receive);
      });
    }
    child.stdout.on('end', () => receive(buffer));
    child.stdin.on('error', finish);
    child.on('error', finish);
    child.on('close', () => finish(Error('元数据查询提前结束')));
    if (opts.initMessage) send(opts.initMessage);
  });
}
module.exports = { callStdioJsonRpc };
