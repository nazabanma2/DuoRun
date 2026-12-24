'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { runProcess } = require('../shared/proc');
const { safeDirectory, resolveSubPath, shouldIgnore, inside, ensureDirectory } = require('../shared/paths');
const { LIMITS } = require('../shared/constants');
const { clean } = require('../shared/redact');
const locks = new Map();

async function withRepoLock(repoKey, fn) {
  const key = path.resolve(repoKey).toLowerCase();
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key,next);
  try { return await next; }
  finally { if (locks.get(key) === next) locks.delete(key); }
}

async function git(dir, args, opts = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT:'0', GIT_OPTIONAL_LOCKS:'0' };
  for (const k of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)$/i.test(k)) delete env[k];
  return runProcess(['git'], ['--literal-pathspecs','-c','core.hooksPath=','-c','core.fsmonitor=false',
    '-c','core.quotePath=false','-c','commit.gpgSign=false', ...args], {
    cwd:safeDirectory(dir), env, timeoutMs:90000, ...opts
  });
}
const readGit = async (dir,args) => (await git(dir,args)).out.trimEnd();

async function detectGitRepo(sourceDir) {
  const source = safeDirectory(sourceDir);
  let result;
  try { result = await git(source,['rev-parse','--show-toplevel'],{allowNonZero:true}); }
  catch (e) { if (e.code === 'ENOENT') return { isGit:false }; throw e; }
  if (result.code) {
    if (!/not a git repository/i.test(result.err)) throw Error('无法安全识别 Git 仓库');
    return { isGit:false };
  }
  const repoRoot = safeDirectory(result.out.trimEnd());
  if (!inside(repoRoot,source)) throw Error('Git 根目录越界');
  const subPath = path.relative(repoRoot,source).split(path.sep).join('/');
  const branch = await readGit(repoRoot,['branch','--show-current']);
  const isDirty = !!await readGit(source,['status','--porcelain','-uall','--','.']);
  return { isGit:true, repoRoot, subPath, branch, isDirty };
}
function checkBranch(name) {
  if (!/^duorun\/[a-z0-9_-]+$/i.test(name)) throw Error('非法工作区分支');
}
async function createWorktree(repoRoot, branch, target) {
  checkBranch(branch);
  if (inside(repoRoot,target) || fs.existsSync(target)) throw Error('独立工作区目录无效');
  ensureDirectory(path.dirname(target));
  await git(repoRoot,['worktree','add','-b',branch,target,'HEAD']);
}
async function removeWorktree(repoRoot, target, branch) {
  const dir = safeDirectory(target);
  if (inside(repoRoot,dir) || !fs.lstatSync(resolveSubPath(dir,'.git')).isFile()) throw Error('不是独立工作树');
  const current = await readGit(dir,['branch','--show-current']);
  checkBranch(current);
  if (branch && current !== branch) throw Error('工作区分支已变更');
  const registered = await readGit(repoRoot,['worktree','list','--porcelain','-z']);
  if (!registered.split('\0').some(x => x.startsWith('worktree ') && !path.relative(x.slice(9),dir)))
    throw Error('工作区与仓库不匹配');
  await git(repoRoot,['worktree','remove','--force',dir]);
  if (branch) await git(repoRoot,['branch','-D',branch]);
}
async function ensureExclude(dir, patterns) {
  const base = safeDirectory(dir);
  const exclude = path.resolve(base,await readGit(dir,['rev-parse','--git-path','info/exclude']));
  if (!inside(base,exclude)) {
    // Linked worktrees share info/exclude with the user. Ignore locally instead.
    const own = ensureDirectory(resolveSubPath(base,'.duorun'));
    const file = resolveSubPath(own,'.gitignore');
    if (!fs.existsSync(file)) fs.writeFileSync(file,'*\n',{flag:'wx'});
    return;
  }
  resolveSubPath(base,path.relative(base,exclude));
  ensureDirectory(path.dirname(exclude));
  const existing = fs.existsSync(exclude) ? fs.readFileSync(exclude,'utf8').split(/\r?\n/) : [];
  const missing = patterns.filter(p => !existing.includes(p));
  if (missing.length) fs.appendFileSync(exclude,'\n' + missing.join('\n') + '\n');
}
function ignored(rel) {
  const parts = rel.split('/');
  return parts.some((name,i) => shouldIgnore(name,i < parts.length-1));
}
function summarize(files) {
  const count = s => files.filter(f => f.status === s).length;
  return { files, summary:{ total:files.length, added:count('A'), modified:count('M'), deleted:count('D') } };
}
async function changes(root, subPath = '', base = 'HEAD') {
  const prefix = subPath ? subPath + '/' : '';
  const scope = subPath || '.';
  const [tracked, untracked] = await Promise.all([
    git(root,['diff','--no-ext-diff','--no-textconv','--name-status','--no-renames','-z',base,'--',scope]),
    git(root,['ls-files','--others','--exclude-standard','-z','--',scope])
  ]);
  const names = new Map();
  function add(name,status) {
    if (!name || !name.startsWith(prefix)) return;
    const rel = name.slice(prefix.length);
    if (!ignored(rel)) names.set(rel,status);
  }
  const parts = tracked.out.split('\0');
  for (let i=0;i<parts.length-1;i+=2) add(parts[i+1],parts[i]);
  for (const name of untracked.out.split('\0')) if (name) add(name,names.has(name) ? 'M' : 'A');
  return names;
}

function buildAddedFileDiff(abs, name, limit = LIMITS.MAX_DIFF_INLINE_BYTES, opts = {}) {
  const st = fs.lstatSync(abs,{throwIfNoEntry:false});
  if (!st || !st.isFile()) return null;
  let patch = '', binary = false;
  let tooLarge = st.size > limit;
  if (!tooLarge || opts.file) {
    if (st.size > 16 * 1024 * 1024) throw Error('文件过大，请在编辑器中查看');
    const buf = fs.readFileSync(abs);
    binary = buf.includes(0);
    if (!binary && buf.length) {
      const lines = buf.toString().replace(/\n$/,'').split('\n');
      patch = '--- /dev/null\n+++ b/' + name + '\n@@ -0,0 +1,' + lines.length + ' @@\n+' + lines.join('\n+') + '\n';
    }
    tooLarge ||= Buffer.byteLength(patch) > limit;
  }
  const lines = patch.split('\n');
  const count = sign => lines.filter(line => line.startsWith(sign) && !line.startsWith(sign.repeat(3)+' ')).length;
  return { path:name, status:'A', binary, tooLarge, additions:count('+'), deletions:count('-'),
    patch:tooLarge && !opts.file ? '' : clean(patch) };
}

async function getGitDiff(root, subPath = '', opts = {}) {
  const dir = subPath ? safeDirectory(resolveSubPath(root,subPath)) : safeDirectory(root);
  const base = opts.base || 'HEAD', limit = opts.maxInlineBytes ?? LIMITS.MAX_DIFF_INLINE_BYTES;
  const files = [];
  for (const [name,status] of await changes(root,subPath,base)) {
    if (opts.file && opts.file !== name) continue;
    let abs;
    try { abs = resolveSubPath(dir,name); }
    catch (error) {
      if (opts.file) throw error;
      continue; // An unrelated link must never be offered for preview or apply.
    }
    const st = fs.lstatSync(abs,{throwIfNoEntry:false});
    if (st && !st.isFile()) continue;
    if (opts.namesOnly) { files.push({path:name,status}); continue; }
    if (status === 'A') {
      const added = buildAddedFileDiff(abs, name, limit, opts);
      if (added) files.push(added);
      continue;
    }
    let patch = '', binary = false;
    let tooLarge = st?.size > limit;
    if (!tooLarge || opts.file) {
      patch = (await git(dir,['diff','--relative','--no-color','--no-ext-diff','--no-textconv','--no-renames',base,'--',name])).out;
      binary = /^Binary files /m.test(patch);
      tooLarge ||= Buffer.byteLength(patch) > limit;
    }
    const lines = patch.split('\n');
    const count = sign => lines.filter(line => line.startsWith(sign) && !line.startsWith(sign.repeat(3)+' ')).length;
    files.push({ path:name, status, binary, tooLarge, additions:count('+'), deletions:count('-'),
      patch:tooLarge && !opts.file ? '' : clean(patch) });
  }
  return summarize(files);
}
// Only names come from the isolated baseline. The user needs to review the
// exact bytes that will be replaced, even when HEAD is clean in the worktree.
async function compareForApply(ws, name, hashes, opts) {
  const source = resolveSubPath(ws.sourceDir,name), work = resolveSubPath(ws.workDir,name);
  const status = hashes.before === null ? 'A' : hashes.after === null ? 'D' : 'M';
  const limit = opts.maxInlineBytes ?? LIMITS.MAX_DIFF_INLINE_BYTES;
  const size = Math.max(...[source,work].map(file=>fs.statSync(file,{throwIfNoEntry:false})?.size || 0));
  const file = {path:name,status,patch:'',tooLarge:size>limit,binary:false,additions:0,deletions:0};
  if (!ws.hasGitBaseline) return {...file,unavailable:true};
  if (file.tooLarge && !opts.file) return file;
  if (size > 16*1024*1024) throw Error('文件过大，请在编辑器中核对');
  const result = await git(ws.workDir,['-c','core.autocrlf=false','diff','--no-index','--no-ext-diff',
    '--no-textconv','--no-color','--',status==='A'?'/dev/null':source,status==='D'?'/dev/null':work],
    {allowNonZero:true});
  if (result.code !== 0 && result.code !== 1) throw Error('无法对照原项目文件');
  file.binary = /^Binary files /m.test(result.out);
  const offset = result.out.search(/^@@ /m);
  if (offset < 0) return file;
  const hunks = result.out.slice(offset);
  file.additions = (hunks.match(/^\+/gm) || []).length;
  file.deletions = (hunks.match(/^-/gm) || []).length;
  file.tooLarge ||= Buffer.byteLength(hunks)>limit;
  if (!file.tooLarge || opts.file) file.patch = clean(hunks);
  return file;
}
module.exports = { compareForApply, git, readGit, withRepoLock, detectGitRepo, createWorktree, removeWorktree,
  ensureExclude, changes, ignored, summarize, buildAddedFileDiff, getGitDiff };
