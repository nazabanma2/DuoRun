'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { WORKSPACES_DIR } = require('../shared/constants');
const { safeDirectory, validateSource, resolveSubPath, ensureDirectory, shouldIgnore, tryRealpath, inside } = require('../shared/paths');
const { detectGitRepo, readGit, createWorktree, removeWorktree, getGitDiff, ensureExclude, changes, withRepoLock } = require('./git');
const { createCopyWorkspace, removeCopyWorkspace, initLocalGitBaseline, manifestDiff } = require('./copy-store');
const { applyChangesToSource, rollbackApply, listBackups, signature, atomicWrite } = require('./apply-engine');
const { buildInjectedEnv } = require('./env-bridge');

function browseSource(source,relDir=''){
  const from=validateSource(source);
  if (!from) throw Error('请选择项目');
  if (relDir) resolveSubPath(from,relDir);
  const cleanRel=String(relDir||'').trim().replace(/^[\\/]+|[\\/]+$/g,'').replace(/\\/g,'/');
  const parts=cleanRel?cleanRel.split('/').filter(Boolean):[];
  if(parts.some(p=>p==='.'||p==='..'||shouldIgnore(p,true)))
    throw Error('目标子目录无效或受安全规则限制');
  let cur=from;
  for(const seg of parts){
    cur=path.join(cur,seg);
    safeDirectory(cur);
  }
  const entries=[];
  let truncated=false;
  for(const entry of fs.readdirSync(cur,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue;
    const isDir=entry.isDirectory(),isFile=entry.isFile();
    if((!isDir&&!isFile)||shouldIgnore(entry.name,isDir))continue;
    const full=path.join(cur,entry.name);
    const real=tryRealpath(full);
    if((isFile && fs.lstatSync(full).nlink !== 1)||!real||!inside(from,real)||path.relative(real,full)!=='')continue;
    if(entries.length>=200){truncated=true;break}
    const rel=[...parts,entry.name].join('/');
    entries.push({name:entry.name,rel,isDir,size:isDir?0:fs.statSync(full).size});
  }
  entries.sort((a,b)=>(b.isDir-a.isDir)||a.name.localeCompare(b.name,'zh-CN'));
  return {source:from,relDir:parts.join('/'),entries,truncated};
}


function createWorkspaceManager({ workspacesDir = WORKSPACES_DIR } = {}) {
  const previews = new Map();
  const key = ws => ws.repoRoot || ws.sourceDir || ws.workDir;
  function container(id) {
    if (!/^[a-z0-9_-]{1,100}$/i.test(id)) throw Error('会话标识无效');
    return resolveSubPath(ensureDirectory(workspacesDir),id);
  }
  function validate(ws) {
    const dir = safeDirectory(container(ws.sessionId));
    const project = resolveSubPath(dir,'project');
    const expected = ws.subPath ? resolveSubPath(project,ws.subPath) : project;
    if (path.relative(project,ws.wtRoot) || path.relative(expected,ws.workDir) ||
        (ws.sourceDir && (inside(dir,ws.sourceDir) || inside(ws.sourceDir,dir)))) throw Error('工作区路径越界');
    safeDirectory(expected);
    return dir;
  }
  async function provision({sessionId,sourceDir='',bringDirty=false,signal}) {
    const src = validateSource(sourceDir);
    const dir = container(sessionId);
    if (src && (inside(src,dir) || inside(dir,src))) throw Error('工作区与源目录重叠');
    const info = src ? await detectGitRepo(src) : {};
    const type = info.isGit ? 'worktree' : src ? 'copy' : 'empty';
    const ws = { sessionId,type,sourceDir:src,repoRoot:info.repoRoot || '',subPath:info.subPath || '',
      isDirty:!!info.isDirty,bringDirty:!!bringDirty,branchName:'',createdAt:Date.now(),wtRoot:path.join(dir,'project') };
    fs.mkdirSync(dir);
    let linked = false;
    try {
      if (info.isGit) {
        ws.branchName = 'duorun/' + sessionId;
        await withRepoLock(ws.repoRoot,() => createWorktree(ws.repoRoot,ws.branchName,ws.wtRoot));
        linked = true;
        ws.workDir = ws.subPath ? ensureDirectory(resolveSubPath(ws.wtRoot,ws.subPath)) : ws.wtRoot;
        ws.hasGitBaseline = true;
        if (bringDirty && ws.isDirty) {
          for (const [name,status] of await changes(ws.repoRoot,ws.subPath)) {
            const dest = resolveSubPath(ws.workDir,name);
            if (status === 'D') {
              if (fs.existsSync(dest)) fs.unlinkSync(dest);
            } else {
              const file = resolveSubPath(src,name);
              if (!fs.statSync(file).isFile()) continue;
              ensureDirectory(path.dirname(dest));
              fs.copyFileSync(file,dest);
            }
          }
        }
        await ensureExclude(ws.workDir,['.duorun/']);
      } else {
        ws.workDir = ensureDirectory(ws.wtRoot);
        if (src) ws.skipped = (await createCopyWorkspace(src,ws.workDir,signal)).skipped;
        Object.assign(ws,await initLocalGitBaseline(ws.workDir));
      }
      if (ws.hasGitBaseline) ws.base = await readGit(ws.wtRoot,['rev-parse','HEAD']);
      return ws;
    } catch (e) {
      if (linked) await removeWorktree(ws.repoRoot,ws.wtRoot,ws.branchName);
      await removeCopyWorkspace(dir,workspacesDir);
      throw e;
    }
  }
  async function getDiff(ws,opts={}) {
    validate(ws);
    const diff = ws.hasGitBaseline ? await getGitDiff(ws.wtRoot,ws.subPath,{ ...opts,base:ws.base }) :
      await manifestDiff(ws.workDir,ws.hashes,opts);
    if (opts.preview && ws.sourceDir) {
      const record = opts.file && previews.get(ws.sessionId) || new Map();
      for (const f of diff.files) {
        if (f.tooLarge && !opts.file) continue;
        record.set(f.path,{before:signature(ws.sourceDir,f.path),after:signature(ws.workDir,f.path)});
      }
      previews.set(ws.sessionId,record);
    }
    return diff;
  }
  async function inspectDirty(ws) {
    const {summary} = await getDiff(ws);
    return {hasChanges:summary.total > 0,total:summary.total};
  }
  async function apply(ws,{files,backupsRoot,requirePreview=false}) {
    validate(ws);
    const result = await applyChangesToSource({ sourceDir:ws.sourceDir, workDir:ws.workDir, repoKey:key(ws), files, backupsRoot,
      async verify(items) {
        const diff = await getDiff(ws);
        const allowed = new Set(diff.files.map(f => f.path));
        for (const item of items) {
          if (!allowed.has(item.path)) throw Error('文件不在变更清单中');
          const prev = previews.get(ws.sessionId)?.get(item.path);
          if (requirePreview && (!prev || prev.before !== item.before || prev.after !== item.after))
            throw Error('原项目或工作区已变化，请重新查看差异并确认');
        }
      }
    });
    previews.delete(ws.sessionId);
    return result;
  }
  async function rollback(ws,{backupsRoot,applyId}) {
    validate(ws);
    const result = await rollbackApply({sourceDir:ws.sourceDir,repoKey:key(ws),backupsRoot,applyId});
    previews.delete(ws.sessionId);
    return result;
  }
  async function cleanup(ws,{mode='keep'}={}) {
    previews.delete(ws.sessionId);
    if (mode !== 'delete') return {cleaned:false};
    const dir = validate(ws);
    if (ws.type === 'worktree') {
      if (ws.branchName !== 'duorun/'+ws.sessionId) throw Error('工作区分支不匹配');
      await withRepoLock(key(ws),() => removeWorktree(ws.repoRoot,ws.wtRoot,ws.branchName));
    }
    await removeCopyWorkspace(dir,workspacesDir);
    return {cleaned:true};
  }
  function syncInternalFile(ws,name,content) {
    validate(ws);
    const internal = ensureDirectory(resolveSubPath(ws.workDir,'.duorun'));
    const file = resolveSubPath(internal,name);
    atomicWrite(file,content);
    return file;
  }
  const buildEnv = (ws,env) => { validate(ws); return buildInjectedEnv(ws.sourceDir,env); };
  return { provision,getDiff,inspectDirty,apply,rollback,listBackups,cleanup,buildEnv,syncInternalFile,browseSource };
}
module.exports = { createWorkspaceManager };
