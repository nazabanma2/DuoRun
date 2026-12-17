'use strict';
const $=id=>document.getElementById(id),key=location.hash.slice(1)||sessionStorage.duokey;
if(key){sessionStorage.duokey=key;history.replaceState(null,'','/')}
let lastStamp='',lastHist='',lastChg='',polling=false,version=0,authBlocked=false,currentProjectDir='';
const THEME_KEY='duorun-theme';
let themeMode='light';
function resolveDark(mode){
  if(mode==='dark')return true;
  if(mode==='light')return false;
  return !!globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
}
function applyTheme(mode,ev){
  themeMode=['light','dark','auto'].includes(mode)?mode:'light';
  try{globalThis.localStorage?.setItem(THEME_KEY,themeMode)}catch{}
  const commit=()=>{
    document.documentElement?.classList?.toggle('dark',resolveDark(themeMode));
    const sw=$('theme-switch');
    for(const btn of sw?.children||[]){
      const active=btn.dataset?.theme===themeMode;
      btn.setAttribute?.('aria-checked',String(active));
      if(btn.dataset)btn.dataset.selected=String(active);
    }
  };
  const reduced=!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if(ev&&typeof document.startViewTransition==='function'&&!reduced){
    const x=ev.clientX??(globalThis.innerWidth||0)/2,y=ev.clientY??0;
    const r=Math.hypot(Math.max(x,(globalThis.innerWidth||0)-x),Math.max(y,(globalThis.innerHeight||0)-y));
    const vt=document.startViewTransition(commit);
    vt.ready?.then(()=>{
      document.documentElement?.animate?.(
        {clipPath:[`circle(0px at ${x}px ${y}px)`,`circle(${r}px at ${x}px ${y}px)`]},
        {duration:360,easing:'cubic-bezier(.22,1,.36,1)',pseudoElement:'::view-transition-new(root)'}
      );
    }).catch(()=>{});
  }else commit();
}
function initTheme(){
  let saved='light';
  try{saved=globalThis.localStorage?.getItem(THEME_KEY)||'light'}catch{}
  applyTheme(saved);
  const sw=$('theme-switch');
  for(const btn of sw?.children||[])btn.onclick=e=>applyTheme(btn.dataset?.theme,e);
  globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change',()=>{
    if(themeMode==='auto')applyTheme('auto');
  });
}

function node(tag,txt,cls){
  const el=document.createElement(tag);
  if(txt)el.textContent=txt;
  if(cls)el.className=cls;
  return el;
}

function updateCharCount(){
  $('char-count').textContent=$('task').value.length+' / 3000';
}

function syncRefMode(s){
  const mode=$('source-mode'),box=$('ref-files-box'),hint=$('ref-mode-hint');
  if(!mode||!box)return;
  const isRef=mode.value==='reference';
  box.hidden=!isRef;
  if(!hint)return;
  const unsupported=[];
  for(const [k,label] of [['agy','Antigravity'],['codex','Codex']]){
    const d=s?.toolDetails?.[k];
    if(d?.ok&&d.refReadOnly===false)unsupported.push(label+'：'+(d.refReason||'缺少只读沙箱支持'));
  }
  const refOpt=mode.children?.[1];
  if(refOpt)refOpt.disabled=unsupported.length>0;
  if(unsupported.length){
    hint.textContent='当前不可用只读引用模式 — '+unsupported.join('；');
    hint.className='warn';
  }else if(isRef){
    hint.textContent='规划、开发与审查均可按需只读查阅原项目；所有修改与测试均隔离写入任务工作区，不改动原目录。';
    hint.className='';
  }else{
    hint.textContent='';hint.className='';
  }
}
function parseIncludeFiles(){
  const raw=$('include-files')?.value||'';
  return [...new Set(raw.split(/\r?\n/).map(x=>x.trim()).filter(Boolean))];
}
function toggleIncludeFile(rel,checked){
  const cur=new Set(parseIncludeFiles());
  if(checked)cur.add(rel);else cur.delete(rel);
  if($('include-files'))$('include-files').value=[...cur].join('\n');
}
async function loadSourceBrowser(relDir=''){
  const box=$('source-browser'),src=cleanPath($('source').value);
  if(!box)return;
  if(!src){$('error').textContent='请先输入原项目文件夹路径';return}
  try{
    const r=await fetch('/list-source',{method:'POST',headers:{'X-DuoRun':key||'','Content-Type':'application/json'},body:JSON.stringify({source:src,relDir})});
    const data=await r.json();
    if(!r.ok)throw Error(data.error||'无法读取目录');
    box.hidden=false;box.replaceChildren();
    const crumb=node('div','','src-crumb');
    crumb.append(node('span',data.relDir?`目录：/${data.relDir}`:'目录：/（根目录）'));
    if(data.relDir){
      const parent=data.relDir.includes('/')?data.relDir.slice(0,data.relDir.lastIndexOf('/')):'';
      const up=node('button','返回上级','src-dir-btn');up.type='button';
      up.onclick=()=>loadSourceBrowser(parent);
      crumb.append(up);
    }
    box.append(crumb);
    const chosen=new Set(parseIncludeFiles());
    for(const e of data.entries||[]){
      const row=node('div','','src-item');
      if(e.isDir){
        const btn=node('button','📁 '+e.name,'src-dir-btn');btn.type='button';
        btn.onclick=()=>loadSourceBrowser(e.rel);
        row.append(btn);
      }else{
        const lbl=node('label'),cb=node('input');
        cb.type='checkbox';cb.checked=chosen.has(e.rel);
        cb.onchange=()=>toggleIncludeFile(e.rel,cb.checked);
        lbl.append(cb,node('span',e.name));
        row.append(lbl,node('small',e.size>=1048576?(e.size/1048576).toFixed(1)+' MB':Math.ceil(e.size/1024)+' KB'));
      }
      box.append(row);
    }
    if(!data.entries?.length)box.append(node('small','当前目录无可带入的普通文件或子目录'));
    if(data.truncated)box.append(node('small','仅显示前 200 项，可直接手动输入相对路径'));
  }catch(e){$('error').textContent=e.message}
}
function cleanPath(v){
  return String(v||'').trim().replace(/^["']|["']$/g,'').trim();
}
function useProjectAsSource(projectDir){
  if(!projectDir)return;
  compose();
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

let selected='',editing='',lastList='',pending=false,titleExpanded=false,lastTitleId='';
function syncTitleToggle(text){
  const el=$('title'),btn=$('title-toggle');
  if(!el||!btn)return;
  const long=text.length>80||text.includes('\n');
  btn.hidden=!long;
  const expanded=long&&titleExpanded;
  el.className=expanded?'expanded':'';
  btn.textContent=expanded?'收起':'展开全文';
  btn.setAttribute?.('aria-expanded',String(expanded));
}
function compose(){
  selected='';editing='';version++;
  $('compose').hidden=false;$('detail').hidden=true;
  $('confirm').checked=false;
  const wf=$('workflow');
  if(wf?.dataset){wf.dataset.step='';wf.dataset.state='idle'}
  for(const step of ['plan','work','review']){
    const item=$('flow-'+step),tag=$('flow-'+step+'-tag');
    if(item){item.className='flow-step';item.setAttribute?.('aria-current','false')}
    if(tag)tag.textContent='待开始';
  }
  for(const id of ['flow-link-1','flow-link-2']){
    const link=$(id);
    if(link)link.className='flow-link';
  }
  poll();
}
const catalogs={agy:{},codex:{}};
let catalogStarted=false;
function drawPicker(prefix,k,value,level){
  const c=catalogs[k],base=prefix+'-'+k,select=$(base),effort=$(base+'-effort');
  const rows=c.items||[],choices=new Map();
  if(value===undefined)value=select.value.startsWith('@')?select.exact||select.value:select.value;
  if(level===undefined)level=effort.value;
  const current=rows.find(x=>x.id===value);
  const key=current?.family?'@'+current.family.stem:value;
  const family=rows.filter(x=>x.family&&'@'+x.family.stem===key);
  const grouped=family.length>0,hasBase=family.some(x=>!x.family.level);
  if(current?.family)level=current.family.level;
  const levels=grouped?family.map(x=>x.family.level).filter(Boolean):current?.efforts||[];
  const missing=value&&!current&&!grouped;
  const unsupported=level&&!levels.includes(level);
  const warning=missing||unsupported?(c.at&&!c.error?'当前目录未列出，请核对':'原选择尚未核实'):'';
  function option(id,label){
    const el=node('option',label);el.value=id;return el;
  }
  choices.set('','沿用 CLI 设置');
  for(const row of rows){
    if(row.family)choices.set('@'+row.family.stem,row.family.name);
    else choices.set(row.id,row.name===row.id?row.id:row.name+' · '+row.id);
  }
  if(missing)choices.set(key,value+' · '+warning);
  select.replaceChildren(...Array.from(choices,([id,name])=>option(id,name)));
  select.value=key;
  const labels={minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最大',ultra:'极高'};
  const options=[option('',grouped&&!hasBase?'请选择档位':'默认')];
  for(const id of levels)options.push(option(id,Object.hasOwn(labels,id)?labels[id]+' · '+id:id));
  if(unsupported)options.push(option(level,level+' · '+warning));
  effort.replaceChildren(...options);effort.value=level;effort.disabled=!levels.length;
  select.exact=grouped?family.find(x=>x.family.level===level)?.id||'':value.startsWith('@')?'':value;
  const stale=c.at&&Date.now()-c.at>=300000;
  const status=c.loading?'正在查询…':c.error?(c.at?'旧目录 · ':'')+c.error:
    stale?'目录可能已过期，请刷新':c.at?(choices.size-1-Number(!!missing))+' 个模型 · '+new Date(c.at).toLocaleTimeString():'';
  $(base+'-status').textContent=[warning,status].filter(Boolean).join(' · ');
  $(base+'-refresh').disabled=!!(c.loading||c.offline);
}
async function loadCatalog(k,refresh){
  const c=catalogs[k];
  if(c.loading||c.offline)return;
  c.loading=true;
  const draw=()=>{for(const prefix of ['model','resume'])drawPicker(prefix,k)};
  draw();
  try{
    const res=await fetch('/models',{method:'POST',headers:{'X-DuoRun':key||'','Content-Type':'application/json'},body:JSON.stringify({provider:k,refresh})});
    if(!res.ok)throw Error();
    const data=await res.json();
    if(!Array.isArray(data.items))throw Error();
    if(data.at||!c.at){c.items=data.items;c.at=data.at}
    c.error=data.error||'';
  }catch{c.error='查询失败，请刷新'}
  finally{c.loading=false;draw()}
}
for(const k of ['agy','codex']){
  for(const prefix of ['model','resume']){
    $(prefix+'-'+k+'-refresh').onclick=()=>loadCatalog(k,true);
    const base=prefix+'-'+k;
    $(base).onchange=()=>drawPicker(prefix,k,$(base).value,'');
    $(base+'-effort').onchange=()=>drawPicker(prefix,k,$(base).value,$(base+'-effort').value);
  }
}
function models(prefix){
  const result={};
  for(const k of ['agy','codex']){
    const base=prefix+'-'+k,select=$(base),level=$(base+'-effort').value;
    result[k]=select.value.startsWith('@')?select.exact:select.value;
    if(select.value&&!result[k])throw Error('请为所选模型明确选择思考程度');
    if(level)result[k+'Effort']=level;
  }
  return result;
}
let openJobMenu;
function closeJobMenu(refocus=false){
  if(!openJobMenu)return;
  const {box,trigger,actions}=openJobMenu;
  openJobMenu=null;
  actions.hidden=true;box.append(actions);
  trigger.setAttribute('aria-expanded','false');
  if(refocus)trigger.focus({preventScroll:true});
}
document.addEventListener?.('pointerdown',e=>{
  if(openJobMenu&&!openJobMenu.actions.contains(e.target)&&!openJobMenu.trigger.contains(e.target))closeJobMenu();
},true);
document.addEventListener?.('scroll',e=>{
  if(openJobMenu&&!openJobMenu.actions.contains(e.target))closeJobMenu(true);
},true);
globalThis.addEventListener?.('resize',()=>closeJobMenu(true));
globalThis.addEventListener?.('blur',()=>closeJobMenu());
function historyActions(j,archived,primary){
  const actions=node('div','','job-actions'),purge=node('button','彻底删除','purge-job');
  purge.type='button';purge.disabled=!!j.protected;
  purge.title=j.protected?'请先停止任务或取消排队':'预览清理范围，原项目始终保留';
  purge.setAttribute?.('aria-label','彻底删除任务 '+j.title);
  purge.onclick=()=>{
    if(!pending&&!purge.disabled)return api('purge-preview',{recordId:j.id,revision:j.revision,archived});
  };
  actions.append(primary,purge);
  const box=node('div','','job-menu'),trigger=node('button','⋯','job-more');
  const reason=!j.revision?'记录版本不可用，请重新启动 DuoRun 后刷新。':
    j.protected?(j.phase==='排队中'?'请先取消排队。':'任务受保护，请先停止任务并等待结束。'):'';
  trigger.moreId=j.id;
  trigger.type='button';trigger.title=primary.textContent+' / 彻底删除';
  trigger.setAttribute?.('aria-label','更多操作：'+j.title+'，'+trigger.title);
  trigger.setAttribute?.('aria-haspopup','menu');
  trigger.setAttribute?.('aria-expanded','false');
  actions.hidden=true;actions.tabIndex=-1;
  actions.setAttribute?.('role','menu');
  actions.setAttribute?.('aria-label','任务操作 '+j.title);
  const items=[primary,purge];
  for(const item of items){
    item.setAttribute?.('role','menuitem');item.tabIndex=-1;
    if(reason){item.disabled=true;item.title=reason}
  }
  if(reason){
    const note=node('small',reason);
    note.id='job-note-'+j.id;
    actions.append(note);actions.setAttribute?.('aria-describedby',note.id);
  }
  function show(last=false){
    if(openJobMenu?.trigger===trigger)return closeJobMenu(true);
    closeJobMenu();
    openJobMenu={box,trigger,actions};
    document.body.append(actions);actions.hidden=false;
    trigger.setAttribute('aria-expanded','true');
    const r=trigger.getBoundingClientRect(),w=actions.offsetWidth,h=actions.offsetHeight;
    actions.style.left=Math.max(8,Math.min(innerWidth-w-8,r.right-w))+'px';
    actions.style.top=Math.max(8,Math.min(innerHeight-h-8,r.bottom+h+14<=innerHeight?r.bottom+6:r.top-h-6))+'px';
    (reason?actions:last?purge:primary).focus({preventScroll:true});
  }
  trigger.onclick=()=>show();
  trigger.onkeydown=e=>{
    if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();show(e.key==='ArrowUp')}
  };
  actions.addEventListener?.('click',e=>{if(items.includes(e.target))closeJobMenu(true)},true);
  actions.onkeydown=e=>{
    if(e.key==='Tab')return closeJobMenu(true);
    if(e.key==='Escape'){e.preventDefault();closeJobMenu(true);return}
    if(!reason&&['ArrowUp','ArrowDown','Home','End'].includes(e.key)){
      e.preventDefault();
      (e.key==='Home'?primary:e.key==='End'?purge:e.target===primary?purge:primary).focus();
    }
  };
  box.append(trigger,actions);
  return box;
}
function render(s){
  if(s.jobs){
    if(!catalogStarted&&typeof s.offline==='boolean'){
      catalogStarted=true;
      for(const k of ['agy','codex']){
        if(s.offline){
          Object.assign(catalogs[k],{offline:true,error:'离线模式'});
          drawPicker('model',k);drawPicker('resume',k);
        }else loadCatalog(k,false);
      }
    }
    for(const k of ['agy','codex']){
      const c=catalogs[k];
      if(c.at&&!c.loading&&!c.error&&Date.now()-c.at>=300000&&c.expired!==c.at){
        c.expired=c.at;drawPicker('model',k);drawPicker('resume',k);
      }
    }
    const show=!!selected&&selected===s.id;
    $('compose').hidden=show;$('detail').hidden=!show;
    $('notice').textContent=s.blocked?'队列已暂停，请手动继续等待额度的任务。':s.busy?'任务执行中，新任务将按顺序排队。':'';
    const sig=JSON.stringify([selected,s.jobs,s.trash]);
    if(sig!==lastList){
      $('job-total').textContent=String(s.jobs.length);
      closeJobMenu(true);
      const moreId=document.activeElement?.moreId;
      const focusId=document.activeElement?.jobId;
      lastList=sig;$('jobs').replaceChildren();
      for(const j of s.jobs){
        const b=node('button','',selected===j.id?'selected':'');
        const running=/^(准备中|Antigravity ·|Codex ·)/.test(j.phase);
        const kind=running?'running':j.phase==='排队中'?'queued':
          /暂停|等待额度/.test(j.phase)?'paused':/需处理|失败|未通过/.test(j.phase)?'attention':'';
        const meta=node('small','','job-meta'),created=new Date(j.created);
        const date=node('time',created.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}));
        date.title=created.toLocaleString('zh-CN');
        const status=node('span',running?'运行中':j.phase,'board-chip '+kind);
        status.title=j.phase;b.title=j.title+' · '+j.phase;b.jobId=j.id;
        b.setAttribute?.('aria-current',selected===j.id?'true':'false');
        meta.append(status,date);
        b.append(node('span',j.title,'job-title'),meta);
        b.onclick=()=>{if(pending)return;selected=j.id;$('detail').hidden=true;return api('state',{id:j.id})};
        {
          const row=node('div','','history-row'),remove=node('button','归档','remove-job');
          remove.type='button';remove.disabled=!!j.protected;
          remove.title=j.protected?'请先停止任务或取消排队':'移至归档室，保留项目和成果';
          remove.setAttribute?.('aria-label','归档任务 '+j.title);
          remove.onclick=()=>{
            if(pending||remove.disabled)return;
            if(confirm('确认归档“'+j.title+'”？\n可在归档室取消归档。不会删除原项目、项目副本或成果目录。'))
              return api('archive',{recordId:j.id,revision:j.revision,confirm:true});
          };
          row.append(b,historyActions(j,false,remove));$('jobs').append(row);
        }
        if(moreId===j.id)b.nextElementSibling.firstChild.focus({preventScroll:true});
        if(focusId===j.id)b.focus({preventScroll:true});
      }
      const trash=s.trash||[];
      if(!trash.length)$('recycle').open=false;
      $('recycle-label').textContent='归档室（'+trash.length+'）';
      $('recycled').replaceChildren();
      for(const j of trash){
        const row=node('div','','row'),restore=node('button','取消归档');
        restore.type='button';restore.setAttribute?.('aria-label','取消归档 '+j.title);
        restore.onclick=()=>api('restore',{recordId:j.id,revision:j.revision});
        row.append(node('span',j.title+' · '+j.phase),historyActions(j,true,restore));
        $('recycled').append(row);
        if(moreId===j.id)row.querySelector('.job-more').focus({preventScroll:true});
      }
    }
    const text=s.title||'';
    if(s.id!==lastTitleId){lastTitleId=s.id||'';titleExpanded=false}
    $('title').textContent=text;
    syncTitleToggle(text);
    const summary=k=>(s.models?.[k]||'当前配置')+(s.models?.[k+'Effort']?' / '+s.models[k+'Effort']:'');
    const refTag=s.sourceMode==='reference'&&s.source?`　引用只读源：${s.source}`:'';
    $('model-info').textContent='Gemini · '+summary('agy')+'　Codex · '+summary('codex')+'　已完成至 '+(s.lastCompleted||'尚未完成首阶段')+refTag;
    $('resume-options').hidden=!s.paused||s.running;
    if(s.paused&&!s.running&&editing!==s.id){
      editing=s.id;
      for(const k of ['agy','codex'])drawPicker('resume',k,s.models[k],s.models[k+'Effort']||'');
    }
    if(!s.paused)editing='';
    $('pause').hidden=!s.running;
    $('start').textContent=s.busy?'加入队列':'开始协作';
  }
  if(s.version)$('ver').textContent='本机控制台 · v'+s.version;
  currentProjectDir=s.projectDir||'';
  for(const name of ['codex','agy']){
    const detail=s.toolDetails?.[name],txt=s.tools?.[name]||'检测中';
    $(name).textContent=txt;
    const warn=!detail?.ok||detail?.auth!=='ok'||['未检测到','启动失败'].includes(txt);
    $(name).className=warn?'status-warn':'status-ok';
    const dot=$(name+'-dot');
    if(dot)dot.className='status-dot '+(warn?'warn':'ok');
  }
  $('agy-desk').textContent=s.desktop?.agy?'桌面端已就绪':'';
  $('codex-desk').textContent=s.desktop?.codex?'桌面端已就绪':'';
  for(const name of ['start','demo','detect','rounds','timeout','confirm','task','example','source','pick','use-last','source-mode','include-files','browse-source'])
    if($(name))$(name).disabled=s.jobs?(name==='detect'&&s.busy):s.running;
  if(s.offline)for(const name of ['start','detect','pick','confirm','source-mode','include-files','browse-source'])if($(name))$(name).disabled=true;
  syncRefMode(s);
  $('use-last').hidden=!!s.jobs||!s.projectDir;
  $('stop').disabled=$('pause').disabled=!s.running||s.phase==='正在停止';
  if((s.paused||s.phase==='排队中')&&!s.running)$('stop').disabled=false;
  $('pause').onclick=()=>api('pause',{paused:!s.paused});
  $('folder').disabled=!s.dir;
  $('continue-btn').disabled=s.running||!s.projectDir;
  $('open-agy').disabled=!s.projectDir||!s.desktop?.agy;
  $('open-codex').disabled=!s.projectDir||!s.desktop?.codex;
  $('pause').textContent=s.paused?'继续':'阶段后暂停';
  const viewing=!s.jobs||selected===s.id;
  const active=viewing&&s.running&&!s.paused?
    (/· 规划$/.test(s.phase)?'plan':/^Codex ·/.test(s.phase)?'work':/^Antigravity ·/.test(s.phase)?'review':''):'';
  const finished=viewing&&['审查通过','演示结束'].includes(s.phase);
  const doneSet=new Set(
    finished?['plan','work','review']:
    active==='review'?['plan','work']:
    active==='work'?['plan']:
    viewing&&s.paused?(/独立审查|审查/.test(s.lastCompleted||'')?['plan','work','review']:/开发|测试/.test(s.lastCompleted||'')?['plan','work']:/规划/.test(s.lastCompleted||'')?['plan']:[]):[]
  );
  const pausedStep=viewing&&s.paused&&!finished?
    (!doneSet.has('plan')?'plan':!doneSet.has('work')?'work':'review'):'';
  const wf=$('workflow');
  if(wf?.dataset){
    wf.dataset.step=active||pausedStep||'';
    wf.dataset.state=active?'running':pausedStep?'paused':finished?'done':'idle';
  }
  for(const step of ['plan','work','review']){
    const item=$('flow-'+step),tag=$('flow-'+step+'-tag');
    const cls=['flow-step'];
    let label='待开始';
    if(step===active){cls.push('active');label='进行中'}
    else if(doneSet.has(step)){cls.push('done');label='已完成'}
    else if(step===pausedStep){cls.push('paused');label='已暂停'}
    item.className=cls.join(' ');
    item.setAttribute?.('aria-current',step===active?'step':'false');
    if(tag)tag.textContent=label;
  }
  const l1=$('flow-link-1'),l2=$('flow-link-2');
  if(l1)l1.className='flow-link'+(doneSet.has('plan')?' done':active==='plan'?' active':'');
  if(l2)l2.className='flow-link'+(doneSet.has('work')?' done':active==='work'?' active':'');
  $('stage').textContent=(s.demo?'模拟 · ':'')+s.phase+(s.paused&&s.phase!=='已暂停'?'（即将暂停）':'');
  $('count').textContent=s.limit?s.calls+' / '+s.limit+' 次':'';
  $('progress').value=['审查通过','演示结束'].includes(s.phase)?1:Math.min(1,s.calls/(s.limit||1));
  $('stage-fill').style.translate=(100*($('progress').value-1))+'% 0';
  const t=s.start?Math.max(0,Math.floor(((s.end||Date.now())-s.start)/1000)):0;
  $('clock').textContent=[Math.floor(t/60),t%60].map(n=>('0'+n).slice(-Math.max(2,String(n).length))).join(':');
  $('dir').textContent=s.projectDir?'项目成品目录  '+s.projectDir:(s.dir?'结果目录  '+s.dir:'');

  renderChanges(s.changes);
  renderHistory(s.jobs?s.history.filter(x=>!x.jobId):s.history,s.running,s.desktop);

  const box=$('feed');
  const nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<70;
  const liveKey=s.live?`${s.live.who}:${s.live.phase}:${s.live.status}:${s.live.preview}`:'';
  const stamp=`${s.id}-${s.start}-${s.events.length}-${liveKey}`;
  if(stamp===lastStamp)return;
  lastStamp=stamp;

  if(!s.events.length&&!s.live){
    box.replaceChildren();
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
    const title=node('b',({agy:'Antigravity · ',codex:'Codex · '})[s.live.who]+s.live.phase,'agent-progress-loading-text');
    const left=node('span');left.append(node('span','','pulse'),title);
    head.append(left,node('small','实时进行中'));
    lv.append(head,node('small',s.live.status));
    if(s.live.preview)lv.append(node('pre',s.live.preview));
    box.append(lv);
  }
  if(nearBottom)box.scrollTop=box.scrollHeight;
}

async function api(action,body={}){
  if(pending)return;
  if(action==='start'||action==='resume'){
    try{body.models=models(action==='start'?'model':'resume')}catch(e){$('error').textContent=e.message;return}
    if(action==='start'&&!body.models.agy&&!body.models.codex)delete body.models;
  }
  pending=action!=='state';
  if(selected&&action!=='start'&&action!=='pick')body.id=selected;
  if(action==='start'&&typeof crypto!=='undefined'){
    body.requestId=crypto.randomUUID().replaceAll('-','');

  }
  const seq=++version;
  try{
    const request=route=>fetch('/'+route,{method:'POST',headers:{'X-DuoRun':key||'','Content-Type':'application/json'},body:JSON.stringify(body)});
    let r=await request(action),s=await r.json(),outcome='';
    if(action==='purge-preview'&&r.ok){
      $('purge-status').textContent='';
      if(!confirm('彻底删除“'+s.title+'”？此操作不可恢复。\n\n删除任务记录（含历史和续跑进度）。\n'+s.note+'\n\n不会删除原项目。是否继续？'))return;
      if(!confirm('最后确认：永久删除“'+s.title+'”的任务记录'+(s.files?'和上述专属文件':'，保留全部项目和成果文件')+'？无法撤销。'))return;
      outcome=s.files?'已彻底删除任务记录和专属文件。':'已删除任务记录。'+s.note;
      action='purge';body.ticket=s.ticket;body.confirm=true;
      r=await request(action);s=await r.json();
    }
    if(!r.ok){
      if(r.status===403)authBlocked=true;
      throw Error(s.error||'请求失败');
    }
    authBlocked=false;
    if(action==='pick'){if(s.path)useProjectAsSource(s.path);return}
    if(action==='start'&&!body.demo)$('confirm').checked=false;
    if(seq===version){
      if((action==='archive'||action==='purge')&&selected===body.recordId){
        selected='';editing='';$('confirm').checked=false;
      }
      if(action==='start')selected=s.id||'';
      render(s);
      if(action!=='state')$('purge-status').textContent=outcome;
    }
    if(action!=='state'||$('error').textContent.startsWith('连接中断'))$('error').textContent='';
  }catch(e){
    $('error').textContent=e instanceof TypeError?'连接中断，请检查启动窗口是否仍在运行。':e.message;
  }finally{if(action!=='state')pending=false}
}

$('new-job').onclick=()=>{if(pending)return;compose();$('source').value='';$('task').value='';updateCharCount();$('task').focus()};
$('resume').onclick=()=>api('resume');
$('task').oninput=updateCharCount;
$('source').oninput=()=>{$('confirm').checked=false};
$('source').onchange=()=>{$('source').value=cleanPath($('source').value)};
if($('source-mode'))$('source-mode').onchange=()=>syncRefMode();
if($('browse-source'))$('browse-source').onclick=()=>loadSourceBrowser('');
if($('title-toggle'))$('title-toggle').onclick=()=>{titleExpanded=!titleExpanded;syncTitleToggle($('title').textContent||'')};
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
  sourceMode:$('source-mode')?.value||'copy',
  includeFiles:parseIncludeFiles(),
  rounds:+$('rounds').value,
  timeoutMin:+$('timeout').value,
  confirm:$('confirm').checked
});
$('demo').onclick=()=>api('start',{demo:true});
$('pick').onclick=()=>api('pick',{initial:cleanPath($('source').value)});
$('folder').onclick=()=>api('open');
$('open-agy').onclick=()=>api('open-agy');
$('open-codex').onclick=()=>api('open-codex');
for(const action of ['stop','detect'])$(action).onclick=()=>api(action);

async function poll(){
  if(polling||authBlocked)return;
  polling=true;await api('state');polling=false;
}
initTheme();
updateCharCount();
poll();setInterval(poll,1000);
