'use strict';
// All inputs and credentials here are synthetic. No calls to installed AI tools.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {clean,isTestCommand,marker,pipeline,codexResult,agyResult,copyProject,copySelectedAsync,listSource,snapshot,shouldIgnore,run,tool}=require('../app/server/core');
const {parseAgyUsage,parseCodexRateLimits,readCodexQuota}=require('../app/server/quota');

const lines=(...items)=>items.map(x=>JSON.stringify(x)).join('\n');
const msg=text=>({type:'item.completed',item:{type:'agent_message',text}});
const done={type:'turn.completed'};
const executed=(command,code=0,tail='3 passed',extra={})=>({
  type:'item.completed',item:{type:'command_execution',command,exit_code:code,aggregated_output:tail,...extra}
});
const cmd=(command,code=0,tail='3 passed')=>({command,code,tail});
async function review(work,more=[],extra={}){
  const queue=[{text:'验收计划'},work,{text:'PASS'},...more];
  const calls=[];
  const result=await pipeline({task:'校验',rounds:more.length/2,dir:'.',
    signal:new AbortController().signal,log(){},step(){},...extra,
    call:async(who,request)=>{calls.push({who,request});return queue.shift()}});
  return {result,calls};
}

test('查看、打印、语法检查、仅收集、掩盖退出码均不算测试',()=>{
  const negative=[
    'ls tests','dir .\\test','type src\\foo.test.js','cat test.py','Get-Content tests/test_api.py',
    'Get-ChildItem -Recurse -Filter *.test.js','rg "npm test"','echo npm test','Write-Output "pytest"',
    'where.exe pytest','which jest','Get-Command vitest','git diff --check','git status -- tests',
    'Test-Path .\\tests\\a.test.js','test -e tests','[ -f test.py ]','node --check tests/suite.test.js',
    'python -m compileall tests','python -c "print(\'pytest\')"','node -e "console.log(\'test\')"',
    'npm install jest','npm run build --test','pip show pytest','npx playwright --version','pytest --collect-only',
    'pytest --help','npx jest --listTests','dotnet test --list-tests','npm test -- --passWithNoTests',
    'mvn test -DskipTests','npm test --if-present','node --test -v','pytest -V','npx vitest -v','ctest -N',
    'node --test || echo ok','npm test; exit 0','pytest | cat','false && npm test',
    'powershell.exe -NoProfile -Command "Test-Path .\\tests\\a.js"',
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-Content tests/a.test.js"',
    'cmd /c "echo node --test"','bash -lc \'echo pytest\'','echo test && exit 0',
    'node --test # demo','node --test\nexit 0','node --test && echo ok || true'
  ];
  assert.deepEqual(negative.filter(isTestCommand),[]);
});

test('兼容 Windows 外层命令、实际运行器与显式测试脚本',()=>{
  const positive=[
    'node --test','node --test tests/one.test.js','node selftest.js','node scripts/test-api.mjs',
    'node ./tests/math.spec.js','npm test','npm.cmd run test:unit','pnpm test','yarn run test',
    'bun test','npx vitest run','npx --no-install jest --runInBand','npx playwright test',
    'python -m unittest discover','py -3 -m pytest -q','pytest -v','python tests/test_app.py','npm t',
    'go test ./...','cargo test','dotnet test','mvn test','gradlew.bat test','ctest -V',
    'powershell.exe -NoProfile -Command "node --test .\\test.js"',
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "npm.cmd test"',
    '"C:\\Program Files\\nodejs\\node.exe" --test "C:\\temp dir\\suite.js"',
    "bash -lc 'pytest -q'",'cmd.exe /d /s /c "npm test"'
  ];
  assert.deepEqual(positive.filter(c=>!isTestCommand(c)),[]);
});

test('TESTED 和 PASS 不能替代测试，零用例、失败和中断不会放行',async()=>{
  for(const c of [
    cmd('echo test'),cmd('node --test',0,'ℹ tests 0\nℹ pass 0'),cmd('node --test',0,'1..0'),
    cmd('node --test',0,'# tests 3\n# pass 0\n# skipped 3'),cmd('pytest',0,'no tests ran in 0.1s'),
    cmd('pytest',0,'3 failed, 1 passed in 0.2s'),cmd('npm test',0,'Tests: 1 failed, 2 passed, 3 total'),
    cmd('node --test',0,'# fail 2'),cmd('go test ./...',0,'? example/pkg [no test files]'),
    cmd('cargo test',0,'test result: ok. 0 passed; 0 failed;'),cmd('node --test',null),cmd('node --test','0'),
    cmd('node --test',1),cmd('npm test || echo ok')
  ]){
    const {result}=await review({text:'TESTED',commands:[c]});
    assert.match(result,/上限/,c.command+' '+c.tail);
  }
  for(const tail of ['3 passed','ℹ tests 3\nℹ pass 3\nℹ fail 0','Tests: 3 passed, 3 total','0 failed, 10 passed']){
    assert.equal((await review({text:'TESTED',commands:[cmd('npm test',0,tail)]})).result,'审查通过',tail);
  }
  for(const [command,tail] of [
    ['go test ./...','? example/pkg [no test files]\nok  example/app 0.122s'],
    ['cargo test','test result: ok. 3 passed; 0 failed;\ntest result: ok. 0 passed; 0 failed;'],
    ['node --test','✔ rejects 2 failed requests (5ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0']
  ])assert.equal((await review({text:'TESTED',commands:[cmd(command,0,tail)]})).result,'审查通过',tail);
});

test('重测和返修按本轮有效结果判定，提供失败原因与关键证据',async()=>{
  const work=commands=>({text:'TESTED',commands});
  assert.match((await review(work([cmd('npm test'),cmd('npm test',1),cmd('echo test')]))).result,/上限/);
  assert.equal((await review(work([cmd('npm test',1),cmd('npm test')]))).result,'审查通过');
  const {result,calls}=await review(work([cmd('echo test')]),[work([cmd('node --test')]),{text:'PASS'}]);
  assert.equal(result,'审查通过');
  assert.match(calls[3].request,/未确认测试成功|未识别.*测试/);
  const noisy=Array.from({length:9},()=>cmd('echo '+ 'x'.repeat(590),0,'a'.repeat(590)));
  const evidence=await review(work([cmd('node --test suite.js',0,'SUCCESS_EVIDENCE'),...noisy]));
  assert.match(evidence.calls[2].request,/SUCCESS_EVIDENCE/);
});

test('不采信引文、带否定或未完成回合中的结论',()=>{
  for(const text of ['不是 PASS','> PASS','~~PASS~~','PASS or FIX','未通过\n\`\`\`PASS\n\`\`\`'])
    assert.notEqual(marker(text),'PASS',text);
  assert.equal(marker('\`\`\`PASS\`\`\`'),'PASS');
  assert.equal(marker('结论：**PASS**'),'PASS');
  for(const events of [[msg('TESTED'),done,{type:'turn.started'}],[msg('TESTED'),done,msg('另一个回合')],[msg('TESTED'),{type:'turn.failed'},done]]){
    assert.throws(()=>codexResult(lines(...events)));
  }
  const success={event:'result',result:{status:'SUCCESS',response:'PASS'}};
  assert.throws(()=>agyResult(lines(success,{event:'error',error:'failed'})));
  assert.throws(()=>agyResult(lines(success,{event:'init'})));
  assert.throws(()=>agyResult(lines({event:'step_update',step_update:{step_type:'agent_response',text_delta:'PASS'}})));
  assert.equal(agyResult(lines(success),'Warning: soft-denied').text,'PASS');
});

test('截断的命令、失败状态、测试后继续改文件不能成为成功证据',async()=>{
  for(const events of [
    [executed('node --test '+ 'x'.repeat(650)+' || true')],
    [executed('node --test --flag authorization: dummy || exit 0')],
    [executed('npm test',0,'3 passed',{status:'failed'})],
    [executed('npm test'),{type:'item.completed',item:{type:'file_change',status:'completed',changes:[{path:'src.js',kind:'update'}]}}]
  ]){
    const work=codexResult(lines(...events,msg('TESTED'),done));
    assert.match((await review(work)).result,/上限/);
  }
});

test('空响应、未结束的工具调用和跨回合拼接不会当成完整交接',()=>{
  for(const response of ['',null,{text:'PASS'}])
    assert.throws(()=>agyResult(JSON.stringify({status:'SUCCESS',response})),/答复|完整/);
  const started={type:'item.started',item:{type:'command_execution',id:'t',command:'npm test'}};
  assert.throws(()=>codexResult(lines(executed('node --test'),started,msg('TESTED'),done)),/完整|完成/);
  assert.throws(()=>codexResult(lines(executed('node --test'),{type:'turn.started'},msg('TESTED'),done)),/回合/);
  const valid=codexResult('\ufeff'+lines({type:'turn.started'},started,executed('npm test',0,'3 passed',{id:'t'}),msg('TESTED'),done));
  assert.equal(valid.commands[0].code,0);
});

test('日志清理覆盖 JSON、命令行、请求头、网址、终端和多行密钥',()=>{
  const samples=[
    'password="FAKE_first FAKE_second"',"'client_secret': 'FAKE_secret'",
    '{"api_key":"FAKE_json","refresh_token":"FAKE_refresh"}',
    'Authorization: Basic FAKE_basic','Authorization: Bearer FAKE_bearer',
    'Cookie: sid=FAKE_cookie; lang=en; user=FAKE_user','Set-Cookie: SID=FAKE_sid; HttpOnly',
    'curl -H "X-API-Key: FAKE_header"','--api-key FAKE_argument --password "FAKE_pw FAKE_tail"',
    'https://user:FAKE_url@example.invalid/x?access_token=FAKE_query&x=1',
    'OPENAI_API_KEY=FAKE_env\nGITHUB_TOKEN=FAKE_token','Bearer FAKE_one','登录 (FAKE_user@example.invalid)',
    '-----BEGIN PRIVATE KEY-----\nFAKE_pem\n-----END PRIVATE KEY-----',
    '\x1b[32mpass\x1b[0mword=FAKE_ansi\x1b]0;FAKE_title\x07',
    'sk-proj-FAKE_01234567890123456789','github_pat_FAKE_12345678901234567890',
    '{"data":"{\\"token\\":\\"FAKE_nested\\"}"}','Bearer "FAKE_quoted"',
    'https://example.invalid/data?key=FAKE_key&ok=1','//registry.invalid/:_authToken=FAKE_npm',
    'https://example.invalid/cb?auth=FAKE_url','curl -u user:FAKE_basic https://example.invalid',
    'curl --user "name:FAKE_credentials"','token:\n  FAKE_indented','{"client_id": "FAKE_id"}'
  ];
  for(const s of samples){
    const out=clean(s);
    assert.doesNotMatch(out,/FAKE_|\x1b/);
    assert.equal(clean(out),out);
  }
  assert.equal(clean('共 2 个测试\nnode --test tests/token.test.js\nTESTED'),'共 2 个测试\nnode --test tests/token.test.js\nTESTED');
  assert.equal(clean('ℹ pass 10\nℹ fail 0'),'ℹ pass 10\nℹ fail 0');
  assert.doesNotMatch(clean('http://127.0.0.1:1234/#'+'a'.repeat(48)),/a{48}/);
});

test('CLI 结果与异常脱敏，避免截短后露出尾部',async()=>{
  const res=codexResult(lines(executed('npm test -- --token FAKE_cmd',0,'password="'+'x'.repeat(900)+' FAKE_end"'),msg('{"secret":"FAKE_json"}\nTESTED'),done));
  assert.doesNotMatch(JSON.stringify(res),/FAKE_/);
  assert.doesNotMatch(agyResult('{"status":"SUCCESS","response":"--token FAKE_text"}').text,/FAKE_/);
  await assert.rejects(run([process.execPath],['-e','console.error(JSON.stringify({token:"FAKE_stderr"}));process.exitCode=4'],os.tmpdir(),'',new AbortController().signal,4000),
    e=>/4/.test(e.message)&&!e.message.includes('FAKE_'));
});

function temp(t){
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-regression-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const make=name=>{const p=path.join(d,name);fs.mkdirSync(p);return p};
  return {d,make};
}

test('敏感文件、工具配置和源码的边界',()=>{
  for(const f of ['.env','.env.dev','.envrc','.env.backup','.npmrc','credentials.json','client_secret.json','service-account-dev.json','id_ed25519','server.key','my.pem','auth.json'])
    assert.equal(shouldIgnore(f),true,f);
  for(const f of ['auth.js','tokens.css','auth.test.js','auth.schema.json','tokens.design.json','secret.ts','test.env.js','.env.example','.env.sample','.env.template','services.json'])
    assert.equal(shouldIgnore(f),false,f);
  for(const f of ['auth','tokens','src','test','templates'])assert.equal(shouldIgnore(f,true),false,f);
});

test('拒绝敏感源目录、重叠或非空目标，不写原件',t=>{
  const {d,make}=temp(t),src=make('src'),out=make('out'),secret=make('.ssh');
  fs.writeFileSync(path.join(secret,'config'),'fixture');
  fs.writeFileSync(path.join(src,'a.js'),'original');
  assert.throws(()=>copyProject(secret,out));
  assert.throws(()=>copyProject(src,d));
  assert.throws(()=>copyProject(src,src));
  fs.writeFileSync(path.join(out,'keep.js'),'keep');
  assert.throws(()=>copyProject(src,out));
  assert.deepEqual(fs.readdirSync(out),['keep.js']);
  assert.equal(fs.readFileSync(path.join(src,'a.js'),'utf8'),'original');
});

test('拒绝根联接，跳过嵌套联接、循环和损坏链接',t=>{
  const {d,make}=temp(t),src=make('src'),out=make('out'),ext=make('external');
  const link=(p,at)=>fs.symlinkSync(p,at,process.platform==='win32'?'junction':'dir');
  fs.writeFileSync(path.join(src,'ok.js'),'1');
  fs.writeFileSync(path.join(ext,'outside.txt'),'2');
  link(ext,path.join(d,'alias'));
  link(ext,path.join(src,'outside'));
  link(src,path.join(src,'cycle'));
  link(path.join(d,'missing'),path.join(src,'broken'));
  assert.throws(()=>copyProject(src,path.join(d,'alias')));
  assert.throws(()=>copyProject(path.join(d,'alias'),out));
  assert.throws(()=>snapshot(path.join(d,'alias')));
  const info=copyProject(src,out);
  assert.equal(info.files,1);
  assert.deepEqual(info.skipped.sort(),['broken','cycle','outside']);
  assert.deepEqual(fs.readdirSync(ext),['outside.txt']);
  assert.deepEqual([...snapshot(src).keys()],['ok.js']);
});

test('同大小、同时间戳的大文件变更仍可识别',t=>{
  const {make}=temp(t),d=make('data'),f=path.join(d,'large.bin');
  const data=Buffer.alloc(8*1024*1024+1);
  fs.writeFileSync(f,data);
  fs.utimesSync(f,100000,100000);
  const before=snapshot(d);
  data[0]=1;
  fs.writeFileSync(f,data);
  fs.utimesSync(f,100000,100000);
  assert.notEqual(snapshot(d).get('large.bin'),before.get('large.bin'));
});

test('超过复制预算时在写入超大文件之前停止',t=>{
  const {make}=temp(t),src=make('src'),out=make('out'),f=path.join(src,'huge.dat');
  fs.writeFileSync(f,'');
  fs.truncateSync(f,250*1024*1024+1);
  assert.throws(()=>copyProject(src,out),/250 MiB/);
  assert.deepEqual(fs.readdirSync(out),[]);
});

test('在阶段回调或阶段交接停止后不再启动下一次 CLI',async()=>{
  for(const hook of ['step','afterWork']){
    const ctl=new AbortController();
    const queue=[{text:'规划'},{text:'TESTED',commands:[cmd('npm test')]}];
    let calls=0;
    await assert.rejects(pipeline({task:'demo',rounds:1,dir:'.',signal:ctl.signal,log(){},step(){},
      call:async()=>{calls++;return queue.shift()},[hook]:()=>ctl.abort()}),/停止/);
    assert.equal(calls,hook==='step'?0:2);
  }
});

test('Windows npm 和 pnpm 包装器只解析 JS 路径，不执行批处理内容',{skip:process.platform!=='win32'},t=>{
  const {d,make}=temp(t),bin=make('mock bin'),js=path.join(d,'codex.js');
  const original=process.env.PATH;
  fs.writeFileSync(js,'');
  try{
    process.env.PATH=bin;
    for(const base of ['%dp0%\\','%~dp0']){
      fs.writeFileSync(path.join(bin,'codex.cmd'),'node "'+base+'..\\codex.js" %*\r\n');
      assert.deepEqual(tool('codex'),[process.execPath,js]);
    }
  }finally{process.env.PATH=original}
});

test('copySelectedAsync 与 listSource 仅安全带入指定相对文件且过滤敏感与链接',async t=>{
  const {make}=temp(t),src=make('big-src'),dst=make('work-dst');
  fs.mkdirSync(path.join(src,'history'));
  fs.writeFileSync(path.join(src,'baseline.py'),'print(1)');
  fs.writeFileSync(path.join(src,'history','exp1.md'),'# exp1');
  fs.writeFileSync(path.join(src,'.env'),'SECRET=1');
  const big=path.join(src,'data.bin');
  fs.writeFileSync(big,'');fs.truncateSync(big,260*1024*1024);
  const listed=listSource(src,'');
  assert.ok(listed.entries.some(e=>e.rel==='baseline.py'&&!e.isDir));
  assert.ok(listed.entries.some(e=>e.rel==='history'&&e.isDir));
  assert.ok(!listed.entries.some(e=>e.name==='.env'));
  await assert.rejects(copySelectedAsync(src,dst,['../escape.txt']),/越界/);
  await assert.rejects(copySelectedAsync(src,dst,[path.join(src,'baseline.py')]),/相对路径/);
  await assert.rejects(copySelectedAsync(src,dst,['.env']),/安全规则/);
  const info=await copySelectedAsync(src,dst,['baseline.py','history/exp1.md']);
  assert.equal(info.files,2);
  assert.equal(fs.lstatSync(path.join(dst,'baseline.py')).nlink,1);
  assert.equal(fs.existsSync(path.join(dst,'data.bin')),false);
});

test('parseAgyUsage 与 readCodexQuota 正确解析额度并清理控制序列',t=>{
  const agy=parseAgyUsage('\x1B[32mspinner\rGemini Models          Five Hour Limit Remaining  76%   2026-12-18 10:00 CST\nGemini Models          Weekly Limit Remaining     92%   2026-12-20 12:00 CST\n');
  assert.equal(agy.ok,true);
  assert.equal(agy.gemini.fiveHourRemaining,76);
  assert.equal(agy.gemini.weeklyRemaining,92);
  const {d}=temp(t);
  assert.equal(readCodexQuota(d).ok,false);
  const sessDir=path.join(d,'.codex','sessions','2026','12');
  fs.mkdirSync(sessDir,{recursive:true});
  const future=Math.floor(Date.now()/1000)+3600;
  const past=Math.floor(Date.now()/1000)-3600;
  fs.writeFileSync(path.join(sessDir,'rollout.jsonl'),[
    JSON.stringify({type:'meta'}),
    JSON.stringify({payload:{rate_limits:{limit_id:'codex',primary:{used_percent:18.5,resets_at:future},secondary:{used_percent:4,resets_at:future+86400}}}})
  ].join('\n'));
  const cx=readCodexQuota(d);
  assert.equal(cx.ok,true);
  assert.equal(cx.remainingPercent,81.5);
  assert.equal(cx.secondaryRemainingPercent,96);
  const expired=parseCodexRateLimits({rateLimits:{limitId:'codex',primary:{usedPercent:91,resetsAt:past},secondary:{usedPercent:35,resetsAt:future}}});
  assert.equal(expired.ok,true);
  assert.equal(expired.remainingPercent,100);
  assert.equal(expired.secondaryRemainingPercent,65);
});
