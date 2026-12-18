'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
const valid={task:'离线交接 "引号" & 中文\n第二行',source:'',rounds:1,timeoutMin:10,confirm:true};
const exists=pid=>{try{process.kill(pid,0);return true}catch{return false}};

async function serve(t,reuse){
  const home=reuse||fs.mkdtempSync(path.join(os.tmpdir(),'duorun-http-'));
  const env={DUORUN_NO_OPEN:'1',HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,PATH:'',TMP:home,TEMP:home,TMPDIR:home};
  for(const k of ['SystemRoot','ComSpec','WINDIR','PATHEXT'])if(process.env[k])env[k]=process.env[k];
  const child=spawn(process.execPath,[path.join(__dirname,'fixture.cjs'),'host'],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  let err='';
  child.stderr.setEncoding('utf8').on('data',d=>{err+=d});
  const trace=()=>{
    const file=path.join(home,'trace.jsonl');
    return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s)):[];
  };
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const closed=once(child,'exit');
      child.kill();
      await closed;
    }
    fs.rmSync(home,{recursive:true,force:true,maxRetries:5});
  });
  const [origin,key]=await new Promise((resolve,reject)=>{
    let data='';
    const timer=setTimeout(()=>reject(Error('离线服务未就绪 '+err)),8000);
    child.stdout.setEncoding('utf8').on('data',d=>{
      data+=d;
      const m=data.match(/(http:\/\/127\.0\.0\.1:\d+)\/#([a-f0-9]+)/);
      if(m){clearTimeout(timer);resolve([m[1],m[2]])}
    });
    child.once('exit',()=>{clearTimeout(timer);reject(Error('离线服务提前退出 '+err))});
  });
  const request=async(action,b={},headers={})=>{
    const r=await fetch(origin+'/'+action,{method:'POST',headers:{Origin:origin,'X-DuoRun':key,'Content-Type':'application/json',...headers},body:JSON.stringify(b),signal:AbortSignal.timeout(8000)});
    return {status:r.status,body:await r.json()};
  };
  const api=async(...args)=>{
    const {status,body}=await request(...args);
    assert.equal(status,200,body.error||err);
    return body;
  };
  const wait=async(predicate,ms=10000,inspect=()=>{})=>{
    const until=Date.now()+ms;
    let s;
    do{
      s=await api('state');
      inspect(s);
      if(predicate(s))return s;
      await delay(30);
    }while(Date.now()<until);
    throw Error('等待状态超时 '+s.phase+' '+s.calls+' '+err);
  };
  await wait(s=>s.toolDetails.agy?.ok&&s.toolDetails.codex?.ok);
  return {home,api,request,wait,trace,close:async()=>{const done=once(child,'exit');child.kill();await done}};
}

test('本机授权、登录与路径权限先于执行，拒绝无效请求',async t=>{
  const {request,api,home,trace}=await serve(t);
  for(const headers of [{'X-DuoRun':''},{'X-DuoRun':'bad'},{Origin:'https://example.invalid'},{Origin:''}])
    assert.equal((await request('start',valid,headers)).status,403);
  for(const change of [{confirm:false},{confirm:'true'},{task:'   '},{task:'测'.repeat(3001)},{rounds:6},{rounds:null},{source:42},{timeoutMin:60},{source:home},{source:'relative'}]){
    assert.equal((await request('start',{...valid,...change})).status,400);
  }
  fs.writeFileSync(path.join(home,'signed-out'),'1');
  assert.equal((await api('detect')).toolDetails.agy.auth,'no');
  assert.equal((await request('start',valid)).status,400);
  assert.equal(fs.existsSync(path.join(home,'DuoRun-Projects')),false);
  assert.deepEqual(trace(),[]);
});

test('真实本地子进程、stdin、事件流、一次返修、历史接力、脱敏与隔离',async t=>{
  const {home,api,request,wait,trace}=await serve(t);
  const source=path.join(home,'我的 源项目');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source,'sum.js'),'original');
  fs.writeFileSync(path.join(source,'.env'),'FAKE_hidden');
  fs.writeFileSync(path.join(source,'obsolete.js'),'old');
  const start=await api('start',{...valid,source,task:valid.task+'\nSTREAM_TEST\n{"api_key":"FAKE_task"}'});
  assert.equal(start.running,true);
  assert.equal((await request('start',{demo:true})).status,400);
  const seen=[];
  const s=await wait(x=>!x.running,14000,x=>{
    seen.push(JSON.stringify(x));
    if(x.live?.status.includes('list_dir'))fs.writeFileSync(path.join(home,'saw-tool'),'ok');
  });
  assert.equal(s.phase,'审查通过',s.events.at(-1)?.text);
  assert.equal(s.calls,5);
  assert.equal(s.limit,5);
  const calls=trace();
  assert.deepEqual(calls.map(c=>c.stage),['plan','work','review','work','review']);
  for(const c of calls){
    assert.equal(fs.realpathSync(c.cwd),fs.realpathSync(s.projectDir));
    assert.match(c.prompt,/离线交接/);
    assert.doesNotMatch(c.args.join(' '),/离线交接|FAKE_|dangerously|full-access|--add-dir|--trust/);
    if(c.role==='agy'){
      for(const flag of ['--mode=plan','--sandbox','--settings','--input-format','--output-format','stream-json'])assert.ok(c.args.includes(flag),flag);
      assert.equal(c.args.includes('--disable-slash-commands'),false);
      for(const flag of ['--input-format','--output-format'])assert.equal(c.args[c.args.indexOf(flag)+1],'stream-json');
    }else{
      for(const flag of ['exec','--json','--ephemeral','--sandbox','workspace-write'])assert.ok(c.args.includes(flag));
      assert.equal(c.args[c.args.indexOf('--sandbox')+1],'workspace-write');
      assert.equal(c.args[c.args.indexOf('--ask-for-approval')+1],'never');
      assert.equal(c.args.at(-1),'-');
    }
  }
  assert.match(calls[1].prompt,/规划标记/);
  assert.match(calls[2].prompt,/OFFLINE_OK/);
  assert.match(calls[2].prompt,/node --test math.test.js/);
  assert.match(calls[3].prompt,/返修标记/);
  assert.doesNotMatch(calls.map(c=>c.prompt).join('\n'),/FAKE_(auth|plan|tail|live)/);
  assert.equal(fs.readFileSync(path.join(source,'sum.js'),'utf8'),'original');
  assert.deepEqual(fs.readdirSync(source).sort(),['.env','obsolete.js','sum.js']);
  assert.equal(fs.existsSync(path.join(s.projectDir,'.env')),false);
  assert.deepEqual(s.changes.modified,['sum.js']);
  assert.deepEqual(s.changes.added,['math.test.js','verified.txt']);
  assert.equal(path.dirname(s.dir),path.join(home,'DuoRun-Projects'));
  assert.equal(s.projectDir,path.join(s.dir,'project'));
  assert.equal(s.history[0].projectDir,s.projectDir);
  assert.ok(seen.some(x=>x.includes('list_dir')));
  assert.ok(s.events.some(e=>e.usageText.includes('12')));
  const artifacts=['运行记录.txt','任务报告.md','任务元数据.json','变更清单.txt','已跳过.txt'];
  for(const f of artifacts){
    const body=fs.readFileSync(path.join(s.dir,f),'utf8');
    assert.doesNotMatch(body,/FAKE_/,f);
    if(f==='已跳过.txt')assert.match(body,/\.env/);
  }
  assert.ok(!seen.some(x=>x.includes('FAKE_')),'阶段进度、历史或状态包含模拟凭证');
  const invalid=[['open',{dir:source}],['open-agy',{projectDir:s.dir}],['open-codex',{projectDir:path.join(s.projectDir,'sum.js')}]];
  for(const a of invalid)assert.equal((await request(...a)).status,400);
  assert.ok(!trace().some(e=>e.unexpected));
  await api('start',{...valid,source:s.projectDir,rounds:0});
  const next=await wait(x=>!x.running);
  assert.equal(next.phase,'审查通过');
  assert.notEqual(next.projectDir,s.projectDir);
  assert.equal(next.history.length,2);
  assert.equal(next.changes.total,0);
  fs.writeFileSync(path.join(next.projectDir,'sum.js'),'second');
  assert.notEqual(fs.readFileSync(path.join(s.projectDir,'sum.js'),'utf8'),'second');
});

test('离线演示支持阶段后暂停、继续、暂停时停止且不会启动 CLI',async t=>{
  const {api,wait,trace,home}=await serve(t);
  await api('start',{demo:true});
  assert.equal((await api('pause',{paused:true})).paused,true);
  assert.equal((await api('pause',{paused:true})).paused,true);
  const paused=await wait(x=>x.phase==='已暂停');
  assert.equal(paused.calls,1);
  await delay(300);
  assert.equal((await api('state')).calls,1);
  await api('pause',{paused:false});
  await wait(x=>x.calls===2);
  await api('pause');
  await wait(x=>x.phase==='已暂停');
  await api('stop');
  const s=await wait(x=>!x.running,2000);
  assert.equal(s.phase,'已停止');
  assert.equal(s.paused,false);
  assert.equal(s.calls,2);
  assert.equal(s.live,null);
  assert.deepEqual(trace(),[]);
  assert.equal(fs.existsSync(path.join(home,'DuoRun-Projects')),false);
});

test('演示完整走完五个阶段，变更按文件去重',async t=>{
  const {api,wait,trace}=await serve(t);
  await api('start',{demo:true});
  const s=await wait(x=>!x.running,10000);
  assert.equal(s.phase,'演示结束');
  assert.equal(s.calls,5);
  assert.equal(s.changes.total,3);
  assert.deepEqual(s.changes.modified,[]);
  assert.deepEqual(trace(),[]);
});

test('停止实际模拟进程树，不再交接，记录中断时副本已发生的变化',async t=>{
  const {api,wait,trace}=await serve(t);
  await api('start',{...valid,task:'WAIT_FOR_STOP'});
  await wait(()=>trace().some(x=>x.child));
  const {pid}=trace().find(x=>x.stage==='work');
  const {child}=trace().find(x=>x.child);
  await api('stop');
  const s=await wait(x=>!x.running,5000);
  assert.equal(s.phase,'已停止');
  assert.equal(s.calls,2);
  assert.equal(exists(pid),false);
  assert.equal(exists(child),false);
  assert.deepEqual(s.changes.added,['sum.js']);
  assert.equal(fs.existsSync(path.join(s.dir,'变更清单.txt')),true);
});

test('规划或审查阶段发生实际改写时禁止放行，BLOCKED 不再交接',async t=>{
  const {api,wait}=await serve(t);
  for(const [task,calls] of [['BLOCKED_TEST',1],['MUTATE_plan',1],['MUTATE_review',3]]){
    await api('start',{...valid,task});
    const s=await wait(x=>!x.running);
    assert.equal(s.phase,'需处理',task);
    assert.equal(s.calls,calls);
    assert.match(s.events.at(-1).text,/人工|只读/);
  }
});

test('准备大型副本时可以停止，不启动 CLI，不把半份拷贝列为可接力成果',async t=>{
  const {api,home,wait,trace}=await serve(t);
  const source=path.join(home,'big');
  fs.mkdirSync(source);
  for(let i=0;i<1200;i++)fs.writeFileSync(path.join(source,i+'.txt'),'fixture');
  const started=await api('start',{...valid,source});
  assert.equal(started.calls,0);
  assert.equal(started.phase,'准备中');
  await api('stop');
  const s=await wait(x=>!x.running);
  assert.equal(s.phase,'已停止');
  assert.equal(s.calls,0);
  assert.equal(s.projectDir,'');
  assert.deepEqual(s.history,[]);
  assert.deepEqual(trace(),[]);
  assert.equal(fs.readdirSync(source).length,1200);
});

test('暂停期间替换项目目录后无法继续或拉起桌面端',async t=>{
  const {api,request,home,wait,trace}=await serve(t);
  const outside=path.join(home,'outside');
  fs.mkdirSync(outside);
  await api('start',valid);
  await api('pause');
  const paused=await wait(x=>x.phase==='已暂停');
  assert.equal(paused.calls,1);
  fs.renameSync(paused.projectDir,path.join(paused.dir,'original'));
  fs.symlinkSync(outside,paused.projectDir,process.platform==='win32'?'junction':'dir');
  assert.equal((await request('open-codex')).status,400);
  await api('pause');
  const s=await wait(x=>!x.running);
  assert.equal(s.phase,'需处理');
  assert.deepEqual(trace().map(e=>e.stage),['plan']);
  assert.deepEqual(fs.readdirSync(outside),[]);
  assert.deepEqual(s.history,[]);
});

test('历史读取重新脱敏并忽略联接，文件夹只允许打开登记的结果',async t=>{
  const {api,request,home,trace}=await serve(t);
  const root=path.join(home,'DuoRun-Projects'),dir=path.join(root,'earlier');
  fs.mkdirSync(path.join(dir,'project'),{recursive:true});
  fs.writeFileSync(path.join(dir,'任务元数据.json'),JSON.stringify({phase:'审查通过',taskSummary:'{"token":"FAKE_old"}'}));
  const linked=path.join(root,'linked'),outside=path.join(home,'unrelated');
  fs.mkdirSync(linked);fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(linked,'project'),process.platform==='win32'?'junction':'dir');
  const s=await api('detect');
  assert.equal(s.history.length,1);
  assert.equal(s.history[0].dir,dir);
  assert.doesNotMatch(JSON.stringify(s),/FAKE_old/);
  assert.equal((await request('open',{dir:linked})).status,400);
  assert.equal((await request('open-codex',{projectDir:outside})).status,400);
  assert.deepEqual(trace(),[]);
});

test('额度等待后重启，查看不执行，明确改选后从开发续跑',async t=>{
  const a=await serve(t);
  const models={agy:'gemini-pro',codex:'codex-a'};
  const {id}=await a.api('start',{...valid,task:'QUOTA_TEST',models});
  const paused=await a.wait(x=>x.phase==='等待额度');
  assert.equal(paused.lastCompleted,'规划');
  assert.deepEqual(a.trace().map(x=>x.stage),['plan','work']);
  await a.close();
  const b=await serve(t,a.home);
  const restored=await b.api('state',{id});
  assert.equal(restored.phase,'等待额度');
  assert.deepEqual(restored.models,models);
  await delay(150);
  assert.equal(b.trace().length,2);
  assert.equal((await b.request('resume',{id,models:{agy:'--unsafe'}})).status,400);
  await b.api('resume',{id,models:{...models,codex:'codex-b'}});
  assert.equal((await b.request('resume',{id})).status,400);
  assert.equal((await b.wait(s=>!s.running)).phase,'审查通过');
  assert.deepEqual(b.trace().map(x=>x.stage),['plan','work','work','review','work','review']);
  for(const x of b.trace().slice(2))assert.ok(x.args.includes(x.role==='agy'?models.agy:'codex-b'));
});

test('重复请求只排一次，切换查看和继续不会抢占当前任务',async t=>{
  const {api,wait,trace}=await serve(t);
  const first=await api('start',{...valid,task:'first',requestId:'a'.repeat(32)});
  await api('pause',{id:first.id,paused:true});
  await wait(s=>s.phase==='已暂停');
  const second={...valid,task:'second',requestId:'b'.repeat(32)};
  const b=await api('start',second);
  assert.equal((await api('start',second)).id,b.id);
  assert.equal((await api('state',{id:first.id})).phase,'已暂停');
  assert.equal((await api('resume',{id:first.id})).phase,'排队中');
  await wait(s=>s.id===first.id&&!s.running);
  const runs=trace().map(x=>x.prompt.includes('first')?'a':'b');
  assert.equal(runs.join(''),'abbbbbaaaa');
});

test('额度不足阻止后续排队的 Agent，显式继续优先恢复等待任务',async t=>{
  const {api,wait,trace,request}=await serve(t);
  for(const id of ['-m','a b','xx&exit','a\n','auto',{},null])
    assert.equal((await request('start',{...valid,models:{agy:id}})).status,400);
  const {id}=await api('start',{...valid,task:'QUOTA_TEST',models:{codex:'codex-a'}});
  const other=await api('start',{...valid,task:'other',requestId:'c'.repeat(32)});
  await wait(s=>s.blocked);
  await delay(160);
  assert.equal(trace().length,2);
  assert.equal((await api('state',{id:other.id})).phase,'排队中');
  await api('resume',{id,models:{codex:'codex-b'}});
  await wait(s=>s.id===other.id&&!s.running);
  assert.equal(trace()[2].stage,'work');
  assert.equal(trace()[2].args.includes('codex-b'),true);
  assert.equal(trace().length,11);
});

test('目录鉴权、固定参数、初始化分页、独立缓存与失败脱敏',async t=>{
  const {api,request,trace,home}=await serve(t);
  const agy={provider:'agy'},codex={provider:'codex'};
  assert.equal((await request('models',agy,{'X-DuoRun':'bad'})).status,403);
  assert.equal((await request('models',{provider:'agy & whoami'})).status,400);
  const [a,b]=await Promise.all([api('models',agy),api('models',codex)]);
  assert.deepEqual(a.items,[{id:'sample-high',name:'Sample (High)'}]);
  assert.deepEqual(b.items.map(m=>m.id),['mock-3','mock-4']);
  assert.deepEqual(trace().filter(x=>x.method).map(x=>x.method),['initialize','initialized','model/list','model/list']);
  fs.writeFileSync(path.join(home,'catalog-fail'),'');
  assert.deepEqual(await api('models',agy),a);
  const failed=await api('models',{...agy,refresh:true});
  assert.ok(failed.error);assert.deepEqual(failed.items,a.items);
  assert.doesNotMatch(JSON.stringify(failed),/FAKE_private/);
  assert.deepEqual(await api('models',codex),b);
  assert.equal(trace().length,6);
});
test('目录进程超时、异常退出、截断、重复游标和输出上限',async()=>{
  const {query}=require('../app/server/catalog');
  const fake=(script,ms=3000)=>query('codex',[process.execPath,'-e',script,'--'],ms);
  await assert.rejects(fake('setInterval(()=>{},1000)',250),/超时/);
  await assert.rejects(fake('process.exit(2)'),/无法读取/);
  await assert.rejects(fake("console.log('{')"),/无法读取/);
  await assert.rejects(fake("console.log('x'.repeat(2200000))"),/超限/);
  await assert.rejects(fake(`require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id}=JSON.parse(line);
    if(id)console.log(JSON.stringify({id,result:{data:[],nextCursor:'repeat'}}))
  })`),/无法读取/);
});

test('目录确认思考程度，执行使用精确变体与单次配置，重启后保留',async t=>{
  const a=await serve(t);
  fs.writeFileSync(path.join(a.home,'variants'),'');
  const agy=await a.api('models',{provider:'agy'});
  assert.deepEqual(agy.items.map(x=>x.family?.level),['high','low',undefined]);
  const codex=await a.api('models',{provider:'codex'});
  assert.deepEqual(codex.items[0].efforts,['medium','high']);
  assert.equal(codex.items[1].efforts,undefined);
  const models={agy:'sample-low',agyEffort:'low',codex:'mock-3',codexEffort:'medium'};
  for(const change of [{agyEffort:'high'},{codexEffort:'low'},{codex:'mock-4'},{codexEffort:'x --help'}])
    assert.equal((await a.request('start',{...valid,models:{...models,...change}})).status,400);
  const {id}=await a.api('start',{...valid,models});
  await a.api('pause',{id,paused:true});
  await a.wait(x=>x.phase==='已暂停');
  await a.close();
  const b=await serve(t,a.home);
  assert.deepEqual((await b.api('state',{id})).models,models);
  await b.api('resume',{id,models});
  assert.equal((await b.wait(x=>!x.running)).phase,'审查通过');
  const calls=b.trace().filter(x=>x.stage);
  assert.equal(calls.length,5);
  for(const {role,args} of calls){
    assert.equal(args[args.indexOf('--model')+1],models[role]);
    if(role==='codex')assert.equal(args[args.indexOf('--config')+1],'model_reasoning_effort="medium"');
    else assert.ok(!args.includes('--config')&&!args.includes('--effort'));
  }
});
test('单独后缀或同族名称不一致不合并，真实基础型号保留默认',()=>{
  const {families}=require('../app/server/catalog');
  const rows=families([{id:'a-low',name:'A (Low)'},{id:'a-high',name:'B (High)'},
    {id:'b-high',name:'B (High)'},{id:'c',name:'C'},{id:'c-low',name:'C (Low)'}]);
  assert.deepEqual(rows.map(x=>x.family?.level),[undefined,undefined,undefined,'','low']);
});

test('归档历史需认证与明确确认，刷新重启可恢复，原项目与成果不变',async t=>{
  const a=await serve(t),source=path.join(a.home,'src');
  fs.mkdirSync(source);fs.writeFileSync(path.join(source,'keep.txt'),'original');
  const {id}=await a.api('start',{...valid,source});
  const done=await a.wait(x=>!x.running);
  const files=[path.join(source,'keep.txt'),path.join(done.projectDir,'keep.txt'),path.join(done.projectDir,'sum.js'),path.join(done.dir,'任务报告.md')];
  const read=()=>files.map(f=>fs.readFileSync(f,'utf8'));
  const before=read(),body={id,recordId:id,revision:done.jobs[0].revision,confirm:true};
  assert.equal((await a.request('archive',body,{'X-DuoRun':'bad'})).status,403);
  for(const change of [{confirm:false},{recordId:'../bad'},{recordId:'e'.repeat(32)},{revision:'old'}])
    assert.equal((await a.request('archive',{...body,...change})).status,400);
  const result=await a.api('archive',body);
  assert.equal(result.jobs.length,0);assert.equal(result.trash[0].id,id);
  assert.equal((await a.api('state')).jobs.length,0);
  assert.equal((await a.request('archive',body)).status,400);
  await a.close();
  const b=await serve(t,a.home),loaded=await b.api('state');
  assert.equal(loaded.jobs.length,0);assert.equal(loaded.trash.length,1);
  await b.api('restore',{recordId:id,revision:loaded.trash[0].revision});
  assert.equal((await b.api('state',{id})).phase,done.phase);
  assert.deepEqual(read(),before);assert.equal(b.trace().length,5);
});
test('运行与排队不可归档，拒绝旧状态和硬链接，失败保留任务',async t=>{
  const {api,request,home}=await serve(t);
  const a=await api('start',{demo:true});
  const b=await api('start',{demo:true,requestId:'d'.repeat(32)});
  const archive=j=>request('archive',{recordId:j.id,revision:j.revision,confirm:true});
  for(const j of b.jobs){assert.ok(j.protected);assert.equal((await archive(j)).status,400)}
  const stopped=await api('stop',{id:b.id});
  assert.equal((await archive(b.jobs.find(j=>j.id===b.id))).status,400);
  const file=path.join(home,'.duorun-jobs',b.id+'.json');
  fs.linkSync(file,path.join(home,'linked.json'));
  assert.equal((await archive(stopped.jobs.find(j=>j.id===b.id))).status,400);
  assert.equal((await api('state')).jobs.length,2);
  await api('stop',{id:a.id});
});

test('旧回收文件原样进入归档室，取消归档不执行，手动继续从下一阶段开始',async t=>{
  const a=await serve(t);
  const {id}=await a.api('start',valid);
  await a.api('pause',{id,paused:true});
  const paused=await a.wait(s=>s.phase==='已暂停');
  await a.close();
  const normal=path.join(a.home,'.duorun-jobs',id+'.json');
  const legacy=normal.replace(/\.json$/,'.recycled.json');
  const content=fs.readFileSync(normal);
  fs.renameSync(normal,legacy);
  const b=await serve(t,a.home);
  const state=await b.api('state');
  assert.equal(state.jobs.length,0);assert.equal(state.trash[0].id,id);
  assert.deepEqual(fs.readFileSync(legacy),content);
  await b.api('restore',{recordId:id,revision:state.trash[0].revision});
  assert.deepEqual(fs.readFileSync(normal),content);
  const restored=await b.api('state',{id});
  assert.equal(restored.phase,'已暂停');assert.equal(restored.projectDir,paused.projectDir);
  assert.equal(b.trace().length,1);
  await b.api('resume',{id});
  assert.equal((await b.wait(x=>!x.running)).phase,'审查通过');
  assert.deepEqual(b.trace().map(x=>x.stage),['plan','work','review','work','review']);
});

const recordRef=(j,archived=false)=>({recordId:j.id,revision:j.revision,archived});
test('归档后彻底删除专属副本与记录，原始项目不变，重启无复活',async t=>{
  const a=await serve(t);
  const source=path.join(a.home,'my-app');fs.mkdirSync(source);
  fs.writeFileSync(path.join(source,'original.txt'),'keep');
  await a.api('start',{...valid,source});const done=await a.wait(s=>!s.running);
  const archived=await a.api('archive',{...recordRef(done.jobs[0]),confirm:true});
  const ref=recordRef(archived.trash[0],true);
  assert.equal((await a.request('purge-preview',ref,{'X-DuoRun':'bad'})).status,403);
  assert.equal((await a.request('purge-preview',{...ref,recordId:'../../bad'})).status,400);
  const p=await a.api('purge-preview',ref);
  assert.equal(p.files,true,p.note);
  assert.equal((await a.request('purge',{...ref,ticket:p.ticket})).status,400);
  assert.ok(fs.existsSync(done.projectDir));
  const state=await a.api('purge',{...ref,ticket:p.ticket,confirm:true});
  assert.equal(state.trash.length,0);assert.ok(!fs.existsSync(done.dir));
  assert.equal(fs.readFileSync(path.join(source,'original.txt'),'utf8'),'keep');
  await a.close();const b=await serve(t,a.home);
  const reloaded=await b.api('state');
  assert.deepEqual([reloaded.jobs,reloaded.trash,reloaded.history],[[],[],[]]);
});
test('保护运行排队任务，后续任务取用的源目录只清记录',async t=>{
  const a=await serve(t);
  const first=await a.api('start',valid);
  assert.equal((await a.request('purge-preview',recordRef(first.jobs[0]))).status,400);
  const queued=await a.api('start',{demo:true,requestId:'e'.repeat(32)});
  assert.equal((await a.request('purge-preview',recordRef(queued.jobs.find(x=>x.id===queued.id)))).status,400);
  await a.api('stop',{id:queued.id});
  const done=await a.wait(s=>!s.running);
  const before=fs.readFileSync(path.join(done.projectDir,'sum.js'));
  await a.api('archive',{...recordRef(done.jobs.find(x=>x.id===first.id)),confirm:true});
  await a.api('start',{...valid,source:done.projectDir});
  const next=await a.wait(s=>!s.running);
  assert.ok(!fs.existsSync(path.join(a.home,'.duorun-jobs',first.id+'.json')));
  const ref=recordRef(next.trash.find(x=>x.id===first.id),true);
  const p=await a.api('purge-preview',ref);
  assert.equal(p.files,false);assert.match(p.note,/来源|引用/);
  await a.api('purge',{...ref,ticket:p.ticket,confirm:true});
  assert.deepEqual(fs.readFileSync(path.join(done.projectDir,'sum.js')),before);
  assert.ok(fs.existsSync(next.projectDir));
});
test('确认后文件变更或出现联接时拒绝，保留记录与外部文件',async t=>{
  const a=await serve(t);await a.api('start',valid);
  const done=await a.wait(s=>!s.running),ref=recordRef(done.jobs[0]);
  const p=await a.api('purge-preview',ref);
  const extra=path.join(done.projectDir,'manual.txt');
  fs.writeFileSync(extra,'keep');
  assert.equal((await a.request('purge',{...ref,ticket:p.ticket,confirm:true})).status,400);
  assert.equal((await a.api('purge-preview',ref)).files,false);
  const outside=path.join(a.home,'outside');fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(done.projectDir,'linked'),process.platform==='win32'?'junction':'dir');
  assert.equal((await a.request('purge-preview',ref)).status,400);
  assert.ok(fs.existsSync(outside));assert.ok(fs.existsSync(extra));
  assert.equal((await a.api('state')).jobs.length,1);
});
test('旧记录或伪造的越界目录不授予文件删除权',async t=>{
  const a=await serve(t);await a.api('start',valid);
  const done=await a.wait(s=>!s.running);await a.close();
  const file=path.join(a.home,'.duorun-jobs',done.id+'.json');
  const data=JSON.parse(fs.readFileSync(file));
  data.view.dir=a.home;data.view.projectDir=path.join(a.home,'project');
  fs.writeFileSync(file,JSON.stringify(data));
  const b=await serve(t,a.home),ref=recordRef((await b.api('state')).jobs[0]);
  const p=await b.api('purge-preview',ref);
  assert.equal(p.files,false);
  await b.api('purge',{...ref,confirm:true,ticket:p.ticket});
  assert.ok(fs.existsSync(done.projectDir));assert.ok(fs.existsSync(a.home));
});

test('清理中途文件被占用，记录与归属凭据保留，重启重新确认可重试',async t=>{
  const a=await serve(t);
  await a.api('start',valid);
  const done=await a.wait(x=>!x.running);
  const lock=path.join(a.home,'simulate-lock');
  fs.writeFileSync(lock,'');
  const ref=recordRef(done.jobs[0]),p=await a.api('purge-preview',ref);
  assert.equal(p.files,true,p.note);
  const failure=await a.request('purge',{...ref,ticket:p.ticket,confirm:true});
  assert.equal(failure.status,400);
  assert.match(failure.body.error,/保留任务记录/);
  assert.ok(fs.existsSync(path.join(done.dir,'任务元数据.json')));
  assert.equal((await a.api('state')).jobs.length,1);
  fs.unlinkSync(lock);
  await a.close();
  const b=await serve(t,a.home),retry=recordRef((await b.api('state')).jobs[0]);
  const next=await b.api('purge-preview',retry);
  assert.equal(next.files,true,next.note);
  await b.api('purge',{...retry,confirm:true,ticket:next.ticket});
  assert.equal(fs.existsSync(done.dir),false);
});
test('没有归属凭据的旧任务只能删除记录，原成果完整保留',async t=>{
  const a=await serve(t);
  await a.api('start',valid);
  const done=await a.wait(x=>!x.running);await a.close();
  const record=path.join(a.home,'.duorun-jobs',done.id+'.json');
  const j=JSON.parse(fs.readFileSync(record));delete j.owner;
  fs.writeFileSync(record,JSON.stringify(j));
  const b=await serve(t,a.home),ref=recordRef((await b.api('state')).jobs[0]);
  const p=await b.api('purge-preview',ref);
  assert.equal(p.files,false);assert.match(p.note,/旧记录/);
  await b.api('purge',{...ref,ticket:p.ticket,confirm:true});
  assert.equal(fs.existsSync(record),false);
  assert.ok(fs.existsSync(path.join(done.projectDir,'sum.js')));
  assert.ok(fs.existsSync(path.join(done.dir,'任务报告.md')));
});

test('引用原项目（只读）支持超 250 MiB 大项目、按需带入、权限门禁、续跑及彻底删除不改原项目',async t=>{
  const a=await serve(t);
  const src=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-big-'));
  t.after(()=>fs.rmSync(src,{recursive:true,force:true}));
  fs.mkdirSync(path.join(src,'history'));
  fs.writeFileSync(path.join(src,'baseline.py'),'score = 0.81\n');
  fs.writeFileSync(path.join(src,'HANDOFF.md'),'MOCK_REF_HISTORY_TOKEN_v143\n');
  const big=path.join(src,'dataset.bin');
  fs.writeFileSync(big,'');fs.truncateSync(big,260*1024*1024);

  // 1. 复制模式仍受 250 MiB 限制
  await a.api('start',{task:'复制模式应拦截超大项目',source:src,sourceMode:'copy',rounds:0,timeoutMin:20,confirm:true,requestId:'f'.repeat(32)});
  const copyFail=await a.wait(x=>!x.running);
  assert.equal(copyFail.phase,'需处理');
  assert.match(copyFail.events.at(-1).text,/250 MiB/);

  // 2. 引用原项目（只读）模式可启动，不整目录复制，仅带入指定文件，且支持暂停->重启->续跑
  await a.api('start',{task:'引用只读测试',source:src,sourceMode:'reference',includeFiles:['baseline.py'],rounds:1,timeoutMin:20,confirm:true,requestId:'e'.repeat(32)});
  const started=await a.wait(x=>x.running&&x.calls===1);
  await a.api('pause',{paused:true});
  const paused=await a.wait(x=>!x.running&&x.paused);
  assert.equal(paused.sourceMode,'reference');
  assert.equal(paused.source,src);
  assert.ok(fs.existsSync(path.join(paused.projectDir,'baseline.py')));
  assert.equal(fs.existsSync(path.join(paused.projectDir,'dataset.bin')),false);
  await a.close();

  const b=await serve(t,a.home);
  const s1=await b.api('state',{id:paused.id});
  assert.equal(s1.sourceMode,'reference');
  assert.equal(s1.source,src);
  await b.api('resume',{id:paused.id});
  const done=await b.wait(x=>!x.running&&x.phase==='审查通过');
  assert.equal(done.projectDir,paused.projectDir);
  const traces=b.trace().filter(x=>x.role&&x.stage);
  const agyPlan=traces.find(x=>x.role==='agy'&&x.stage==='plan');
  const codexWork=traces.find(x=>x.role==='codex'&&x.stage==='work');
  assert.equal(agyPlan.args.includes('--add-dir'),false);
  assert.ok(agyPlan.args.includes('--mode=plan')&&agyPlan.args.includes('--sandbox')&&agyPlan.args.includes('--settings'));
  assert.equal(codexWork.args.includes('--add-dir'),false);
  assert.ok(codexWork.args.includes('--sandbox')&&codexWork.args.includes('workspace-write'));
  assert.equal(codexWork.cwd,done.projectDir);
  assert.ok(agyPlan.prompt.includes(src)&&agyPlan.prompt.includes('MOCK_REF_HISTORY_TOKEN_v143')&&codexWork.prompt.includes('baseline.py'));

  // 3. 归档并彻底删除后，任务目录被清理，原项目与大文件完好无损
  const rec=recordRef((await b.api('state')).jobs.find(x=>x.id===done.id));
  await b.api('archive',{...rec,confirm:true});
  const archRef=recordRef((await b.api('state')).trash.find(x=>x.id===done.id));
  const p=await b.api('purge-preview',{...archRef,archived:true});
  assert.equal(p.files,true);
  await b.api('purge',{...archRef,archived:true,confirm:true,ticket:p.ticket});
  assert.equal(fs.existsSync(done.dir),false);
  assert.equal(fs.readFileSync(path.join(src,'baseline.py'),'utf8'),'score = 0.81\n');
  assert.equal(fs.readFileSync(path.join(src,'HANDOFF.md'),'utf8'),'MOCK_REF_HISTORY_TOKEN_v143\n');
  assert.equal(fs.statSync(big).size,260*1024*1024);

  // 4. 当某一侧 CLI 缺少只读沙箱能力时，明确禁用并报错，不静默降级
  await b.close();
  fs.writeFileSync(path.join(a.home,'no-ref-codex'),'1');
  const c=await serve(t,a.home);
  await assert.rejects(c.api('start',{task:'应拒绝启动',source:src,sourceMode:'reference',rounds:0,timeoutMin:20,confirm:true,requestId:'d'.repeat(32)}),/无法可靠限制写入原目录/);
});

test('POST /quota 返回 Antigravity 与 Codex 本地额度且受令牌保护',async t=>{
  const a=await serve(t);
  const sessDir=path.join(a.home,'.codex','sessions');
  fs.mkdirSync(sessDir,{recursive:true});
  fs.writeFileSync(path.join(sessDir,'s1.jsonl'),JSON.stringify({payload:{rate_limits:{primary:{used_percent:12}}}}));
  const deny=await a.request('quota',{},{ 'X-DuoRun':'wrong' });
  assert.equal(deny.status,403);
  const q=await a.api('quota',{refresh:true});
  assert.equal(q.agy.ok,true);
  assert.equal(q.agy.gemini.fiveHourRemaining,88);
  assert.equal(q.codex.ok,true);
  assert.equal(q.codex.remainingPercent,88);
  assert.equal(q.codex.source,'session');
  fs.writeFileSync(path.join(a.home,'codex-live-quota'),'1');
  const qLive=await a.api('quota',{refresh:true});
  assert.equal(qLive.codex.ok,true);
  assert.equal(qLive.codex.source,'live');
  assert.equal(qLive.codex.remainingPercent,100);
  assert.equal(qLive.codex.secondaryRemainingPercent,65);
});
