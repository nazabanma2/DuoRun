'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { LIMITS, WORKSPACES_DIR } = require('../shared/constants');
const { validateSource, safeDirectory, inside, resolveSubPath, ensureDirectory, shouldIgnore } = require('../shared/paths');
const { git, ensureExclude, summarize, buildAddedFileDiff } = require('./git');

async function walk(root, target, signal) {
  const info = { files:0, bytes:0, skipped:[], hashes:Object.create(null) };
  let count = 0;
  async function visit(folder, prefix) {
    for (const entry of await fs.promises.readdir(folder,{withFileTypes:true})) {
      if (signal?.aborted) throw Error('复制已停止');
      if (++count > LIMITS.MAX_COPY_FILES) throw Error('项目条目超过上限');
      const rel = prefix + entry.name;
      if (shouldIgnore(entry.name,entry.isDirectory()) || entry.isSymbolicLink()) {
        info.skipped.push(rel);
        continue;
      }
      const src = path.join(folder,entry.name);
      const st = fs.lstatSync(src);
      if (st.isFile() && st.nlink !== 1) { info.skipped.push(rel); continue; }
      resolveSubPath(root,rel);
      const dest = target && resolveSubPath(target,rel);
      if (st.isDirectory()) {
        if (dest) fs.mkdirSync(dest);
        await visit(src,rel+'/');
      } else if (st.isFile()) {
        info.files++;
        info.bytes += st.size;
        if (info.bytes > LIMITS.MAX_COPY_BYTES) throw Error('项目大小超过上限');
        if (target) await fs.promises.copyFile(src,dest,fs.constants.COPYFILE_EXCL);
        else info.hashes[rel] = createHash('sha256').update(await fs.promises.readFile(src)).digest('hex');
      }
    }
  }
  await visit(safeDirectory(root),'');
  return info;
}
async function createCopyWorkspace(source, target, signal) {
  const root = validateSource(source);
  if (!root || inside(root,target) || inside(target,root)) throw Error('工作区不得与原项目重叠');
  const dest = ensureDirectory(target);
  if (fs.readdirSync(dest).length) throw Error('需要全新的副本目录');
  return walk(root,dest,signal);
}
async function initLocalGitBaseline(workDir) {
  if (fs.existsSync(path.join(workDir,'.git'))) throw Error('副本已存在仓库');
  try { await git(workDir,['init']); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { hasGitBaseline:false, hashes:(await walk(workDir)).hashes };
  }
  await git(workDir,['config','--local','user.name','DuoRun']);
  await git(workDir,['config','--local','user.email','local@duorun']);
  await ensureExclude(workDir,['.duorun/']);
  await git(workDir,['add','-A']);
  await git(workDir,['commit','--allow-empty','-m','duorun:base']);
  return { hasGitBaseline:true };
}
async function manifestDiff(workDir, hashes = Object.create(null), opts = {}) {
  const dir = safeDirectory(workDir);
  const baseHashes = hashes || Object.create(null);
  const now = (await walk(dir)).hashes, files = [];
  const limit = opts.maxInlineBytes ?? LIMITS.MAX_DIFF_INLINE_BYTES;
  for (const name of new Set([...Object.keys(baseHashes), ...Object.keys(now)])) {
    if (opts.file && opts.file !== name) continue;
    if (baseHashes[name] === now[name]) continue;
    const status = !now[name] ? 'D' : !Object.hasOwn(baseHashes,name) ? 'A' : 'M';
    if (opts.namesOnly) { files.push({ path:name, status }); continue; }
    if (status === 'A') {
      let abs;
      try { abs = resolveSubPath(dir,name); }
      catch (error) {
        if (opts.file) throw error;
        continue;
      }
      const added = buildAddedFileDiff(abs,name,limit,opts);
      if (added) files.push(added);
      continue;
    }
    files.push({ path:name, status, additions:0, deletions:0, patch:'', unavailable:true });
  }
  return summarize(files);
}
async function removeCopyWorkspace(targetDir, allowedRoot = WORKSPACES_DIR) {
  const dir = safeDirectory(targetDir);
  if (!inside(allowedRoot,dir) || !path.relative(allowedRoot,dir)) throw Error('清理范围越界');
  safeDirectory(allowedRoot);
  await fs.promises.rm(dir,{ recursive:true, maxRetries:3 });
}
module.exports = { createCopyWorkspace, initLocalGitBaseline, manifestDiff, removeCopyWorkspace };
