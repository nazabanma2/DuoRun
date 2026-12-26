'use strict';
// All inputs and credentials here are synthetic. No calls to installed AI tools.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {clean}=require('../../app/server/shared/redact');
const {shouldIgnore}=require('../../app/server/shared/paths');
const {resolveTool:tool}=require('../../app/server/shared/proc');
const {testEvidence,isTestCommand}=require('../../app/server/session/evidence');
const {parseAgyUsage}=require('../../app/server/providers/agy-provider');
const {readCodexQuota,parseCodexRateLimits}=require('../../app/server/providers/codex-provider');
const cmd=(command,code=0,tail='3 passed')=>({command,code,tail});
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
    assert.equal(testEvidence({commands:[c]}).passed,false,c.command+' '+c.tail);
  }
  for(const tail of ['3 passed','ℹ tests 3\nℹ pass 3\nℹ fail 0','Tests: 3 passed, 3 total','0 failed, 10 passed']){
    assert.equal(testEvidence({commands:[cmd('npm test',0,tail)]}).passed,true,tail);
  }
  for(const [command,tail] of [
    ['go test ./...','? example/pkg [no test files]\nok  example/app 0.122s'],
    ['cargo test','test result: ok. 3 passed; 0 failed;\ntest result: ok. 0 passed; 0 failed;'],
    ['node --test','✔ rejects 2 failed requests (5ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0']
  ])assert.equal(testEvidence({commands:[cmd(command,0,tail)]}).passed,true,tail);
});

test('自动验收拒绝只列出配置、全跳过和被零退出码掩盖的失败摘要',()=>{
  for (const c of ['pytest --fixtures','python -m pytest --markers','pytest --fixtures-per-test',
    'pytest --setup-plan','npx jest --showConfig','npx playwright test --list']) {
    assert.equal(isTestCommand(c),false,c);
  }
  const cases = [
    ['node --test','ok 1 - empty # SKIP\n1..1\n# tests 1\n# pass 0\n# skipped 1'],
    ['node --test','ok 1 - waiting # TODO\n# tests 1\n# pass 0\n# todo 1'],
    ['pytest','================ 3 skipped in 0.02s ================'],
    ['pytest','3 skipped, 1 warning in 0.04s'],
    ['npm test','Tests: 3 skipped, 3 total'],
    ['npm test','Tests  3 skipped (3)'],
    ['dotnet test','Failed! - Failed: 1, Passed: 4, Skipped: 0, Total: 5'],
    ['dotnet test','Passed! - Failed: 0, Passed: 0, Skipped: 4, Total: 4'],
    ['pytest','1 passed, 1 error in 0.02s']
  ];
  for (const [command,tail] of cases) assert.equal(testEvidence({commands:[cmd(command,0,tail)]}).passed,false,tail);
  for (const [command,tail] of [
    ['pytest','2 passed, 3 skipped, 1 warning in 0.05s'],
    ['pytest','2 skipped, 1 passed in 0.3s'],
    ['node --test','ok 1 - foo # SKIP\nok 2 - bar\n# pass 1\n# skipped 1'],
    ['npm test','Tests: 1 passed, 3 skipped, 4 total'],
    ['dotnet test','Passed! - Failed: 0, Passed: 5, Skipped: 2, Total: 7'],
    ['go test ./...','? example/a [no test files]\nok  example/b (cached)'],
    ['node --test','✔ returns 1 failure for malformed data\nℹ pass 1\nℹ fail 0']
  ]) assert.equal(testEvidence({commands:[cmd(command,0,tail)]}).passed,true,tail);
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
