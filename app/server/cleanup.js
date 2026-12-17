'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {appRoot,root,safeDirectory}=require('./core');
const {createHash}=require('node:crypto');
const metadata='任务元数据.json';
const hash=data=>createHash('sha256').update(data).digest('hex');
const exists=p=>fs.lstatSync(p,{throwIfNoEntry:false});
function contains(dir,p){
  const rel=path.relative(dir,p);
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
function overlaps(dir,p){
  return !!p&&(contains(dir,p)||contains(p,dir));
}
// Never derive a removal path from the task title, source, saved dir, or request path.
function destination(id){
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw Error('无效任务编号');
  return path.join(root,'duorun-'+id);
}
function stamp(p){
  const st=fs.lstatSync(p,{bigint:true});
  if(!st.ino||(!st.isDirectory()&&(!st.isFile()||st.nlink!==1n))||
    path.relative(p,fs.realpathSync.native(p))!=='')throw Error('文件链接或路径异常');
  return [st.dev,st.ino,st.birthtimeNs,st.isDirectory()?'dir':st.size+':'+st.mtimeNs+':'+st.ctimeNs].join('/');
}
function create(j){
  const dir=destination(j.id);
  safeDirectory(root);
  if(overlaps(dir,appRoot)||overlaps(dir,j.input.source))throw Error('目录重叠');
  fs.mkdirSync(dir); // Exclusive creation. Never claim a pre-existing directory.
  j.owner={root:stamp(root),dir:stamp(dir),mark:require('node:crypto').randomBytes(16).toString('hex')};
  return dir;
}
function bound(j){
  const dir=destination(j.id);
  if(!j.owner||j.view.dir!==dir||j.view.projectDir!==path.join(dir,'project')||
     overlaps(dir,appRoot)||overlaps(dir,j.input.source)||stamp(safeDirectory(root))!==j.owner.root||
     stamp(safeDirectory(dir))!==j.owner.dir)throw Error('归属不明确');
  return dir;
}
// On Windows, reject even non-symlink reparse tags. No user-supplied shell code.
function checkAttributes(dir,tree){
  if(process.platform!=='win32')return;
  const code="$ErrorActionPreference='Stop';function Check-Entry([string]$p,[bool]$walk){$a=[IO.File]::GetAttributes($p);if($a -band [IO.FileAttributes]::ReparsePoint){exit 2};if($walk -and ($a -band [IO.FileAttributes]::Directory)){foreach($c in [IO.Directory]::EnumerateFileSystemEntries($p)){Check-Entry $c $true}}};Check-Entry ([IO.Path]::GetDirectoryName($env:DUORUN_CHECK)) $false;Check-Entry $env:DUORUN_CHECK ($env:DUORUN_TREE -eq '1');exit 0";
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const r=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',code],{cwd:appRoot,
    env:{...process.env,DUORUN_CHECK:dir,DUORUN_TREE:tree?'1':'0'},windowsHide:true,timeout:12000,stdio:'ignore',shell:false});
  if(r.status!==0)throw Error('无法排除 Windows 重解析点，已拒绝清理');
}
const known=new Set(['project','任务报告.md','任务元数据.json','运行记录.txt','已跳过.txt','变更清单.txt']);
function scan(dir){
  const entries=[];
  function walk(parent){
    for(const name of fs.readdirSync(parent).sort()){
      if(parent===dir&&!known.has(name))throw Error('未知文件');
      const p=path.join(parent,name);
      if(!contains(dir,p)||entries.length>=30000||/[\\/:]/.test(name))throw Error('路径异常');
      const sig=stamp(p);
      if(sig.endsWith('/dir'))walk(p);
      entries.push([p,sig]);
    }
  }
  walk(dir);return entries;
}
function seal(j){
  if(!j.owner||j.owner.pinned||j.owner.unverified)return;
  try{
    const dir=bound(j);
    j.owner.entries=scan(dir).map(([p,sig])=>hash(p+'\0'+sig));
  }catch{j.owner.unverified=true}
}
function unchanged(j,entries){
  const allowed=new Set(j.owner.entries);
  return entries.every(([p,sig])=>allowed.has(hash(p+'\0'+sig)));
}
function beforeResume(j){
  if(!j.owner)return;
  try{
    if(!j.owner.entries||!unchanged(j,scan(bound(j))))j.owner.unverified=true;
  }catch{j.owner.unverified=true}
}
function inspect(j,all){
  const keep=reason=>({files:[],note:'保留全部项目和成果文件。'+reason});
  if(!j.view.dir&&!j.owner)return keep('此任务没有登记工作副本。');
  if(!j.owner?.entries||j.owner.unverified)return keep('旧记录或缺少完整归属凭据。');
  const dir=destination(j.id);
  if(j.owner.pinned||all.some(o=>o!==j&&[o.input.source,o.view.dir,o.view.projectDir].some(p=>overlaps(dir,p))))
    return keep('此目录曾被选作来源或正被其他任务引用。');
  if(!exists(dir)&&j.view.dir===dir)return keep('工作目录已不存在。');
  try{bound(j)}catch{return keep('目录身份或路径不匹配。')}
  checkAttributes(dir,true);
  let files;
  try{files=scan(dir)}catch{throw Error('存在链接、未知文件或路径异常，拒绝清理，记录已保留')}
  // A separate output-side receipt must agree with the record. Delete it last.
  const receipt=path.join(dir,metadata);
  const i=files.findIndex(([p])=>p===receipt);
  if(i<0){
    if(files.length||!j.owner.mark)return keep('缺少项目归属信息。');
  }else{
    if(fs.lstatSync(receipt).size>65536)return keep('项目归属信息异常。');
    try{
      const meta=JSON.parse(fs.readFileSync(receipt,'utf8'));
      if(meta.jobId!==j.id||!j.owner.mark||meta.mark!==j.owner.mark)return keep('项目归属信息不一致。');
    }catch{return keep('无法验证项目归属。')}
    files.push(...files.splice(i,1));
  }
  if(!unchanged(j,files))return keep('文件在任务结束后有新增或变更。');
  return {dir,files,note:'同时清理专属工作副本 project、运行日志、变更清单、报告和产物（共 '+
    files.filter(([,sig])=>!sig.endsWith('/dir')).length+' 个文件）。\n'+dir};
}
// Post-order, non-recursive operations only. Missing entries permit retry after a partial failure.
function erase(j,plan){
  if(!plan.dir)return;
  const dir=bound(j);
  for(const [p,sig] of plan.files){
    if(!contains(dir,p)||p===dir||safeDirectory(path.dirname(p))!==path.dirname(p)||stamp(p)!==sig)
      throw Error('清理期间文件发生变化');
    if(sig.endsWith('/dir'))fs.rmdirSync(p);else fs.unlinkSync(p);
  }
  fs.rmdirSync(bound(j));
}
module.exports={create,seal,beforeResume,inspect,erase,overlaps,checkAttributes,hash};

