'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { WORKSPACES_DIR } = require('../shared/constants');
const { safeDirectory, validateSource, resolveSubPath, ensureDirectory, shouldIgnore, tryRealpath, inside } = require('../shared/paths');
const { randomUUID } = require('node:crypto');
const { compareForApply, summarize, detectGitRepo, readGit, createWorktree, removeWorktree, getGitDiff, ensureExclude, changes, withRepoLock } = require('./git');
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
    if (ws.type === 'direct') {
      const src = validateSource(ws.sourceDir);
      if (!src || path.relative(src, ws.wtRoot) || path.relative(src, ws.workDir)) throw Error('直连工作区路径无效');
      safeDirectory(ws.workDir);
      const dir = container(ws.sessionId);
      if (inside(src, dir) || inside(dir, src)) throw Error('工作区与源目录重叠');
      if (fs.existsSync(dir)) safeDirectory(dir);
      return dir;
    }
    const dir = safeDirectory(container(ws.sessionId));
    const project = resolveSubPath(dir,'project');
    const expected = ws.subPath ? resolveSubPath(project,ws.subPath) : project;
    if (path.relative(project,ws.wtRoot) || path.relative(expected,ws.workDir) ||
        (ws.sourceDir && (inside(dir,ws.sourceDir) || inside(ws.sourceDir,dir)))) throw Error('工作区路径越界');
    safeDirectory(expected);
    return dir;
  }
  async function provision({sessionId,sourceDir='',bringDirty=false,workspaceMode='isolated',signal}) {
    if (!['isolated','direct'].includes(workspaceMode)) throw Error('无效工作区模式');
    const src = validateSource(sourceDir);
    if (workspaceMode === 'direct' && !src) throw Error('直连原目录模式需要选择本机项目文件夹');
    const dir = container(sessionId);
    if (src && (inside(src,dir) || inside(dir,src))) throw Error('工作区与源目录重叠');
    if (workspaceMode === 'direct') {
      fs.mkdirSync(dir);
      fs.mkdirSync(path.join(dir,'internal'));
      return { sessionId,type:'direct',sourceDir:src,repoRoot:'',subPath:'',
        isDirty:false,bringDirty:false,branchName:'',createdAt:Date.now(),
        wtRoot:src,workDir:src,hasGitBaseline:false };
    }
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
      } else if (!src) {
        ws.workDir = ensureDirectory(ws.wtRoot);
        ws.hasGitBaseline = false;
        ws.hashes = Object.create(null);
      } else {
        ws.workDir = ensureDirectory(ws.wtRoot);
        ws.skipped = (await createCopyWorkspace(src,ws.workDir,signal)).skipped;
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
    if (ws.type === 'direct') return { ...summarize([]), direct:true };
    const preview = opts.preview && ws.sourceDir;
    const diff = ws.hasGitBaseline ? await getGitDiff(ws.wtRoot,ws.subPath,{
      ...opts,base:ws.base,namesOnly:!!(preview || opts.namesOnly)
    }) : await manifestDiff(ws.workDir,ws.hashes,opts);
    if (!preview) return diff;
    const record = opts.file && previews.get(ws.sessionId) || {id:randomUUID(),items:new Map()};
    const files = [];
    for (const {path:name} of diff.files) {
      const before = signature(ws.sourceDir,name), after = signature(ws.workDir,name);
      record.items.delete(name);
      if (before === after) continue;
      const file = await compareForApply(ws,name,{before,after},opts);
      if (signature(ws.sourceDir,name) !== before || signature(ws.workDir,name) !== after)
        throw Error('比较时文件发生变化，请重新查看差异');
      files.push(file);
      if (!file.tooLarge || opts.file) record.items.set(name,{before,after});
    }
    previews.set(ws.sessionId,record);
    return {...summarize(files),previewId:record.id};
  }
  async function inspectDirty(ws) {
    const {summary} = await getDiff(ws);
    return {hasChanges:summary.total > 0,total:summary.total};
  }
  async function apply(ws,{files,backupsRoot,requirePreview=false,previewId}) {
    if (ws.type === 'direct') throw Error('直连原目录模式不支持回写或撤销');
    validate(ws);
    const result = await applyChangesToSource({ sourceDir:ws.sourceDir, workDir:ws.workDir, repoKey:key(ws), files, backupsRoot,
      async verify(items) {
        const diff = await getDiff(ws,{namesOnly:true});
        const allowed = new Set(diff.files.map(f => f.path));
        for (const item of items) {
          if (!allowed.has(item.path)) throw Error('文件不在变更清单中');
          const record = previews.get(ws.sessionId);
          if (previewId && previewId !== record?.id) throw Error('差异预览已过期，请重新核对');
          const prev = record?.items.get(item.path);
          if (requirePreview && (!prev || prev.before !== item.before || prev.after !== item.after))
            throw Error('原项目或工作区已变化，请重新查看差异并确认');
        }
      }
    });
    previews.delete(ws.sessionId);
    return result;
  }
  async function rollback(ws,{backupsRoot,applyId}) {
    if (ws.type === 'direct') throw Error('直连原目录模式不支持回写或撤销');
    validate(ws);
    const result = await rollbackApply({sourceDir:ws.sourceDir,repoKey:key(ws),backupsRoot,applyId});
    previews.delete(ws.sessionId);
    return result;
  }
  async function cleanup(ws,{mode='keep'}={}) {
    previews.delete(ws.sessionId);
    if (ws.type === 'direct') {
      if (mode === 'delete') {
        const dir = validate(ws);
        if (fs.existsSync(dir)) await removeCopyWorkspace(dir,workspacesDir);
      }
      return {cleaned:false,protected:true};
    }
    if (mode !== 'delete') return {cleaned:false};
    const dir = validate(ws);
    if (ws.type === 'worktree') {
      if (ws.branchName !== 'duorun/'+ws.sessionId) throw Error('工作区分支不匹配');
      await withRepoLock(key(ws),() => removeWorktree(ws.repoRoot,ws.wtRoot,ws.branchName));
    }
    await removeCopyWorkspace(dir,workspacesDir);
    return {cleaned:true};
  }
  function syncInternalFile(ws,name,content,opts={}) {
    const dir = validate(ws);
    const internal = (ws.type === 'direct' && !opts.inWorkDir) ?
      ensureDirectory(resolveSubPath(ensureDirectory(dir),'internal')) :
      ensureDirectory(resolveSubPath(ws.workDir,'.duorun'));
    const file = resolveSubPath(internal,name);
    atomicWrite(file,content);
    return file;
  }
  const buildEnv = (ws,env=process.env) => { validate(ws); return ws.type === 'direct' ? {...env} : buildInjectedEnv(ws.sourceDir,env); };
  return { provision,validate,getDiff,inspectDirty,apply,rollback,listBackups,cleanup,buildEnv,syncInternalFile,browseSource };
}
module.exports = { createWorkspaceManager };
