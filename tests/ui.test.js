'use strict';
// Unit tests for ui.js with in-memory elements and responses. No browser,
// server, network or installed CLI is involved.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'..','ui.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const idle={phase:'就绪',running:false,paused:false,events:[],history:[],changes:{total:0}};
function element(){
  return {value:'',checked:false,textContent:'',style:{},children:[],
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
