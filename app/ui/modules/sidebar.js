import { animateEnter, animateExit, animateMeterWidth, closeDialogAnimated, openDialogAnimated } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = id => document.getElementById(id);

function trashIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v5', 'M14 11v5']) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function syncScrim() {
  const scrim = $('scrim');
  if (!scrim) return;
  const sidebarOpen = $('sidebar')?.classList.contains('open');
  const diffOpen = !$('diff-drawer')?.hidden && window.innerWidth <= 1180;
  scrim.classList.toggle('is-active', !!(sidebarOpen || diffOpen));
}

function setQuotaMeter(txtEl, fillEl, pct, label) {
  const hasNum = typeof pct === 'number' && Number.isFinite(pct);
  const v = hasNum ? Math.max(0, Math.min(100, pct)) : 0;
  const tone = hasNum ? (v <= 10 ? ' low' : v <= 30 ? ' warn' : '') : ' muted';
  if (txtEl) {
    txtEl.textContent = label;
    txtEl.className = 'quota-val' + tone;
  }
  if (fillEl) {
    animateMeterWidth(fillEl, v);
    fillEl.className = 'quota-fill' + (hasNum ? (v <= 10 ? ' low' : v <= 30 ? ' warn' : '') : '');
  }
}

function renderQuotaBar(prefix, pct, label) {
  const grid = $(prefix + '-quota-grid'), lbl = $(prefix + '-quota-label');
  if (grid?.dataset) grid.dataset.single = 'true';
  if (lbl) lbl.textContent = '额度';
  setQuotaMeter($(prefix + '-quota'), $(prefix + '-quota-fill'), pct, label);
  const c5 = $(prefix + '-quota-5h-cell'), cW = $(prefix + '-quota-week-cell');
  if (c5) c5.title = label ? `额度：${label}` : '';
  if (cW) cW.title = '';
}

function renderQuotaDual(prefix, fiveHour, weekly, fallback, resets = {}) {
  const has5 = typeof fiveHour === 'number' && Number.isFinite(fiveHour);
  const hasW = typeof weekly === 'number' && Number.isFinite(weekly);
  if (!has5 && !hasW) { renderQuotaBar(prefix, null, fallback); return; }
  const grid = $(prefix + '-quota-grid'), lbl = $(prefix + '-quota-label');
  if (grid?.dataset) grid.dataset.single = 'false';
  if (lbl) lbl.textContent = '5h';
  setQuotaMeter($(prefix + '-quota'), $(prefix + '-quota-fill'), has5 ? fiveHour : null, has5 ? `${fiveHour}%` : '--');
  setQuotaMeter($(prefix + '-quota-week'), $(prefix + '-quota-week-fill'), hasW ? weekly : null, hasW ? `${weekly}%` : '--');
  const c5 = $(prefix + '-quota-5h-cell'), cW = $(prefix + '-quota-week-cell');
  if (c5) c5.title = has5 ? `5 小时额度剩余 ${fiveHour}%${resets.fiveHour ? ` · 重置：${resets.fiveHour}` : ''}` : '5 小时额度暂无数据';
  if (cW) cW.title = hasW ? `每周额度剩余 ${weekly}%${resets.weekly ? ` · 重置：${resets.weekly}` : ''}` : '每周额度暂无数据';
}

export function mountSidebar({ store, api, select, notice, createSession }) {
  const sidebar = $('sidebar'), dialog = $('new-session');
  function closeSidebarDrawer() {
    if (!sidebar.classList.contains('open')) return;
    if (window.innerWidth <= 860) {
      animateExit(sidebar, { x: -20, y: 0, scale: 0.99, duration: 0.14 }).then(done => {
        if (done) {
          sidebar.classList.remove('open');
          syncScrim();
        }
      });
    } else {
      sidebar.classList.remove('open');
      syncScrim();
    }
  }
  $('nav-toggle').onclick = () => {
    if (sidebar.classList.contains('open')) return closeSidebarDrawer();
    sidebar.classList.add('open');
    syncScrim();
    if (window.innerWidth <= 860) animateEnter(sidebar, { preset: 'drawer', x: -24, y: 0, scale: 0.99 });
  };
  document.addEventListener('pointerdown', e => {
    if (!sidebar.classList.contains('open')) return;
    if (!sidebar.contains(e.target) && !e.target.closest('#nav-toggle')) {
      closeSidebarDrawer();
    }
  });
  function syncNewSessionMode() {
    const form = $('new-form');
    const hasSource = !!$('source').value.trim().replace(/^["']|["']$/g, '');
    const isolatedRadio = form.querySelector('input[name="workspaceMode"][value="isolated"]');
    const directRadio = form.querySelector('input[name="workspaceMode"][value="direct"]');
    if (directRadio) directRadio.disabled = !hasSource;
    if (!hasSource && directRadio?.checked && isolatedRadio) isolatedRadio.checked = true;
    const isDirect = !!directRadio?.checked;
    const bringDirty = $('bring-dirty');
    if (bringDirty) {
      bringDirty.disabled = !hasSource || isDirect;
      if (!hasSource || isDirect) bringDirty.checked = false;
      const wrap = bringDirty.closest('.toggle-inline');
      if (wrap) wrap.hidden = isDirect;
    }
  }
  $('create').onclick = () => {
    $('new-form').reset();
    syncNewSessionMode();
    openDialogAnimated(dialog);
  };
  $('source').oninput = syncNewSessionMode;
  for (const radio of $('new-form').querySelectorAll('input[name="workspaceMode"]')) {
    radio.onchange = syncNewSessionMode;
  }
  $('choose-project').onclick = () => $('create').click();
  $('pick').onclick = async () => {
    try {
      const { path } = await api.post('/api/pick', { initial: $('source').value });
      if (path) {
        $('source').value = path;
        syncNewSessionMode();
      }
    } catch (e) { notice(e.message); }
  };
  $('new-form').onsubmit = async e => {
    e.preventDefault();
    const sourceDir = $('source').value.trim().replace(/^["']|["']$/g, '');
    const title = $('title').value.trim() || sourceDir.split(/[\\/]/).filter(Boolean).at(-1);
    const workspaceMode = sourceDir ? (new FormData(e.target).get('workspaceMode') || 'isolated') : 'isolated';
    $('create-confirm').disabled = true;
    try {
      const id = await createSession({ title, sourceDir, bringDirty: $('bring-dirty').checked, workspaceMode });
      await closeDialogAnimated(dialog);
      await select(id);
      $('composer-input').focus();
    } catch (err) { notice(err.message); }
    finally { $('create-confirm').disabled = false; }
  };

  const deletion = $('delete-dialog');
  let target;
  async function chooseDelete(item) {
    try {
      const isDirect = item.workspaceType === 'direct';
      target = item.id;
      $('delete-form').reset();
      const removeCard = $('delete-remove-card');
      const removeInput = removeCard?.querySelector('input');
      if (removeCard) removeCard.hidden = isDirect;
      if (removeInput) removeInput.disabled = isDirect;
      if (isDirect) {
        $('delete-summary').textContent = '「' + item.title + '」为直连原目录会话，删除记录不会删除你的原文件夹。';
        $('delete-note').textContent = '将移除本会话的聊天记录和内部附件索引，原目录中的文件保持不变。';
      } else {
        const diff = await api.get('/api/sessions/' + item.id + '/diff');
        $('delete-summary').textContent = '「' + item.title + '」工作区有 ' + diff.summary.total + ' 个变更文件。';
        $('delete-note').textContent = '两种方式都会移除本会话的附件、事件和回写备份，无法再撤销回写。不会删除原项目。';
      }
      openDialogAnimated(deletion);
    } catch (err) { notice(err.message); }
  }
  $('delete-form').onsubmit = async e => {
    e.preventDefault();
    const mode = new FormData(e.target).get('cleanup');
    if (mode === 'delete' && !confirm('确定永久清理这个会话的独立工作区和分支？尚未回写的修改将丢失。')) return;
    $('delete-confirm').disabled = true;
    try {
      await api.del('/api/sessions/' + target, { cleanupWorkspace: mode, confirm: true });
      await closeDialogAnimated(deletion);
      store.applyStreamEvent(target, { type: 'session.deleted' });
      if (!store.getState().activeSessionId) await select(store.getState().sessions[0]?.id || null);
    } catch (err) { notice(err.message); }
    finally { $('delete-confirm').disabled = false; }
  };

  function renderList(s) {
    $('session-count').textContent = s.sessions.length;
    const rows = s.sessions.map(item => {
      const row = document.createElement('div'), btn = document.createElement('button');
      const current = item.id === s.activeSessionId;
      row.className = 'session-row ' + item.status + (current ? ' active' : '');
      btn.type = 'button';
      btn.className = 'session';
      btn.title = item.title;
      if (current) btn.setAttribute('aria-current', 'true');
      if (item.status !== 'idle' || s.unread.has(item.id)) {
        const dot = document.createElement('i');
        dot.className = 'dot';
        btn.append(dot);
      }
      const title = document.createElement('span');
      title.textContent = item.title;
      const label = document.createElement('small');
      label.textContent = item.status === 'running' ? '运行中' : item.pendingGate ? '待确认' : s.unread.has(item.id) ? '未读' : '';
      btn.append(title, label);
      btn.onclick = () => select(item.id).catch(e => notice(e.message));

      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'more';
      more.title = '删除会话';
      more.setAttribute('aria-label', '删除会话 ' + item.title);
      more.disabled = item.status === 'running';
      more.append(trashIcon());
      more.onclick = () => chooseDelete(item);
      row.append(btn, more);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement('small');
      empty.textContent = '发送消息后，会话会保存在这里';
      rows.push(empty);
    }
    $('sessions').replaceChildren(...rows);
  }

  async function providers(refresh = false) {
    const btn = $('detect');
    btn.disabled = true;
    if (refresh) btn.textContent = '检测中…';
    try {
      const info = refresh ? await api.post('/api/providers/detect') : await api.get('/api/providers');
      store.setProviders(info);
      $('environment').textContent = info.offline ? '离线模拟' : '本机已连接';
      $('environment').classList.toggle('offline', info.offline);
      for (const id of ['agy', 'codex']) {
        const tool = info.tools[id];
        const ok = tool.ok && tool.auth !== 'no';
        $(id + '-dot').className = 'status-dot ' + (ok ? 'ok' : 'warn');
        $(id).className = ok ? 'status-ok' : 'status-warn';
        $(id).textContent = tool.text;
        $(id).title = [tool.text, ...(tool.capabilities?.reasons || [])].join('\n');
      }
    } catch (e) { notice(e.message); }
    finally { btn.disabled = false; btn.textContent = '重新检测'; }
  }

  async function quota(refresh = false) {
    const btn = $('refresh-quota');
    btn.disabled = true;
    btn.textContent = '刷新中…';
    try {
      const q = await api.post('/api/quota', { refresh });
      store.setQuota(q);
      const a = q.agy?.gemini, c = q.codex;
      renderQuotaDual('agy', a?.fiveHourRemaining, a?.weeklyRemaining, q.agy?.mock ? '模拟模式' : '暂无数据',
        { fiveHour: a?.fiveHourResetsAt, weekly: a?.weeklyResetsAt });
      renderQuotaDual('codex', c?.remainingPercent, c?.secondaryRemainingPercent, c?.mock ? '模拟模式' : '暂无数据',
        { fiveHour: c?.resetsAt, weekly: c?.secondaryResetsAt });
    } catch (e) { notice(e.message); }
    finally { btn.disabled = false; btn.textContent = '刷新额度'; }
  }

  $('detect').onclick = () => providers(true);
  $('refresh-quota').onclick = () => quota(true);
  $('legacy-history').ontoggle = async e => {
    if (!e.target.open) return;
    const container = $('legacy-list');
    try {
      const { items } = await api.get('/api/legacy');
      container.replaceChildren();
      if (!items.length) {
        container.textContent = '暂无旧版记录';
        return;
      }
      for (const item of items) {
        const row = document.createElement('section');
        const head = document.createElement('div');
        head.className = 'legacy-title';
        head.textContent = (item.archived ? '已归档 · ' : '') + item.title + ' · ' + item.phase;
        row.append(head);
        if (item.projectDir) {
          const actions = document.createElement('div');
          actions.className = 'legacy-actions';
          for (const [kind, label] of [['dir', '文件夹'], ['agy', 'Antigravity'], ['codex', 'Codex']]) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = label;
            btn.onclick = () => api.post('/api/legacy/open', { id: item.id, kind }).catch(err => notice(err.message));
            actions.append(btn);
          }
          row.append(actions);
        }
        container.append(row);
      }
    } catch (err) { container.textContent = err.message; }
  };

  store.subscribe((s, type) => {
    if (!['sessions', 'select', 'detail', 'deleted', 'session.updated', 'turn.started', 'turn.completed',
      'plan.awaiting_approval', 'relay.awaiting_decision'].includes(type)) return;
    renderList(s);
    $('connections').dataset.agent = s.conduit.agent;
    $('connections').dataset.direction = s.conduit.direction;
    $('connection-stage').textContent = s.conduit.label;
  });

  return { providers, quota };
}
