'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {tool,run}=require('./core');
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

function readCodexQuota(homeDir=os.homedir()){
  const empty={ok:false,remainingPercent:null,secondaryRemainingPercent:null,resetsAt:null,planType:null,error:''};
  const root=path.join(homeDir,'.codex','sessions');
  const files=collectJsonl(root).sort((a,b)=>b.mtimeMs-a.mtimeMs);
  for(const f of files.slice(0,10)){
    try{
      const lines=fs.readFileSync(f.path,'utf8').split('\n');
      for(let i=lines.length-1;i>=0;i--){
        const line=lines[i];
        if(!line||!line.includes('rate_limits'))continue;
        const rl=JSON.parse(line)?.payload?.rate_limits;
        if(!rl?.primary)continue;
        const used=typeof rl.primary.used_percent==='number'?rl.primary.used_percent:null;
        const secUsed=typeof rl.secondary?.used_percent==='number'?rl.secondary.used_percent:null;
        return {
          ok:true,
          remainingPercent:used===null?null:Math.max(0,Math.round((100-used)*10)/10),
          secondaryRemainingPercent:secUsed===null?null:Math.max(0,Math.round((100-secUsed)*10)/10),
          resetsAt:rl.primary.resets_at?new Date(rl.primary.resets_at*1000).toISOString():null,
          planType:rl.plan_type||null,
          error:''
        };
      }
    }catch{}
  }
  return {...empty,error:files.length?'近期会话无额度采样':'暂无本地会话采样'};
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
  const [agy,codex]=await Promise.all([agyPromise,Promise.resolve(readCodexQuota(os.homedir()))]);
  cached={at:Date.now(),agy,codex};
  cachedAt=cached.at;
  return cached;
}

module.exports={parseAgyUsage,readCodexQuota,queryQuota};
