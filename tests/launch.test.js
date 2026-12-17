'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const http=require('node:http');

for(const desktop of [false,true])test((desktop?'桌面快捷方式':'Start.cmd')+'：中文路径、重复打开、占用与失败脱敏',
  {skip:process.platform!=='win32'},async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-launch-'));
  const root=path.join(home,'中文 应用'),repo=path.resolve(__dirname,'..');
  const env={...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,
    DUORUN_OFFLINE:'1',DUORUN_NO_OPEN:'1',TEST_BUSY_PORT:''};
  const ps=path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const cmd=path.join(env.SystemRoot,'System32','cmd.exe');
  const run=(exe,args,extra={})=>{
    const p=spawn(exe,args,{env:{...env,...extra},cwd:home,windowsHide:true,stdio:'ignore'});
    return once(p,'exit').then(([code])=>code);
  };
  const powershell=(args,extra)=>run(ps,['-NoProfile','-ExecutionPolicy','RemoteSigned',...args],extra);
  const dest=path.join(home,'Desktop');fs.mkdirSync(dest);
  const link=path.join(dest,'DuoRun.lnk'),finish=path.join(home,'finish');
  const launch=extra=>desktop
    ?powershell(['-Command','$ErrorActionPreference="Stop"; $p=Start-Process -FilePath $env:TEST_LINK -PassThru; $p.WaitForExit(); exit $p.ExitCode'],{...extra,TEST_LINK:link})
    :run(cmd,['/d','/c',path.join(root,'Start.cmd')],extra);
  const trace=path.join(home,'opened'),log=path.join(home,'DuoRun','startup.log');
  const lines=()=>fs.existsSync(trace)?fs.readFileSync(trace,'utf8').trim().split('\n'):[];
  const other=http.createServer((req,res)=>res.end('unrelated'));
  let first;
  t.after(async()=>{
    fs.writeFileSync(finish,'');
    if(first)await first;
    other.close();
    fs.rmSync(home,{recursive:true,force:true,maxRetries:5});
  });
  fs.mkdirSync(root);
  fs.cpSync(path.join(repo,'app'),path.join(root,'app'),{recursive:true});
  for(const file of ['Start.cmd','scripts/launch.ps1','scripts/CreateShortcut.ps1']){
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.copyFileSync(path.join(repo,file),path.join(root,file));
  }
  const server=path.join(root,'app/server/server.js');
  fs.copyFileSync(path.join(__dirname,'launch-fixture.cjs'),path.join(root,'app/server/launch-fixture.cjs'));
  fs.writeFileSync(server,"'use strict';require('./launch-fixture.cjs');\n"+fs.readFileSync(server,'utf8'));
  if(desktop){
    const create=()=>powershell(['-File',path.join(root,'scripts/CreateShortcut.ps1'),'-Destination',dest]);
    assert.equal(await create(),0);
    assert.equal(await create(),0);
    assert.ok(fs.statSync(link).size);
  }
  other.listen(0,'127.0.0.1');
  await once(other,'listening');
  const port=other.address().port;
  first=launch();
  for(let n=0;n<100&&!lines().length;n++)await delay(100);
  assert.equal(lines().length,1,'未收到已认证页面打开请求');
  assert.notEqual(Number(lines()[0].split(' ')[1]),port);
  assert.equal(await launch(),0);
  assert.deepEqual(lines(),[lines()[0],lines()[0]]);
  fs.writeFileSync(finish,'');
  assert.equal(await first,0);
  fs.unlinkSync(finish);
  assert.equal(await launch({TEST_BUSY_PORT:String(port)}),1);
  assert.equal(await (await fetch('http://127.0.0.1:'+port)).text(),'unrelated');
  const suffix=require('node:crypto').createHash('sha256').update(path.join(home,'DuoRun-Projects').toLowerCase()).digest('hex');
  const impostor=require('node:net').createServer(s=>s.end('HTTP/1.0 200 OK\n'));
  impostor.listen('\\\\.\\pipe\\DuoRun-'+suffix);
  await once(impostor,'listening');
  try{assert.equal(await launch(),1)}finally{impostor.close()}
  assert.equal(await launch({PATH:path.join(home,'missing')}),1);
  assert.equal(lines().length,2);
  const errors=fs.readFileSync(log,'utf8');
  assert.match(errors,/服务启动失败/);
  assert.match(errors,/无法确认/);
  assert.match(errors,/Node\.js 18/);
  assert.doesNotMatch(errors,/http:|#[a-f0-9]+|USERPROFILE|[A-Z]:\\/i);
});
