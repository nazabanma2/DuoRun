'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../../app/server/session/store');
const { createWorkspaceManager } = require('../../app/server/workspace/manager');
const { createProviderRegistry } = require('../../app/server/providers/registry');
const { createMockProvider } = require('../../app/server/providers/mock-provider');
const { createSessionManager } = require('../../app/server/session/manager');

test('SessionManager runs two sessions truly in parallel, blocks deleting running session, and recovers crashed running state on reboot', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-v2-sm-'));
  try {
    const store = createSessionStore(path.join(base, 'sessions'));
    const wm = createWorkspaceManager({ workspacesDir: path.join(base, 'ws') });
    let activeNow = 0, peakActive = 0;
    const reg = createProviderRegistry({
      providers: {
        agy: createMockProvider('agy', async () => {
          activeNow++;
          peakActive = Math.max(peakActive, activeNow);
          await new Promise((r) => setTimeout(r, 60));
          activeNow--;
          return { text: 'ok', threadId: 't', commands: [], usage: null, changedAfterTest: false, warnings: [] };
        }),
        codex: createMockProvider('codex'),
      },
    });
    const mgr = createSessionManager({ store, registry: reg, workspaceManager: wm });
    const s1 = await mgr.createSession({ title: 'S1' });
    const s2 = await mgr.createSession({ title: 'S2' });

    const p1 = mgr.sendDirectTurn(s1.id, { text: 'a', agent: 'agy', mode: 'research' });
    const p2 = mgr.sendDirectTurn(s2.id, { text: 'b', agent: 'agy', mode: 'research' });
    assert.equal(mgr.hasActiveRuns(), true);
    await assert.rejects(mgr.sendDirectTurn(s1.id,{text:'duplicate'}),e=>e.status===409);
    await assert.rejects(() => mgr.deleteSession(s1.id, { cleanupWorkspace: 'delete' }), /运行中/);
    await Promise.all([p1, p2]);
    assert.equal(peakActive, 2);

    // Default delete keeps workspace safely
    const delRes = await mgr.deleteSession(s1.id, {});
    assert.equal(delRes.workspaceCleaned, false);
    assert.equal(fs.existsSync(s1.workspace.workDir), true);

    // Simulate process crash leaving s2 status='running' on disk
    const crashed = store.readMeta(s2.id);
    crashed.status = 'running';
    crashed.relayState = {planText:'interrupted',allowMcp:true,allowInstall:true};
    crashed.activeMode = 'dev';
    store.saveMeta(crashed);
    const rebooted = createSessionManager({ store, registry: reg, workspaceManager: wm });
    assert.equal(rebooted.getSession(s2.id).meta.status, 'idle');
    assert.equal(store.readMeta(s2.id).relayState,null);
    assert.equal(store.readMeta(s2.id).activeMode,null);
    const waiting = {...crashed,pendingGate:'plan'};
    store.saveMeta(waiting);
    const recovered = createSessionManager({store,registry:reg,workspaceManager:wm}).getSession(s2.id);
    assert.equal(recovered.meta.status,'waiting');
    assert.equal(recovered.meta.relayState.planText,'interrupted');
    assert.equal(recovered.events.filter(e=>e.type==='turn.started').length,1);
    store.saveMeta({...crashed,status:'idle',pendingGate:null});
    const old = createSessionManager({store,registry:reg,workspaceManager:wm});
    assert.equal(old.getSession(s2.id).meta.relayState,null);
    assert.equal(store.readMeta(s2.id).relayState.planText,'interrupted');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
