'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectDesktopApps, openDesktopApp } = require('../../app/server/platform/desktop');
const { pickFolder } = require('../../app/server/platform/folder-picker');
const { acquire } = require('../../app/server/platform/instance');

test('platform modules export expected contracts and guard invalid inputs', () => {
  assert.equal(typeof acquire, 'function');
  assert.equal(typeof pickFolder, 'function');
  const apps = detectDesktopApps();
  assert.equal(typeof apps.agy, 'boolean');
  assert.equal(typeof apps.codex, 'boolean');
  assert.throws(() => openDesktopApp('unknown', process.cwd()), /未知|仅支持/);
});
