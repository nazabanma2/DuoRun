import { animateEnter, animateExit, animateStaggerIn, attachPress } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const registry = new WeakMap();
let portal = null;
let activeMenu = null;
let menuSeq = 0;

function svgIcon(paths, cls = 'ui-select-chevron', viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function getPortal() {
  if (portal && portal.isConnected) return portal;
  portal = document.createElement('div');
  portal.className = 'ui-menu-portal';
  document.body.append(portal);
  return portal;
}

export function closeAllMenus({ restoreFocus = false } = {}) {
  if (activeMenu) activeMenu.close({ restoreFocus });
}

export function syncSelect(select) {
  registry.get(select)?.sync();
}

export function syncAllSelects(root = document) {
  for (const el of root.querySelectorAll('select')) registry.get(el)?.sync();
}

export function enhanceSelect(select, config = {}) {
  if (!select) return null;
  if (registry.has(select)) {
    const existing = registry.get(select);
    existing.sync();
    return existing;
  }

  const id = ++menuSeq;
  const listId = 'ui-listbox-' + id;
  const {
    className = '',
    align = 'start',
    preferredPlacement = 'auto',
    placeholderAsLabel = false,
    minWidth = 176,
    maxWidth = 340,
    renderLeading = null,
    getOptionMeta = null,
  } = config;

  const wrapper = document.createElement('div');
  wrapper.className = ['ui-select-wrap', className].filter(Boolean).join(' ');

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'ui-select-trigger';
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', listId);
  const ariaLabel = select.getAttribute('aria-label');
  if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);
  if (select.title) trigger.title = select.title;

  const leadSlot = document.createElement('span');
  leadSlot.className = 'ui-select-lead';
  leadSlot.setAttribute('aria-hidden', 'true');

  const labelEl = document.createElement('span');
  labelEl.className = 'ui-select-label';

  const chevron = svgIcon(['M6 9l6 6 6-6']);
  trigger.append(leadSlot, labelEl, chevron);

  select.classList.add('ui-native-select');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  select.parentNode.insertBefore(wrapper, select);
  wrapper.append(select, trigger);

  let panel = null;
  let open = false;
  let focusedIndex = -1;
  let optionNodes = [];

  function visibleOptions() {
    return [...select.options].filter(opt => opt.dataset.placeholder !== 'true' && !(placeholderAsLabel && opt.value === ''));
  }

  function sync() {
    wrapper.hidden = select.hidden;
    trigger.disabled = select.disabled;
    wrapper.classList.toggle('is-disabled', select.disabled);
    const selectedOpt = select.selectedOptions[0] || select.options[0];
    const value = select.value;
    const text = selectedOpt ? selectedOpt.textContent : '';
    labelEl.textContent = text;
    trigger.dataset.value = value;
    wrapper.dataset.value = value;
    const meta = getOptionMeta?.(value, selectedOpt);
    if (meta?.tone) trigger.dataset.tone = meta.tone;
    else delete trigger.dataset.tone;

    leadSlot.replaceChildren();
    const leadNode = renderLeading?.(value, selectedOpt);
    if (leadNode) {
      leadSlot.hidden = false;
      leadSlot.append(leadNode);
    } else {
      leadSlot.hidden = true;
    }

    const isPlaceholder = !value && selectedOpt && (selectedOpt.dataset.placeholder === 'true' || selectedOpt.textContent.includes('请选择') || placeholderAsLabel);
    trigger.classList.toggle('is-placeholder', !!isPlaceholder && !placeholderAsLabel);
    trigger.classList.toggle('is-invalid', !!selectedOpt?.disabled && !isPlaceholder);
    if (open) renderOptions();
  }

  function positionPanel() {
    if (!panel) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const gap = 8;

    const targetWidth = Math.min(Math.max(rect.width, minWidth), Math.min(maxWidth, vw - margin * 2));
    panel.style.minWidth = Math.round(rect.width) + 'px';
    panel.style.width = Math.round(targetWidth) + 'px';
    panel.style.maxWidth = Math.round(vw - margin * 2) + 'px';

    const spaceBelow = Math.max(0, vh - rect.bottom - margin - gap);
    const spaceAbove = Math.max(0, rect.top - margin - gap);
    const naturalHeight = Math.min(panel.scrollHeight || 260, 320);

    let placeTop = false;
    if (preferredPlacement === 'top') {
      placeTop = spaceAbove >= Math.min(naturalHeight, 140) || spaceAbove > spaceBelow;
    } else if (preferredPlacement === 'bottom') {
      placeTop = spaceBelow < Math.min(naturalHeight, 140) && spaceAbove > spaceBelow;
    } else {
      placeTop = spaceBelow < naturalHeight && spaceAbove > spaceBelow;
    }

    const available = placeTop ? spaceAbove : spaceBelow;
    const maxH = Math.max(110, Math.min(320, available));
    panel.style.maxHeight = Math.round(maxH) + 'px';

    const renderedRect = panel.getBoundingClientRect();
    const panelW = renderedRect.width || targetWidth;
    let left = align === 'end' ? rect.right - panelW : rect.left;
    left = Math.max(margin, Math.min(left, vw - panelW - margin));

    panel.style.left = Math.round(left) + 'px';
    panel.dataset.placement = placeTop ? 'top' : 'bottom';
    if (placeTop) {
      panel.style.top = 'auto';
      panel.style.bottom = Math.round(vh - rect.top + gap) + 'px';
    } else {
      panel.style.bottom = 'auto';
      panel.style.top = Math.round(rect.bottom + gap) + 'px';
    }
  }

  function setFocused(index) {
    if (!optionNodes.length) return;
    let next = index;
    const total = optionNodes.length;
    for (let step = 0; step < total; step++) {
      const candidate = optionNodes[(next + total) % total];
      if (!candidate.disabled) {
        focusedIndex = (next + total) % total;
        break;
      }
      next += index >= focusedIndex ? 1 : -1;
    }
    optionNodes.forEach((btn, i) => {
      btn.classList.toggle('is-active', i === focusedIndex);
    });
    optionNodes[focusedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }

  function choose(value) {
    const changed = select.value !== value;
    select.value = value;
    close({ restoreFocus: true });
    sync();
    if (changed || placeholderAsLabel) {
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function renderOptions() {
    if (!panel) return;
    panel.replaceChildren();
    optionNodes = [];
    const opts = visibleOptions();
    focusedIndex = -1;
    opts.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-menu-option';
      btn.setAttribute('role', 'option');
      const selected = !placeholderAsLabel && opt.value === select.value;
      btn.setAttribute('aria-selected', String(selected));
      btn.disabled = opt.disabled;
      if (selected) {
        btn.classList.add('is-selected');
        focusedIndex = idx;
      }

      const meta = getOptionMeta?.(opt.value, opt);
      if (meta?.icon) {
        const iconWrap = document.createElement('span');
        iconWrap.className = 'ui-menu-opt-icon';
        if (meta.tone) iconWrap.dataset.tone = meta.tone;
        iconWrap.setAttribute('aria-hidden', 'true');
        iconWrap.append(meta.icon());
        btn.append(iconWrap);
      }

      const copy = document.createElement('span');
      copy.className = 'ui-menu-opt-copy';
      const title = document.createElement('span');
      title.className = 'ui-menu-opt-title';
      title.textContent = opt.textContent;
      copy.append(title);
      if (meta?.desc) {
        const desc = document.createElement('span');
        desc.className = 'ui-menu-opt-desc';
        desc.textContent = meta.desc;
        copy.append(desc);
      }
      btn.append(copy);

      if (!placeholderAsLabel) {
        const check = svgIcon(['M5 13l4 4L19 7'], 'ui-menu-check');
        btn.append(check);
      }

      btn.onpointerenter = () => {
        if (!btn.disabled) setFocused(idx);
      };
      btn.onclick = () => {
        if (!btn.disabled) choose(opt.value);
      };
      panel.append(btn);
      optionNodes.push(btn);
    });
    if (focusedIndex < 0) focusedIndex = optionNodes.findIndex(b => !b.disabled);
    if (focusedIndex >= 0) setFocused(focusedIndex);
  }

  function onGlobalPointerDown(e) {
    if (!open) return;
    if (wrapper.contains(e.target) || panel?.contains(e.target)) return;
    close({ restoreFocus: false });
  }

  function onGlobalKeyDown(e) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocused(focusedIndex + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocused(focusedIndex - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setFocused(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setFocused(optionNodes.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      optionNodes[focusedIndex]?.click();
    } else if (e.key === 'Tab') {
      close({ restoreFocus: false });
    }
  }

  function onViewportChange(e) {
    if (!open) return;
    if (e.type === 'scroll' && panel?.contains(e.target)) return;
    positionPanel();
  }

  function openMenu() {
    if (select.disabled || open) return;
    if (activeMenu && activeMenu !== api) activeMenu.close({ restoreFocus: false });
    open = true;
    activeMenu = api;
    trigger.setAttribute('aria-expanded', 'true');
    wrapper.classList.add('is-open');

    panel = document.createElement('div');
    panel.id = listId;
    panel.className = 'ui-menu-panel is-visible';
    panel.setAttribute('role', 'listbox');
    if (ariaLabel) panel.setAttribute('aria-label', ariaLabel);
    renderOptions();
    getPortal().append(panel);
    positionPanel();
    const isTop = panel.dataset.placement === 'top';
    animateEnter(panel, { preset: 'popover', y: isTop ? 8 : -8, scale: 0.965 });
    animateStaggerIn(optionNodes, { y: 4, scale: 0.99, step: 0.015, maxItems: 8, preset: 'popover' });

    document.addEventListener('pointerdown', onGlobalPointerDown, true);
    document.addEventListener('keydown', onGlobalKeyDown, true);
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('scroll', onViewportChange, { passive: true, capture: true });
  }

  function close({ restoreFocus = false } = {}) {
    if (!open) return;
    open = false;
    if (activeMenu === api) activeMenu = null;
    trigger.setAttribute('aria-expanded', 'false');
    wrapper.classList.remove('is-open');

    document.removeEventListener('pointerdown', onGlobalPointerDown, true);
    document.removeEventListener('keydown', onGlobalKeyDown, true);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);

    const closing = panel;
    panel = null;
    if (closing) {
      const isTop = closing.dataset.placement === 'top';
      closing.classList.remove('is-visible');
      closing.classList.add('is-closing');
      animateExit(closing, { y: isTop ? 5 : -5, scale: 0.97, duration: 0.11 }).then(() => closing.remove());
    }
    if (restoreFocus) trigger.focus();
  }

  trigger.onclick = () => {
    if (open) close({ restoreFocus: true });
    else openMenu();
  };
  trigger.onkeydown = e => {
    if (open) return;
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      openMenu();
    }
  };

  const observer = new MutationObserver(() => sync());
  observer.observe(select, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden'],
  });
  select.addEventListener('change', sync);

  const api = { wrapper, trigger, sync, open: openMenu, close };
  attachPress(trigger, { scale: 0.98 });
  registry.set(select, api);
  sync();
  return api;
}
