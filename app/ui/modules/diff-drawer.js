import { animateEnter, animateExit, animateStaggerIn, pulseBadge } from './motion.js';

export function parseUnifiedDiff(patch) {
  const result = [];
  let oldLine, newLine;
  for (const line of patch.replace(/\r/g, '').split('\n')) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      result.push({ type: 'hunk', text: line });
    } else if (oldLine !== undefined && /^[ +-]/.test(line)) {
      const type = line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'ctx';
      result.push({ type, oldLine: type === 'add' ? null : oldLine++, newLine: type === 'del' ? null : newLine++, text: line.slice(1) });
    }
  }
  return result;
}

function lineView(file) {
  const patch = document.createElement('div');
  patch.className = 'patch';
  for (const line of parseUnifiedDiff(file.patch)) {
    const row = document.createElement('div');
    row.className = line.type;
    for (const field of [line.oldLine, line.newLine, line.text]) {
      const span = document.createElement('span');
      span.textContent = field ?? '';
      row.append(span);
    }
    patch.append(row);
  }
  if (!patch.childElementCount) {
    const empty = document.createElement('div');
    empty.className = 'patch-empty';
    empty.textContent = file.binary ? '二进制文件，请在工作区中核对。' : '无文本差异，请在工作区中核对文件。';
    patch.append(empty);
  }
  return patch;
}

function syncScrim() {
  const scrim = document.getElementById('scrim');
  if (!scrim) return;
  const sidebarOpen = document.getElementById('sidebar')?.classList.contains('open');
  const diffOpen = !document.getElementById('diff-drawer')?.hidden && window.innerWidth <= 1180;
  scrim.classList.toggle('is-active', !!(sidebarOpen || diffOpen));
}

export function mountDiffDrawer({ root, store, api, notice }) {
  const $ = id => document.getElementById(id);
  const files = $('diff-files'), all = $('diff-all'), apply = $('apply'), undo = $('rollback');
  const selected = new Set();
  const active = () => store.getState().activeSessionId;
  let epoch = 0, busy = false, canUndo = false;

  function sync() {
    const { activeMeta: meta } = store.getState();
    const isDirect = meta?.workspace?.type === 'direct';
    const blocked = isDirect || !meta?.workspace?.sourceDir || busy || meta.status === 'running';
    apply.disabled = blocked || !selected.size;
    undo.disabled = blocked || !canUndo;
    all.disabled = isDirect || !files.querySelector('input:enabled');
    all.checked = !all.disabled && !files.querySelector('input:enabled:not(:checked)');
    all.indeterminate = !isDirect && !!selected.size && !all.checked;
  }

  function renderStats(el, f) {
    el.replaceChildren();
    if (f.tooLarge) {
      el.textContent = '展开查看';
      return;
    }
    const add = document.createElement('span');
    add.className = 'stat-add';
    add.textContent = '+' + f.additions;
    const del = document.createElement('span');
    del.className = 'stat-del';
    del.textContent = '−' + f.deletions;
    el.append(add, del);
  }

  function row(id, f, previewId, version) {
    const container = document.createElement('section'), input = document.createElement('input');
    const detail = document.createElement('details'), summary = document.createElement('summary');
    const badge = document.createElement('span');
    const label = document.createElement('b'), stats = document.createElement('small');
    const st = f.status || 'M';
    badge.className = 'diff-status status-' + st.toLowerCase();
    badge.textContent = st;
    label.textContent = f.path;
    renderStats(stats, f);
    input.type = 'checkbox';
    input.disabled = !!f.tooLarge;
    input.setAttribute('aria-label', '选择 ' + f.path);
    input.onchange = () => { if (input.checked) selected.add(f.path); else selected.delete(f.path); sync(); };
    summary.append(badge, label, stats);
    detail.append(summary);
    detail.ontoggle = async () => {
      if (!detail.open || detail.childElementCount > 1) return;
      try {
        if (f.tooLarge) {
          stats.textContent = '读取中…';
          const params = new URLSearchParams({ file: f.path });
          if (previewId) params.set('previewId', previewId);
          const diff = await api.get('/api/sessions/' + id + '/diff?' + params);
          if (version !== epoch || id !== active()) return;
          if (previewId !== diff.previewId || f.path !== diff.files[0]?.path) throw Error('文件已变化，请刷新差异');
          f = diff.files[0];
          renderStats(stats, f);
        }
        detail.append(lineView(f));
        input.disabled = false;
        sync();
      } catch (e) {
        if (version !== epoch || id !== active()) return;
        stats.textContent = '重新展开';
        notice(e.message);
      }
    };
    container.append(input, detail);
    return container;
  }

  async function refresh() {
    const id = active(), version = ++epoch;
    selected.clear();
    files.replaceChildren();
    canUndo = false;
    sync();
    if (!id) { root.hidden = true; syncScrim(); return; }
    if (!store.getState().detail) { files.textContent = '正在读取会话…'; return; }
    $('diff-refresh')?.classList.add('is-spinning');
    files.textContent = '正在比较文件…';
    try {
      const diff = await api.get('/api/sessions/' + id + '/diff');
      if (active() !== id || version !== epoch) return;
      const workspace = store.getState().activeMeta?.workspace;
      store.setDiff(id, diff);
      if (diff.direct) {
        $('diff-count').textContent = '';
        const empty = document.createElement('div');
        empty.className = 'diff-empty';
        empty.textContent = '直连原目录模式：助手改动已直接写入原文件夹，无需回写。';
        files.replaceChildren(empty);
        $('diff-note').textContent = '原目录：' + (workspace?.sourceDir || '');
        sync();
        return;
      }
      canUndo = diff.canUndo;
      const countEl = $('diff-count');
      const nextCount = diff.summary.total ? String(diff.summary.total) : '';
      const countChanged = countEl.textContent !== nextCount;
      countEl.textContent = nextCount;
      if (countChanged && nextCount) pulseBadge(countEl);
      files.replaceChildren(...diff.files.map(f => row(id, f, diff.previewId, version)));
      if (diff.files.length) animateStaggerIn(files.children, { y: 6, scale: 0.99, step: 0.02, maxItems: 10, preset: 'card' });
      if (!diff.files.length) {
        const empty = document.createElement('div');
        empty.className = 'diff-empty';
        empty.textContent = '工作区暂无文件变更';
        files.replaceChildren(empty);
      }
      $('diff-note').textContent = workspace?.sourceDir ?
        '回写前自动备份。仅更新文件，不提交 Git。' : '空白工作区没有回写目标，可打开文件夹查看成果。';
    } catch (e) {
      if (version === epoch) files.textContent = e.message;
    } finally {
      if (version === epoch) $('diff-refresh')?.classList.remove('is-spinning');
    }
    sync();
  }

  async function submit(action) {
    const id = active(), paths = [...selected];
    const msg = action === 'apply' ? '确认将以下文件写入原项目？同名文件将被替换，删除项会被移除。\n\n' + paths.join('\n') :
      '撤销上一次回写？原项目中后来手动修改过的文件会阻止整批撤销。';
    if (busy || !id || !confirm(msg)) return;
    busy = true;
    sync();
    try {
      await api.post('/api/sessions/' + id + '/' + action, { files: paths, previewId: store.getState().diff?.previewId, confirm: true });
      notice(action === 'apply' ? '已回写并保存备份' : '已撤销上一次回写');
      if (id === active()) await refresh();
    } catch (e) {
      if (e.data?.conflicts) alert('以下文件已手动修改，本次未撤销任何文件。\n' + e.data.conflicts.join('\n'));
      else notice(e.message);
    } finally { busy = false; sync(); }
  }

  all.onchange = () => {
    const value = all.checked;
    for (const box of files.querySelectorAll('input:enabled')) { box.checked = value; box.onchange(); }
  };
  apply.onclick = () => submit('apply');
  undo.onclick = () => submit('rollback');
  $('diff-refresh').onclick = refresh;
  $('diff-close').onclick = () => {
    $('diff-toggle').setAttribute('aria-expanded', 'false');
    if (root.hidden) { syncScrim(); return; }
    animateExit(root, { x: 24, y: 0, scale: 0.99, duration: 0.14 }).then(done => {
      if (done) {
        root.hidden = true;
        syncScrim();
      }
    });
  };
  $('diff-toggle').onclick = () => {
    if (!root.hidden && root.dataset.closing !== '1') return $('diff-close').click();
    root.hidden = false;
    $('diff-toggle').setAttribute('aria-expanded', 'true');
    syncScrim();
    animateEnter(root, { preset: 'drawer', x: 28, y: 0, scale: 0.99 });
    refresh();
  };
  window.addEventListener('resize', syncScrim, { passive: true });
  store.subscribe((s, type, id) => {
    if (root.hidden) return;
    if (type === 'select') {
      ++epoch;
      selected.clear();
      canUndo = false;
      $('diff-note').textContent = '';
      $('diff-count').textContent = '';
      $('diff-refresh')?.classList.remove('is-spinning');
      files.textContent = '正在读取会话…';
      sync();
    }
    if (id === active() && (type === 'detail' || type === 'diff.updated')) refresh();
    if (type === 'session.updated') sync();
  });
}
