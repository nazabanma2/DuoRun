import { renderMarkdown } from './markdown.js';
const $ = id => document.getElementById(id);
const names = {agy:'Antigravity',codex:'Codex'};
const modes = {dev:'开发执行',review:'独立审查',research:'只读调研'};

function node(tag,text,cls) {
  const el = document.createElement(tag);
  if (text) el.textContent=text;
  if (cls) el.className=cls;
  return el;
}
function button(label,handler,cls) {
  const el = node('button',label,cls);
  el.onclick=handler;
  return el;
}

export function mountChat({store,api,notice,handoff}) {
  const timeline = $('chat-timeline'), scroller = $('conversation'), gate = $('gate');
  let rendered = 0, current = null, active = null, lastGate = '', partial = '', frame;
  function updateHead(s) {
    const meta = s.activeMeta;
    const ws = meta?.workspace;
    $('session-title').textContent=meta?.title || '新会话';
    $('workspace-label').textContent=ws ? (ws.type === 'worktree' ? 'Worktree · '+ws.branchName :
      ws.type === 'copy' ? '独立副本':'空白工作区') : '尚未选择项目';
    $('workspace-label').title=ws?.workDir || '';
    $('open-dir').hidden=$('desktop').hidden=!ws;
    $('diff-toggle').disabled=!ws;
    $('welcome-hint').textContent=ws ? '工作区已就绪，选择助手和权限后发送消息':'直接提问，或选择本机项目开始协作';
  }
  function open(kind) {
    api.post('/api/sessions/'+active+'/open-desktop',{kind}).catch(err=>notice(err.message));
  }
  $('open-dir').onclick=()=>open('explorer');
  $('desktop').onchange=e=>{ open(e.target.value); e.target.value=''; };

  function beginTurn(e) {
    const card = node('article','','message agent live');
    const header = node('header');
    const icon = document.querySelector('[data-core="'+e.agent+'"] img')?.cloneNode();
    if (icon) { icon.alt=''; header.append(icon); }
    header.append(node('span',names[e.agent]),node('small',modes[e.mode]));
    const details = node('details'), summary = node('summary','协作过程');
    details.hidden=true;
    details.append(summary);
    const body = node('div');
    card.append(header,details,body);
    timeline.append(card);
    current={card,body,details,summary,tools:0};
    partial='';
  }
  function processEvent(e,s) {
    if (e.type === 'user.message') {
      const card = node('article',e.text,'message user');
      for (const key of e.attachmentIds || []) {
        const name = s.detail?.attachments.find(a=>a.id === key)?.name;
        card.append(node('div','附件 · '+(name || '已上传'),'attachment'));
      }
      timeline.append(card);
    }
    if (e.type === 'turn.started') beginTurn(e);
    if (e.type === 'diff.updated') $('diff-count').textContent=e.summary.total;
    if (['relay.note','warning','turn.error','turn.cancelled','relay.retry','relay.completed','workspace.apply','workspace.rollback'].includes(e.type)) {
      const label = {'turn.cancelled':'已停止','relay.retry':'继续返修','workspace.apply':'已回写到原项目',
        'workspace.rollback':e.conflicts?.length ? '撤销遇到冲突':'已撤销回写',
        'relay.completed':e.outcome==='cancel'?'已取消接力':'接力已完成',
        'relay.note':({approve:'已批准实施',fix:'继续返修',revise:'重新规划',accept:'已接受成果',cancel:'取消'})[e.action]};
      timeline.append(node('div',[e.message || label[e.type],e.text || e.reason].filter(Boolean).join(' · '),
        e.type==='turn.error' || e.type==='warning' ? 'notice':'system-line'));
      if (/^turn\./.test(e.type)) { current?.card.classList.remove('live'); current=null; }
    }
    if (!current) return;
    const c = current;
    if (e.type === 'text.delta') {
      partial+=e.delta;
      if (!frame) frame=requestAnimationFrame(()=>{
        frame=null;
        if (current) {
          const near = scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight < 80;
          current.body.replaceChildren(renderMarkdown(document,partial));
          if (near) scroller.scrollTop=scroller.scrollHeight;
        }
      });
    }
    if (/^(thinking|tool|command)\./.test(e.type)) {
      c.details.hidden=false;
      if (e.type === 'thinking.delta') {
        if (!c.thinking) { c.thinking=node('p'); c.details.append(c.thinking); }
        c.thinking.append(document.createTextNode(e.delta));
      }
      if (e.type === 'tool.started' || e.type === 'tool.completed') {
        c.details.append(node('p',(e.type==='tool.started'?'调用 · ':'完成 · ')+e.name));
        if (e.type==='tool.started') c.tools++;
      }
      if (e.type === 'command.started') {
        c.terminal=node('pre','$ '+e.command+'\n','terminal');
        c.details.open=true;
        c.details.append(c.terminal);
        c.tools++;
      }
      if (e.type === 'command.output' && c.terminal) {
        c.terminal.append(document.createTextNode(e.chunk));
        c.terminal.scrollTop=c.terminal.scrollHeight;
      }
      if (e.type === 'command.completed') {
        if (!c.terminal) c.details.append(node('pre','$ '+e.command+'\n'+e.tail,'terminal'));
        c.details.append(node('p','退出码 '+(e.code ?? '未知')));
        c.terminal=null;
      }
      c.summary.textContent='协作过程'+(c.tools ? ' · '+c.tools+' 次调用':'');
    }
    if (e.type === 'turn.completed') {
      c.card.classList.remove('live');
      c.details.open=false;
      c.body.replaceChildren(renderMarkdown(document,e.text));
      const other = e.agent === 'agy' ? 'codex':'agy';
      const actions = node('div','','actions');
      for (const [mode,verb] of [['dev','实施'],['review','审查']]) {
        const btn = button('交给 '+names[other]+' '+verb,()=>handoff(other,mode,e));
        actions.append(btn);
      }
      c.card.append(actions);
      current=null;
    }
  }

  function renderGate(s) {
    const kind = s.activeMeta?.status==='running' ? null : s.activeMeta?.pendingGate;
    const key = active+'-'+kind+'-'+s.activeMeta?.status;
    if (lastGate === key) return;
    lastGate=key;
    for (const btn of timeline.querySelectorAll('.actions button')) btn.disabled = kind==='plan' || s.activeMeta?.status==='running';
    gate.replaceChildren();
    if (!kind) return;
    const plan = kind === 'plan';
    const reason = s.events.findLast(e=>e.type === (plan?'plan.awaiting_approval':'relay.awaiting_decision'))?.reason;
    const card = node('section','','gate-card'), input=node('input');
    input.placeholder='补充批注（可选）';
    input.maxLength=50000;
    const actions = node('div','','actions');
    const choices = plan ? [['approve','批准实施'],['revise','附批注修改方案'],['cancel','取消接力']] :
      [['fix','再返修一轮'],['accept','接受当前成果'],['cancel','取消接力']];
    for (const [action,label] of choices) {
      actions.append(button(label,async()=>{
        try {
          await api.post('/api/sessions/'+active+(plan?'/approve-plan':'/resolve-decision'),{action,note:input.value});
        } catch (e) { notice(e.message); }
      },action===choices[0][0] ? 'primary':''));
    }
    card.append(node('strong',reason || (plan?'等待方案审批':'请决定下一步')),input,actions);
    gate.append(card);
  }
  store.subscribe((s,type,id)=>{
    if (id && id!==s.activeSessionId && type!=='deleted') return;
    if (['models','providers','quota','diff'].includes(type)) return;
    const reset = active!==s.activeSessionId || type==='detail';
    const near = reset || scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight < 100;
    if (reset) {
      active=s.activeSessionId;
      rendered=0; current=null; lastGate='';
      timeline.replaceChildren();
      $('diff-count').textContent='';
    }
    if (reset || ['select','sessions','deleted','session.updated'].includes(type)) updateHead(s);
    for (;rendered<s.events.length;rendered++) processEvent(s.events[rendered],s);
    $('welcome').hidden=!!timeline.childElementCount;
    renderGate(s);
    if (near) scroller.scrollTop=scroller.scrollHeight;
  });
}
