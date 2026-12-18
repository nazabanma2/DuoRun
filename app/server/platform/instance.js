'use strict';
const net=require('node:net');
const {createHash,randomBytes}=require('node:crypto');
const {LEGACY_PROJECTS_DIR:root}=require('../shared/constants');

// Keep the original per-profile queue lock, including across upgrades.
// Only the owner opens its own URL. Never exchange a URL or bearer token.
const pipe='\\\\.\\pipe\\DuoRun-'+createHash('sha256').update(root.toLowerCase()).digest('hex');
function readLine(socket,done){
  let data='';
  socket.setTimeout(8000,()=>socket.destroy());
  socket.setEncoding('ascii');
  socket.on('data',part=>{
    data+=part;
    if(data.length>120)return socket.destroy();
    if(data.endsWith('\n')){
      socket.pause();
      done(data.slice(0,-1));
    }
  });
}
function requestOpen(mode,open){
  return new Promise((resolve,reject)=>{
    const nonce=randomBytes(16).toString('hex');
    const socket=net.connect(pipe,()=>socket.write('DuoRun/1 '+mode+' '+(open?'open':'check')+' '+nonce+'\n'));
    socket.once('error',reject);
    socket.once('close',()=>reject(Error('未收到 DuoRun 响应')));
    readLine(socket,line=>{
      socket.destroy();
      if(line==='DuoRun/1 ready '+nonce)resolve();
      else reject(Error('现有实例不兼容或未就绪'));
    });
  });
}
function acquire(mode,start,reopen,fail){
  const guard=net.createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    readLine(socket,async line=>{
      const match=/^DuoRun\/1 (offline|normal) (check|open) ([a-f0-9]{32})$/.exec(line);
      if(!match||match[1]!==mode)return socket.destroy();
      try{
        if(!await ready)return socket.destroy();
        if(match[2]==='open')await reopen();
        socket.end('DuoRun/1 ready '+match[3]+'\n');
      }catch{socket.destroy()}
    });
  });
  let ready;
  guard.on('error',e=>{
    if(e.code!=='EADDRINUSE')return fail(2);
    requestOpen(mode,!process.env.DUORUN_NO_OPEN).then(()=>{
      console.log('DuoRun 已运行，已复用现有实例。');
    },()=>fail(2));
  });
  guard.listen(pipe,()=>{ready=start()});
  return guard;
}
module.exports={acquire};
