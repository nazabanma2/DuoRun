'use strict';
// Unit tests for ui.js with in-memory elements and responses. No browser,
// server, network or installed CLI is involved.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../app/ui','ui.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../app/ui','index.html'),'utf8');
const idle={phase:'就绪',running:false,paused:false,events:[],history:[],changes:{total:0}};

test('本机连接随实际协作方交接，暂停、停止和结束时还原',async()=>{
  const {el,context}=await client();
  const panel=el.connections;
  assert.equal(panel.dataset.agent,'');
  for(const [phase,agent,label] of [['Antigravity · 规划','agy','规划'],['Codex · 开发与测试','codex','开发'],['Antigravity · 独立审查','agy','审查'],['Codex · 返修 1','codex','返修'],['Antigravity · 复审 1','agy','复审']]){
    context.render({...idle,phase,running:true});
    assert.equal(panel.dataset.agent,agent);
    assert.equal(panel.dataset.direction,/审查|复审/.test(label)?'up':'down');
    assert.ok(el['connection-stage'].textContent.includes(label));
  }
  for(const phase of ['已暂停','正在停止','等待额度','排队中','审查通过']){
    context.render({...idle,phase,running:phase==='正在停止'});
    assert.equal(panel.dataset.agent,'');
    assert.equal(el['connection-stage'].textContent,'');
  }
});

test('浏览历史不影响正在运行的连接动效，排队任务不会抢占',async()=>{
  const {context,el}=await client();
  const jobs=['排队中','已暂停','Codex · 开发与测试'].map((phase,i)=>({phase,id:String(i),title:'demo',created:1}));
  context.render({...idle,id:'1',phase:'已暂停',jobs,busy:true});
  assert.equal(el.connections.dataset.agent,'codex');
  context.render({...idle,jobs,busy:false});
  assert.equal(el.connections.dataset.agent,'');
});

test('任务中心随文档滚动，长历史局部滚动，实时预览不重建之前的命令',async()=>{
  const sidebar=html.match(/\naside\{([^}]+)\}/)[1];
  assert.doesNotMatch(sidebar,/sticky|overflow:auto|max-height/);
  assert.match(html,/\.topbar\{[^}]*position:sticky;top:0/);
  assert.doesNotMatch(html,/\.topbar,main\{position:relative/);
  assert.match(html,/#jobs\{[^}]*max-height:[^}]*overflow:auto/);
  assert.match(html,/@keyframes relayTravel/);
  assert.match(html,/@media\(prefers-reduced-motion:reduce\)[\s\S]*animation:relaySoft/);
  assert.match(html,/class="seam-svg" viewBox="0 0 238 36"/);
  assert.match(html,/id="seamStreamGrad" gradientUnits="userSpaceOnUse"/);
  assert.match(html,/class="seam-node"/);
  assert.doesNotMatch(html,/seam-bus|seam-telemetry|seam-wave/);
  const {context,el}=await client();
  const s={...idle,running:true,events:[{who:'codex',phase:'开发',text:'记录',commands:[{command:'npm test',code:0}]}],live:{who:'agy',phase:'审查',status:'检查'}};
  context.render(s);
  const first=el.feed.children[0];
  context.render({...s,live:{...s.live,preview:'下一行'}});
  assert.equal(el.feed.children[0],first);
  assert.equal(el.feed.children.at(-1).children.at(-1).textContent,'下一行');
});
function element(){
  const data={};
  return {value:'',checked:false,textContent:'',style:{},children:[],
    get dataset(){return data},
    append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},focus(){}};
}
async function client(response=()=>idle){
  const el=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],element()]));
  const requests=[],storage={};
  const context=vm.createContext({
    document:{getElementById:id=>el[id],createElement:element},
    location:{hash:'#test-only'},history:{replaceState(){}},sessionStorage:storage,
    setInterval(){},
    fetch:async(url,options)=>{
      requests.push({url,body:JSON.parse(options.body)});
      const data=response(url);
      return {ok:!data.error,status:data.error?403:200,json:async()=>data};
    }
  });
  vm.runInContext(code,context,{filename:'ui.js'});
  await new Promise(resolve=>setImmediate(resolve));
  return {el,requests,context};
}

test('更换项目或成功提交任务后清除上次授权',async()=>{
  const {el,context}=await client(url=>url==='/pick'?{path:'fixture-b'}:idle);
  el.confirm.checked=true;
  context.useProjectAsSource('fixture-a');
  assert.equal(el.confirm.checked,false);
  el.confirm.checked=true;
  await el.pick.onclick();
  assert.equal(el.source.value,'fixture-b');
  assert.equal(el.confirm.checked,false);
  el.confirm.checked=true;
  el.source.value='fixture-c';
  el.source.oninput();
  assert.equal(el.confirm.checked,false);
  el.confirm.checked=true;
  await el.start.onclick();
  assert.equal(el.confirm.checked,false);
});

test('暂停与停止状态、离线演示和令牌失效后的轮询',async()=>{
  const {el,context,requests}=await client();
  context.render({...idle,running:true,paused:true,phase:'已暂停'});
  assert.equal(el.pause.textContent,'继续');
  await el.pause.onclick();
  assert.deepEqual(requests.at(-1),{url:'/pause',body:{paused:false}});
  context.render({...idle,running:true,paused:true,phase:'已暂停'});
  assert.equal(el.stop.disabled,false);
  assert.equal(el.start.disabled,true);
  context.render({...idle,running:true,phase:'正在停止'});
  assert.equal(el.pause.disabled,true);
  assert.equal(el.stop.disabled,true);
  context.render({...idle,offline:true});
  assert.equal(el.start.disabled,true);
  assert.equal(el.demo.disabled,false);
  await el.demo.onclick();
  assert.deepEqual(requests.at(-1),{url:'/start',body:{demo:true}});
  const denied=await client(()=>({error:'访问令牌失效'}));
  await denied.context.poll();
  assert.equal(denied.requests.length,1);
  assert.equal(denied.el.error.textContent,'访问令牌失效');
});

test('展示命令用纯文本，历史区随桌面端检测结果刷新',async()=>{
  const {context,el}=await client();
  const state={...idle,start:1,events:[{who:'codex',phase:'开发',time:'12:00',text:'<b>fixture</b>',commands:[{code:0,command:'node --test',tail:'1 passed'}]}],
    history:[{name:'old',taskSummary:'项目',phase:'已完成',projectDir:'old/project',time:'12:00',changesTotal:1}]};
  context.render(state);
  assert.equal(el.feed.children[0].children[1].textContent,'<b>fixture</b>');
  const buttons=()=>el['history-list'].children[0].children[1].children.map(b=>b.textContent);
  assert.deepEqual(buttons(),['继续','目录']);
  context.render({...state,desktop:{agy:true,codex:true}});
  assert.deepEqual(buttons(),['继续','A','C','目录']);
});

test('侧栏切换只读对应任务，空队列记录不会遗留前一个任务的日志',async()=>{
  const jobs=[{id:'a',title:'第一项',phase:'已暂停'},{id:'b',title:'第二项',phase:'排队中'}];
  let id='a';
  const {el,requests}=await client(()=>({...idle,jobs,id,models:{agy:'gemini-pro',codex:''},
    paused:id==='a',title:id,events:id==='a'?[{who:'system',phase:'规划',text:'仅第一项'}]:[]}));
  await el.jobs.children[0].children[0].onclick();
  assert.equal(el.detail.hidden,false);
  assert.equal(el.feed.children[0].children[1].textContent,'仅第一项');
  assert.equal(el['resume-agy'].value,'gemini-pro');
  id='b';await el.jobs.children[1].children[0].onclick();
  assert.equal(el.title.textContent,'b');
  assert.equal(el.feed.children.length,0);
  assert.equal(el['resume-options'].hidden,true);
  assert.ok(requests.every(x=>x.url==='/state'));
  assert.deepEqual(requests.at(-1).body,{id:'b'});
});

test('新建和续跑均为下拉框，刷新保留旧 ID，另一侧失败不改变选择',async()=>{
  let newer=false;
  const {el,context,requests}=await client(url=>url==='/models'?{items:[{id:newer?'new':'prior',name:'名称'}],at:Date.now()}:idle);
  for(const prefix of ['model','resume'])for(const k of ['agy','codex'])
    assert.ok(html.includes('<select id="'+prefix+'-'+k+'"'));
  await el['model-agy-refresh'].onclick();
  assert.equal(el['model-agy'].children[1].value,'prior');
  el['model-agy'].value='prior';
  context.render({...idle,jobs:[],id:'saved',paused:true,models:{agy:'prior',codex:'old'}});
  newer=true;await el['resume-agy-refresh'].onclick();
  for(const prefix of ['model','resume']){
    assert.equal(el[prefix+'-agy'].value,'prior');
    assert.match(el[prefix+'-agy-status'].textContent,/未列出/);
  }
  context.fetch=async()=>{throw Error('private')};
  await el['resume-codex-refresh'].onclick();
  assert.match(el['resume-codex-status'].textContent,/查询失败/);
  assert.equal(el['resume-codex'].value,'old');
  assert.equal(el['model-agy'].value,'prior');
  assert.ok(requests.every(r=>['/state','/models'].includes(r.url)));
});

test('模型和思考程度相邻，切换清空，旧任务映射精确 ID，默认不猜档位',async()=>{
  const items=[{id:'a-high',name:'A (High)',family:{stem:'a',name:'A',level:'high'}},
    {id:'a-low',name:'A (Low)',family:{stem:'a',name:'A',level:'low'}},
    {id:'plain',name:'Plain'},{id:'cx',name:'CX',efforts:['medium','high']}];
  const {el,context,requests}=await client(url=>url==='/models'?{items,at:Date.now()}:idle);
  for(const k of ['agy','codex']){
    await el['model-'+k+'-refresh'].onclick();
    for(const prefix of ['model','resume']){
      const base=prefix+'-'+k;
      assert.ok(html.includes('<div class="model-pair"><select id="'+base+'"><option value="">沿用 CLI 设置</option></select><label>思考程度<select id="'+base+'-effort"'));
      assert.equal(el[base+'-effort'].disabled,true);
    }
  }
  const change=(id,value)=>{el[id].value=value;el[id].onchange()};
  assert.equal(el['model-agy'].children.length,4);
  change('model-agy','@a');
  assert.throws(()=>context.models('model'),/明确选择/);
  change('model-agy-effort','low');
  assert.equal(context.models('model').agy,'a-low');
  change('model-codex','cx');
  assert.deepEqual(el['model-codex-effort'].children.map(x=>x.value),['','medium','high']);
  change('model-codex-effort','medium');
  assert.equal(context.models('model').codexEffort,'medium');
  change('model-codex','plain');
  assert.equal(el['model-codex-effort'].value,'');
  assert.equal(el['model-codex-effort'].disabled,true);
  context.render({...idle,jobs:[],id:'saved',paused:true,models:{agy:'a-high',codex:'cx'}});
  assert.equal(el['resume-agy-effort'].value,'high');
  assert.equal(context.models('resume').agy,'a-high');
  change('resume-agy','');change('resume-codex','');
  await el.resume.onclick();
  assert.deepEqual(requests.at(-1).body.models,{agy:'',codex:''});
});

test('历史行归档，取消不请求，确认后切回新建，可从归档室恢复',async()=>{
  const job={id:'a',title:'测试',phase:'已暂停',revision:'v1'};
  const state={...idle,id:'a',jobs:[job],trash:[]};
  const {el,context,requests}=await client(url=>url==='/archive'?{...idle,jobs:[],trash:[job]}:state);
  const row=()=>[el.jobs.children[0].children[0],el.jobs.children[0].children[1].children[1].children[0]];
  await row()[0].onclick();
  context.confirm=message=>{assert.match(message,/不会删除原项目/);return false};
  const n=requests.length;
  await row()[1].onclick();
  assert.equal(requests.length,n);assert.equal(el.detail.hidden,false);
  context.confirm=()=>true;
  await row()[1].onclick();
  assert.deepEqual(requests.at(-1),{url:'/archive',body:{id:'a',recordId:'a',revision:'v1',confirm:true}});
  assert.equal(el.detail.hidden,true);assert.equal(el.compose.hidden,false);
  assert.match(html,/<details id="recycle"><summary id="recycle-label">归档室/);
  assert.equal(el['recycle-label'].textContent,'归档室（1）');
  assert.ok(!el.recycle.open);
  el.recycle.open=true;
  assert.equal(el.recycled.children[0].children[1].children[1].children[0].textContent,'取消归档');
  await el.recycled.children[0].children[1].children[1].children[0].onclick();
  assert.equal(requests.at(-1).url,'/restore');assert.equal(el.recycle.open,false);assert.equal(el['recycle-label'].textContent,'归档室（0）');
  context.render({...state,jobs:[{...job,protected:true}]});
  assert.equal(row()[1].textContent,'归档');assert.equal(row()[1].disabled,true);
});

test('彻底删除两次确认，取消不执行，归档和普通列表都可预览',async()=>{
  const job={id:'a',title:'测试',phase:'已停止',revision:'v1'};
  const state={...idle,jobs:[job],trash:[{...job,id:'b'}]};
  const {el,context,requests}=await client(url=>url==='/purge-preview'?{title:'测试',ticket:'once',files:false,note:'保留文件'}:state);
  const button=el.jobs.children[0].children[1].children[1].children[1];
  let count=0;context.confirm=()=>++count===1;
  await button.onclick();assert.equal(count,2);assert.equal(requests.at(-1).url,'/purge-preview');
  context.confirm=()=>true;
  await el.recycled.children[0].children[1].children[1].children[1].onclick();
  assert.equal(requests.at(-1).url,'/purge');
  assert.deepEqual(requests.at(-1).body,{recordId:'b',revision:'v1',archived:true,confirm:true,ticket:'once'});
  assert.match(el['purge-status'].textContent,/保留文件/);
});

test('历史和归档始终展示更多操作，受保护项说明原因',async()=>{
  const job={id:'a',title:'示例',phase:'排队中',revision:'1',protected:true};
  const {el}=await client(()=>({...idle,jobs:[job],trash:[{...job,id:'b',revision:''}]}));
  for(const list of [el.jobs,el.recycled]){
    const [trigger,menu]=list.children[0].children[1].children;
    assert.equal(trigger.textContent,'⋯');assert.equal(menu.hidden,true);
    assert.equal(menu.children[1].textContent,'彻底删除');
    assert.ok(menu.children[0].disabled&&menu.children[1].disabled);
    assert.match(menu.children[2].textContent,/取消排队|记录版本/);
  }
});

test('iOS 外观切换与 BoardUI 组件标记在无浏览器 API 时安全工作',async()=>{
  assert.match(html,/id="theme-switch"/);
  assert.match(html,/id="confirm" class="board-switch"/);
  assert.match(html,/class="status-dot" id="agy-dot"/);
  assert.match(html,/class="board-rail"/);
  assert.match(html,/<svg width="36" height="36" viewBox="0 0 36 36"/);
  const {el,context}=await client();
  const btns=['light','dark','auto'].map(t=>({dataset:{theme:t},attrs:{},setAttribute(k,v){this.attrs[k]=v}}));
  el['theme-switch'].children=btns;
  let dark=false;
  context.document.documentElement={classList:{toggle:(cls,force)=>{if(cls==='dark')dark=force}}};
  context.matchMedia=()=>({matches:true});
  context.applyTheme('dark');
  assert.equal(dark,true);
  assert.equal(btns[1].dataset.selected,'true');
  assert.equal(btns[1].attrs['aria-checked'],'true');
  context.applyTheme('light');
  assert.equal(dark,false);
  assert.equal(btns[0].dataset.selected,'true');
  context.applyTheme('auto');
  assert.equal(dark,true);
  assert.equal(btns[2].dataset.selected,'true');
  context.render({...idle,tools:{agy:'已就绪',codex:'未检测到'},toolDetails:{agy:{ok:true,auth:'ok'},codex:{ok:false}}});
  assert.equal(el['agy-dot'].className,'status-dot ok');
  assert.equal(el['codex-dot'].className,'status-dot warn');
});

test('顶部协作流程条准确联动规划、开发、审查、完成与暂停动效状态',async()=>{
  const {el,context}=await client();
  context.render({...idle,running:true,phase:'Antigravity · 规划'});
  assert.equal(el.workflow.dataset.step,'plan');
  assert.equal(el.workflow.dataset.state,'running');
  assert.equal(el['flow-plan'].className,'flow-step active');
  assert.equal(el['flow-plan-tag'].textContent,'进行中');
  assert.equal(el['flow-link-1'].className,'flow-link active');
  assert.equal(el['flow-work'].className,'flow-step');
  context.render({...idle,running:true,phase:'Codex · 开发'});
  assert.equal(el.workflow.dataset.step,'work');
  assert.equal(el['flow-plan'].className,'flow-step done');
  assert.equal(el['flow-plan-tag'].textContent,'已完成');
  assert.equal(el['flow-link-1'].className,'flow-link done');
  assert.equal(el['flow-work'].className,'flow-step active');
  assert.equal(el['flow-work-tag'].textContent,'进行中');
  assert.equal(el['flow-link-2'].className,'flow-link active');
  context.render({...idle,running:true,phase:'Antigravity · 审查'});
  assert.equal(el.workflow.dataset.step,'review');
  assert.equal(el['flow-plan'].className,'flow-step done');
  assert.equal(el['flow-work'].className,'flow-step done');
  assert.equal(el['flow-link-2'].className,'flow-link done');
  assert.equal(el['flow-review'].className,'flow-step active');
  assert.equal(el['flow-review-tag'].textContent,'进行中');
  context.render({...idle,running:false,phase:'审查通过'});
  assert.equal(el.workflow.dataset.state,'done');
  assert.equal(el['flow-review'].className,'flow-step done');
  assert.equal(el['flow-review-tag'].textContent,'已完成');
  context.render({...idle,running:false,paused:true,phase:'已暂停',lastCompleted:'规划'});
  assert.equal(el.workflow.dataset.step,'work');
  assert.equal(el.workflow.dataset.state,'paused');
  assert.equal(el['flow-plan'].className,'flow-step done');
  assert.equal(el['flow-work'].className,'flow-step paused');
  assert.equal(el['flow-work-tag'].textContent,'已暂停');
  context.compose();
  assert.equal(el.workflow.dataset.step,'');
  assert.equal(el.workflow.dataset.state,'idle');
  assert.equal(el['flow-plan-tag'].textContent,'待开始');
  assert.equal(el['flow-link-1'].className,'flow-link');
});

test('项目路径输入框支持粘贴带引号地址并在浏览时作为初始目录',async()=>{
  const {el,requests}=await client(url=>url==='/pick'?{path:'D:\\Projects\\Picked'}:idle);
  el.source.value='  "D:\\Projects\\MyApp"  ';
  el.source.onchange();
  assert.equal(el.source.value,'D:\\Projects\\MyApp');
  el.source.value='"D:\\Projects\\Quoted"';
  await el.pick.onclick();
  assert.deepEqual(requests.at(-1),{url:'/pick',body:{initial:'D:\\Projects\\Quoted'}});
  assert.equal(el.source.value,'D:\\Projects\\Picked');
});

test('任务详情头默认收起长任务目标，支持展开收起并随切换重置',async()=>{
  const {el,context}=await client();
  context.render({...idle,jobs:[],id:'short',title:'短任务目标'});
  assert.equal(el['title-toggle'].hidden,true);
  assert.equal(el.title.className,'');
  const longText='在很长的项目路径上推进一轮实验\n1. 先只读查看题目规则、数据说明、实验记录与现有代码，确认评分指标与基线。\n2. 仅保留有验证提升的改动。';
  context.render({...idle,jobs:[],id:'long',title:longText});
  assert.equal(el['title-toggle'].hidden,false);
  assert.equal(el['title-toggle'].textContent,'展开全文');
  assert.equal(el.title.className,'');
  el['title-toggle'].onclick();
  assert.equal(el.title.className,'expanded');
  assert.equal(el['title-toggle'].textContent,'收起');
  el['title-toggle'].onclick();
  assert.equal(el.title.className,'');
  assert.equal(el['title-toggle'].textContent,'展开全文');
  el['title-toggle'].onclick();
  assert.equal(el.title.className,'expanded');
  context.render({...idle,jobs:[],id:'other',title:longText});
  assert.equal(el.title.className,'');
  assert.equal(el['title-toggle'].textContent,'展开全文');
});

test('工作模式切换、按需带入文件传参及只读能力缺失提示',async()=>{
  const {el,context,requests}=await client();
  el['source-mode'].children=[{disabled:false},{disabled:false}];
  el['source-mode'].value='reference';
  el['source-mode'].onchange();
  assert.equal(el['ref-files-box'].hidden,false);
  el['include-files'].value='baseline.py\n\ndocs/exp1.md\nbaseline.py';
  el.source.value='D:\\BigProject';
  el.task.value='分析实验';
  el.confirm.checked=true;
  await el.start.onclick();
  assert.equal(requests.at(-1).body.sourceMode,'reference');
  assert.deepEqual(requests.at(-1).body.includeFiles,['baseline.py','docs/exp1.md']);
  context.render({...idle,toolDetails:{agy:{ok:true,auth:'ok',refReadOnly:true},codex:{ok:true,auth:'ok',refReadOnly:false,refReason:'缺少受限沙箱'}}});
  assert.equal(el['source-mode'].children[1].disabled,true);
  assert.match(el['ref-mode-hint'].textContent,/缺少受限沙箱/);
});

test('Markdown 渲染、命令失败计数折叠、返修回传旁白、预设与额度渲染',async()=>{
  const {el,context}=await client();
  context.render({...idle,running:true,phase:'Codex · 返修 1',
    events:[{who:'agy',phase:'审查',time:'12:00',text:'### 问题\n- 缺少 **边界** 用例 `x=0`\n```js\nassert(1)\n```',
      commands:[{code:0,command:'node -v',tail:'v24'},{code:1,command:'node --test',tail:'1 failed'}]}]});
  assert.equal(el['flow-link-2'].className,'flow-link returning');
  assert.match(el['flow-narration'].textContent,/返修/);
  const md=el.feed.children[0].children[1];
  assert.equal(md.className,'md-body');
  assert.equal(md.children[0].children[0],'问题');
  const cmdGroup=el.feed.children[0].children[2];
  assert.equal(cmdGroup.className,'cmd-group');
  assert.match(cmdGroup.children[0].children[1].textContent,/1 条失败/);
  context.renderQuotaBar('agy',20,'5h/周 剩余 20%');
  assert.equal(el['agy-quota'].textContent,'5h/周 剩余 20%');
  assert.equal(el['agy-quota-fill'].className,'quota-fill warn');
  assert.equal(el['agy-quota-fill'].style.width,'20%');
  assert.ok(html.includes('data-preset="ml"')&&html.includes('id="cmd-palette"'));
  context.openPalette();
  assert.equal(el['cmd-palette'].hidden,false);
  context.drawPalette('额度');
  assert.equal(el['cmd-list'].children.length,1);
  assert.ok(html.includes('id="bg-wave"')&&html.includes('id="cursor-glow"')&&html.includes('bg-aurora')&&html.includes('rbSheen'));
  assert.ok(html.includes('class="brand-logo"')&&html.includes('alt="Gemini"')&&html.includes('alt="Codex"')&&html.includes('data:image/png;base64,'));
  assert.doesNotThrow(()=>context.initAmbientMotion());
  let rafCalled=0;
  const listeners={};
  const glowClasses=new Set();
  const origMatchMedia=context.matchMedia;
  const origRaf=context.requestAnimationFrame;
  const origGetContext=el['bg-wave'].getContext;
  const origDocListen=context.document.addEventListener;
  const origGlowClassList=el['cursor-glow'].classList;
  const origGlowSetProp=el['cursor-glow'].style.setProperty;
  el['bg-wave'].getContext=()=>({setTransform(){},clearRect(){},beginPath(){},moveTo(){},arc(){},fill(){}});
  el['cursor-glow'].classList={add:c=>glowClasses.add(c),remove:c=>glowClasses.delete(c)};
  el['cursor-glow'].style.setProperty=(k,v)=>{el['cursor-glow'].style[k]=v};
  context.document.addEventListener=(ev,fn)=>{listeners[ev]=fn};
  context.matchMedia=()=>({matches:true});
  context.requestAnimationFrame=()=>{rafCalled++;return rafCalled};
  try{
    context.initAmbientMotion();
    assert.ok(rafCalled>0,'#bg-wave animation should run even when OS reduced-motion is enabled');
    assert.equal(typeof listeners.pointermove,'function');
    listeners.pointermove({clientX:320,clientY:180});
    assert.equal(el['cursor-glow'].style['--cursor-x'],'320px');
    assert.equal(el['cursor-glow'].style['--cursor-y'],'180px');
    assert.ok(glowClasses.has('active'));
    listeners.pointerleave();
    assert.ok(!glowClasses.has('active'));
  }finally{
    el['bg-wave'].getContext=origGetContext;
    el['cursor-glow'].classList=origGlowClassList;
    el['cursor-glow'].style.setProperty=origGlowSetProp;
    context.document.addEventListener=origDocListen;
    context.matchMedia=origMatchMedia;
    context.requestAnimationFrame=origRaf;
  }
});

test('UI/UX 可访问性与交互反馈：焦点偏移、预设态、字数阈值、命令面板空态与焦点还原',async()=>{
  assert.match(html,/html\{scroll-padding-top:84px\}/);
  assert.match(html,/--text-muted:#636366/);
  assert.match(html,/--indigo-text:#9E9CFF/);
  assert.match(html,/<label for="task">任务目标<\/label>/);
  assert.doesNotMatch(code,/📁/);
  const {el,context}=await client();
  const presetBtns=['dev','ml'].map(k=>{
    const attrs={};
    return {dataset:{preset:k},attrs,setAttribute(a,v){attrs[a]=v}};
  });
  el['preset-bar'].children=presetBtns;
  context.syncPresetState('ml');
  assert.equal(presetBtns[0].attrs['aria-pressed'],'false');
  assert.equal(presetBtns[1].attrs['aria-pressed'],'true');
  el.task.value='a'.repeat(2750);
  el.task.oninput();
  assert.equal(presetBtns[1].attrs['aria-pressed'],'false');
  assert.equal(el['char-count'].className,'warn');
  el.task.value='a'.repeat(2960);
  context.updateCharCount();
  assert.equal(el['char-count'].className,'danger');
  let restored=false;
  const trigger={focus(){restored=true}};
  context.document.activeElement=trigger;
  context.openPalette();
  context.drawPalette('不存在的命令关键字xyz');
  assert.equal(el['cmd-list'].children.length,1);
  assert.equal(el['cmd-list'].children[0].className,'cmd-empty');
  context.closePalette();
  assert.equal(el['cmd-palette'].hidden,true);
  assert.equal(restored,true);
  context.renderQuotaDual('codex',100,25,'暂无');
  assert.equal(el['codex-quota-grid'].dataset.single,'false');
  assert.equal(el['codex-quota-label'].textContent,'5h');
  assert.equal(el['codex-quota'].textContent,'100%');
  assert.equal(el['codex-quota-fill'].style.width,'100%');
  assert.equal(el['codex-quota-fill'].className,'quota-fill');
  assert.equal(el['codex-quota-week'].textContent,'25%');
  assert.equal(el['codex-quota-week-fill'].style.width,'25%');
  assert.equal(el['codex-quota-week-fill'].className,'quota-fill warn');
  context.renderQuotaDual('codex',null,null,'暂不可用');
  assert.equal(el['codex-quota-grid'].dataset.single,'true');
  assert.equal(el['codex-quota'].textContent,'暂不可用');
});
