'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { detectDesktopApps, openDesktopApp, openExplorer } = require('../../app/server/platform/desktop');
const { pickFolder } = require('../../app/server/platform/folder-picker');
const { acquire } = require('../../app/server/platform/instance');

test('platform modules export expected contracts and guard invalid inputs', () => {
  assert.equal(typeof acquire, 'function');
  assert.equal(typeof pickFolder, 'function');
  const apps = detectDesktopApps();
  assert.equal(typeof apps.agy, 'boolean');
  assert.equal(typeof apps.codex, 'boolean');
  assert.throws(() => openDesktopApp('unknown', process.cwd()), /未知|仅支持/);
  assert.throws(() => openExplorer(path.join(process.cwd(), '__nonexistent_duorun_dir__')), /目录不存在|仅支持/);
  const desktopSrc = fs.readFileSync(path.resolve('app/server/platform/desktop.js'), 'utf8');
  assert.match(desktopSrc, /function openExplorer[\s\S]*windowsHide:\s*false/);
  assert.match(desktopSrc, /child\.once\('error'/);
  assert.match(desktopSrc, /child\.once\('spawn'/);
});
