'use strict';
const {spawn}=require('node:child_process');
const os=require('node:os');
const {VERSION,tool,resolveStoreCodex,killTree,modelArgs,clean}=require('./core');
const cache=new Map(),pending=new Map();
const unavailable='无法读取目录，请检查 CLI 版本及登录状态后刷新';
// Only link rows when both the CLI slug and display name identify the same family and level.
function families(items){
  const groups=new Map();
  for(const row of items){
    const m=row.name.match(/^(.+?) \((minimal|low|medium|high|xhigh|max|ultra)\)$/i);
    if(!m)continue;
    const level=m[2].toLowerCase();
    if(!row.id.endsWith('-'+level))continue;
    const stem=row.id.slice(0,-level.length-1);
    if(!stem)continue;
    if(!groups.has(stem))groups.set(stem,[]);
    groups.get(stem).push({row,level,name:m[1]});
  }
  for(const [stem,rows] of groups){
    const name=rows[0].name,base=items.find(x=>x.id===stem);
    if(rows.some(x=>x.name!==name)|| (base?base.name!==name:rows.length<2))continue;
    if(base)base.family={stem,name,level:''};
    for(const {row,level} of rows)row.family={stem,name,level};
  }
  return items;
}
function supports(k,id,level){
  const row=cache.get(k)?.items.find(x=>x.id===id);
  return k==='agy'?row?.family?.level===level:row?.efforts?.includes(level);
}
function query(provider,bin,timeout=15000){
  return new Promise((resolve,reject)=>{
    const agy=provider==='agy';
    const args=agy?['models']:['app-server','--listen','stdio://'];
    const p=spawn(bin[0],[...bin.slice(1),...args],{
      cwd:os.homedir(),env:process.env,windowsHide:true,detached:process.platform!=='win32',shell:false,stdio:'pipe'
    });
    const items=new Map(),cursors=new Set();
    let size=0,buf='',id=1,done=false,closed=false;
    const timer=setTimeout(()=>fail('目录查询超时，请刷新'),timeout);
    function fail(message=unavailable){
      if(closed)return;
      closed=true;clearTimeout(timer);
      if(p.exitCode===null&&!p.signalCode)killTree(p);
      reject(Error(message));
    }
    function add(key,label,levels){
      if(typeof key!=='string'||!key||clean(key)!==key||/^(sk-|ghp_|github_pat_)/i.test(key))return;
      try{modelArgs(key)}catch{return}
      if(items.size>=1000)throw Error();
      const efforts=Array.isArray(levels)?[...new Set(levels.map(x=>x?.reasoningEffort)
        .filter(x=>typeof x==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(x)))]:[];
      items.set(key,{id:key,...(efforts.length?{efforts}:{}),name:typeof label==='string'?clean(label).trim().slice(0,120)||key:key});
    }
    function send(obj){p.stdin.write(JSON.stringify(obj)+'\n')}
    function page(cursor){
      send({id:++id,method:'model/list',params:{limit:50,includeHidden:false,cursor}});
    }
    function line(raw){
      if(!raw.trim()||done)return;
      if(agy){
        const m=raw.replace(/\x1b\[[0-9;]*m/g,'').trim().match(/^(\S+)(?:\t+| {2,})(.+)$/);
        if(m&&!/^(id|slug|model|error|warning|info)$/i.test(m[1]))add(m[1],m[2]);
        return;
      }
      const msg=JSON.parse(raw);
      if(msg.method||msg.id!==id)return;
      if(msg.error||!msg.result)throw Error();
      if(id===1){
        send({method:'initialized',params:{}});
        return page();
      }
      const {data,nextCursor}=msg.result;
      if(!Array.isArray(data))throw Error();
      for(const m of data)if(!m.hidden)add(m.model??m.id,m.displayName,m.supportedReasoningEfforts);
      if(nextCursor!=null){
        if(typeof nextCursor!=='string'||!nextCursor||nextCursor.length>4096||cursors.has(nextCursor)||cursors.size>=20)throw Error();
        cursors.add(nextCursor);return page(nextCursor);
      }
      done=true;p.stdin.end();
    }
    p.on('error',()=>fail());
    p.stdin.on('error',()=>fail());
    for(const stream of [p.stdout,p.stderr]){
      stream.on('error',()=>fail());
      stream.setEncoding('utf8');
      stream.on('data',chunk=>{
        if(closed)return;
        size+=Buffer.byteLength(chunk);
        if(size>2*1024*1024)return fail('模型目录输出超限');
        if(stream===p.stderr)return;
        buf+=chunk;
        const lines=buf.split('\n');buf=lines.pop();
        try{for(const s of lines)line(s)}catch{fail()}
      });
    }
    p.stdout.on('end',()=>{if(!closed&&buf)try{line(buf)}catch{fail()}});
    p.on('close',code=>{
      if(closed)return;
      if(code!==0||(!agy&&!done)||!items.size)return fail();
      closed=true;clearTimeout(timer);resolve(agy?families([...items.values()]):[...items.values()]);
    });
    if(agy)p.stdin.end();
    else send({method:'initialize',id,params:{clientInfo:{name:'duorun',title:'DuoRun',version:VERSION},capabilities:{experimentalApi:false}}});
  });
}
async function catalog(provider,refresh=false){
  if(!['agy','codex'].includes(provider))throw Error('无效的 CLI');
  if(pending.has(provider))return pending.get(provider);
  const old=cache.get(provider);
  if(!refresh&&old&&Date.now()-old.at<300000)return old;
  const request=(async()=>{
    try{
      let bin=tool(provider);
      if(!bin&&provider==='codex'&&process.platform==='win32')bin=await resolveStoreCodex();
      if(!bin)throw Error();
      const items=await query(provider,bin);
      const result={items,at:Date.now()};
      cache.set(provider,result);
      return result;
    }catch(e){
      cache.delete(provider);
      return {items:old?.items||[],at:old?.at||0,error:['目录查询超时，请刷新','模型目录输出超限'].includes(e.message)?e.message:unavailable};
    }
  })();
  pending.set(provider,request);
  try{return await request}finally{pending.delete(provider)}
}
module.exports={catalog,query,supports,families};
