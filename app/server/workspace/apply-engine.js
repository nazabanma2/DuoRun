'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { LIMITS } = require('../shared/constants');
const { safeDirectory, resolveSubPath, ensureDirectory, inside, validateSource } = require('../shared/paths');
const { ignored, withRepoLock } = require('./git');

function hash(buf) {
  return buf === null ? null : createHash('sha256').update(buf).digest('hex');
}
function read(root, rel) {
  const file = resolveSubPath(root,rel);
  const st = fs.lstatSync(file,{throwIfNoEntry:false});
  if (!st) return null;
  if (!st.isFile() || st.size > LIMITS.MAX_COPY_BYTES) throw Error('不是可回写的普通文件');
  return fs.readFileSync(file);
}
function signature(root, name) { return hash(read(root,name)); }
function atomicWrite(file, data) {
  const parent = ensureDirectory(path.dirname(file));
  const target = resolveSubPath(parent,path.basename(file));
  if (data === null) return fs.unlinkSync(target);
  const tmp = path.join(parent,'.duorun-' + randomUUID() + '.tmp');
  const mode = fs.statSync(target,{throwIfNoEntry:false})?.mode;
  fs.writeFileSync(tmp,data,{flag:'wx',mode:mode ?? 0o600});
  try { fs.renameSync(tmp,target); }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function validateName(name) {
  if (typeof name !== 'string' || name.includes('\\') || ignored(name)) throw Error('禁止回写此路径');
}
function transact(root, edits, finish) {
  const done = [];
  try {
    for (const edit of edits) {
      if (signature(root,edit.path) !== hash(edit.before)) throw Error('原项目已变化，请重新核对差异');
      atomicWrite(resolveSubPath(root,edit.path),edit.after);
      done.push(edit);
    }
    finish();
  } catch (error) {
    let conflict = false;
    for (const item of done.reverse()) {
      try {
        if (signature(root,item.path) === hash(item.after)) atomicWrite(resolveSubPath(root,item.path),item.before);
        else conflict = true;
      } catch { conflict = true; }
    }
    if (conflict) throw Error('还原未完成，请保留备份并人工核对原项目');
    throw error;
  }
}
function manifests(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(safeDirectory(root)).filter(id => /^\d{13}-[a-f0-9-]{36}$/.test(id)).map(id => {
    const file = resolveSubPath(root,id+'/manifest.json');
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file,'utf8'));
    if (data.applyId !== id || data.state !== 'complete') return null;
    return data;
  }).filter(Boolean).sort((a,b) => b.createdAt - a.createdAt);
}
function listBackups(root) {
  return manifests(root).map(m => ({applyId:m.applyId,createdAt:m.createdAt,rolledBack:m.rolledBack,count:m.files.length}));
}
function scope(sourceDir,subPath) {
  const source = validateSource(sourceDir);
  if (!source) throw Error('空白工作区没有回写目标');
  return subPath ? safeDirectory(resolveSubPath(source,subPath)) : source;
}
async function applyChangesToSource({ sourceDir, workDir, subPath, files, backupsRoot, repoKey, verify }) {
  return withRepoLock(repoKey || sourceDir, async () => {
    const source = scope(sourceDir,subPath), work = safeDirectory(workDir);
    if (inside(source,work) || inside(work,source) || inside(source,backupsRoot)) throw Error('工作区路径重叠');
    if (!Array.isArray(files) || !files.length || files.length > LIMITS.MAX_COPY_FILES) throw Error('请选择要回写的文件');
    const seen = new Set();
    let size = 0;
    const edits = files.map(name => {
      validateName(name);
      if (seen.has(name.toLowerCase())) throw Error('存在重复文件');
      seen.add(name.toLowerCase());
      const before = read(source,name), after = read(work,name);
      if (before === null && after === null) throw Error('文件不存在');
      size += (before?.length || 0) + (after?.length || 0);
      if (size > LIMITS.MAX_COPY_BYTES) throw Error('分批回写，每批原文件和新文件合计最多 250 MiB');
      const op = before === null ? 'A' : after === null ? 'D' : 'M';
      return { path:name, op, before, after };
    });
    if (verify) await verify(edits.map(e => ({path:e.path, before:hash(e.before), after:hash(e.after)})));
    const createdAt = Date.now(), applyId = createdAt + '-' + randomUUID();
    const backupDir = resolveSubPath(ensureDirectory(backupsRoot),applyId);
    fs.mkdirSync(backupDir);
    const manifest = { applyId, createdAt, source, rolledBack:false, state:'prepared', files:[] };
    for (const e of edits) {
      if (e.before !== null) atomicWrite(resolveSubPath(backupDir,'files/'+e.path),e.before);
      manifest.files.push({ path:e.path, op:e.op, existed:e.before !== null,
        beforeHash:hash(e.before), afterHash:hash(e.after) });
    }
    const save = () => atomicWrite(path.join(backupDir,'manifest.json'),JSON.stringify(manifest));
    save();
    transact(source,edits,() => { manifest.state = 'complete'; save(); });
    return { applyId, applied:edits.map(({path,op}) => ({path,op})), backupDir };
  });
}
async function rollbackApply({ sourceDir, subPath, backupsRoot, applyId, repoKey }) {
  return withRepoLock(repoKey || sourceDir,async () => {
    const source = scope(sourceDir,subPath);
    const m = manifests(backupsRoot).find(x => !x.rolledBack && (!applyId || x.applyId === applyId));
    if (!m || m.source !== source) throw Error('没有可用于此项目的备份');
    const dir = safeDirectory(resolveSubPath(backupsRoot,m.applyId));
    const conflicts = [], restored = [], removed = [], edits = [];
    for (const entry of m.files) {
      const name = entry.path;
      validateName(name);
      const before = read(source,name);
      if (hash(before) !== entry.afterHash) { conflicts.push(name); continue; }
      const after = entry.existed ? read(dir,'files/'+name) : null;
      if (hash(after) !== entry.beforeHash) throw Error('原始备份校验失败');
      edits.push({path:name,before,after});
      (entry.existed ? restored : removed).push(name);
    }
    if (conflicts.length) return { ok:false, applyId:m.applyId, conflicts };
    transact(source,edits,() => atomicWrite(resolveSubPath(dir,'manifest.json'),JSON.stringify({...m,rolledBack:true})));
    return { ok:true, applyId:m.applyId, restored, removed };
  });
}
module.exports = { applyChangesToSource, rollbackApply, listBackups, signature, atomicWrite };
