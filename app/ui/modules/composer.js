import {buildModelMenu,effortLabel} from './model-menu.js';

const $ = id => document.getElementById(id);
const names = {agy:'Antigravity',codex:'Codex'};
export function mountComposer({api,store,select,createSession,notice}) {
  const form = $('composer'), input = $('composer-input'), draft = new Map();
  const agent = $('agent'), mode = $('mode'), mcp = $('mcp'), install = $('install');
  const settings = $('settings'), planner = $('planner');
  const active = ()=>store.getState().activeSessionId;
  const model = id=>$(id+'-model');
  const effort = id=>$(id+'-effort');
  const menus = {};
  const choice = id=>menus[id].get(model(id).value)?.levels.get(effort(id).value);
  let sending=false, attaching=false, selected=null, attachments=[], fromLast=false;
  function refreshControls() {
    const s = store.getState(), running = s.activeMeta?.status === 'running', relay = agent.value==='relay';
    $('stop').hidden=!running;
    $('send').hidden=running;
    $('mode').hidden=relay;
    $('relay-controls').hidden=!relay;
    $('attach').disabled=running || attaching || sending;
    $('choose-project').hidden=!!s.activeSessionId;
    const write = mode.value==='dev' || relay;
    install.disabled=!write;
    if (!write) install.checked=false;
    const tools = s.providers.tools, warnings=[], blocked=[];
    const jobs = relay ? [[planner.value,'research'],[planner.value==='agy'?'codex':'agy','dev']]:[[agent.value,mode.value]];
    for (const [id,permission] of jobs) {
      if (!menus[id].has(model(id).value)) blocked.push(names[id]+' 模型已不可用，请在设置中重新选择。');
      else if (!choice(id)) blocked.push('请在设置中选择 '+names[id]+' 的思考档位。');
      const info=tools?.[id], caps=info?.capabilities;
      if (!info) continue;
      const who = names[id]+' ';
      if (!info.ok || info.auth==='no') blocked.push(who+(info.text || '未就绪'));
      else if (!mcp.checked && !caps?.supportsMcpConfig) blocked.push(who+'无法确认 MCP 已关闭');
      else if (permission!=='dev' && !caps?.supportsReadOnly) blocked.push(who+'无法保证只读');
      else if (permission==='dev' && !caps?.supportsDev) blocked.push(who+'缺少开发沙箱');
      if (permission==='dev' && install.checked && !caps?.supportsNetworkToggle)
        warnings.push(who+'仅通过提示词授权安装，网络仍受沙箱限制。');
    }
    if (mcp.checked) warnings.push('已授权助手访问本机 MCP 工具。');
    if (relay && s.activeMeta?.pendingGate==='decision') blocked.push('可切换到单个助手追问，或先处理接力结果。');
    $('advice').textContent=[...blocked,...warnings].join(' ');
    $('advice').hidden=!$('advice').textContent;
    $('send').disabled=!!(blocked.length || attaching || sending || s.activeMeta?.pendingGate==='plan' || !input.value.trim());
    $('count').textContent=input.value.length ? input.value.length.toLocaleString()+' / 50,000':'Ctrl + Enter 发送';
    $('agent-icon').replaceChildren();
    if (relay) $('agent-icon').textContent='⇄';
    else $('agent-icon').append(document.querySelector('[data-core="'+agent.value+'"] img').cloneNode());
  }
  function resize() {
    input.style.height='auto';
    input.style.height=input.scrollHeight+'px';
    refreshControls();
  }
  function fillEffort(id,previous='') {
    const levels=menus[id].get(model(id).value)?.levels;
    const options=[new Option(levels?.has('') ? '默认思考':'请选择档位','')];
    for (const level of levels?.keys() || []) {
      if (level) options.push(new Option(id==='agy' ? effortLabel(level) : level,level));
    }
    if (previous && !levels?.has(previous)) {
      const unavailable=new Option(effortLabel(previous)+'（已失效）',previous);
      unavailable.disabled=true;
      options.push(unavailable);
    }
    effort(id).replaceChildren(...options);
    effort(id).value=previous;
    effort(id).disabled=!levels || options.length===1;
  }
  for (const [id,label] of Object.entries(names)) {
    const group=document.createElement('div'), title=document.createElement('span');
    const picker=document.createElement('select'), level=document.createElement('select');
    menus[id]=buildModelMenu(id,[]);
    title.textContent=label;
    picker.id=id+'-model';
    picker.setAttribute('aria-label',label+' 模型');
    level.id=id+'-effort';
    level.setAttribute('aria-label',label+' 思考程度');
    picker.append(new Option('沿用 CLI',''));
    picker.onchange=()=>{ fillEffort(id); refreshControls(); };
    level.onchange=refreshControls;
    group.append(title,picker,level);
    $('model-list').append(group);
    fillEffort(id);
  }
  async function loadModels(force) {
    $('model-refresh').disabled=true;
    try {
      await Promise.all(Object.keys(names).map(async id=>{
        const cat = await api.post('/api/models',{provider:id,refresh:force});
        const prev=model(id).value, level=effort(id).value;
        const previousName=menus[id].get(prev)?.name || model(id).selectedOptions[0].text;
        menus[id]=buildModelMenu(id,cat.items);
        model(id).replaceChildren(...Array.from(menus[id],([key,row])=>new Option(row.name,key)));
        if (!menus[id].has(prev)) {
          const missing=new Option(previousName,prev);
          missing.disabled=true;
          model(id).append(missing);
        }
        model(id).value=prev;
        fillEffort(id,level);
        store.setModels(id,cat);
        if (cat.error) notice(cat.error);
      }));
    } catch (e) { notice(e.message); }
    finally { $('model-refresh').disabled=false; }
  }
  $('model-refresh').onclick=()=>loadModels(true);
  function showSettings(show) {
    settings.hidden=!show;
    $('settings-toggle').setAttribute('aria-expanded',String(show));
    if (show && !store.getState().models.agy) loadModels(false);
  }
  $('settings-toggle').onclick=()=>showSettings(settings.hidden);
  document.addEventListener('pointerdown',e=>{
    if (!settings.contains(e.target) && !e.target.closest('#settings-toggle')) showSettings(false);
  });
  form.addEventListener('keydown',e=>{ if (e.key==='Escape') showSettings(false); });
  function renderChips() {
    $('chips').replaceChildren(...attachments.map(item=>{
      const btn = document.createElement('button'), label=document.createElement('span');
      btn.type='button';
      label.textContent=item.name;
      btn.title='移除此消息中的附件 '+item.name;
      if (item.preview) {
        const image = document.createElement('img');
        image.src=item.preview;
        image.alt='';
        btn.append(image);
      }
      btn.append(label,'×');
      btn.onclick=()=>{
        attachments=attachments.filter(a=>a!==item);
        if (item.preview) URL.revokeObjectURL(item.preview);
        renderChips();
      };
      return btn;
    }));
  }
  async function attach(list) {
    if (!list.length || attaching || sending || store.getState().activeMeta?.status==='running') return;
    attaching=true;
    refreshControls();
    try {
      let id=active();
      if (!id) {
        id=await createSession({title:list[0].name});
        await select(id,{transfer:true});
      }
      for (const file of list) {
        if (file.size>5242880) throw Error('单个附件最多 5 MB');
        const {attachment}=await api.uploadAttachment(id,file);
        if (active()!==id) return;
        if (attachment.isImage) attachment.preview=URL.createObjectURL(file);
        attachments.push(attachment);
        store.getState().detail?.attachments.push(attachment);
        renderChips();
      }
    } catch (e) { notice(e.message); }
    finally { attaching=false; refreshControls(); }
  }
  $('attach').onclick=()=>$('upload').click();
  $('upload').onchange=e=>{ attach([...e.target.files]); e.target.value=''; };
  input.onpaste=e=>{
    if (e.clipboardData.files.length) { e.preventDefault(); attach([...e.clipboardData.files]); }
  };
  form.ondragover=e=>{ e.preventDefault(); form.classList.add('dragging'); };
  form.ondragleave=()=>form.classList.remove('dragging');
  form.ondrop=e=>{ e.preventDefault(); form.classList.remove('dragging'); attach([...e.dataTransfer.files]); };
  for (const el of [agent,mode,install,mcp,planner]) el.onchange=()=>{
    if (el===agent) { fromLast=false; if (agent.value==='relay') showSettings(true); }
    refreshControls();
  };
  input.oninput=resize;
  input.onkeydown=e=>{
    if (e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  };
  $('stop').onclick=()=>api.post('/api/sessions/'+active()+'/cancel').catch(e=>notice(e.message));
  form.onsubmit = async e=>{
    e.preventDefault();
    if ($('send').disabled || $('send').hidden) return;
    const text = input.value.trim(), relay=agent.value==='relay';
    const models={agy:choice('agy'),codex:choice('codex')};
    if (relay ? !models.agy || !models.codex : !models[agent.value]) return;
    const body={text,allowMcp:mcp.checked,allowInstall:install.checked,attachmentIds:attachments.map(a=>a.id)};
    if (relay) Object.assign(body,{planner:planner.value,implementer:planner.value==='agy'?'codex':'agy',
      maxRounds:Number($('rounds').value),verifyPolicy:$('verify').value,requirePlanApproval:true,models});
    else Object.assign(body,{agent:agent.value,mode:mode.value,...models[agent.value],handoffFromLast:fromLast});
    sending=true;
    refreshControls();
    showSettings(false);
    try {
      let id=active();
      if (!id) {
        id=await createSession({title:text.slice(0,30)});
        await select(id,{transfer:true});
      }
      if (id!==active()) return;
      await api.post('/api/sessions/'+id+(relay?'/relay':'/messages'),body);
      if (id===active()) {
        if (input.value.trim()===text) input.value='';
        for (const a of attachments) if (a.preview) URL.revokeObjectURL(a.preview);
        attachments=[]; fromLast=false;
        mcp.checked=install.checked=false;
        renderChips();
        input.focus();
      }
    } catch (err) { notice(err.message); }
    finally { sending=false; resize(); }
  };
  function handoff(other,permission,e) {
    agent.value=other;
    mode.value=permission;
    fromLast=true;
    const request=permission==='dev'?'请根据这条答复实施并验证。':'请独立审查这条答复及当前改动。';
    input.value=[input.value,request+'（交接记录第 '+e.seq+' 条）',e.text].filter(Boolean).join('\n').slice(0,50000);
    resize();
    input.focus();
  }
  for (const btn of document.querySelectorAll('[data-preset]')) btn.onclick=()=>{
    const key = btn.dataset.preset;
    agent.value = key==='relay' ? 'relay':key==='dev'?'codex':'agy';
    mode.value=key==='dev'?'dev':'research';
    const prompts={research:'请分析当前项目的结构和主要流程，重点关注',dev:'请在独立工作区实现以下需求并验证：',relay:'请先给出方案，等我确认后再实施和审查：'};
    if (!input.value) input.value=prompts[key];
    showSettings(key==='relay');
    resize(); input.focus();
  };
  function switchDraft(id,transfer=false) {
    if (id === selected) return;
    if (!transfer) {
      draft.set(selected,{text:input.value,attachments,agent:agent.value,mode:mode.value});
      const previous=draft.get(id);
      input.value=previous?.text || '';
      attachments=previous?.attachments || [];
      agent.value=previous?.agent || 'agy';
      mode.value=previous?.mode || 'research';
      mcp.checked=install.checked=false;
      fromLast=false;
    } else draft.delete(selected);
    selected=id;
    showSettings(false);
    renderChips();
    resize();
  }
  store.subscribe((s,type)=>{ if (!type.endsWith('.delta') && type!=='command.output') refreshControls(); });
  refreshControls();
  return {handoff,switchDraft};
}
