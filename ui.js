'use strict';
const $=id=>document.getElementById(id),key=location.hash.slice(1)||sessionStorage.duokey;
if(key){sessionStorage.duokey=key;history.replaceState(null,'','/')}
let lastStamp='',lastHist='',lastChg='',polling=false,version=0,authBlocked=false,currentProjectDir='';

function node(tag,txt,cls){
  const el=document.createElement(tag);
  if(txt)el.textContent=txt;
  if(cls)el.className=cls;
  return el;
}

function updateCharCount(){
  $('char-count').textContent=$('task').value.length+' / 3000';
}

function useProjectAsSource(projectDir){
  if(!projectDir)return;
  $('source').value=projectDir;
  $('confirm').checked=false;
  $('error').textContent='';
  $('task').focus();
}

function renderChanges(ch){
  const box=$('changes');
  if(!ch||!ch.total){box.hidden=true;lastChg='';return}
  box.hidden=false;
  const sig=JSON.stringify([ch.added,ch.modified,ch.deleted]);
  if(sig===lastChg)return;
  lastChg=sig;
  $('changes-sum').textContent=`文件变更：共 ${ch.total} 项（+${ch.added.length} 新增 · ~${ch.modified.length} 修改 · -${ch.deleted.length} 删除）`;
  const list=$('changes-list');list.replaceChildren();
  for(const f of ch.added)list.append(node('div','+ '+f,'c-add'));
  for(const f of ch.modified)list.append(node('div','~ '+f,'c-mod'));
  for(const f of ch.deleted)list.append(node('div','- '+f,'c-del'));
}

function renderHistory(items,running,desktop){
  const box=$('history-box');
  if(!items||!items.length){box.hidden=true;lastHist='';return}
  box.hidden=false;
  const sig=JSON.stringify([running,desktop?.agy,desktop?.codex,items]);
  if(sig===lastHist)return;
  lastHist=sig;
  $('history-sum').textContent=`最近协作成果（${items.length}）`;
  const list=$('history-list');list.replaceChildren();
  for(const item of items){
    const row=node('div','','hist-item'),info=node('div','','hist-info');
    info.append(
      node('span',item.taskSummary,'hist-title'),
      node('small',`${item.time} · ${item.phase} · 变更 ${item.changesTotal} 项`)
    );
    const acts=node('div','','hist-actions');
    const btnUse=node('button','继续');
    btnUse.disabled=running;
    btnUse.onclick=()=>useProjectAsSource(item.projectDir);
    acts.append(btnUse);
    if(desktop?.agy){
      const bAgy=node('button','A');
      bAgy.title='在 Antigravity 打开';
      bAgy.onclick=()=>api('open-agy',{projectDir:item.projectDir});
      acts.append(bAgy);
    }
    if(desktop?.codex){
      const bCdx=node('button','C');
      bCdx.title='在 Codex 打开';
      bCdx.onclick=()=>api('open-codex',{projectDir:item.projectDir});
      acts.append(bCdx);
    }
    const btnDir=node('button','目录');
    btnDir.onclick=()=>api('open',{dir:item.dir});
    acts.append(btnDir);
    row.append(info,acts);
    list.append(row);
  }
}

function render(s){
  if(s.version)$('ver').textContent='本机控制台 · v'+s.version;
  currentProjectDir=s.projectDir||'';
  for(const name of ['codex','agy']){
    const detail=s.toolDetails?.[name],txt=s.tools?.[name]||'检测中';
    $(name).textContent=txt;
    const warn=!detail?.ok||detail?.auth!=='ok'||['未检测到','启动失败'].includes(txt);
    $(name).style.color=warn?'#ffc599':'#58e6ca';
  }
  $('agy-desk').textContent=s.desktop?.agy?'桌面端已就绪':'';
  $('codex-desk').textContent=s.desktop?.codex?'桌面端已就绪':'';
  for(const name of ['start','demo','detect','rounds','timeout','confirm','task','example','source','pick','use-last'])
    $(name).disabled=s.running;
  if(s.offline)for(const name of ['start','detect','pick','confirm'])$(name).disabled=true;
  $('use-last').hidden=!s.projectDir;
  $('stop').disabled=$('pause').disabled=!s.running||s.phase==='正在停止';
  $('pause').onclick=()=>api('pause',{paused:!s.paused});
  $('folder').disabled=!s.dir;
  $('continue-btn').disabled=s.running||!s.projectDir;
  $('open-agy').disabled=!s.projectDir||!s.desktop?.agy;
  $('open-codex').disabled=!s.projectDir||!s.desktop?.codex;
  $('pause').textContent=s.paused?'继续':'阶段后暂停';
  $('stage').textContent=(s.demo?'模拟 · ':'')+s.phase+(s.paused&&s.phase!=='已暂停'?'（即将暂停）':'');
  $('count').textContent=s.limit?s.calls+' / '+s.limit+' 次':'';
  $('progress').value=['审查通过','演示结束'].includes(s.phase)?1:Math.min(1,s.calls/(s.limit||1));
  const t=s.start?Math.max(0,Math.floor(((s.end||Date.now())-s.start)/1000)):0;
  $('clock').textContent=[Math.floor(t/60),t%60].map(n=>('0'+n).slice(-Math.max(2,String(n).length))).join(':');
  $('dir').textContent=s.projectDir?'项目成品目录  '+s.projectDir:(s.dir?'结果目录  '+s.dir:'');

  renderChanges(s.changes);
  renderHistory(s.history,s.running,s.desktop);

  const box=$('feed');
  const nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<70;
  const liveKey=s.live?`${s.live.who}:${s.live.phase}:${s.live.status}:${s.live.preview}`:'';
  const stamp=`${s.start}-${s.events.length}-${liveKey}`;
  if(stamp===lastStamp)return;
  lastStamp=stamp;

  if(!s.events.length&&!s.live){
    if(s.running){
      box.replaceChildren(node('div','正在准备独立项目副本与环境...','muted'));
    }
    return;
  }

  box.replaceChildren();
  for(const e of s.events){
    const div=node('div','','event '+e.who),head=node('div','','row');
    const label=({agy:'Antigravity · ',codex:'Codex · ',system:''})[e.who]+e.phase;
    const meta=e.usageText?`${e.usageText} · ${e.time}`:e.time;
    head.append(node('b',label),node('small',meta));
    div.append(head,node('pre',e.text));
    if(e.commands?.length){
      const d=node('details');
      d.append(
        node('summary','查看命令记录（'+e.commands.length+'）'),
        node('pre',e.commands.map(x=>'['+x.code+'] '+x.command+'\n'+x.tail).join('\n\n'),'cmd-pre')
      );
      div.append(d);
    }
    box.append(div);
  }
  if(s.running&&s.live){
    const lv=node('div','','event live '+s.live.who),head=node('div','','row');
    const title=node('b',({agy:'Antigravity · ',codex:'Codex · '})[s.live.who]+s.live.phase);
    const left=node('span');left.append(node('span','','pulse'),title);
    head.append(left,node('small','实时进行中'));
    lv.append(head,node('small',s.live.status));
    if(s.live.preview)lv.append(node('pre',s.live.preview));
    box.append(lv);
  }
  if(nearBottom)box.scrollTop=box.scrollHeight;
}

async function api(action,body={}){
  const seq=++version;
  try{
    const r=await fetch('/'+action,{method:'POST',headers:{'X-DuoRun':key||'','Content-Type':'application/json'},body:JSON.stringify(body)});
    const s=await r.json();
    if(!r.ok){
      if(r.status===403)authBlocked=true;
      throw Error(s.error||'请求失败');
    }
    authBlocked=false;
    if(action==='pick'){if(s.path)useProjectAsSource(s.path);return}
    if(action==='start'&&!body.demo)$('confirm').checked=false;
    if(seq===version)render(s);
    if(action!=='state'||$('error').textContent.startsWith('连接中断'))$('error').textContent='';
  }catch(e){
    $('error').textContent=e instanceof TypeError?'连接中断，请检查启动窗口是否仍在运行。':e.message;
  }
}

$('task').oninput=updateCharCount;
$('source').oninput=()=>{$('confirm').checked=false};
$('rounds').onchange=()=>$('budget').textContent='最多 '+(3+2*Number($('rounds').value))+' 次 CLI';
$('example').onclick=()=>{
  $('task').value='创建一个离线中文温度换算网页，支持摄氏度和华氏度互转。使用原生 HTML、CSS 和 JavaScript，不安装依赖。用 Node.js 内置测试验证 0、100、-40 摄氏度及非法输入。';
  updateCharCount();
};
$('use-last').onclick=()=>useProjectAsSource(currentProjectDir);
$('continue-btn').onclick=()=>useProjectAsSource(currentProjectDir);
$('start').onclick=()=>api('start',{
  task:$('task').value,
  source:$('source').value,
  rounds:+$('rounds').value,
  timeoutMin:+$('timeout').value,
  confirm:$('confirm').checked
});
$('demo').onclick=()=>api('start',{demo:true});
$('pick').onclick=()=>api('pick',{initial:$('source').value.trim()});
$('folder').onclick=()=>api('open');
$('open-agy').onclick=()=>api('open-agy');
$('open-codex').onclick=()=>api('open-codex');
for(const action of ['stop','detect'])$(action).onclick=()=>api(action);

async function poll(){
  if(polling||authBlocked)return;
  polling=true;await api('state');polling=false;
}
updateCharCount();
poll();setInterval(poll,1000);
