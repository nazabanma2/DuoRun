import { renderMarkdown } from './markdown.js';
import { enhanceSelect, syncSelect } from './select-menu.js';
import { formatTimingSummary, formatUsageSummary } from './usage.js';
import { animateEnter, animateExit, animateStaggerIn, attachPress, pulseBadge } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = id => document.getElementById(id);
const names = { agy: 'Antigravity', codex: 'Codex' };
const modes = { dev: '开发执行', review: '独立审查', research: '只读调研' };

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function svg(paths, cls = 'glyph') {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    el.append(p);
  }
  return el;
}

function brandLogo(id) {
  const img = document.querySelector('[data-core="' + id + '"] img')?.cloneNode();
  if (img) img.alt = '';
  return img || null;
}

function button(label, handler, cls) {
  const el = node('button', label, cls);
  el.type = 'button';
  el.onclick = handler;
  attachPress(el);
  return el;
}

function copyButton(getText, label = '复制') {
  const btn = node('button', '', 'msg-copy');
  btn.type = 'button';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  attachPress(btn, { scale: 0.94 });
  const copyPaths = ['M8 8h11v12H8z', 'M5 16H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v1'];
  const checkPaths = ['M5 13l4 4L19 7'];
  const render = copied => {
    btn.classList.toggle('is-copied', copied);
    btn.replaceChildren(svg(copied ? checkPaths : copyPaths, 'copy-svg'), node('span', copied ? '已复制' : label));
  };
  render(false);
  btn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(getText());
      render(true);
    } catch {
      btn.title = '请手动复制';
    }
    setTimeout(() => render(false), 1800);
  };
  return btn;
}

function formatErrorContent(rawText) {
  const text = String(rawText || '执行失败').trim();
  const splitIdx = text.search(/\bAvailable models:|\n/);
  if (splitIdx > 0 && text.length > 140) {
    return {
      headline: text.slice(0, splitIdx).trim().replace(/[：:]\s*$/, ''),
      detail: text.slice(splitIdx).trim(),
    };
  }
  return { headline: text, detail: '' };
}

function buildErrorPanel(rawText) {
  const { headline, detail } = formatErrorContent(rawText);
  const panel = node('div', '', 'turn-error-panel');
  const head = node('div', '', 'turn-error-head');
  const icon = svg(['M12 9v4', 'M12 17h.01', 'M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z'], 'err-svg');
  const title = node('div', headline, 'turn-error-title');
  head.append(icon, title, copyButton(() => rawText, '复制报错'));
  panel.append(head);
  if (detail) {
    const more = node('details', '', 'turn-error-detail');
    more.append(node('summary', '查看完整诊断信息'), node('pre', detail));
    panel.append(more);
  }
  return panel;
}

export function mountChat({ store, api, notice, handoff }) {
  const timeline = $('chat-timeline'), scroller = $('conversation'), gate = $('gate'), scrollBtn = $('scroll-bottom');
  let rendered = 0, current = null, active = null, lastGate = '', partial = '', frame, isReplaying = false, scrollPillVisible = false;

  const desktopSelect = $('desktop');
  enhanceSelect(desktopSelect, {
    className: 'desktop-select',
    align: 'end',
    preferredPlacement: 'bottom',
    placeholderAsLabel: true,
    minWidth: 184,
    renderLeading: () => svg(['M4 5h16v11H4z', 'M9 20h6', 'M12 16v4'], 'lead-svg'),
    getOptionMeta: value => {
      if (value === 'agy') return { icon: () => brandLogo('agy') || node('span', 'A'), desc: '在 Antigravity 桌面端打开' };
      if (value === 'codex') return { icon: () => brandLogo('codex') || node('span', 'C'), desc: '在 Codex 桌面端打开' };
      return null;
    },
  });

  function updateScrollBtn() {
    if (!scrollBtn) return;
    const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const next = dist > 150 && !!timeline.childElementCount;
    if (next === scrollPillVisible) return;
    scrollPillVisible = next;
    if (next) {
      scrollBtn.classList.add('is-visible');
      animateEnter(scrollBtn, { preset: 'toast', y: 12, scale: 0.9, clearAfter: false });
    } else {
      animateExit(scrollBtn, { y: 10, scale: 0.9, duration: 0.13 }).then(done => {
        if (done && !scrollPillVisible) scrollBtn.classList.remove('is-visible');
      });
    }
  }
  scroller.addEventListener('scroll', updateScrollBtn, { passive: true });
  if (scrollBtn) {
    scrollBtn.onclick = () => {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
    };
  }

  let currentWs = null;
  const folderName = p => String(p || '').split(/[\\/]/).filter(Boolean).at(-1) || String(p || '');

  function updateHead(s) {
    const meta = s.activeMeta;
    const ws = meta?.workspace;
    currentWs = ws || null;
    $('session-title').textContent = meta?.title || '新会话';
    const labelBtn = $('workspace-label');
    if (!ws) {
      labelBtn.textContent = '尚未选择项目';
      labelBtn.title = '';
      labelBtn.disabled = true;
      delete labelBtn.dataset.mode;
    } else if (ws.type === 'direct') {
      labelBtn.textContent = '直连原目录 · ' + folderName(ws.sourceDir);
      labelBtn.title = '点击在资源管理器中打开原目录：' + ws.sourceDir;
      labelBtn.disabled = false;
      labelBtn.dataset.mode = 'direct';
    } else if (ws.type === 'worktree') {
      labelBtn.textContent = 'Worktree · ' + ws.branchName + (ws.sourceDir ? '（' + folderName(ws.sourceDir) + '）' : '');
      labelBtn.title = '原目录：' + ws.sourceDir + '\n隔离工作区：' + ws.workDir + '\n点击打开工作区';
      labelBtn.disabled = false;
      labelBtn.dataset.mode = 'worktree';
    } else if (ws.type === 'copy') {
      labelBtn.textContent = '独立副本' + (ws.sourceDir ? ' · ' + folderName(ws.sourceDir) : '');
      labelBtn.title = '原目录：' + ws.sourceDir + '\n隔离工作区：' + ws.workDir + '\n点击打开工作区';
      labelBtn.disabled = false;
      labelBtn.dataset.mode = 'copy';
    } else {
      labelBtn.textContent = '空白工作区';
      labelBtn.title = '点击打开工作区：' + ws.workDir;
      labelBtn.disabled = false;
      labelBtn.dataset.mode = 'empty';
    }
    const openDirBtn = $('open-dir');
    const openSourceBtn = $('open-source');
    openDirBtn.hidden = desktopSelect.hidden = !ws;
    const openDirSpan = openDirBtn.querySelector('span');
    if (ws?.type === 'direct') {
      openDirBtn.title = '打开原项目目录：' + ws.sourceDir;
      if (openDirSpan) openDirSpan.textContent = '原目录';
    } else {
      openDirBtn.title = ws ? '打开隔离工作区：' + ws.workDir : '打开工作区';
      if (openDirSpan) openDirSpan.textContent = '工作区';
    }
    if (openSourceBtn) {
      openSourceBtn.hidden = !(ws?.sourceDir && ws.type !== 'direct');
      openSourceBtn.title = ws?.sourceDir ? '打开原项目目录：' + ws.sourceDir : '打开原项目目录';
    }
    syncSelect(desktopSelect);
    $('diff-toggle').disabled = !ws;
    $('welcome-hint').textContent = ws?.type === 'direct'
      ? '直连原目录已就绪，助手将直接在此文件夹内读写并生成产物'
      : ws ? '工作区已就绪，选择助手和权限后发送消息' : '直接提问，或选择本机项目开始协作';
  }

  function open(kind, target = 'work') {
    if (!kind || !active) return;
    api.post('/api/sessions/' + active + '/open-desktop', { kind, target })
      .then(res => {
        if (kind === 'explorer' && res?.dir) notice('已在资源管理器中打开：' + res.dir);
      })
      .catch(err => notice(err.message));
  }
  $('workspace-label').onclick = () => open('explorer', currentWs?.type === 'direct' ? 'source' : 'work');
  $('open-dir').onclick = () => open('explorer', currentWs?.type === 'direct' ? 'source' : 'work');
  $('open-source')?.addEventListener('click', () => open('explorer', 'source'));
  desktopSelect.onchange = e => {
    const kind = e.target.value;
    e.target.value = '';
    syncSelect(desktopSelect);
    open(kind);
  };

  function setStatus(c, kind, label) {
    c.status.className = 'msg-status ' + kind;
    c.status.replaceChildren();
    if (kind === 'is-live') {
      const pulse = node('span', '', 'live-dot');
      pulse.setAttribute('aria-hidden', 'true');
      c.status.append(pulse, node('span', label));
    } else if (label) {
      c.status.append(node('span', label));
    }
  }

  function beginTurn(e) {
    const card = node('article', '', 'message agent live' + (isReplaying ? '' : ' is-new'));
    card.dataset.agent = e.agent || 'agy';
    card.dataset.mode = e.mode || 'research';

    const header = node('header', '', 'msg-head');
    const avatar = node('span', '', 'msg-avatar');
    const icon = brandLogo(e.agent);
    if (icon) avatar.append(icon);
    const meta = node('div', '', 'msg-meta');
    const nameEl = node('strong', names[e.agent] || e.agent);
    const modePill = node('span', modes[e.mode] || e.mode || '', 'mode-pill');
    modePill.dataset.mode = e.mode || 'research';
    meta.append(nameEl, modePill);

    const status = node('span', '', 'msg-status is-live');
    header.append(avatar, meta, status);

    const details = node('details', '', 'process-box');
    details.hidden = true;
    const summary = node('summary', '', 'process-summary');
    const chev = svg(['m9 6 6 6-6 6'], 'process-chev');
    const summaryText = node('span', '协作过程', 'process-title');
    const summaryMeta = node('span', '', 'process-meta');
    summary.append(chev, summaryText, summaryMeta);
    const traceBody = node('div', '', 'process-body');
    details.append(summary, traceBody);

    const skeleton = node('div', '', 'msg-skeleton');
    skeleton.setAttribute('aria-hidden', 'true');
    skeleton.append(node('span'), node('span'), node('span'));

    const body = node('div', '', 'msg-body');
    card.append(header, details, skeleton, body);
    timeline.append(card);
    if (!isReplaying) animateEnter(card, { preset: 'card', y: 12, scale: 0.985 });

    current = {
      card, body, details, traceBody, summaryText, summaryMeta, status, skeleton,
      tools: 0, activeToolRow: null, terminal: null, cmdExit: null, thinking: null, hasText: false,
    };
    setStatus(current, 'is-live', '连接中');
    partial = '';
  }

  function clearSkeleton(c) {
    if (c?.skeleton?.isConnected) c.skeleton.remove();
  }

  function buildSystemDivider(text, tone = 'info') {
    const wrap = node('div', '', 'timeline-pill is-' + tone);
    const iconPaths = tone === 'ok' ? ['M5 13l4 4L19 7'] :
      tone === 'warn' ? ['M12 9v4', 'M12 17h.01', 'M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z'] :
      ['M12 8v4l3 3', 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'];
    wrap.append(svg(iconPaths, 'pill-svg'), node('span', text));
    return wrap;
  }

  function processEvent(e, s) {
    if (e.type === 'user.message') {
      const card = node('article', '', 'message user' + (isReplaying ? '' : ' is-new'));
      const textWrap = node('div', e.text, 'msg-user-text');
      card.append(textWrap);
      const ids = e.attachmentIds || [];
      if (ids.length) {
        const list = node('div', '', 'msg-attachments');
        for (const key of ids) {
          const name = s.detail?.attachments.find(a => a.id === key)?.name || '已上传附件';
          const chip = node('span', '', 'attachment-pill');
          chip.append(svg(['M20 11 11 20a5.65 5.65 0 0 1-8-8l10-10a4.24 4.24 0 0 1 6 6L9 18a2.83 2.83 0 0 1-4-4l9-9'], 'att-svg'), node('span', name));
          list.append(chip);
        }
        card.append(list);
      }
      card.append(copyButton(() => e.text || '', '复制'));
      timeline.append(card);
      if (!isReplaying) animateEnter(card, { preset: 'card', y: 10, scale: 0.98 });
    }
    if (e.type === 'turn.started') beginTurn(e);
    if (e.type === 'diff.updated') {
      const countEl = $('diff-count');
      const nextCount = e.summary.total ? String(e.summary.total) : '';
      const changed = countEl.textContent !== nextCount;
      countEl.textContent = nextCount;
      if (changed && nextCount) pulseBadge(countEl);
    }

    if (e.type === 'turn.error') {
      const msg = [e.message, e.text || e.reason].filter(Boolean).join(' · ') || '执行失败';
      if (current) {
        const c = current;
        c.card.classList.remove('live');
        c.card.classList.add('is-error');
        clearSkeleton(c);
        c.details.open = false;
        setStatus(c, 'is-error', '执行失败');
        c.body.append(buildErrorPanel(msg));
        current = null;
      } else {
        const alertBox = node('div', '', 'timeline-alert is-error' + (isReplaying ? '' : ' is-new'));
        alertBox.append(buildErrorPanel(msg));
        timeline.append(alertBox);
        if (!isReplaying) animateEnter(alertBox, { preset: 'card', y: 8, scale: 0.985 });
      }
      return;
    }

    if (e.type === 'turn.cancelled') {
      const msg = [e.message || '已停止本轮执行', e.text || e.reason].filter(Boolean).join(' · ');
      if (current) {
        const c = current;
        c.card.classList.remove('live');
        c.card.classList.add('is-cancelled');
        clearSkeleton(c);
        c.details.open = false;
        setStatus(c, 'is-muted', '已停止');
        c.body.append(node('div', msg, 'turn-cancel-note'));
        current = null;
      } else {
        timeline.append(buildSystemDivider(msg, 'muted'));
      }
      return;
    }

    if (['relay.note', 'warning', 'relay.retry', 'relay.completed', 'workspace.apply', 'workspace.rollback'].includes(e.type)) {
      const relayBase = e.outcome === 'cancel' ? '已取消接力' : '双核接力已完成';
      const relayUsage = e.type === 'relay.completed' ? formatUsageSummary(e.usage) : null;
      const relayText = e.type === 'relay.completed'
        ? [relayBase, e.turns > 0 ? '共 ' + e.turns + ' 轮' : '', relayUsage?.text].filter(Boolean).join(' · ')
        : '';
      const label = {
        'relay.retry': '继续返修',
        'workspace.apply': '已安全回写到原项目',
        'workspace.rollback': e.conflicts?.length ? '撤销遇到冲突' : '已撤销回写',
        'relay.completed': relayText,
        'relay.note': ({ approve: '已批准实施', fix: '继续返修', revise: '重新规划', accept: '已接受成果', cancel: '取消接力' })[e.action],
      };
      const text = [e.message || label[e.type], e.text || e.reason].filter(Boolean).join(' · ');
      if (e.type === 'warning') {
        const box = node('div', '', 'timeline-alert is-warn' + (isReplaying ? '' : ' is-new'));
        box.append(svg(['M12 9v4', 'M12 17h.01', 'M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z'], 'err-svg'), node('span', text));
        timeline.append(box);
        if (!isReplaying) animateEnter(box, { preset: 'card', y: 8, scale: 0.985 });
      } else {
        const tone = e.type === 'workspace.apply' || (e.type === 'relay.completed' && e.outcome !== 'cancel') ? 'ok' :
          e.conflicts?.length ? 'warn' : 'info';
        const pill = buildSystemDivider(text, tone);
        if (relayUsage?.detail) pill.title = '本趟接力累计用量：' + relayUsage.detail;
        timeline.append(pill);
        if (!isReplaying) animateEnter(pill, { preset: 'popover', y: 6, scale: 0.95 });
      }
    }

    if (!current) return;
    const c = current;

    if (e.type === 'text.delta') {
      c.hasText = true;
      clearSkeleton(c);
      setStatus(c, 'is-live', '生成中');
      partial += e.delta;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = null;
        if (current) {
          const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
          current.body.replaceChildren(renderMarkdown(document, partial));
          if (near) scroller.scrollTop = scroller.scrollHeight;
          updateScrollBtn();
        }
      });
    }

    if (/^(thinking|tool|command)\./.test(e.type)) {
      c.details.hidden = false;
      if (e.type === 'thinking.delta') {
        setStatus(c, 'is-live', '思考中');
        if (!c.thinking) {
          c.thinking = node('div', '', 'trace-thinking');
          c.traceBody.append(c.thinking);
        }
        c.thinking.append(document.createTextNode(e.delta));
        c.summaryMeta.textContent = c.tools ? c.tools + ' 次调用 · 含思考' : '深度思考';
      }
      if (e.type === 'tool.started') {
        setStatus(c, 'is-live', '调用工具');
        c.tools++;
        const row = node('div', '', 'trace-tool is-running');
        const dot = node('span', '', 'trace-dot');
        row.append(dot, node('code', e.name), node('span', '运行中', 'trace-state'));
        c.traceBody.append(row);
        c.activeToolRow = { name: e.name, row };
        c.summaryText.textContent = '协作过程';
        c.summaryMeta.textContent = c.tools + ' 步调用';
      }
      if (e.type === 'tool.completed') {
        if (c.activeToolRow && c.activeToolRow.name === e.name) {
          c.activeToolRow.row.classList.remove('is-running');
          c.activeToolRow.row.classList.add('is-done');
          const st = c.activeToolRow.row.querySelector('.trace-state');
          if (st) st.textContent = '完成';
          c.activeToolRow = null;
        } else {
          const row = node('div', '', 'trace-tool is-done');
          row.append(node('span', '', 'trace-dot'), node('code', e.name), node('span', '完成', 'trace-state'));
          c.traceBody.append(row);
        }
      }
      if (e.type === 'command.started') {
        setStatus(c, 'is-live', '执行命令');
        c.tools++;
        const box = node('div', '', 'trace-cmd');
        const bar = node('div', '', 'trace-cmd-head');
        const cmdLabel = node('code', '$ ' + e.command);
        const exitBadge = node('span', '运行中', 'cmd-exit is-running');
        bar.append(cmdLabel, exitBadge);
        const pre = node('pre', '', 'terminal');
        box.append(bar, pre);
        c.traceBody.append(box);
        c.terminal = pre;
        c.cmdExit = exitBadge;
        c.details.open = true;
        c.summaryText.textContent = '协作过程';
        c.summaryMeta.textContent = c.tools + ' 步调用';
      }
      if (e.type === 'command.output' && c.terminal) {
        c.terminal.append(document.createTextNode(e.chunk));
        c.terminal.scrollTop = c.terminal.scrollHeight;
      }
      if (e.type === 'command.completed') {
        const ok = e.code === 0;
        if (!c.terminal) {
          const box = node('div', '', 'trace-cmd');
          const bar = node('div', '', 'trace-cmd-head');
          const exitBadge = node('span', '退出码 ' + (e.code ?? '未知'), 'cmd-exit ' + (ok ? 'is-ok' : 'is-err'));
          bar.append(node('code', '$ ' + e.command), exitBadge);
          box.append(bar);
          if (e.tail) box.append(node('pre', e.tail, 'terminal'));
          c.traceBody.append(box);
        } else if (c.cmdExit) {
          c.cmdExit.textContent = '退出码 ' + (e.code ?? '未知');
          c.cmdExit.className = 'cmd-exit ' + (ok ? 'is-ok' : 'is-err');
        }
        c.terminal = null;
        c.cmdExit = null;
      }
    }

    if (e.type === 'turn.completed') {
      c.card.classList.remove('live');
      clearSkeleton(c);
      c.details.open = false;
      setStatus(c, 'is-done', '');
      c.body.replaceChildren(renderMarkdown(document, e.text));
      const other = e.agent === 'agy' ? 'codex' : 'agy';
      const foot = node('footer', '', 'msg-foot');
      const actions = node('div', '', 'actions');
      for (const [mode, verb] of [['dev', '实施'], ['review', '审查']]) {
        const btn = node('button', '', 'handoff-btn');
        btn.type = 'button';
        const mini = brandLogo(other);
        if (mini) btn.append(mini);
        btn.append(node('span', '交给 ' + names[other] + ' ' + verb));
        btn.onclick = () => handoff(other, mode, e);
        attachPress(btn, { scale: 0.96 });
        actions.append(btn);
      }
      const footMeta = node('div', '', 'msg-foot-meta');
      const usageInfo = formatUsageSummary(e.usage);
      const timingInfo = formatTimingSummary(e.timing);
      if (usageInfo || timingInfo) {
        const metaText = [usageInfo?.text, timingInfo?.text].filter(Boolean).join(' · ');
        const metaTitle = [
          usageInfo ? '本轮用量：' + usageInfo.detail : '',
          timingInfo ? '耗时明细：' + timingInfo.detail : '',
        ].filter(Boolean).join('\n');
        const usageEl = node('span', metaText, 'msg-usage');
        usageEl.title = metaTitle;
        footMeta.append(usageEl);
      }
      footMeta.append(copyButton(() => e.text || '', '复制答复'));
      foot.append(actions, footMeta);
      c.card.append(foot);
      current = null;
    }
  }

  function renderGate(s) {
    const kind = s.activeMeta?.status === 'running' ? null : s.activeMeta?.pendingGate;
    const key = active + '-' + kind + '-' + s.activeMeta?.status;
    if (lastGate === key) return;
    lastGate = key;
    for (const btn of timeline.querySelectorAll('.actions button')) btn.disabled = kind === 'plan' || s.activeMeta?.status === 'running';
    gate.replaceChildren();
    if (!kind) return;
    const plan = kind === 'plan';
    const reason = s.events.findLast(e => e.type === (plan ? 'plan.awaiting_approval' : 'relay.awaiting_decision'))?.reason;
    const card = node('section', '', 'gate-card ' + (plan ? 'is-plan' : 'is-decision'));
    const head = node('div', '', 'gate-head');
    head.append(node('span', plan ? '方案待审批' : '接力待决定', 'gate-badge'), node('strong', reason || (plan ? '请确认方案后开始实施' : '请决定下一步操作')));
    const input = node('input');
    input.placeholder = '补充批注或修改要求（可选）…';
    input.maxLength = 50000;
    const actions = node('div', '', 'actions');
    const choices = plan ? [['approve', '批准实施'], ['revise', '附批注修改方案'], ['cancel', '取消接力']] :
      [['fix', '再返修一轮'], ['accept', '接受当前成果'], ['cancel', '取消接力']];
    for (const [action, label] of choices) {
      actions.append(button(label, async () => {
        try {
          await api.post('/api/sessions/' + active + (plan ? '/approve-plan' : '/resolve-decision'), { action, note: input.value });
        } catch (err) { notice(err.message); }
      }, action === choices[0][0] ? 'primary' : action === 'cancel' ? 'danger' : ''));
    }
    card.append(head, input, actions);
    gate.append(card);
    animateEnter(card, { preset: 'card', y: 14, scale: 0.975 });
  }

  store.subscribe((s, type, id) => {
    if (id && id !== s.activeSessionId && type !== 'deleted') return;
    if (['models', 'providers', 'quota', 'diff'].includes(type)) return;
    if (type === 'turn.stage') {
      if (current && !current.hasText && !current.thinking && !current.tools && s.liveTurn?.stageLabel) {
        setStatus(current, 'is-live', s.liveTurn.stageLabel);
      }
      return;
    }
    const reset = active !== s.activeSessionId || type === 'detail';
    const near = reset || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 100;
    if (reset) {
      active = s.activeSessionId;
      rendered = 0; current = null; lastGate = '';
      timeline.replaceChildren();
      $('diff-count').textContent = '';
    }
    if (reset || ['select', 'sessions', 'deleted', 'session.updated'].includes(type)) updateHead(s);
    isReplaying = reset;
    for (; rendered < s.events.length; rendered++) processEvent(s.events[rendered], s);
    isReplaying = false;
    const welcomeEl = $('welcome');
    const wasWelcomeHidden = welcomeEl.hidden;
    welcomeEl.hidden = !!timeline.childElementCount;
    if (wasWelcomeHidden && !welcomeEl.hidden) {
      animateEnter(welcomeEl, { preset: 'card', y: 12, scale: 0.985 });
      animateStaggerIn(welcomeEl.querySelectorAll('.suggestions button'), { y: 12, scale: 0.96, step: 0.055, maxItems: 3, preset: 'card' });
    }
    renderGate(s);
    if (near) scroller.scrollTop = scroller.scrollHeight;
    updateScrollBtn();
  });
}
