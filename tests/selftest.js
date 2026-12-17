'use strict';
// Offline tests. No account access or AI requests.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {VERSION,pipeline,codexResult,agyResult,copyProject,snapshot,diffFiles,marker,isTestCommand,clean,run}=require('../app/server/core');
const good={text:'报告\nTESTED',commands:[{command:'node --test',code:0,tail:'3 pass'}]};

async function check(list,rounds=1,extra={}){
  const calls=[];
  const result=await pipeline({task:'demo',dir:'.',rounds,signal:new AbortController().signal,step:()=>{},log:()=>{},...extra,call:async(who,request)=>{
    calls.push({who,request});const item=list.shift();return typeof item==='string'?{text:item}:item;
  }});
  return {calls,result};
}

test('版本号定义有效',()=>{
  assert.match(VERSION,/^\d+\.\d+\.\d+$/);
});

test('交接开发、审查、返修、复审及阶段回调',async()=>{
  let workHooks=0;
  const {calls,result}=await check(['初稿验收项',good,'补充测试\nFIX',good,'PASS'],1,{afterWork:()=>{workHooks++}});
  assert.equal(result,'审查通过');
  assert.equal(workHooks,2);
  assert.deepEqual(calls.map(c=>c.who),['agy','codex','agy','codex','agy']);
  assert.match(calls[1].request,/初稿验收项/);
  assert.match(calls[2].request,/3 pass/);
  assert.match(calls[2].request,/初稿验收项/);
  assert.match(calls[3].request,/补充测试/);
});

test('失败、伪造文件存在检查和缺失的命令证据不会通过',async()=>{
  const badCases=[
    {text:'TESTED'},
    {text:'TESTED',commands:[{code:0,command:'ls'}]},
    {text:'TESTED',commands:[{code:0,command:'Test-Path index.html'}]},
    {text:'TESTED',commands:[{code:0,command:'test -f a.js'}]},
    {text:'TESTED',commands:[{code:1,command:'node --test'}]},
    {...good,text:'RETRY'}
  ];
  for(const v of badCases)assert.match((await check(['P',v,'PASS'],0)).result,/上限/);
  assert.equal(isTestCommand('Test-Path ./foo'),false);
  assert.equal(isTestCommand('test -f ./foo'),false);
  assert.equal(isTestCommand('pytest -q'),true);
  assert.equal(isTestCommand('npx vitest run'),true);
});

test('测试证据不会被后续多条查看命令挤出审查上下文',async()=>{
  const trailing=Array.from({length:7},(_,i)=>({code:0,command:'echo inspect-'+i,tail:'ok-'+i}));
  const work={text:'完成\nTESTED',commands:[{code:0,command:'node --test suite.js',tail:'ALL_TESTS_GREEN'},...trailing]};
  const {calls,result}=await check(['P',work,'PASS'],0);
  assert.equal(result,'审查通过');
  assert.match(calls[2].request,/ALL_TESTS_GREEN/);
});

test('结论标记容错解析与不明确/受阻结论拦截',async()=>{
  assert.equal(marker('全部通过\n```text\nPASS\n```\n'),'PASS');
  assert.equal(marker('审查完成\n**PASS**'),'PASS');
  assert.equal(marker('审查完成\n结论：FIX'),'FIX');
  assert.equal(marker('测试完成\n`TESTED`.'),'TESTED');
  assert.notEqual(marker('未能 PASS'),'PASS');
  await assert.rejects(check(['P',good,'未能 PASS']),/不明确/);
  await assert.rejects(check(['P','BLOCKED']),/人工/);
  const {result}=await check(['P',good,'```markdown\nPASS\n```'],0);
  assert.equal(result,'审查通过');
});

test('解析 Codex 输出，兼容多段消息与用量统计，拒绝截断记录',()=>{
  const lines=[
    {type:'item.completed',item:{type:'command_execution',command:'node --test',aggregated_output:'3 pass',exit_code:0}},
    {type:'item.completed',item:{type:'agent_message',text:good.text}},
    {type:'turn.completed'}
  ].map(x=>JSON.stringify(x));
  assert.deepEqual(codexResult(lines.join('\n')),good);
  assert.throws(()=>codexResult(lines[1]));
  const withUsage=[
    {type:'item.completed',item:{type:'agent_message',text:'先说明修改'}},
    {type:'item.completed',item:{type:'agent_message',text:'TESTED'}},
    {type:'turn.completed',usage:{input_tokens:100,output_tokens:20}}
  ].map(x=>JSON.stringify(x)).join('\n');
  const parsed=codexResult(withUsage);
  assert.match(parsed.text,/先说明修改[\s\S]*TESTED/);
  assert.equal(parsed.usage.input_tokens,100);
});

test('解析 Antigravity stream-json 与 json 输出，容忍成功回合中的软拒绝提示',()=>{
  const stream=[
    JSON.stringify({event:'init',conversation_id:'c1'}),
    JSON.stringify({event:'step_update',step_update:{step_type:'agent_response',text_delta:'方案内容\n'}}),
    JSON.stringify({event:'result',result:{status:'SUCCESS',response:'方案内容\nPASS\n',usage:{total_tokens:50}}})
  ].join('\n');
  const r1=agyResult(stream,'Warning: run_command was soft-denied in headless mode');
  assert.equal(r1.text,'方案内容\nPASS');
  assert.equal(r1.usage.total_tokens,50);
  const r2=agyResult(JSON.stringify({status:'SUCCESS',response:'旧格式兼容'}));
  assert.equal(r2.text,'旧格式兼容');
  assert.throws(()=>agyResult('','tool soft-denied'),/授权/);
  assert.throws(()=>agyResult(JSON.stringify({status:'ERROR',error:'authentication required'}),''),/登录/);
});

test('副本跳过常见密钥与依赖，但保留 auth/tokens 业务源码与 .env.example',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-test-'));
  try{
    const from=path.join(tmp,'in'),to=path.join(tmp,'out');fs.mkdirSync(from);fs.mkdirSync(to);
    for(const f of ['a.js','.env','.env.local','.env.example','my.pem','credentials.json','auth.json','secrets.yaml','tokens.css'])
      fs.writeFileSync(path.join(from,f),'1');
    fs.mkdirSync(path.join(from,'auth'));
    fs.writeFileSync(path.join(from,'auth','login.js'),'export default 1;');
    fs.mkdirSync(path.join(from,'node_modules'));
    if(process.platform!=='win32')fs.symlinkSync(tmp,path.join(from,'escape'));
    const info=copyProject(from,to);
    assert.equal(info.files,4);
    assert.deepEqual(fs.readdirSync(to).sort(),['.env.example','a.js','auth','tokens.css']);
    assert.equal(fs.existsSync(path.join(to,'auth','login.js')),true);
    fs.writeFileSync(path.join(to,'a.js'),'2');
    assert.equal(fs.readFileSync(path.join(from,'a.js'),'utf8'),'1');
    for(const sub of ['..','../app/ui','../scripts','../docs','.'])assert.throws(()=>copyProject(path.resolve(__dirname,sub),to),/DuoRun 自身目录/);
    assert.throws(()=>copyProject(path.join(tmp,'not-exist'),to),/不存在/);
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});

test('快照与文件变更对比准确识别新增、修改、删除',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-diff-'));
  try{
    fs.writeFileSync(path.join(tmp,'keep.js'),'1');
    fs.writeFileSync(path.join(tmp,'mod.js'),'old');
    fs.writeFileSync(path.join(tmp,'del.js'),'bye');
    const before=snapshot(tmp);
    fs.writeFileSync(path.join(tmp,'mod.js'),'new');
    fs.unlinkSync(path.join(tmp,'del.js'));
    fs.mkdirSync(path.join(tmp,'sub'));
    fs.writeFileSync(path.join(tmp,'sub','add.js'),'hi');
    const diff=diffFiles(before,snapshot(tmp));
    assert.deepEqual(diff,{added:['sub/add.js'],modified:['mod.js'],deleted:['del.js'],total:3});
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});

test('敏感凭证脱敏与终端控制序列清理',()=>{
  const raw='\x1b]0;title\x07\x1b[32mBearer secret_abc123 github_pat_1234567890123456789012 AKIA1234567890ABCDEF password="my_pw"\x1b[0m';
  const out=clean(raw);
  assert.doesNotMatch(out,/secret_abc123|github_pat_|AKIA1234|my_pw|\x1b/);
  assert.match(out,/\[已隐藏\]/);
});

test('进程流式行回调、取消与超时',async()=>{
  const seen=[];
  const res=await run([process.execPath],['-e','console.log("L1");console.log("L2")'],os.tmpdir(),'',new AbortController().signal,5000,ln=>seen.push(ln.trim()));
  assert.deepEqual(seen,['L1','L2']);
  assert.match(res.out,/L1/);
  for(const kind of ['stop','timeout']){
    const c=new AbortController();
    const p=run([process.execPath],['-e','setTimeout(()=>{},10000)'],os.tmpdir(),'',c.signal,kind==='stop'?3000:90);
    if(kind==='stop')setTimeout(()=>c.abort(),50);
    await assert.rejects(p,kind==='stop'?/停止/:/超时/);
  }
});

test('本地 HTTP 服务安全校验与状态接口联调',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-state-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
  const child=spawn(process.execPath,[path.join(__dirname,'../app/server/server.js')],{
    cwd:__dirname,
    env:{...process.env,HOME:home,USERPROFILE:home,DUORUN_NO_OPEN:'1',DUORUN_OFFLINE:'1'},
    stdio:['ignore','pipe','pipe']
  });
  try{
    const url=await new Promise((ok,bad)=>{
      let buf='';
      const timer=setTimeout(()=>bad(Error('服务启动超时')),6000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',d=>{
        buf+=d;
        const m=buf.match(/http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]+/);
        if(m){clearTimeout(timer);ok(m[0])}
      });
      child.on('exit',code=>bad(Error('服务提前退出 '+code)));
    });
    const [origin,tok]=url.split('/#');
    const htmlRes=await fetch(origin+'/');
    assert.equal(htmlRes.status,200);
    assert.equal(await (await fetch(origin+'/ui.js')).text(),fs.readFileSync(path.join(__dirname,'../app/ui/ui.js'),'utf8'));
    assert.equal((await fetch(origin+'/server.js')).status,403);
    assert.match(await htmlRes.text(),new RegExp('v'+VERSION.replace(/\./g,'\\.')));
    const denyRes=await fetch(origin+'/state',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'});
    assert.equal(denyRes.status,403);
    const okRes=await fetch(origin+'/state',{method:'POST',headers:{Origin:origin,'X-DuoRun':tok,'Content-Type':'application/json'},body:'{}'});
    assert.equal(okRes.status,200);
    const state=await okRes.json();
    assert.equal(state.version,VERSION);
    assert.equal(state.offline,true);
    const catalog=await fetch(origin+'/models',{method:'POST',headers:{Origin:origin,'X-DuoRun':tok,'Content-Type':'application/json'},body:JSON.stringify({provider:'agy'})});
    assert.equal(catalog.status,400);
    assert.match((await catalog.json()).error,/离线模式/);
    assert.deepEqual(state.toolDetails,{});
    assert.equal(state.running,false);
    const refused=await fetch(origin+'/start',{method:'POST',headers:{Origin:origin,'X-DuoRun':tok,'Content-Type':'application/json'},body:'{}'});
    assert.equal(refused.status,400);
    assert.match((await refused.json()).error,/离线模式/);
  }finally{
    child.kill();
  }
});

test('Start.cmd 保持纯 ASCII + CRLF 且可被 Windows cmd.exe 正常启动',async()=>{
  const cmdPath=path.join(__dirname,'../Start.cmd');
  const raw=fs.readFileSync(cmdPath);
  for(const b of raw)assert.equal(b===9||b===10||b===13||(b>=32&&b<=126),true,'Start.cmd 不应含非 ASCII 字节，避免 cmd.exe chcp 65001 字节偏移错位');
  assert.equal(raw.includes(Buffer.from('\r\n')),true,'Start.cmd 必须使用 CRLF 换行');
  assert.equal(/[^\r]\n/.test(raw.toString('latin1')),false,'Start.cmd 不得包含裸 LF');
  if(process.platform!=='win32')return;
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-entry-'));
  const child=spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','cmd.exe'),['/c',cmdPath],{
    cwd:__dirname,
    env:{...process.env,USERPROFILE:home,HOME:home,LOCALAPPDATA:home,APPDATA:home,DUORUN_NO_OPEN:'1',DUORUN_OFFLINE:'1'},
    stdio:['ignore','pipe','pipe']
  });
  try{
    const out=await new Promise((ok,bad)=>{
      let buf='',err='';
      const timer=setTimeout(()=>bad(Error('Start.cmd 启动超时: '+err)),6000);
      child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
      child.stderr.on('data',d=>{err+=d});
      child.stdout.on('data',d=>{
        buf+=d;
        if(/http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]+/.test(buf)){clearTimeout(timer);ok(buf)}
      });
      child.on('exit',code=>bad(Error(`Start.cmd 异常退出(${code}): ${err||buf}`)));
    });
    assert.match(out,new RegExp('DuoRun v'+VERSION.replace(/\./g,'\\.')));
    const [,origin,key]=out.match(/(http:\/\/127\.0\.0\.1:\d+)\/#([a-f0-9]+)/);
    const call=async(name,body)=>{
      const res=await fetch(origin+'/'+name,{method:'POST',headers:{Origin:origin,'X-DuoRun':key,'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal(res.status,200);return res.json();
    };
    assert.match(await (await fetch(origin+'/')).text(),/id="new-job"/);
    const {id,offline}=await call('start',{demo:true});
    assert.equal(offline,true);
    await call('pause',{id,paused:true});
    await new Promise(resolve=>setTimeout(resolve,1600));
    const paused=await call('state',{id});
    assert.equal(paused.lastCompleted,'规划');
    assert.equal(paused.phase,'已暂停');
    assert.ok(fs.existsSync(path.join(home,'.duorun-jobs',id+'.json')));
    assert.equal((await call('resume',{id})).running,true);
    await call('stop',{id});
  }finally{
    const killer=spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});
    await require('node:events').once(killer,'exit');
    fs.rmSync(home,{recursive:true,force:true,maxRetries:5});
  }
});
