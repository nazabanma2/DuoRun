import { createApiClient } from './api.js';
import { createStore } from './store.js';
import { mountChat } from './chat-view.js';
import { mountComposer } from './composer.js';
import { mountDiffDrawer } from './diff-drawer.js';
import { mountSidebar } from './sidebar.js';
import { initAmbientMotion } from './ambient.js';
import { applyTheme, initTheme } from './theme.js';

const $ = id => document.getElementById(id);
let toastTimer, toastHideTimer;

function notice(text) {
  if (document.querySelector('dialog[open]')) { alert(text); return; }
  const el = $('toast');
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  el.textContent = text;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-visible'));
  toastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
    toastHideTimer = setTimeout(() => { el.hidden = true; }, 220);
  }, 4600);
}

function palette(store, select) {
  const box = $('palette'), commands = $('commands'), input = $('search');
  function render() {
    const items = [
      ['新建会话', '命令', () => $('create').click()],
      ['查看产物与差异', '命令', () => $('diff-toggle').click()],
      ['重新检测本机连接', '命令', () => $('detect').click()],
      ['刷新额度', '命令', () => $('refresh-quota').click()],
      ['切换至深色模式', '外观', () => applyTheme('dark')],
      ['切换至浅色模式', '外观', () => applyTheme('light')],
      ['外观跟随系统', '外观', () => applyTheme('auto')],
      ...store.getState().sessions.map(s => [s.title, '会话', () => select(s.id).catch(e => notice(e.message))]),
    ];
    commands.replaceChildren();
    const q = input.value.trim().toLowerCase();
    for (const [label, tag, action] of items) {
      if (q && !label.toLowerCase().includes(q) && !tag.toLowerCase().includes(q)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      const title = document.createElement('span');
      title.textContent = label;
      const badge = document.createElement('span');
      badge.className = 'cmd-tag';
      badge.textContent = tag;
      b.append(title, badge);
      b.onclick = () => { box.close(); action(); };
      commands.append(b);
    }
    if (!commands.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'cmd-empty';
      empty.textContent = '没有匹配的命令或会话';
      commands.append(empty);
    }
  }
  $('cmd-open').onclick = () => { input.value = ''; render(); box.showModal(); input.focus(); };
  input.oninput = render;
  box.onkeydown = e => {
    if (e.key === 'Enter' && e.target === input) { e.preventDefault(); commands.querySelector('button')?.click(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const buttons = [input, ...commands.querySelectorAll('button')];
      buttons[(buttons.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
  };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      $('sidebar').classList.remove('open');
      $('scrim')?.classList.remove('is-active');
      if (!box.open && $('settings').hidden) $('diff-close').click();
    }
    if (!(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return;
    if (e.key.toLowerCase() === 'k') { e.preventDefault(); $('cmd-open').click(); }
    if (e.key.toLowerCase() === 'n') { e.preventDefault(); $('create').click(); }
  });
}

async function boot() {
  initTheme();
  initAmbientMotion();
  const api = createApiClient(), store = createStore();
  let sessionStream;
  const globalStream = new AbortController();
  function report(e) { notice(e.status === 403 ? '连接已失效，请从 DuoRun 重新打开页面' : e.message); }
  async function sessions() { store.setSessions((await api.get('/api/sessions')).sessions); }
  async function createSession(opts) {
    const { meta } = await api.post('/api/sessions', opts);
    await sessions();
    return meta.id;
  }
  async function select(id, { transfer = false } = {}) {
    sessionStream?.abort();
    const controller = new AbortController();
    sessionStream = controller;
    $('sidebar').classList.remove('open');
    $('scrim')?.classList.remove('is-active');
    composer.switchDraft(id, transfer);
    store.selectSession(id);
    if (!id) { $('diff-close').click(); return; }
    const detail = await api.get('/api/sessions/' + id);
    if (controller.signal.aborted) return;
    store.loadSessionDetail(detail);
    sessionStorage.duorunSession = id;
    api.openStream('/api/sessions/' + id + '/stream', {
      lastEventId: detail.events.at(-1)?.seq || 0, signal: controller.signal,
      onEvent: event => store.applyStreamEvent(id, event), onError: report,
    });
  }
  const ctx = { store, api, notice, select, createSession };
  const sidebar = mountSidebar(ctx);
  const composer = mountComposer(ctx);
  mountChat({ ...ctx, handoff: composer.handoff });
  mountDiffDrawer({ ...ctx, root: $('diff-drawer') });
  palette(store, select);

  $('scrim')?.addEventListener('click', () => {
    $('sidebar').classList.remove('open');
    if (!$('diff-drawer').hidden && window.innerWidth <= 1180) $('diff-close').click();
    $('scrim').classList.remove('is-active');
  });

  document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
  for (const tile of document.querySelectorAll('[data-brand]'))
    tile.append(document.querySelector('[data-core="' + tile.dataset.brand + '"] img').cloneNode());
  sidebar.providers();
  sidebar.quota();
  await sessions();
  const list = store.getState().sessions;
  const initial = list.find(s => s.id === sessionStorage.duorunSession) || list[0];
  let connected = false;
  api.openStream('/api/events/stream', {
    signal: globalStream.signal, onError: report,
    onOpen: () => { if (connected) sessions().catch(report); connected = true; },
    onEvent: e => {
      if (e.type === 'providers.updated') sidebar.providers();
      else if (e.sessionId) {
        const wasActive = e.sessionId === store.getState().activeSessionId;
        store.applyStreamEvent(e.sessionId, e);
        if (wasActive && e.type === 'session.deleted') select(store.getState().sessions[0]?.id || null).catch(report);
      }
    },
  });
  window.addEventListener('pagehide', () => { sessionStream?.abort(); globalStream.abort(); });
  if (initial) await select(initial.id);
}
boot().catch(e => notice(e.message));
