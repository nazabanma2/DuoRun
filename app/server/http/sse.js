'use strict';
function stream(req,res,subscribe,replay,heartbeatMs=15000) {
  let cursor = Number(req.headers['last-event-id'] || 0);
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw Error('无效事件序号');
  const queue = [];
  let ready = false, closed = false, timer;
  const unsubscribe = subscribe(ev => ready ? send(ev) : queue.push(ev));
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    unsubscribe();
  }
  function send(ev) {
    if (closed || (ev.seq && ev.seq <= cursor)) return;
    if (ev.seq) cursor = ev.seq;
    if (res.writableLength > 8 * 1024 * 1024) { close(); res.end(); return; }
    const id = ev.seq ? 'id: '+ev.seq+'\n' : '';
    res.write(id+'event: '+ev.type+'\ndata: '+JSON.stringify(ev)+'\n\n');
    if (ev.type === 'session.deleted' && replay) { close(); res.end(); }
  }
  req.on('close',()=>{ if (!req.complete) close(); });
  res.once?.('close',close);
  res.once?.('error',close);
  try {
    const events = replay ? replay(cursor) : [];
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform',Connection:'keep-alive'});
    res.write(': connected\n\n');
    timer = setInterval(()=>res.write(': ping\n\n'),heartbeatMs);
    timer.unref();
    events.forEach(send);
    ready = true;
    queue.forEach(send);
    queue.length = 0;
  } catch (e) { close(); throw e; }
}
function handleSessionStream(req,res,{sessionManager:sm,sessionId:id,heartbeatMs}) {
  stream(req,res,fn=>sm.subscribe(id,fn),after=>sm.getEventsSince(id,after),heartbeatMs);
}
function handleGlobalStream(req,res,{sessionManager,heartbeatMs}) {
  stream(req,res,fn=>sessionManager.subscribeGlobal(fn),null,heartbeatMs);
}
module.exports = {handleSessionStream,handleGlobalStream};
