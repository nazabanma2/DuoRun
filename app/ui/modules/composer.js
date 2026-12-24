import { buildModelMenu, effortLabel } from './model-menu.js';
import { closeAllMenus, enhanceSelect, syncSelect } from './select-menu.js';
import { animateEnter, animateExit, attachPress } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = id => document.getElementById(id);
const names = { agy: 'Antigravity', codex: 'Codex' };

function svg(paths) {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    el.append(p);
  }
  return el;
}

function brandIcon(id) {
  const img = document.querySelector('[data-core="' + id + '"] img')?.cloneNode();
  if (img) {
    img.alt = '';
    return img;
  }
  return svg(['M12 4v16', 'M4 12h16']);
}

const agentMeta = {
  agy: { icon: () => brandIcon('agy'), desc: 'Gemini / Claude · 方案规划与深度审查' },
  codex: { icon: () => brandIcon('codex'), desc: 'OpenAI Codex · 工程实现与调试' },
  relay: { icon: () => svg(['M4 8h16l-4-4', 'M20 16H4l4 4']), desc: '规划审批 → 实施 → 交叉审查自动闭环', tone: 'relay' },
};

const modeMeta = {
  research: { icon: () => svg(['M16 16l5 5', 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0']), desc: '只读分析架构与代码，不修改文件', tone: 'research' },
  dev: { icon: () => svg(['m7 7-5 5 5 5', 'm17 7 5 5-5 5', 'm14 4-4 16']), desc: '在独立工作区修改代码并运行验证', tone: 'dev' },
  review: { icon: () => svg(['M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z', 'm9.5 12 1.8 1.8 3.6-3.8']), desc: '只读审计改动质量、边界与风险', tone: 'review' },
};

export function mountComposer({ api, store, select, createSession, notice }) {
  const form = $('composer'), input = $('composer-input'), draft = new Map();
  const agent = $('agent'), mode = $('mode'), mcp = $('mcp'), install = $('install');
  const settings = $('settings'), planner = $('planner'), verify = $('verify'), rounds = $('rounds');
  const active = () => store.getState().activeSessionId;
  const model = id => $(id + '-model');
  const effort = id => $(id + '-effort');
  const menus = {};
  const choice = id => menus[id].get(model(id).value)?.levels.get(effort(id).value);
  let sending = false, attaching = false, selected = null, attachments = [], fromLast = false;

  enhanceSelect(agent, {
    className: 'agent-dropdown',
    preferredPlacement: 'top',
    minWidth: 252,
    renderLeading: value => agentMeta[value]?.icon?.(),
    getOptionMeta: value => agentMeta[value],
  });

  enhanceSelect(mode, {
    className: 'mode-dropdown',
    preferredPlacement: 'top',
    minWidth: 248,
    renderLeading: value => modeMeta[value]?.icon?.(),
    getOptionMeta: value => modeMeta[value],
  });

  enhanceSelect(planner, {
    preferredPlacement: 'auto',
    minWidth: 180,
    renderLeading: value => brandIcon(value),
    getOptionMeta: value => ({ icon: () => brandIcon(value) }),
  });

  enhanceSelect(verify, {
    preferredPlacement: 'auto',
    minWidth: 216,
    getOptionMeta: value => ({
      none: { desc: '实施完成后直接进入审查' },
      'auto-test': { desc: '核对自动测试命令、退出码与摘要' },
      manual: { desc: '实施完成后暂停等待你人工验收' },
    })[value],
  });

  function updateSettingsSummary() {
    const label = $('settings-label');
    const toggle = $('settings-toggle');
    if (!label) return;
    if (agent.value === 'relay') {
      label.textContent = '接力配置';
      if (toggle) toggle.title = '双核接力配置与双方模型设置';
      return;
    }
    const id = agent.value;
    const row = menus[id]?.get(model(id)?.value);
    const mName = row?.name || model(id)?.selectedOptions?.[0]?.text || '模型';
    const lvl = effort(id)?.value;
    let summary;
    if (!model(id)?.value) {
      summary = '模型 · 沿用 CLI';
    } else if (lvl) {
      summary = mName + ' · ' + effortLabel(lvl);
    } else {
      summary = mName;
    }
    label.textContent = summary;
    if (toggle) toggle.title = names[id] + '：' + summary + '（点击调整模型与思考程度）';
  }

  function updateRelayHint() {
    const hint = $('relay-hint');
    if (!hint || !rounds) return;
    const raw = Number(rounds.value);
    const maxRounds = Number.isInteger(raw) ? Math.max(0, Math.min(5, raw)) : 1;
    if (verify.value === 'manual') {
      hint.textContent = '另一位助手负责实施。当前配置最多 3 轮（审查后等待你人工验收），方案默认等待你的批准后再执行。';
    } else if (maxRounds === 0) {
      hint.textContent = '另一位助手负责实施。当前配置最多 3 轮（审查后直接暂停，不自动返修），方案默认等待你的批准后再执行。';
    } else {
      hint.textContent = '另一位助手负责实施。当前配置预计 3–' + (3 + maxRounds * 2) + ' 轮（最多自动返修 ' + maxRounds + ' 次），方案默认等待你的批准后再执行。';
    }
  }

  function refreshControls() {
    const s = store.getState(), running = s.activeMeta?.status === 'running', relay = agent.value === 'relay';
    $('stop').hidden = !running;
    $('send').hidden = running;
    mode.hidden = relay;
    $('relay-controls').hidden = !relay;
    $('attach').disabled = running || attaching || sending;
    $('choose-project').hidden = !!s.activeSessionId;
    const write = mode.value === 'dev' || relay;
    install.disabled = !write;
    if (!write) install.checked = false;
    const tools = s.providers.tools, warnings = [], blocked = [];
    const jobs = relay ? [[planner.value, 'research'], [planner.value === 'agy' ? 'codex' : 'agy', 'dev']] : [[agent.value, mode.value]];
    for (const [id, permission] of jobs) {
      if (!menus[id].has(model(id).value)) blocked.push(names[id] + ' 模型已不可用，请在设置中重新选择。');
      else if (!choice(id)) blocked.push('请在设置中选择 ' + names[id] + ' 的思考档位。');
      const info = tools?.[id], caps = info?.capabilities;
      if (!info) continue;
      const who = names[id] + ' ';
      if (!info.ok || info.auth === 'no') blocked.push(who + (info.text || '未就绪'));
      else if (!mcp.checked && !caps?.supportsMcpConfig) blocked.push(who + '无法确认 MCP 已关闭');
      else if (permission !== 'dev' && !caps?.supportsReadOnly) blocked.push(who + '无法保证只读');
      else if (permission === 'dev' && !caps?.supportsDev) blocked.push(who + '缺少开发沙箱');
      if (permission === 'dev' && install.checked && !caps?.supportsNetworkToggle)
        warnings.push(who + '仅通过提示词授权安装，网络仍受沙箱限制。');
    }
    if (mcp.checked) warnings.push('已授权助手访问本机 MCP 工具。');
    if (relay && s.activeMeta?.pendingGate === 'decision') blocked.push('可切换到单个助手追问，或先处理接力结果。');
    $('advice').textContent = [...blocked, ...warnings].join(' ');
    $('advice').hidden = !$('advice').textContent;
    $('send').disabled = !!(blocked.length || attaching || sending || s.activeMeta?.pendingGate === 'plan' || !input.value.trim());
    $('count').textContent = input.value.length ? input.value.length.toLocaleString() + ' / 50,000' : 'Ctrl+Enter 发送';
    syncSelect(agent);
    syncSelect(mode);
    syncSelect(planner);
    syncSelect(verify);
    updateRelayHint();
    updateSettingsSummary();
  }

  function resize() {
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
    refreshControls();
  }

  function fillEffort(id, previous = '') {
    const levels = menus[id].get(model(id).value)?.levels;
    const hasDefault = !!levels?.has('');
    const first = new Option(hasDefault ? '默认思考' : '请选择档位', '');
    if (!hasDefault) {
      first.disabled = true;
      first.dataset.placeholder = 'true';
    }
    const options = [first];
    for (const level of levels?.keys() || []) {
      if (level) options.push(new Option(effortLabel(level), level));
    }
    if (previous && !levels?.has(previous)) {
      const unavailable = new Option(effortLabel(previous) + '（已失效）', previous);
      unavailable.disabled = true;
      options.push(unavailable);
    }
    effort(id).replaceChildren(...options);
    effort(id).value = previous;
    if (!previous) first.selected = true;
    effort(id).disabled = !levels || options.length === 1;
    syncSelect(effort(id));
  }

  for (const [id, label] of Object.entries(names)) {
    const group = document.createElement('div');
    group.className = 'model-row';
    const providerHead = document.createElement('div');
    providerHead.className = 'model-provider';
    const title = document.createElement('span');
    title.textContent = label;
    providerHead.append(brandIcon(id), title);

    const picker = document.createElement('select'), level = document.createElement('select');
    menus[id] = buildModelMenu(id, []);
    picker.id = id + '-model';
    picker.setAttribute('aria-label', label + ' 模型');
    level.id = id + '-effort';
    level.setAttribute('aria-label', label + ' 思考程度');
    picker.append(new Option('沿用 CLI', ''));
    picker.onchange = () => { fillEffort(id); refreshControls(); };
    level.onchange = refreshControls;
    group.append(providerHead, picker, level);
    $('model-list').append(group);

    enhanceSelect(picker, { preferredPlacement: 'auto', minWidth: 224, maxWidth: 340 });
    enhanceSelect(level, { preferredPlacement: 'auto', align: 'end', minWidth: 152, maxWidth: 220 });
    fillEffort(id);
  }

  async function loadModels(force) {
    const btn = $('model-refresh');
    btn.disabled = true;
    btn.classList.add('is-spinning');
    try {
      await Promise.all(Object.keys(names).map(async id => {
        const cat = await api.post('/api/models', { provider: id, refresh: force });
        const prev = model(id).value, level = effort(id).value;
        const previousName = menus[id].get(prev)?.name || model(id).selectedOptions[0]?.text || prev;
        menus[id] = buildModelMenu(id, cat.items);
        model(id).replaceChildren(...Array.from(menus[id], ([key, row]) => new Option(row.name, key)));
        if (!menus[id].has(prev)) {
          const missingLabel = previousName.endsWith('（已失效）') ? previousName : previousName + '（已失效）';
          const missing = new Option(missingLabel, prev);
          missing.disabled = true;
          model(id).append(missing);
        }
        model(id).value = prev;
        syncSelect(model(id));
        fillEffort(id, level);
        store.setModels(id, cat);
        if (cat.error) notice(cat.error);
      }));
      refreshControls();
    } catch (e) { notice(e.message); }
    finally {
      btn.disabled = false;
      btn.classList.remove('is-spinning');
    }
  }

  $('model-refresh').onclick = () => loadModels(true);

  function showSettings(show) {
    if (!show) {
      closeAllMenus();
      $('settings-toggle').setAttribute('aria-expanded', 'false');
      if (!settings.hidden) {
        animateExit(settings, { y: 8, scale: 0.975, duration: 0.12 }).then(done => {
          if (done) settings.hidden = true;
        });
      }
      return;
    }
    const wasHidden = settings.hidden || settings.dataset.closing === '1';
    settings.hidden = false;
    $('settings-toggle').setAttribute('aria-expanded', 'true');
    if (wasHidden) animateEnter(settings, { preset: 'popover', y: 10, scale: 0.97 });
    if (!store.getState().models.agy || !store.getState().models.codex) loadModels(false);
  }

  $('settings-toggle').onclick = () => showSettings(settings.hidden || settings.dataset.closing === '1');
  document.addEventListener('pointerdown', e => {
    if (settings.hidden) return;
    if (!settings.contains(e.target) && !e.target.closest('#settings-toggle') && !e.target.closest('.ui-menu-portal')) {
      showSettings(false);
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !settings.hidden) {
      e.preventDefault();
      showSettings(false);
    }
  });

  function renderChips(addedItem = null) {
    $('chips').replaceChildren(...attachments.map(item => {
      const btn = document.createElement('button'), label = document.createElement('span');
      btn.type = 'button';
      label.textContent = item.name;
      btn.title = '移除此消息中的附件 ' + item.name;
      if (item.preview) {
        const image = document.createElement('img');
        image.src = item.preview;
        image.alt = '';
        btn.append(image);
      }
      btn.append(label, '×');
      attachPress(btn, { scale: 0.95 });
      if (item === addedItem) animateEnter(btn, { preset: 'popover', y: 4, scale: 0.88 });
      btn.onclick = () => {
        animateExit(btn, { y: 0, scale: 0.84, duration: 0.1 }).then(() => {
          attachments = attachments.filter(a => a !== item);
          if (item.preview) URL.revokeObjectURL(item.preview);
          renderChips();
        });
      };
      return btn;
    }));
  }

  async function attach(list) {
    if (!list.length || attaching || sending || store.getState().activeMeta?.status === 'running') return;
    attaching = true;
    refreshControls();
    try {
      let id = active();
      if (!id) {
        id = await createSession({ title: list[0].name });
        await select(id, { transfer: true });
      }
      for (const file of list) {
        if (file.size > 5242880) throw Error('单个附件最多 5 MB');
        const { attachment } = await api.uploadAttachment(id, file);
        if (active() !== id) return;
        if (attachment.isImage) attachment.preview = URL.createObjectURL(file);
        attachments.push(attachment);
        store.getState().detail?.attachments.push(attachment);
        renderChips(attachment);
      }
    } catch (e) { notice(e.message); }
    finally { attaching = false; refreshControls(); }
  }

  $('attach').onclick = () => $('upload').click();
  $('upload').onchange = e => { attach([...e.target.files]); e.target.value = ''; };
  input.onpaste = e => {
    if (e.clipboardData.files.length) { e.preventDefault(); attach([...e.clipboardData.files]); }
  };
  form.ondragover = e => { e.preventDefault(); form.classList.add('dragging'); };
  form.ondragleave = e => {
    if (!form.contains(e.relatedTarget)) form.classList.remove('dragging');
  };
  form.ondrop = e => { e.preventDefault(); form.classList.remove('dragging'); attach([...e.dataTransfer.files]); };

  for (const el of [agent, mode, install, mcp, planner, verify]) el.onchange = () => {
    if (el === agent) { fromLast = false; if (agent.value === 'relay') showSettings(true); }
    refreshControls();
  };
  if (rounds) {
    rounds.oninput = updateRelayHint;
    rounds.onchange = updateRelayHint;
  }
  input.oninput = resize;
  input.onkeydown = e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  };
  $('stop').onclick = () => api.post('/api/sessions/' + active() + '/cancel').catch(e => notice(e.message));

  form.onsubmit = async e => {
    e.preventDefault();
    if ($('send').disabled || $('send').hidden) return;
    const text = input.value.trim(), relay = agent.value === 'relay';
    const models = { agy: choice('agy'), codex: choice('codex') };
    if (relay ? !models.agy || !models.codex : !models[agent.value]) return;
    const body = { text, allowMcp: mcp.checked, allowInstall: install.checked, attachmentIds: attachments.map(a => a.id) };
    if (relay) Object.assign(body, {
      planner: planner.value, implementer: planner.value === 'agy' ? 'codex' : 'agy',
      maxRounds: Number($('rounds').value), verifyPolicy: verify.value, requirePlanApproval: true, models,
    });
    else Object.assign(body, { agent: agent.value, mode: mode.value, ...models[agent.value], handoffFromLast: fromLast });
    sending = true;
    refreshControls();
    showSettings(false);
    try {
      let id = active();
      if (!id) {
        id = await createSession({ title: text.slice(0, 30) });
        await select(id, { transfer: true });
      }
      if (id !== active()) return;
      await api.post('/api/sessions/' + id + (relay ? '/relay' : '/messages'), body);
      if (id === active()) {
        if (input.value.trim() === text) input.value = '';
        for (const a of attachments) if (a.preview) URL.revokeObjectURL(a.preview);
        attachments = []; fromLast = false;
        mcp.checked = install.checked = false;
        renderChips();
        input.focus();
      }
    } catch (err) { notice(err.message); }
    finally { sending = false; resize(); }
  };

  function handoff(other, permission, e) {
    agent.value = other;
    mode.value = permission;
    fromLast = true;
    const request = permission === 'dev' ? '请根据这条答复实施并验证。' : '请独立审查这条答复及当前改动。';
    input.value = [input.value, request + '（交接记录第 ' + e.seq + ' 条）', e.text].filter(Boolean).join('\n').slice(0, 50000);
    resize();
    input.focus();
  }

  for (const btn of document.querySelectorAll('[data-preset]')) btn.onclick = () => {
    const key = btn.dataset.preset;
    agent.value = key === 'relay' ? 'relay' : key === 'dev' ? 'codex' : 'agy';
    mode.value = key === 'dev' ? 'dev' : 'research';
    const prompts = {
      research: '请分析当前项目的结构和主要流程，重点关注',
      dev: '请在独立工作区实现以下需求并验证：',
      relay: '请先给出方案，等我确认后再实施和审查：',
    };
    if (!input.value) input.value = prompts[key];
    showSettings(key === 'relay');
    resize(); input.focus();
  };

  function switchDraft(id, transfer = false) {
    if (id === selected) return;
    if (!transfer) {
      draft.set(selected, { text: input.value, attachments, agent: agent.value, mode: mode.value });
      const previous = draft.get(id);
      input.value = previous?.text || '';
      attachments = previous?.attachments || [];
      agent.value = previous?.agent || 'agy';
      mode.value = previous?.mode || 'research';
      mcp.checked = install.checked = false;
      fromLast = false;
    } else draft.delete(selected);
    selected = id;
    showSettings(false);
    renderChips();
    resize();
  }

  store.subscribe((s, type) => { if (!type.endsWith('.delta') && type !== 'command.output') refreshControls(); });
  refreshControls();
  return { handoff, switchDraft };
}
