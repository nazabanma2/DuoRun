'use strict';
// Started only by offline.test.js. Intercept the server's spawns BEFORE loading
// core so no installed AI CLI, account, browser or desktop app can be used.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cp=require('node:child_process');
const assert=require('node:assert/strict');
const home=os.homedir();
assert.ok(path.basename(home).startsWith('duorun-http-'));
const role=process.argv[2];
const trace=e=>fs.appendFileSync(path.join(home,'trace.jsonl'),JSON.stringify(e)+'\n');
if(role==='host'){
  const bin=path.join(home,'bin');
  fs.mkdirSync(bin,{recursive:true});
  for(const k of ['agy','codex'])fs.writeFileSync(path.join(bin,k+(process.platform==='win32'?'.exe':'')),'offline');
  process.env.PATH=bin;
  const spawn=cp.spawn;
  cp.spawn=(file,args,opts)=>{
    const name=path.basename(file,'.exe');
    if(path.dirname(file)===bin&&['codex','agy'].includes(name)){
      assert.equal(opts.shell,false);
      return spawn(process.execPath,[__filename,name,...args],opts);
    }
    if(process.platform==='win32'&&file===path.join(process.env.SystemRoot,'System32','taskkill.exe'))
      return spawn(file,args,opts);
    trace({unexpected:path.basename(file)});
    throw Error('离线联调禁止其他程序');
  };
  // Simulate a sharing violation only inside this fixture's disposable home.
  const unlink=fs.unlinkSync;
  fs.unlinkSync=file=>{
    if(path.basename(file)==='sum.js'&&fs.existsSync(path.join(home,'simulate-lock')))
      throw Object.assign(Error('fixture lock'),{code:'EBUSY'});
    return unlink(file);
  };
  require('../app/server/server');
}else{
  assert.ok(['agy','codex'].includes(role));
  const args=process.argv.slice(3);
  const output=obj=>console.log(JSON.stringify(obj));
  if(args[0]==='models'){
    assert.equal(role,'agy');assert.deepEqual(args,['models']);
    trace({role,args});
    if(fs.existsSync(path.join(home,'catalog-fail'))){
      console.error('FAKE_private');process.exitCode=1;
     }else if(fs.existsSync(path.join(home,'variants')))console.log('sample-high    Sample (High)\nsample-low    Sample (Low)\nother-high    Other (Low)');
    else console.log('sample-high     Sample (High)\nsample-high     Sample (High)\n--unsafe    Invalid');
  }else if(args[0]==='app-server'){
    assert.equal(role,'codex');assert.deepEqual(args,['app-server','--listen','stdio://']);
    let step=0;
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const m=JSON.parse(line);trace({role,method:m.method});
      assert.equal(m.method,step===0?'initialize':step===1?'initialized':m.method==='account/rateLimits/read'?'account/rateLimits/read':'model/list');
      step++;
      if(step===1){assert.ok(m.params.clientInfo.name);output({id:m.id,result:{userAgent:'test'}})}
      if(step===2)assert.equal(m.id,undefined);
      if(step>=3&&m.method==='account/rateLimits/read'){
        if(fs.existsSync(path.join(home,'codex-live-quota'))){
          const future=Math.floor(Date.now()/1000)+7200;
          output({id:m.id,result:{rateLimits:{limitId:'codex',primary:{usedPercent:0,windowDurationMins:300,resetsAt:future},secondary:{usedPercent:35,windowDurationMins:10080,resetsAt:future+86400},planType:'plus'}}});
        }else{
          output({id:m.id,error:{code:-32601,message:'method not found'}});
        }
        return;
      }
      if(step>=3){
        assert.equal(m.params.cursor,step===3?undefined:'next');
        assert.equal(m.params.includeHidden,false);
        output({method:'notice',params:{}});
        output({id:m.id,result:{data:[{id:'row',model:'mock-'+step,displayName:'Mock '+step,supportedReasoningEfforts:step===3?[{reasoningEffort:'medium'},{reasoningEffort:'high'},{reasoningEffort:'invalid flag'}]:[]},{id:'secret',hidden:true}],nextCursor:step===3?'next':null}});
      }
    });
  }else if(args[0]==='--version'){
    console.log(role+' 1.2.3');
  }else if(args[0]==='--help'&&role==='agy'){
    console.log(fs.existsSync(path.join(home,'no-ref-agy'))?'--print --output-format':'--mode --sandbox --settings --add-dir');
  }else if(args[0]==='exec'&&args[1]==='--help'&&role==='codex'){
    console.log(fs.existsSync(path.join(home,'no-ref-codex'))?'--json':'--sandbox workspace-write --ask-for-approval');
  }else if(args[0]==='sandbox'&&args[1]==='--help'&&role==='codex'){
    console.log(fs.existsSync(path.join(home,'no-ref-codex'))?'none':'Windows restricted token sandbox');
  }else if(args[0]==='usage'&&role==='agy'){
    console.log('\x1B[36mGemini Models          Five Hour Limit Remaining  88%   2026-12-18 10:00 CST\x1B[0m\nGemini Models          Weekly Limit Remaining     94%   2026-12-20 12:00 CST');
  }else if(args[0]==='login'){
    assert.deepEqual(args,role==='agy'?['login','--status']:['login','status']);
    if(fs.existsSync(path.join(home,'signed-out'))){
      console.error('Not logged in');
      process.exitCode=1;
    }else{
      console.log('Logged in (FAKE_user@example.invalid)');
    }
  }else{
    const raw=fs.readFileSync(0,'utf8');
    let prompt=raw;
    if(role==='agy'){
      const payload=JSON.parse(raw);
      assert.equal(payload.event,'user');
      prompt=payload.message.content;
      assert.equal(raw.trim().split(/\r?\n/).length,1);
    }
    const stage=role==='codex'?'work':prompt.includes('只读验收任务')?'review':'plan';
    trace({role,args,cwd:process.cwd(),prompt,stage,pid:process.pid});
    if(stage==='work'&&prompt.includes('QUOTA_TEST')&&args.includes('codex-a')){
      console.error('429 quota exceeded');process.exitCode=1;return;
    }
    if(role==='agy'){
      output({event:'init',conversation_id:'mock'});
      output({event:'step_update',step_update:{step_type:'tool',tool_name:'list_dir'}});
      let response='规划标记：测量加法。{"secret":"FAKE_plan"}';
      if(stage==='review'){
        assert.equal(fs.existsSync('math.test.js'),true);
        response=fs.existsSync('verified.txt')?'复核完成\nPASS':'返修标记：再验证边界\nFIX';
      }
      if(prompt.includes('MUTATE_'+stage))fs.writeFileSync('unexpected.txt','plan must not write');
      if(prompt.includes('BLOCKED_TEST'))response='没有权限\nBLOCKED';
      // Acknowledge the live tool event before replacing it. Two immediate
      // writes can legitimately arrive in a single stdout chunk.
      const deadline=Date.now()+6000;
      function respond(){
        if(stage==='plan'&&prompt.includes('STREAM_TEST')&&!fs.existsSync(path.join(home,'saw-tool'))){
          assert.ok(Date.now()<deadline,'未收到工具进度确认');
          return setTimeout(respond,20);
        }
        output({event:'step_update',step_update:{step_type:'agent_response',text_delta:'Cookie: session=FAKE_live\n'}});
        setTimeout(()=>{
          console.error('Warning: optional tool was soft-denied');
          output({event:'result',result:{status:'SUCCESS',response,usage:{total_tokens:33}}});
        },180);
      }
      respond();
    }else{
      output({type:'turn.started'});
      output({type:'item.started',item:{type:'command_execution',command:'echo --token FAKE_live'}});
      fs.writeFileSync('sum.js','module.exports=(a,b)=>a+b;');
      if(prompt.includes('WAIT_FOR_STOP')){
        const child=cp.spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore',windowsHide:true});
        trace({child:child.pid});
        setTimeout(()=>process.exit(99),30000);
      }else{
        if(prompt.includes('返修标记'))fs.writeFileSync('verified.txt','ok');
        fs.writeFileSync('math.test.js',"const test=require('node:test'),assert=require('node:assert/strict');test('offline add',()=>assert.equal(require('./sum')(1,2),3));");
        const r=cp.spawnSync(process.execPath,['--test','math.test.js'],{windowsHide:true,encoding:'utf8',timeout:6000});
        assert.equal(r.status,0);
        output({type:'item.completed',item:{type:'file_change',status:'completed'}});
        output({type:'item.completed',item:{type:'command_execution',status:'completed',command:'node --test math.test.js',exit_code:r.status,aggregated_output:r.stdout+'\nOFFLINE_OK\npassword="FAKE_a FAKE_tail"'}});
        output({type:'item.completed',item:{type:'agent_message',text:'加法完成。Authorization: Basic FAKE_auth\nTESTED'}});
        output({type:'turn.completed',usage:{input_tokens:5,output_tokens:7}});
      }
    }
  }
}
