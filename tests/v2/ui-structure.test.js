'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { VERSION } = require('../../app/server/shared/constants');

test('v2 UI preserves DuoRun logo, BoardUI themes, v1.5.20 liquid silk conduit, and zero-build ES module shell', () => {
  const html = fs.readFileSync(path.resolve('app/ui/index.html'), 'utf8');
  const tokens = fs.readFileSync(path.resolve('app/ui/styles/tokens.css'), 'utf8');
  const connCss = fs.readFileSync(path.resolve('app/ui/styles/connections.css'), 'utf8');

  assert.match(html, new RegExp('<title>DuoRun v' + VERSION.replace(/\./g, '\\.')));
  assert.match(html, /<svg width="36" height="36" viewBox="0 0 36 36"/);
  assert.match(html, /<script type="module" src="\/modules\/main\.js"><\/script>/);
  assert.match(html, /class="seam-svg" viewBox="0 0 238 36"/);
  assert.match(html, /id="seamStreamGrad" gradientUnits="userSpaceOnUse"/);
  assert.match(html, /class="seam-node"/);
  assert.match(html, /class="brand-logo"[\s\S]*alt="Gemini"/);
  assert.match(html, /class="brand-logo"[\s\S]*alt="Codex"/);
  assert.match(html, /id="chat-timeline"/);
  assert.match(html, /id="composer-input"/);
  assert.match(html, /id="diff-drawer"/);
  assert.match(html, /id="legacy-history"/);
  assert.match(tokens, /--text-muted:#636366/);
  assert.match(tokens, /--indigo-text:#9E9CFF/);
  assert.match(connCss, /@keyframes relayTravel/);
  assert.match(connCss, /@keyframes silkInner/);
  assert.doesNotMatch(connCss, /@media\(prefers-reduced-motion:reduce\)[\s\S]*\.seam-stream[\s\S]*animation:\s*none/);

  // Ensure custom portal select menu and polished chat/composer hooks stay intact
  const selectMenu = fs.readFileSync(path.resolve('app/ui/modules/select-menu.js'), 'utf8');
  const chatView = fs.readFileSync(path.resolve('app/ui/modules/chat-view.js'), 'utf8');
  const composer = fs.readFileSync(path.resolve('app/ui/modules/composer.js'), 'utf8');
  const sidebar = fs.readFileSync(path.resolve('app/ui/modules/sidebar.js'), 'utf8');
  assert.match(selectMenu, /ui-menu-portal/);
  assert.match(selectMenu, /role', 'listbox'/);
  assert.match(selectMenu, /dataset\.placeholder/);
  assert.match(chatView, /buildErrorPanel/);
  assert.doesNotMatch(composer, /id\s*===\s*'agy'\s*\?\s*effortLabel/);
  assert.doesNotMatch(sidebar, /暂无采样/);
  assert.match(html, /id="scroll-bottom"/);
  assert.match(html, /id="scrim"/);
  assert.match(html, /id="ws-mode-group"/);
  assert.match(html, /id="open-source"/);
  assert.match(html, /id="delete-remove-card"/);
  assert.match(html, /<button[^>]*id="workspace-label"/);
  assert.match(html, /id="rounds"[^>]*value="1"/);
  assert.match(html, /id="relay-hint"/);
  assert.match(chatView, /formatUsageSummary/);
  assert.match(chatView, /msg-usage/);
  assert.ok(fs.existsSync(path.resolve('app/ui/vendor/motion.js')));
  assert.ok(fs.existsSync(path.resolve('docs/MOTION.md')));
  assert.ok(fs.existsSync(path.resolve('docs/MOTION-LICENSE.txt')));
  assert.match(selectMenu, /animateEnter/);
  assert.match(composer, /animateExit/);

  // Apple HIG Layout tokens, concentric radii, container queries, safe areas & hierarchy
  const layoutCss = fs.readFileSync(path.resolve('app/ui/styles/layout.css'), 'utf8');
  const chatCss = fs.readFileSync(path.resolve('app/ui/styles/chat.css'), 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /class="chat-head-inner"/);
  assert.match(html, /class="head-util-group"/);
  assert.match(tokens, /--readable-width:780px/);
  assert.match(tokens, /text-wrap:balance/);
  assert.match(tokens, /@media\(pointer:coarse\)\{:root\{--target-min:44px\}\}/);
  assert.match(layoutCss, /container:chat-pane \/ inline-size/);
  assert.match(layoutCss, /@container chat-pane \(max-width:700px\)/);
  assert.match(layoutCss, /safe-area-inset-bottom/);
  assert.match(chatCss, /@container chat-pane \(max-width:600px\)/);
});

test('Motion wrapper exports physics presets and degrades safely without browser WAAPI', async () => {
  const mod = await import(pathToFileURL(path.resolve('app/ui/modules/motion.js')).href);
  assert.equal(typeof mod.animate, 'function');
  assert.equal(typeof mod.spring, 'function');
  assert.equal(typeof mod.stagger, 'function');
  assert.equal(typeof mod.hover, 'function');
  assert.equal(typeof mod.press, 'function');
  assert.equal(mod.SPRINGS.popover.type, 'spring');
  const fakeEl = { dataset: {}, style: { removeProperty() {} } };
  const ctrl = mod.animateEnter(fakeEl);
  await ctrl.finished;
  assert.equal(await mod.animateExit(fakeEl), true);
  mod.animateMeterWidth(fakeEl, 75);
  assert.equal(fakeEl.style.width, '75%');
});
