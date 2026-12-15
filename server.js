'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os');
const {randomBytes}=require('node:crypto'),{spawn}=require('node:child_process');
const {VERSION,root,copyProjectAsync,snapshotAsync,safeDirectory,validateSource,diffFiles,probeInfo,desktopApps,openDesktop,invoke,pipeline,clean,run}=require('./core');
const {setTimeout:delay}=require('node:timers/promises');
const win=process.platform==='win32',token=randomBytes(24).toString('hex');
const offline=process.env.DUORUN_OFFLINE==='1';
process.title=`DuoRun v${VERSION} - 双 AI 桌面编程协作台`;
const state={
  version:VERSION,offline,running:false,paused:false,demo:false,phase:'就绪',
  tools:{},toolDetails:{},desktop:{agy:false,codex:false},
  events:[],live:null,changes:{added:[],modified:[],deleted:[],total:0},
  dir:'',projectDir:'',calls:0,limit:0,start:0,end:0,history:[]
};
let controller,host,picking=false,detecting;

function resultDir(dir){
  if(!dir||path.dirname(dir)!==root)throw Error('无效的结果目录');
  safeDirectory(root);
  return safeDirectory(dir);
}

function resultFile(dir,name){
  const file=path.join(resultDir(dir),name);
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(stat&&(!stat.isFile()||stat.nlink!==1))throw Error('结果文件不能是链接：'+name);
  return file;
}

function openTarget(body,key){
  const target=body[key]===undefined?state[key]:body[key];
  const job=[state,...state.history].find(job=>job[key]===target);
  if(!target||!job)throw Error('只能打开当前任务或历史记录中的结果目录。');
  const dir=resultDir(job.dir);
  return key==='dir'?dir:safeDirectory(path.join(dir,'project'));
}

function localStamp(){
  const d=new Date(),p=n=>String(n).padStart(2,'0');
  return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function formatUsage(u){
  if(!u||typeof u!=='object')return '';
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
  const input=count(u.input_tokens),output=count(u.output_tokens);
  const total=count(u.total_tokens)||input+output;
  return total?`Tokens: ${total} (输入 ${input} / 输出 ${output})`:'';
}

function refreshHistory(){
  if(!fs.existsSync(root)){state.history=[];return}
  try{
    const entries=fs.readdirSync(safeDirectory(root),{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink());
    const items=[];
    for(const e of entries){
      const dir=path.join(root,e.name),projectDir=path.join(dir,'project');
      let stat,meta={};
      try{
        safeDirectory(projectDir);
        stat=fs.statSync(dir);
        const metaFile=resultFile(dir,'任务元数据.json');
        if(fs.existsSync(metaFile)){
          if(fs.statSync(metaFile).size>65536)continue;
          meta=JSON.parse(fs.readFileSync(metaFile,'utf8'))||{};
        }
      }catch{continue}
      items.push({
        name:e.name,dir,projectDir,mtime:stat.mtimeMs,
        time:new Date(stat.mtimeMs).toLocaleString('zh-CN',{hour12:false}),
        phase:clean(meta.phase||'无状态记录').slice(0,30),
        taskSummary:clean(meta.taskSummary||e.name).slice(0,80),
        changesTotal:Number(meta.changesTotal||0)
      });
    }
    items.sort((a,b)=>b.mtime-a.mtime);
    state.history=items.slice(0,8);
  }catch{state.history=[]}
}

function writeChangeFiles(dir,changes){
  if(!dir)return;
  const lines=[
    `总变更: ${changes.total} 个文件（新增 ${changes.added.length} / 修改 ${changes.modified.length} / 删除 ${changes.deleted.length}）`,
    '',
    ...changes.added.map(f=>'+ [新增] '+f),
    ...changes.modified.map(f=>'~ [修改] '+f),
    ...changes.deleted.map(f=>'- [删除] '+f)
  ];
  fs.writeFileSync(resultFile(dir,'变更清单.txt'),lines.join('\n')+'\n','utf8');
}

function writeReport(task){
  if(!state.dir||state.demo)return;
  const dur=state.start?Math.max(0,Math.round(((state.end||Date.now())-state.start)/1000)):0;
  const ch=state.changes;
  const md=[
    `# DuoRun v${VERSION} 协作报告`,
    '',
    `- **最终状态**：${state.phase}`,
    `- **执行耗时**：${Math.floor(dur/60)} 分 ${dur%60} 秒（共调用 ${state.calls} / ${state.limit} 次 CLI）`,
    `- **项目副本**：\`${clean(state.projectDir)}\``,
    `- **文件变更**：共 ${ch.total} 项（新增 ${ch.added.length}，修改 ${ch.modified.length}，删除 ${ch.deleted.length}）`,
    '',
    '## 任务目标',
    '',
    clean(task),
    '',
    '## 文件变更明细',
    '',
    ch.total?[
      ...ch.added.map(f=>`- \`+\` ${f}`),
      ...ch.modified.map(f=>`- \`~\` ${f}`),
      ...ch.deleted.map(f=>`- \`-\` ${f}`)
    ].join('\n'):'_未检测到项目文件变更_',
    '',
    '## 阶段交接摘要',
    '',
    ...state.events.map(e=>`### [${e.time}] ${({agy:'Antigravity · ',codex:'Codex · ',system:'系统 · '})[e.who]||''}${e.phase}\n\n${e.text}\n`)
  ].join('\n');
  fs.writeFileSync(resultFile(state.dir,'任务报告.md'),md,'utf8');
  fs.writeFileSync(resultFile(state.dir,'任务元数据.json'),JSON.stringify({
    version:VERSION,
    phase:state.phase,
    taskSummary:clean(task).replace(/\s+/g,' ').trim().slice(0,90),
    changesTotal:ch.total,
    updatedAt:new Date().toISOString()
  },null,2),'utf8');
}

function record(who,phase,text='',commands,usage){
  const time=new Date().toLocaleTimeString('zh-CN',{hour12:false});
  const usageText=formatUsage(usage);
  text=clean(text);
  commands=commands?.map(c=>({command:clean(c.command),code:Number.isInteger(c.code)?c.code:null,tail:clean(c.tail)}));
  state.events.push({who,phase,time,text,commands,usageText});
  state.live=null;
  if(state.dir){
    fs.appendFileSync(resultFile(state.dir,'运行记录.txt'),[
      time,who,phase,usageText?'('+usageText+')':'','\n',text,'\n',
      ...(commands||[]).map(x=>'\n['+x.code+'] '+x.command+'\n'+x.tail),'\n\n'
    ].join(' '),'utf8');
  }
}

async function launch({source,task,rounds,timeoutMin=20,demo}){
  controller=new AbortController();
  const signal=controller.signal;
  const timeoutMs=Math.max(1,Number(timeoutMin)||20)*60*1000;
  Object.assign(state,{
    running:true,paused:false,demo:!!demo,phase:'准备中',events:[],live:null,
    changes:{added:[],modified:[],deleted:[],total:0},
    dir:'',projectDir:'',calls:0,limit:3+rounds*2,start:Date.now(),end:0
  });
  let dir='',baseSnap,lastSnap;
  const updateChanges=async(signal,readOnly=false)=>{
    if(demo||!baseSnap)return;
    const next=await snapshotAsync(dir,signal);
    const unexpected=readOnly&&diffFiles(lastSnap,next).total>0;
    lastSnap=next;
    const changes=diffFiles(baseSnap,next);
    for(const kind of ['added','modified','deleted'])changes[kind]=changes[kind].map(clean);
    state.changes=changes;
    writeChangeFiles(state.dir,changes);
    if(unexpected)throw Error('只读规划或审查期间项目文件发生变动，已停止交接，请人工检查变更清单。');
  };
  try{
    if(demo){
      record('system','模拟演示','以下为预设离线演示流程，展示规划、实施、文件变更追踪与返修审查，不调用 AI，也不读写磁盘。');
    }else{
      fs.mkdirSync(root,{recursive:true});
      safeDirectory(root);
      const slug=clean(source?path.basename(source):'new').replace(/[^A-Za-z0-9_-]+/g,'').slice(0,20)||'task';
      state.dir=fs.mkdtempSync(path.join(root,`${localStamp()}-${slug}-`));
      // A partial copy must never appear as a continuable project, including
      // after an interrupted process or a second DuoRun instance scanning it.
      const staging=path.join(resultDir(state.dir),'preparing');
      fs.mkdirSync(staging);
      const info=await copyProjectAsync(source,staging,signal);
      baseSnap=lastSnap=await snapshotAsync(staging,signal);
      dir=path.join(resultDir(state.dir),'project');
      fs.renameSync(safeDirectory(staging),dir);
      state.projectDir=dir;
      fs.writeFileSync(resultFile(state.dir,'已跳过.txt'),info.skipped.map(clean).join('\n'),'utf8');
      record('system','任务已建立',clean(task)+(source?`\n源目录: ${source}`:'\n模式: 空白新项目')+`\n已复制 ${info.files} 个文件，跳过 ${info.skipped.length} 个条目。单阶段超时上限 ${timeoutMin} 分钟。`);
    }
    const step=async(who,name)=>{
      while(state.paused&&!signal.aborted){state.phase='已暂停';state.live=null;await delay(100,undefined,{signal})}
      if(signal.aborted)throw Error('任务已停止');
      if(!demo)safeDirectory(dir);
      state.calls++;
      state.phase=(who==='agy'?'Antigravity':'Codex')+' · '+name;
      state.live={who,phase:name,status:'正在启动 CLI 会话...',preview:''};
    };
    const onProgress=info=>{
      if(!state.running||signal.aborted||!state.live)return;
      if(info.status)state.live.status=clean(info.status);
      if(typeof info.preview==='string')state.live.preview=clean(info.preview);
    };
    const mock=async(who,req,d,sig,opts)=>{
      const stages=[
        {steps:['正在调用只读工具: list_dir','正在输出方案与验收清单...'],res:{text:'1. 构建离线摄氏/华氏互转页面与纯函数模块\n2. 验收清单：验证 0°C=32°F、100°C=212°F、-40°C=-40°F 及非法输入提示。'}},
        {steps:['正在写入项目文件变更...','正在执行命令: node --test'],changes:{added:['index.html','converter.js','converter.test.js'],modified:[],deleted:[],total:3},res:{text:'已完成页面与换算函数，冰点与沸点测试通过。\nTESTED',commands:[{command:'node --test',code:0,tail:'✔ 0°C -> 32°F\n✔ 100°C -> 212°F\n2 passed'}]}},
        {steps:['正在调用只读工具: view_file','正在核对验收清单...'],res:{text:'核查 converter.test.js 发现缺少零下温度（-40°C = -40°F）及非法输入断言，请补充。\nFIX'}},
        {steps:['正在写入项目文件变更...','正在执行命令: node --test'],changes:{added:['index.html','converter.js','converter.test.js'],modified:[],deleted:[],total:3},res:{text:'已补充 -40°C 与空值/非数字输入用例，全部测试通过。\nTESTED',commands:[{command:'node --test',code:0,tail:'✔ 0°C -> 32°F\n✔ 100°C -> 212°F\n✔ -40°C -> -40°F\n✔ invalid input\n4 passed'}]}},
        {steps:['正在调用只读工具: view_file','正在输出最终审查结论...'],res:{text:'全部四项核心与边界断言均已覆盖且命令退出码为 0，符合目标。\nPASS'}}
      ][state.calls-1];
      for(const s of stages.steps){
        if(sig.aborted)throw Error('任务已停止');
        opts?.onProgress?.({status:s,preview:stages.res.text.slice(0,80)});
        await delay(600,undefined,{signal:sig});
      }
      if(stages.changes)state.changes=stages.changes;
      return stages.res;
    };
    const checkedInvoke=async(who,...args)=>{
      const result=await invoke(who,...args);
      if(who==='agy')await updateChanges(signal,true);
      return result;
    };
    const msg=await pipeline({
      task,rounds,dir,signal,step,log:record,
      call:demo?mock:checkedInvoke,timeoutMs,onProgress,afterWork:()=>updateChanges(signal)
    });
    state.phase=demo&&msg==='审查通过'?'演示结束':msg;
    record('system',state.phase,demo?'本次是模拟流程，未产生实际文件。':`请核对测试证据及成品。可点击上方按钮直接在 Antigravity 或 Codex 桌面端打开项目。\n结果目录: ${dir}`);
  }catch(e){
    state.live=null;
    let detail=signal.aborted?'任务已停止':clean(e.message);
    if(baseSnap){
      try{await updateChanges()}catch(err){detail+='\n无法完整核验变更：'+clean(err.message)}
    }
    state.phase=signal.aborted?'已停止':'需处理';
    try{record('system',state.phase,detail)}catch(err){state.events.push({who:'system',phase:'无法写入日志',text:clean(err.message)})}
  }finally{
    state.live=null;state.running=false;state.paused=false;state.end=Date.now();
    if(!demo){
      try{writeReport(task)}catch(err){
        state.events.push({who:'system',phase:'无法写入报告',text:clean(err.message)});
        if(!signal.aborted)state.phase='需处理';
      }
      refreshHistory();
    }
  }
}

async function detect(){
  if(offline){
    state.tools={codex:'离线模式',agy:'离线模式'};
    return;
  }
  if(detecting)return detecting;
  detecting=detectTools().finally(()=>{detecting=null});
  return detecting;
}

async function detectTools(){
  state.desktop=desktopApps();
  refreshHistory();
  const [codex,agy]=await Promise.all([probeInfo('codex'),probeInfo('agy')]);
  state.toolDetails={codex,agy};
  state.tools={codex:codex.text,agy:agy.text};
  state.desktop=desktopApps();
}

function openWindows(name,args){
  if(!win)return;
  const p=spawn(path.join(process.env.SystemRoot,name),args,{windowsHide:true,detached:true,stdio:'ignore'});
  p.on('error',e=>console.error(clean(e.message)));p.unref();
}

const server=http.createServer(async(req,res)=>{
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  const reply=(code,obj)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))};
  try{
    if(req.headers.host!==host)return reply(403,{error:'Host 无效'});
    if(req.method==='GET'&&req.url==='/favicon.ico'){res.writeHead(204);return res.end()}
    if(req.method==='GET'&&['/','/ui.js'].includes(req.url)){
      res.setHeader('Content-Type',req.url==='/'?'text/html; charset=utf-8':'text/javascript; charset=utf-8');
      return res.end(fs.readFileSync(path.join(__dirname,req.url==='/'?'index.html':'ui.js')));
    }
    if(req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-duorun']!==token)
      return reply(403,{error:'访问令牌缺失或失效，请复制启动窗口中的完整链接（含 #）重新打开本页。'});
    if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw Error('请使用 JSON 提交请求。');
    let body='';req.setEncoding('utf8');for await(const part of req){body+=part;if(body.length>16000)throw Error('内容过长')}
    const b=JSON.parse(body||'{}');
    if(!b||typeof b!=='object'||Array.isArray(b))throw Error('请求格式不正确。');
    switch(req.url){
      case '/state':break;
      case '/pick':{
        if(!win)throw Error('请直接粘贴项目路径');
        if(picking)throw Error('文件夹选择窗口已打开，请在桌面或任务栏查看');
        picking=true;
        try{
          const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
          const init=typeof b.initial==='string'&&/^[a-z]:[\\/]/i.test(b.initial)&&fs.existsSync(b.initial)?b.initial:'';
          const code="[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.Form; $f.TopMost=$true; $f.ShowInTaskbar=$false; $f.Width=1; $f.Height=1; $f.StartPosition='CenterScreen'; $f.Opacity=0; $f.Show(); $f.Activate(); $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='选择需要协作处理的单个项目文件夹'; if($env:DUORUN_INIT -and (Test-Path $env:DUORUN_INIT)){$d.SelectedPath=$env:DUORUN_INIT}; try{if($d.ShowDialog($f) -eq 'OK'){[Console]::WriteLine($d.SelectedPath)}}finally{$f.Close()}";
          const result=await run([ps],['-NoProfile','-STA','-Command',code],os.homedir(),'',new AbortController().signal,120000,null,{...process.env,DUORUN_INIT:init});
          return reply(200,{path:result.out.trim()});
        }finally{picking=false}
      }
      case '/detect':if(!state.running)await detect();break;
      case '/start':{
        if(state.running)throw Error('已有任务运行中');
        if(b.demo===true){launch({task:'温度转换演示',source:'',rounds:1,timeoutMin:20,demo:true});break}
        if(offline)throw Error('离线模式仅支持模拟演示。');
        if(detecting)throw Error('正在检测 CLI，请稍后重试。');
        const rounds=b.rounds,timeoutMin=b.timeoutMin??20;
        if(typeof b.task!=='string'||!b.task.trim()||b.task.length>3000||typeof b.source!=='string'||![0,1,2,3,4,5].includes(rounds)||b.confirm!==true)
          throw Error('请填写任务目标并勾选项目授权确认。');
        if(![10,20,30,45].includes(timeoutMin))throw Error('请选择有效的单阶段超时。');
        for(const [k,label] of [['agy','Antigravity'],['codex','Codex']]){
          const info=state.toolDetails[k];
          if(!info?.ok)throw Error(`未检测到可用的 ${label} CLI，请安装后点击“重新检测”。`);
          if(info.auth==='no')throw Error(`检测到 ${label} CLI 尚未登录，请先在终端完成登录后点击“重新检测”。`);
        }
        const source=validateSource(b.source.trim().replace(/^"|"$/g,''));
        launch({task:b.task.trim(),source,rounds,timeoutMin,demo:false});
        break;
      }
      case '/pause':
        if(state.running&&!controller.signal.aborted)
          state.paused=typeof b.paused==='boolean'?b.paused:!state.paused;
        break;
      case '/stop':if(state.running){state.phase='正在停止';state.paused=false;state.live=null;controller.abort()}break;
      case '/open':{
        const target=openTarget(b,'dir');
        openWindows('explorer.exe',[target]);
        break;
      }
      case '/open-agy':{
        const target=openTarget(b,'projectDir');
        openDesktop('agy',target);
        break;
      }
      case '/open-codex':{
        const target=openTarget(b,'projectDir');
        openDesktop('codex',target);
        break;
      }
      default:return reply(404,{error:'未知操作'});
    }
    reply(200,state);
  }catch(e){reply(400,{error:e instanceof SyntaxError?'无效的 JSON 请求':clean(e.message)})}
});

server.listen(0,'127.0.0.1',()=>{
  host='127.0.0.1:'+server.address().port;
  const url='http://'+host+'/#'+token;
  console.log(`DuoRun v${VERSION} · 保持此窗口打开。若浏览器未自动打开，请复制下面的完整地址。\n${url}`);
  if(!process.env.DUORUN_NO_OPEN)openWindows('System32\\rundll32.exe',['url.dll,FileProtocolHandler',url]);
  detect().catch(e=>console.error('CLI 检测失败：'+clean(e.message)));
});

function shutdown(){
  controller?.abort();
  try{server.close()}catch{}
  setTimeout(()=>process.exit(0),1200).unref();
}
for(const sig of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP'])process.on(sig,shutdown);
