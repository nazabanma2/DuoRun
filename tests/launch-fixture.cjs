'use strict';
// Loaded ONLY in the disposable Windows launch fixture, before server.js.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const http=require('node:http'),cp=require('node:child_process');
const home=path.resolve(__dirname,'../../..');
assert.match(path.basename(home),/^duorun-launch-/);
assert.equal(require('node:os').homedir(),home);
assert.equal(process.env.DUORUN_OFFLINE,'1');
assert.equal(process.env.LOCALAPPDATA,home);
delete process.env.DUORUN_NO_OPEN; // Exercise opening, with the OS boundary replaced below.
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(port,...args){
  assert.equal(port,0);
  if(process.env.TEST_BUSY_PORT)port=Number(process.env.TEST_BUSY_PORT);
  return listen.call(this,port,...args);
};
cp.spawn=(exe,args)=>{
  assert.equal(path.basename(exe),'rundll32.exe');
  assert.equal(args[0],'url.dll,FileProtocolHandler');
  const url=new URL(args[1]);
  assert.equal(url.hostname,'127.0.0.1');
  assert.match(url.hash,/^#[0-9a-f]{48}$/);
  // Verify authenticated readiness in memory. Persist only the PID and port.
  const mock=new (require('node:events').EventEmitter)();
  mock.unref=()=>{};
  (async()=>{
    const res=await fetch(url.origin+'/state',{method:'POST',body:'{}',
      headers:{Origin:url.origin,'Content-Type':'application/json','X-DuoRun':url.hash.slice(1)}});
    assert.equal(res.status,200);
    assert.equal((await res.json()).offline,true);
    fs.appendFileSync(path.join(home,'opened'),process.pid+' '+url.port+'\n');
    mock.emit('spawn');
  })().catch(err=>mock.emit('error',err));
  return mock;
};
const timer=setInterval(()=>{
  if(fs.existsSync(path.join(home,'finish'))){
    clearInterval(timer);
    if(process.argv.includes('--desktop'))process.stdin.push('exit\n');
    else process.emit('SIGINT');
  }
},100);
timer.unref();
// Never leave a test service behind on assertion failure.
setTimeout(()=>process.exit(90),45000).unref();
