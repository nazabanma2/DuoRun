'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../app/server/index');
const { VERSION } = require('../../app/server/shared/constants');

test('createApp wires full v2 stack cleanly in offline mode and serves /api/health', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-app-'));
  const app = createApp({ offline: true, dataDir });
  try {
    const { host } = await app.startListen();
    const res = await fetch(`http://${host}/api/health`, { headers: { 'X-DuoRun': app.token } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.version, VERSION);
    assert.equal(body.offline, true);
    assert.equal(app.sessionManager.hasActiveRuns(), false);
  } finally {
    app.shutdown();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('desktop tray exit handler refuses exit while sessions are running and allows exit when idle', () => {
  const { handleDesktopCommand } = require('../../app/server/index');
  let closed = false;
  handleDesktopCommand('exit', { hasActiveRuns: () => true, open: () => {}, shutdown: () => { closed = true; } });
  assert.equal(closed, false);
  handleDesktopCommand('exit', { hasActiveRuns: () => false, open: () => {}, shutdown: () => { closed = true; } });
  assert.equal(closed, true);
});
