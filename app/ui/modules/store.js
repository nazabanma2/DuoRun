const modes = {research:'调研中',dev:'开发中',review:'审查中'};

export function createStore() {
  const listeners = new Set();
  const sessionsById = new Map(), details = new Map(), unread = new Set();
  const eventsBySession = new Map(), liveTurnsBySession = new Map(), diffBySession = new Map();
  let activeSessionId = null, providers = {}, quota = {}, models = {};
  function getState() {
    const id = activeSessionId, liveTurn = liveTurnsBySession.get(id) || null;
    const activeMeta = details.get(id)?.meta || sessionsById.get(id) || null;
    const agent = liveTurn?.agent || (activeMeta?.status === 'running' && activeMeta.activeAgent) || '';
    const direction = liveTurn?.direction || (agent === 'agy' ? 'up':'down');
    return {sessionsById,sessions:[...sessionsById.values()].sort((a,b)=>b.updatedAt-a.updatedAt),
      activeSessionId,activeMeta,detail:details.get(id),eventsBySession,liveTurnsBySession,unread,
      events:eventsBySession.get(id) || [],liveTurn,providers,quota,models,diffBySession,diff:diffBySession.get(id),
      conduit:{agent,direction,label:agent ? modes[liveTurn?.mode || activeMeta.activeMode] || '运行中' : ''}};
  }
  function notify(type,id) {
    const state = getState();
    for (const fn of listeners) fn(state,type,id);
  }
  function update(id,patch) {
    const item = {...sessionsById.get(id),id,...patch};
    sessionsById.set(id,item);
    const detail = details.get(id);
    if (detail) details.set(id,{...detail,meta:{...detail.meta,...patch}});
  }
  function advance(id,e) {
    const current = liveTurnsBySession.get(id);
    if (e.type === 'turn.started') {
      liveTurnsBySession.set(id,{...e,text:'',thinking:'',stage:'',stageLabel:''});
      update(id,{status:'running',activeAgent:e.agent,activeMode:e.mode,pendingGate:null});
    } else if (current && e.type === 'turn.stage') {
      liveTurnsBySession.set(id,{...current,stage:e.stage || '',stageLabel:e.label || ''});
    } else if (current && e.type === 'text.delta') {
      liveTurnsBySession.set(id,{...current,text:current.text+e.delta});
    } else if (current && e.type === 'thinking.delta') {
      liveTurnsBySession.set(id,{...current,thinking:current.thinking+e.delta});
    } else if (['turn.completed','turn.error','turn.cancelled'].includes(e.type)) {
      liveTurnsBySession.delete(id);
    } else if (['plan.awaiting_approval','relay.awaiting_decision'].includes(e.type)) {
      update(id,{pendingGate:e.type.startsWith('plan') ? 'plan':'decision',status:'waiting'});
    } else if (e.type === 'session.updated') {
      update(id,e.session || {status:e.status,pendingGate:e.pendingGate});
      if (sessionsById.get(id)?.status !== 'running') liveTurnsBySession.delete(id);
    }
  }
  function remove(id) {
    for (const map of [sessionsById,eventsBySession,liveTurnsBySession,diffBySession,details,unread]) map.delete(id);
    if (id === activeSessionId) activeSessionId = null;
  }
  function loadSessionDetail(detail) {
    const {meta,events} = detail, id = meta.id;
    details.set(id,detail);
    eventsBySession.set(id,[...events]);
    liveTurnsBySession.delete(id);
    const last = events.findLastIndex(e=>e.type === 'turn.started');
    if (meta.status === 'running' && last >= 0) for (const e of events.slice(last)) advance(id,e);
    update(id,meta);
    notify('detail',id);
  }
  function applyStreamEvent(id,e) {
    if (e.sessionId && e.sessionId !== id) return;
    if (e.type === 'session.deleted') { remove(id); notify('deleted',id); return; }
    if (e.type === 'turn.stage') {
      advance(id,e);
      notify('turn.stage',id);
      return;
    }
    const events = eventsBySession.get(id) || [];
    if (e.seq && e.seq <= (events.at(-1)?.seq || 0)) return;
    if (!e.session) {
      events.push(e);
      eventsBySession.set(id,events);
    }
    if (id !== activeSessionId && (e.type === 'turn.completed' || e.session?.status !== 'running')) unread.add(id);
    advance(id,e);
    notify(e.type,id);
  }
  return {getState,subscribe(fn) { listeners.add(fn); return ()=>listeners.delete(fn); },
    setSessions(list) {
      const ids = new Set(list.map(s=>s.id));
      for (const id of sessionsById.keys()) if (!ids.has(id)) remove(id);
      for (const item of list) update(item.id,item);
      notify('sessions');
    },
    selectSession(id) { activeSessionId=id; unread.delete(id); notify('select',id); },
    loadSessionDetail,applyStreamEvent,
    setDiff(id,diff) { diffBySession.set(id,diff); notify('diff',id); },
    setProviders(info) { providers=info; notify('providers'); },
    setQuota(value) { quota=value; notify('quota'); },
    setModels(agent,cat) { models={...models,[agent]:cat}; notify('models',agent); }
  };
}
