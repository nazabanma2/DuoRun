import { animate, spring, stagger, hover, press } from '../vendor/motion.js';

export const SPRINGS = Object.freeze({
  popover: { type: 'spring', stiffness: 520, damping: 34, mass: 0.72 },
  dialog: { type: 'spring', stiffness: 460, damping: 32, mass: 0.8 },
  drawer: { type: 'spring', stiffness: 420, damping: 36, mass: 0.85 },
  card: { type: 'spring', stiffness: 380, damping: 30, mass: 0.85 },
  toast: { type: 'spring', stiffness: 480, damping: 30, mass: 0.75 },
  press: { type: 'spring', stiffness: 640, damping: 32, mass: 0.55 },
  meter: { type: 'spring', stiffness: 260, damping: 28, mass: 0.9 },
});

const activeControls = new WeakMap();
const pressBound = new WeakSet();
const dialogEnhanced = new WeakSet();

export function prefersReducedMotion() {
  return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

function canAnimate(el) {
  return !!(el && typeof el.animate === 'function' && typeof globalThis.document !== 'undefined');
}

function stopActive(el) {
  const prev = activeControls.get(el);
  if (prev) {
    try { prev.stop?.(); } catch {}
    activeControls.delete(el);
  }
}

function waitControl(ctrl, timeoutMs = 450) {
  if (!ctrl?.finished) return Promise.resolve();
  return Promise.race([
    Promise.resolve(ctrl.finished).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, timeoutMs)),
  ]);
}

function clearInlineTransform(el) {
  if (!el?.style) return;
  el.style.removeProperty('transform');
  el.style.removeProperty('opacity');
}

export function runMotion(el, keyframes, options = {}) {
  if (!canAnimate(el)) return { finished: Promise.resolve(), stop() {} };
  stopActive(el);
  try {
    const ctrl = animate(el, keyframes, options);
    activeControls.set(el, ctrl);
    Promise.resolve(ctrl.finished).finally(() => {
      if (activeControls.get(el) === ctrl) activeControls.delete(el);
    }).catch(() => {});
    return ctrl;
  } catch {
    return { finished: Promise.resolve(), stop() {} };
  }
}

export function animateEnter(el, {
  preset = 'card',
  y = 10,
  x = 0,
  scale = 0.985,
  clearAfter = true,
} = {}) {
  if (!el) return { finished: Promise.resolve(), stop() {} };
  delete el.dataset?.closing;
  if (!canAnimate(el)) {
    clearInlineTransform(el);
    return { finished: Promise.resolve(), stop() {} };
  }
  const reduced = prefersReducedMotion();
  const keyframes = reduced
    ? { opacity: [0, 1] }
    : { opacity: [0, 1], x: [x, 0], y: [y, 0], scale: [scale, 1] };
  const opts = reduced
    ? { duration: 0.12, ease: 'easeOut' }
    : (SPRINGS[preset] || SPRINGS.card);
  const ctrl = runMotion(el, keyframes, opts);
  if (clearAfter) {
    Promise.resolve(ctrl.finished).then(() => {
      if (activeControls.get(el) === ctrl || !activeControls.has(el)) {
        if (!el.dataset?.closing) clearInlineTransform(el);
      }
    }).catch(() => {});
  }
  return ctrl;
}

export async function animateExit(el, {
  y = 6,
  x = 0,
  scale = 0.975,
  duration = 0.14,
} = {}) {
  if (!el) return true;
  if (!canAnimate(el)) {
    clearInlineTransform(el);
    return true;
  }
  el.dataset.closing = '1';
  const reduced = prefersReducedMotion();
  const keyframes = reduced
    ? { opacity: 0 }
    : { opacity: 0, x, y, scale };
  const ctrl = runMotion(el, keyframes, {
    duration: reduced ? 0.08 : duration,
    ease: [0.4, 0, 1, 1],
  });
  await waitControl(ctrl, Math.max(220, Math.round(duration * 1000) + 120));
  const completed = el.dataset.closing === '1';
  if (completed) {
    delete el.dataset.closing;
    clearInlineTransform(el);
  }
  return completed;
}

export function animateStaggerIn(elements, {
  y = 7,
  scale = 0.985,
  step = 0.026,
  maxItems = 12,
  preset = 'card',
} = {}) {
  const list = [...(elements || [])].filter(Boolean).slice(0, maxItems);
  if (!list.length || !canAnimate(list[0])) return;
  const reduced = prefersReducedMotion();
  if (reduced) {
    try { animate(list, { opacity: [0, 1] }, { duration: 0.12, ease: 'easeOut' }); } catch {}
    return;
  }
  try {
    const ctrl = animate(
      list,
      { opacity: [0, 1], y: [y, 0], scale: [scale, 1] },
      { ...(SPRINGS[preset] || SPRINGS.card), delay: stagger(step) }
    );
    Promise.resolve(ctrl.finished).then(() => {
      for (const el of list) clearInlineTransform(el);
    }).catch(() => {});
  } catch {}
}

export function openDialogAnimated(dialog) {
  if (!dialog) return;
  delete dialog.dataset.closing;
  if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
  animateEnter(dialog, { preset: 'dialog', y: 12, scale: 0.955 });
}

export async function closeDialogAnimated(dialog) {
  if (!dialog || !dialog.open) return;
  if (dialog.dataset.closing === '1') return;
  const finished = await animateExit(dialog, { y: 8, scale: 0.965, duration: 0.13 });
  if (finished && dialog.open) {
    try { dialog.close(); } catch {}
  }
}

export function enhanceDialog(dialog, { lightDismiss = false } = {}) {
  if (!dialog || dialogEnhanced.has(dialog)) return;
  dialogEnhanced.add(dialog);
  dialog.addEventListener('cancel', e => {
    e.preventDefault();
    closeDialogAnimated(dialog);
  });
  if (lightDismiss) {
    dialog.addEventListener('pointerdown', e => {
      if (e.target === dialog) closeDialogAnimated(dialog);
    });
  }
}

export function attachPress(el, { scale = 0.968 } = {}) {
  if (!el || pressBound.has(el) || !canAnimate(el)) return;
  pressBound.add(el);
  if (el.dataset) el.dataset.motionPress = '1';
  try {
    press(el, target => {
      if (target.disabled || prefersReducedMotion()) return;
      runMotion(target, { scale }, { duration: 0.08, ease: 'easeOut' });
      return () => {
        const ctrl = runMotion(target, { scale: 1 }, SPRINGS.press);
        Promise.resolve(ctrl.finished).then(() => {
          if (activeControls.get(target) === ctrl || !activeControls.has(target)) {
            target.style.removeProperty('transform');
          }
        }).catch(() => {});
      };
    });
  } catch {}
}

export function bindCardInteraction(el, { hoverY = -3, hoverScale = 1.012, pressScale = 0.975 } = {}) {
  if (!el || pressBound.has(el) || !canAnimate(el)) return;
  pressBound.add(el);
  if (el.dataset) el.dataset.motionPress = '1';
  let hovered = false;
  let pressed = false;
  const sync = () => {
    if (el.disabled || prefersReducedMotion()) return;
    if (pressed) {
      runMotion(el, { y: hovered ? -1 : 0, scale: pressScale }, { duration: 0.08, ease: 'easeOut' });
    } else if (hovered) {
      runMotion(el, { y: hoverY, scale: hoverScale }, SPRINGS.popover);
    } else {
      const ctrl = runMotion(el, { y: 0, scale: 1 }, SPRINGS.press);
      Promise.resolve(ctrl.finished).then(() => {
        if (!hovered && !pressed && (activeControls.get(el) === ctrl || !activeControls.has(el))) {
          el.style.removeProperty('transform');
        }
      }).catch(() => {});
    }
  };
  try {
    hover(el, () => {
      hovered = true;
      sync();
      return () => { hovered = false; sync(); };
    });
    press(el, () => {
      pressed = true;
      sync();
      return () => { pressed = false; sync(); };
    });
  } catch {}
}

export function bindPressFeedback(root = document) {
  if (!root?.querySelectorAll) return;
  const targets = root.querySelectorAll(
    '#create, #send, #stop, #settings-toggle, #attach, #choose-project, #scroll-bottom, ' +
    '.chat-head button, .conn-actions button, .diff-actions button, .diff-drawer-head button, ' +
    '#cmd-open, .kbd-btn, #model-refresh, dialog button[type="submit"], dialog button.primary, dialog button.danger'
  );
  for (const el of targets) attachPress(el);
  for (const card of root.querySelectorAll('.suggestions button')) bindCardInteraction(card);
}

export function animateMeterWidth(fillEl, pct) {
  if (!fillEl) return;
  const target = Math.max(0, Math.min(100, Number(pct) || 0)) + '%';
  if (!canAnimate(fillEl) || prefersReducedMotion()) {
    fillEl.style.width = target;
    return;
  }
  const ctrl = runMotion(fillEl, { width: target }, SPRINGS.meter);
  Promise.resolve(ctrl.finished).then(() => {
    fillEl.style.width = target;
  }).catch(() => { fillEl.style.width = target; });
}

export function pulseBadge(el) {
  if (!el || !canAnimate(el) || prefersReducedMotion()) return;
  const ctrl = runMotion(el, { scale: [0.78, 1.15, 1] }, SPRINGS.popover);
  Promise.resolve(ctrl.finished).then(() => {
    el.style.removeProperty('transform');
  }).catch(() => {});
}

export { animate, spring, stagger, hover, press };
