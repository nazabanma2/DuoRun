'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { LIMITS, SESSIONS_DIR } = require('../shared/constants');
const { clean } = require('../shared/redact');
const { resolveSubPath, ensureDirectory, safeDirectory } = require('../shared/paths');
const { atomicWrite } = require('../workspace/apply-engine');

const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
function sanitize(value) {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) =>
    [k, /^(?:password|token|secret|api[_-]?key|cookie|authorization)$/i.test(k) ? '[已隐藏]' : sanitize(v)]));
  return value;
}

function createSessionStore(sessionsDir = SESSIONS_DIR) {
  const root = ensureDirectory(sessionsDir);
  const cursors = new Map();
  function dir(id) {
    if (!validId(id)) throw Error('无效会话编号');
    return resolveSubPath(root,id);
  }
  const file = (id,name) => resolveSubPath(dir(id),name);
  function create(meta) {
    fs.mkdirSync(dir(meta.id),{mode:0o700});
    for (const name of ['attachments','backups']) fs.mkdirSync(file(meta.id,name),{mode:0o700});
    fs.writeFileSync(file(meta.id,'events.jsonl'),'',{flag:'wx',mode:0o600});
    const record = {createdAt:Date.now(),updatedAt:Date.now(),...meta,title:clean(meta.title)};
    saveMeta(record);
    return record;
  }
  function saveMeta(meta) {
    const record = { ...sanitize(meta), workspace:meta.workspace };
    atomicWrite(file(meta.id,'meta.json'),JSON.stringify(record));
  }
  function readMeta(id) {
    if (!fs.existsSync(dir(id))) return null;
    const meta = JSON.parse(fs.readFileSync(file(id,'meta.json'),'utf8'));
    if (meta.id !== id || (meta.workspace && meta.workspace.sessionId !== id)) throw Error('会话目录不匹配');
    return meta;
  }
  function listMetas() {
    return fs.readdirSync(safeDirectory(root)).filter(validId).flatMap(id => {
      try { return [readMeta(id)]; } catch { return []; }
    }).filter(Boolean).sort((a,b) => b.updatedAt - a.updatedAt);
  }
  function deleteSessionDir(id) {
    fs.rmSync(safeDirectory(dir(id)),{recursive:true,maxRetries:3});
    cursors.delete(id);
  }
  function readEvents(id,afterSeq=0) {
    const raw = fs.readFileSync(file(id,'events.jsonl'),'utf8');
    const rows = [];
    let seq = 0;
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; } // preserve incomplete records on crash
      if (!Number.isSafeInteger(event.seq) || event.seq <= seq) continue;
      seq = event.seq;
      if (seq > afterSeq) rows.push(event);
    }
    cursors.set(id,{seq,needsLine:!!raw && !raw.endsWith('\n')});
    return rows;
  }
  function appendEvent(id,event) {
    if (!cursors.has(id)) readEvents(id,Infinity);
    const cursor = cursors.get(id);
    const saved = { ...sanitize(event), sessionId:id, seq:cursor.seq+1, ts:Date.now() };
    fs.appendFileSync(file(id,'events.jsonl'),(cursor.needsLine ? '\n':'') + JSON.stringify(saved) + '\n');
    cursors.set(id,{seq:saved.seq,needsLine:false});
    return saved;
  }
  function listAttachments(id) {
    const index = file(id,'attachments.json');
    if (!fs.existsSync(index)) return [];
    return JSON.parse(fs.readFileSync(index,'utf8')).map(a => {
      if (!validId(a.id) || !a.safeName.startsWith(a.id+'-') || /[\\/]/.test(a.safeName)) throw Error('附件路径无效');
      return { ...a,absPath:file(id,'attachments/'+a.safeName) };
    });
  }
  function saveAttachment(id,{filename,mime,buffer}) {
    if (!Buffer.isBuffer(buffer) || buffer.length > LIMITS.MAX_ATTACHMENT_BYTES) throw Error('单个附件最多 5 MB');
    const list = listAttachments(id);
    if (list.length >= LIMITS.MAX_ATTACHMENTS_PER_SESSION) throw Error('每个会话最多 20 个附件');
    const key = randomBytes(16).toString('hex');
    const name = clean(path.win32.basename(filename || 'file')).replace(/[^\p{L}\p{N}._ -]/gu,'_')
      .replace(/\.{2,}/g,'_').replace(/[. ]+$/,'').slice(-90) || 'file';
    const safeName = key+'-'+name;
    const absPath = file(id,'attachments/'+safeName);
    const type = String(mime || 'application/octet-stream').split(';')[0].toLowerCase();
    const item = {id:key,name,safeName,mime:clean(type),size:buffer.length,isImage:/^image\/(png|jpeg|gif|webp)$/.test(type)};
    fs.writeFileSync(absPath,buffer,{flag:'wx',mode:0o600});
    atomicWrite(file(id,'attachments.json'),JSON.stringify([...list.map(({absPath,...a}) => a),item]));
    return { ...item,absPath };
  }
  const getBackupsDir = id => safeDirectory(file(id,'backups'));
  return {create,readMeta,saveMeta,listMetas,deleteSessionDir,appendEvent,readEvents,saveAttachment,listAttachments,getBackupsDir};
}
module.exports = { createSessionStore };
