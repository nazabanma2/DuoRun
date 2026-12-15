'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
const valid={task:'离线交接 "引号" & 中文\n第二行',source:'',rounds:1,timeoutMin:10,confirm:true};
const exists=pid=>{try{process.kill(pid,0);return true}catch{return false}};

async function serve(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-http-'));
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
  return {home,api,request,wait,trace};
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
      for(const flag of ['--mode=plan','--sandbox','--disable-slash-commands','--input-format','--output-format','stream-json'])assert.ok(c.args.includes(flag),flag);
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
