'use strict';
const fs = require('node:fs');
const BLOCK = 64 * 1024;

// Work in byte offsets, not UTF-16 character positions. Decode only complete
// lines so a split emoji or a long message survives a chunk boundary.
function scan(file,start,end,visit) {
  const fd = fs.openSync(file,'r');
  let pos = start;
  const fragments = [];
  function line(bytes,offset) {
    const raw = fragments.length ? Buffer.concat([...fragments,bytes]) : bytes;
    fragments.length = 0;
    if (!raw.length) return;
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return; }
    if (Number.isSafeInteger(event?.seq)) visit(event,offset);
  }
  try {
    while (pos < end) {
      const buf = Buffer.allocUnsafe(Math.min(BLOCK,end-pos));
      const count = fs.readSync(fd,buf,0,buf.length,pos);
      if (!count) throw Error('会话日志在读取时已变化，请重试');
      const chunk = buf.subarray(0,count);
      let from = 0;
      for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10,from)) {
        line(chunk.subarray(from,i),pos+i+1);
        from = i+1;
      }
      if (from < count) fragments.push(chunk.subarray(from));
      pos += count;
    }
    if (!fragments.length) return false;
    line(Buffer.alloc(0),end);
    return true;
  } finally { fs.closeSync(fd); }
}

function unchanged(prev,stat) {
  return prev && prev.ino === stat.ino && prev.size === stat.size &&
    prev.mtimeMs === stat.mtimeMs && prev.ctimeMs === stat.ctimeMs;
}
function advance(cursor,seq,offset) {
  cursor.seq = seq;
  if (offset - cursor.points.at(-1).offset >= BLOCK) cursor.points.push({seq,offset});
}

// Checkpoints belong only to this process. The JSONL file remains the single
// source of truth, including after a restart, replacement or external append.
function createEventLog(fileFor) {
  const cursors = new Map();
  function read(id,afterSeq=0,accept) {
    const file = fileFor(id), stat = fs.statSync(file);
    const cached = cursors.get(id);
    const current = unchanged(cached?.stat,stat);
    if (current && afterSeq >= cached.seq) return [];
    const first = {seq:0,offset:0};
    const cursor = current ? cached : {stat,seq:0,points:[first]};
    const start = cursor.points.findLast(p=>p.seq <= afterSeq) || first;
    let seq = start.seq;
    const rows = [];
    cursor.needsLine = scan(file,start.offset,stat.size,(event,offset) => {
      if (event.seq <= seq) return;
      seq = event.seq;
      if (!current) advance(cursor,seq,offset);
      if (seq > afterSeq && (!accept || accept(event))) rows.push(event);
    });
    cursors.set(id,cursor);
    return rows;
  }
  function append(id,event) {
    const file = fileFor(id);
    if (!unchanged(cursors.get(id)?.stat,fs.statSync(file))) read(id,Infinity);
    const cursor = cursors.get(id);
    const saved = {...event,sessionId:id,seq:cursor.seq+1,ts:Date.now()};
    const line = (cursor.needsLine ? '\n' : '') + JSON.stringify(saved) + '\n';
    fs.appendFileSync(file,line);
    const stat = fs.statSync(file);
    if (stat.size !== cursor.stat.size + Buffer.byteLength(line)) {
      cursors.delete(id);
    } else {
      advance(cursor,saved.seq,stat.size);
      cursor.stat = stat;
      cursor.needsLine = false;
    }
    return saved;
  }
  return {read,append,forget:id=>cursors.delete(id)};
}
module.exports = { createEventLog };
