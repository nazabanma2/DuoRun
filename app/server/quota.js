'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {VERSION,tool,resolveStoreCodex,killTree,run}=require('./core');
const {clean}=require('./redact');

function stripAnsi(raw){
  return String(raw||'').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g,'').split('\n').map(l=>l.split('\r').pop()).join('\n');
}

function parseAgyUsage(raw){
  const text=stripAnsi(raw);
  const res={
    ok:false,
    gemini:{fiveHourRemaining:null,fiveHourResetsAt:null,weeklyRemaining:null,weeklyResetsAt:null},
    claude:{fiveHourRemaining:null,fiveHourResetsAt:null,weeklyRemaining:null,weeklyResetsAt:null}
  };
  for(const line of text.split('\n').map(x=>x.trim()).filter(Boolean)){
    const m=line.match(/^(Gemini Models|Claude and GPT models)\s+(Weekly Limit Remaining|Five Hour Limit Remaining)\s+(\d+(?:\.\d+)?)%(?:\s+(.+))?$/i);
    if(!m)continue;
    res.ok=true;
    const pool=m[1].toLowerCase().startsWith('gemini')?'gemini':'claude';
    const pct=Number.parseFloat(m[3]);
    const reset=m[4]?m[4].trim():null;
    if(m[2].toLowerCase().startsWith('weekly')){
      res[pool].weeklyRemaining=pct;res[pool].weeklyResetsAt=reset;
    }else{
      res[pool].fiveHourRemaining=pct;res[pool].fiveHourResetsAt=reset;
    }
  }
  return res;
}

function collectJsonl(dir,out=[]){
  if(!fs.existsSync(dir))return out;
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue;
    const full=path.join(dir,entry.name);
    if(entry.isDirectory())collectJsonl(full,out);
    else if(entry.isFile()&&entry.name.endsWith('.jsonl')){
      try{out.push({path:full,mtimeMs:fs.lstatSync(full).mtimeMs})}catch{}
    }
  }
  return out;
}

function parseSlot(slot,nowMs){
  if(!slot||typeof slot!=='object')return {pct:null,resetsAt:null};
  const resets=typeof slot.resetsAt==='number'?slot.resetsAt:typeof slot.resets_at==='number'?slot.resets_at:null;
  if(resets!==null&&resets*1000<=nowMs)return {pct:100,resetsAt:null};
  const used=typeof slot.usedPercent==='number'?slot.usedPercent:typeof slot.used_percent==='number'?slot.used_percent:null;
  if(used===null||!Number.isFinite(used))return {pct:null,resetsAt:null};
  return {
    pct:Math.max(0,Math.min(100,Math.round((100-used)*10)/10)),
    resetsAt:resets!==null?new Date(resets*1000).toISOString():null
  };
}

function parseCodexRateLimits(raw,nowMs=Date.now()){
  const rl=raw?.rateLimitsByLimitId?.codex||raw?.rateLimits||raw;
  if(!rl||typeof rl!=='object')return null;
  const primary=parseSlot(rl.primary,nowMs);
  const secondary=parseSlot(rl.secondary,nowMs);
  if(primary.pct===null&&secondary.pct===null)return null;
  return {
    ok:true,
    remainingPercent:primary.pct,
    secondaryRemainingPercent:secondary.pct,
    resetsAt:primary.resetsAt,
    secondaryResetsAt:secondary.resetsAt,
    planType:rl.planType||rl.plan_type||null,
    error:''
  };
}

function readCodexQuota(homeDir=os.homedir(),nowMs=Date.now()){
  const empty={ok:false,remainingPercent:null,secondaryRemainingPercent:null,resetsAt:null,secondaryResetsAt:null,planType:null,error:''};
  const root=path.join(homeDir,'.codex','sessions');
  const files=collectJsonl(root).sort((a,b)=>b.mtimeMs-a.mtimeMs);
  let fallback=null;
  for(const f of files.slice(0,10)){
    try{
      const lines=fs.readFileSync(f.path,'utf8').split('\n');
      for(let i=lines.length-1;i>=0;i--){
        const line=lines[i];
        if(!line||!line.includes('rate_limits'))continue;
        const rl=JSON.parse(line)?.payload?.rate_limits;
        const parsed=parseCodexRateLimits(rl,nowMs);
        if(!parsed)continue;
        if(!rl.limit_id||rl.limit_id==='codex')return {...parsed,source:'session'};
        if(!fallback)fallback={...parsed,source:'session'};
      }
    }catch{}
  }
  if(fallback)return fallback;
  return {...empty,error:files.length?'近期会话无额度采样':'暂无本地会话采样'};
}

function queryCodexQuotaRpc(bin,timeout=12000){
  return new Promise((resolve,reject)=>{
    const p=spawn(bin[0],[...bin.slice(1),'app-server','--listen','stdio://'],{
      cwd:os.homedir(),env:process.env,windowsHide:true,detached:process.platform!=='win32',shell:false,stdio:'pipe'
    });
    let size=0,buf='',closed=false,result=null;
    const timer=setTimeout(()=>fail('Codex 额度查询超时'),timeout);
    function fail(msg='Codex 额度查询失败'){
      if(closed)return;
      closed=true;clearTimeout(timer);
      if(p.exitCode===null&&!p.signalCode)killTree(p);
      reject(Error(msg));
    }
    function send(obj){p.stdin.write(JSON.stringify(obj)+'\n')}
    function onLine(raw){
      if(!raw.trim()||result)return;
      const msg=JSON.parse(raw);
      if(msg.method)return;
      if(msg.id===1){
        if(msg.error||!msg.result)throw Error();
        send({method:'initialized',params:{}});
        send({id:2,method:'account/rateLimits/read',params:{}});
        return;
      }
      if(msg.id===2){
        if(msg.error||!msg.result)throw Error();
        const parsed=parseCodexRateLimits(msg.result);
        if(!parsed)throw Error();
        result={...parsed,source:'live'};
        p.stdin.end();
      }
    }
    p.on('error',()=>fail());
    p.stdin.on('error',()=>fail());
    for(const stream of [p.stdout,p.stderr]){
      stream.on('error',()=>fail());
      stream.setEncoding('utf8');
      stream.on('data',chunk=>{
        if(closed)return;
        size+=Buffer.byteLength(chunk);
        if(size>2*1024*1024)return fail('Codex 额度输出超限');
        if(stream===p.stderr)return;
        buf+=chunk;
        const lines=buf.split('\n');buf=lines.pop();
        try{for(const s of lines)onLine(s)}catch{fail()}
      });
    }
    p.stdout.on('end',()=>{if(!closed&&buf)try{onLine(buf)}catch{fail()}});
    p.on('close',()=>{
      if(closed)return;
      if(!result)return fail();
      closed=true;clearTimeout(timer);resolve(result);
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'duorun',title:'DuoRun',version:VERSION},capabilities:{experimentalApi:false}}});
  });
}

async function queryCodexQuota(homeDir=os.homedir()){
  try{
    let bin=tool('codex');
    if(!bin&&process.platform==='win32')bin=await resolveStoreCodex();
    if(bin)return await queryCodexQuotaRpc(bin);
  }catch{}
  return readCodexQuota(homeDir);
}

let cached=null,cachedAt=0;
async function queryQuota(refresh=false){
  if(!refresh&&cached&&Date.now()-cachedAt<180000)return cached;
  const agyBin=tool('agy');
  const agyPromise=(async()=>{
    if(!agyBin)return {ok:false,error:'未检测到 agy CLI'};
    try{
      const {out,err}=await run(agyBin,['usage'],os.homedir(),'',new AbortController().signal,15000);
      const parsed=parseAgyUsage(out+'\n'+err);
      return parsed.ok?{...parsed,error:''}:{...parsed,error:'未解析到额度数据'};
    }catch(e){
      return {ok:false,gemini:{fiveHourRemaining:null,weeklyRemaining:null},claude:{fiveHourRemaining:null,weeklyRemaining:null},error:clean(e.message)};
    }
  })();
  const [agy,codex]=await Promise.all([agyPromise,queryCodexQuota(os.homedir())]);
  cached={at:Date.now(),agy,codex};
  cachedAt=cached.at;
  return cached;
}

module.exports={parseAgyUsage,parseCodexRateLimits,readCodexQuota,queryCodexQuota,queryQuota};
