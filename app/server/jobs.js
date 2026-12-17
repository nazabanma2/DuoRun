'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomBytes}=require('node:crypto');
const {safeDirectory,modelArgs,effortArgs,clean}=require('./core');
const cleanup=require('./cleanup');
const folder=path.join(os.homedir(),'.duorun-jobs');
function selection(m={},saved={}){
  if(!m||typeof m!=='object'||Array.isArray(m))throw Error('模型配置无效');
  const {agy='',codex=''}=m;
  modelArgs(agy);modelArgs(codex);
  const result={agy,codex};
  for(const k of ['agy','codex']){
    const field=k+'Effort',level=m[field];
    if(level===undefined||level==='')continue;
    effortArgs(level);
    const unchanged=saved[k]===result[k]&&saved[field]===level;
    if(!result[k]||(!unchanged&&!require('./catalog').supports(k,result[k],level)))
      throw Error('当前目录无法确认所选思考程度，请刷新后重新选择');
    result[field]=level;
  }
  return result;
}
function scheduler(run,offline){
  const jobs=new Map(),queue=[],recycled=new Map(),versions=new WeakMap();
  function remember(j,st){
    versions.set(j,{revision:randomBytes(12).toString('hex'),stamp:[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':')});
  }
  let active=null,blocked=false;
  function save(j){
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    safeDirectory(folder);
    const suffix=recycled.get(j.id)===j?'.recycled.json':'.json';
    const file=path.join(folder,j.id+suffix),temp=file+'.'+randomBytes(8).toString('hex');
    const {tools,desktop,history,toolDetails,live,...view}=j.view;
    fs.writeFileSync(temp,JSON.stringify({...j,view}),{flag:'wx',mode:0o600});
    fs.renameSync(temp,file);remember(j,fs.lstatSync(file));
  }
  if(fs.existsSync(folder))for(const name of fs.readdirSync(safeDirectory(folder))){
    if(!/^[a-f0-9]{32}(?:\.recycled)?\.json$/.test(name))continue;
    try{
      const file=path.join(folder,name),st=fs.lstatSync(file);
      if(!st.isFile()||st.nlink!==1)continue;
      const j=JSON.parse(fs.readFileSync(file,'utf8'));
      // Keep the original suffix so old records appear in the archive without rewriting them.
      const archived=name.endsWith('.recycled.json');
      if(typeof j.id!=='string'||j.id!==name.slice(0,32)||offline&&!j.input.demo)continue;
      remember(j,st);
      selection(j.models,j.models);
      if(j.view.running||j.view.phase==='排队中'){
        Object.assign(j.view,{running:false,paused:true,phase:'已暂停',calls:j.completed.length,end:Date.now()});
      }
      if(archived){recycled.set(j.id,j);continue}
      if(j.view.phase==='等待额度')blocked=true;
      jobs.set(j.id,j);
    }catch{console.warn('无法读取任务',name)}
  }
  function pump(){
    if(active||blocked||!queue.length)return;
    const j=active=queue.shift();
    run(j,()=>save(j)).catch(e=>{
      Object.assign(j.view,{running:false,paused:false,phase:'需处理'});
      j.view.events.push({who:'system',phase:'失败',text:clean(e.message)});
    }).finally(()=>{
      active=null;
      if(j.view.phase==='等待额度')blocked=true;
      try{save(j)}catch{blocked=true;j.view.phase='保存失败'}
      pump();
    });
  }
  function submit(input,models,requestId=randomBytes(16).toString('hex')){
    if(typeof requestId!=='string'||!/^[a-f0-9]{32}$/.test(requestId))throw Error('请求编号无效');
    if(recycled.has(requestId))throw Error('该编号已在归档室');
    if(jobs.has(requestId))return requestId;
    // A later task may use an earlier output as its original source. Never reclaim that output.
    if(input.source)for(const owner of [...jobs.values(),...recycled.values()]){
      if(owner.owner&&!owner.owner.pinned&&cleanup.overlaps(owner.view.dir,input.source)){
        const suffix=recycled.get(owner.id)===owner?'.recycled.json':'.json';
        const st=fs.lstatSync(path.join(safeDirectory(folder),owner.id+suffix));
        if(!st.isFile()||st.nlink!==1||versions.get(owner)?.stamp!==[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':'))
          throw Error('来源任务记录已改变，无法安全登记引用');
        owner.owner.pinned=true;
        try{save(owner)}catch(e){owner.owner.pinned=false;throw e}
      }
    }
    const j={id:requestId,input,models:selection(models),created:Date.now(),completed:[],
      view:{running:false,paused:false,phase:'排队中',events:[],calls:0,limit:3+input.rounds*2,demo:input.demo}};
    save(j);jobs.set(j.id,j);queue.push(j);pump();return j.id;
  }
  function resume(j,models){
    if(!j?.view.paused||j.view.running||queue.includes(j))throw Error('该任务不可继续');
    j.models=selection(models===undefined?j.models:models,j.models);
    Object.assign(j.view,{paused:false,phase:'排队中'});
    try{save(j)}catch(e){Object.assign(j.view,{paused:true,phase:'保存失败'});throw e}
    if(blocked){
      queue.unshift(j);blocked=false;
    }else queue.push(j);
    pump();
  }
  function stop(j){
    if(!j||j===active)return;
    const i=queue.indexOf(j);
    if(i<0&&!j.view.paused)return;
    if(i>=0)queue.splice(i,1);
    Object.assign(j.view,{phase:'已停止',paused:false});
    save(j);
    if(blocked&&![...jobs.values()].some(x=>x.view.phase==='等待额度')){
      blocked=false;
      for(const next of queue.splice(0)){
        Object.assign(next.view,{phase:'已暂停',paused:true});save(next);
      }
    }
  }
  function busy(j){
    return j===active||queue.includes(j)||j.view.running||['排队中','正在停止'].includes(j.view.phase);
  }
  function moveRecord(id,revision,restore){
    if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw Error('无效任务编号');
    const from=restore?recycled:jobs,to=restore?jobs:recycled,j=from.get(id);
    if(!j||to.has(id))throw Error('记录不存在或已移动，请刷新');
    if(busy(j))throw Error('请先停止任务或取消排队');
    if(j.view.phase==='等待额度'&&(queue.length||active))throw Error('请先处理当前队列或停止等待额度的任务');
    const previous=versions.get(j);
    if(!previous||revision!==previous.revision)throw Error('任务状态已更新，请刷新后再试');
    // No await between checking queue membership and renaming this one metadata file.
    const dir=safeDirectory(folder);
    const normal=path.join(dir,id+'.json'),bin=path.join(dir,id+'.recycled.json');
    const src=restore?bin:normal,dst=restore?normal:bin;
    const st=fs.lstatSync(src,{throwIfNoEntry:false});
    if(!st?.isFile()||st.nlink!==1||[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':')!==previous.stamp||
      fs.lstatSync(dst,{throwIfNoEntry:false}))throw Error('记录已改变、存在链接或目标被占用，未移动');
    try{fs.renameSync(src,dst)}catch{throw Error('记录移动失败，请检查文件占用或目录权限')}
    from.delete(id);to.set(id,j);
    if(j.view.phase==='等待额度')blocked=restore||[...jobs.values()].some(x=>x.view.phase==='等待额度');
    versions.delete(j);
    try{remember(j,fs.lstatSync(dst))}catch{console.warn('请重启后重新读取记录')}
  }
  const tokens=new WeakMap();
  function plan(b){
    const id=b.recordId;
    if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id)||typeof b.archived!=='boolean')
      throw Error('无效任务编号');
    const from=b.archived?recycled:jobs,other=b.archived?jobs:recycled;
    const j=from.get(id),v=j&&versions.get(j);
    if(!j||other.has(id)||!v||v.revision!==b.revision)throw Error('任务状态已改变，请刷新');
    if(busy(j))throw Error('请先停止任务或取消排队');
    if(j.view.phase==='等待额度'&&(active||queue.length))throw Error('请先停止等待额度的任务');
    const base=safeDirectory(folder);
    const record=path.join(base,id+(b.archived?'.recycled.json':'.json'));
    function check(){
      const st=fs.lstatSync(record,{throwIfNoEntry:false});
      const duplicate=path.join(base,id+(b.archived?'.json':'.recycled.json'));
      if(!st?.isFile()||st.nlink!==1||fs.lstatSync(duplicate,{throwIfNoEntry:false})||
         [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':')!==v.stamp)
        throw Error('记录已变更或存在链接，拒绝删除');
    }
    check();
    cleanup.checkAttributes(record,false);
    const all=[...jobs.values(),...recycled.values()];
    const scope=cleanup.inspect(j,all);
    const fingerprint=cleanup.hash(JSON.stringify([b.archived,v.revision,scope]));
    return {j,from,record,scope,fingerprint,check};
  }
  function preview(b){
    const {j,scope,fingerprint}=plan(b);
    const ticket=randomBytes(24).toString('hex');
    tokens.set(j,{ticket,fingerprint,until:Date.now()+120000});
    return {ticket,note:scope.note,files:!!scope.dir,title:clean(j.input.task).slice(0,80)};
  }
  function purge(b){
    if(b.confirm!==true||typeof b.ticket!=='string')throw Error('请先预览并确认彻底删除');
    const {j,from,record,scope,fingerprint,check}=plan(b);
    const pending=tokens.get(j);
    tokens.delete(j);
    if(!pending||pending.until<Date.now()||pending.ticket!==b.ticket||pending.fingerprint!==fingerprint)
      throw Error('确认已过期或清理范围已变化，请重新预览');
    try{
      check();
      cleanup.erase(j,scope);
      check();
      fs.unlinkSync(record);
    }catch{throw Error('未能完成清理，部分文件可能已移除。已保留任务记录，请检查权限或占用后重试。')}
    from.delete(j.id);versions.delete(j);
    if(!b.archived&&j.view.phase==='等待额度')blocked=[...jobs.values()].some(x=>x.view.phase==='等待额度');
  }
  function summary(j){
    return {id:j.id,title:clean(j.input.task).slice(0,80),phase:j.view.phase,created:j.created,
      revision:versions.get(j)?.revision,protected:busy(j)};
  }
  function trash(){return [...recycled.values()].map(summary)}
  function list(){
    return [...jobs.values()].sort((a,b)=>b.created-a.created).map(summary);
  }
  return {preview,purge,moveRecord,trash,stop,jobs,list,submit,resume,save,get active(){return active},get blocked(){return blocked}};
}
module.exports=scheduler;
