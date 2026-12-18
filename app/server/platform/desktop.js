'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { spawn } = require('node:child_process');
const { WIN:win } = require('../shared/constants');
const { safeDirectory } = require('../shared/paths');
const { resolveTool:tool } = require('../shared/proc');
function detectDesktopApps(){
  const res={agy:false,agyPath:'',codex:false,codexPkg:''};
  if(!win)return res;
  const agyCandidates=[
    process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs','antigravity','Antigravity.exe'),
    process.env.ProgramFiles&&path.join(process.env.ProgramFiles,'Antigravity','Antigravity.exe')
  ].filter(Boolean);
  for(const p of agyCandidates){
    if(fs.existsSync(p)){res.agy=true;res.agyPath=p;break}
  }
  if(process.env.LOCALAPPDATA){
    const pkgs=path.join(process.env.LOCALAPPDATA,'Packages');
    try{
      const found=fs.existsSync(pkgs)?fs.readdirSync(pkgs).find(x=>/^OpenAI\.Codex_/i.test(x)):'';
      if(found){res.codex=true;res.codexPkg=found}
    }catch{}
  }
  if(!res.codex&&tool('codex'))res.codex=true;
  return res;
}

function openDesktopApp(kind,projectDir){
  if(!['agy','codex'].includes(kind))throw Error('未知桌面客户端类型');
  projectDir=safeDirectory(projectDir);
  if(!win)throw Error('当前仅支持在 Windows 桌面环境直接拉起客户端');
  if(!projectDir||!fs.existsSync(projectDir)||!fs.statSync(projectDir).isDirectory())throw Error('未找到可打开的结果项目目录');
  const apps=detectDesktopApps();
  if(kind==='agy'){
    if(!apps.agyPath)throw Error('未检测到 Antigravity 桌面端安装路径，请手动打开目录：'+projectDir);
    const p=spawn(apps.agyPath,[projectDir],{detached:true,stdio:'ignore',windowsHide:false});
    p.on('error',()=>{});p.unref();
    return;
  }
  if(kind==='codex'){
    const bin=tool('codex');
    if(bin){
      const p=spawn(bin[0],[...bin.slice(1),'app',projectDir],{cwd:projectDir,detached:true,stdio:'ignore',windowsHide:true});
      p.on('error',()=>{});p.unref();
      return;
    }
    if(apps.codexPkg){
      const p=spawn(path.join(process.env.SystemRoot,'explorer.exe'),['shell:AppsFolder\\'+apps.codexPkg+'!App'],{detached:true,stdio:'ignore',windowsHide:true});
      p.on('error',()=>{});p.unref();
      return;
    }
    throw Error('未检测到 ChatGPT / Codex 桌面端或 CLI');
  }
  throw Error('未知桌面客户端类型');
}


function openExplorer(dir) {
  if (!win) throw Error('仅支持 Windows');
  const target = safeDirectory(dir);
  const explorer = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(explorer, [target],
      { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', err => reject(Error('无法打开资源管理器：' + err.message)));
    child.once('spawn', () => { child.unref(); resolve(target); });
  });
}
module.exports = { detectDesktopApps, openDesktopApp, openExplorer };
