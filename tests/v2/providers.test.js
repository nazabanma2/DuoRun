'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAgyProvider } = require('../../app/server/providers/agy-provider');
const { createCodexProvider } = require('../../app/server/providers/codex-provider');
const { fileFingerprint } = require('../../app/server/shared/proc');

test('agy-provider parses init conversation_id, text_delta, tool steps, and final result', async () => {
  const fakeEvents = [
    JSON.stringify({ event: 'init', conversation_id: 'agy-conv-42' }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'read_file' } }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: '你好' } }),
    JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '你好世界', usage: { input_tokens: 10, output_tokens: 5 } } }),
  ];
  const agy = createAgyProvider({
    resolveBin: async () => ['fake-agy'],
    runProcess: async (bin, args, opts) => {
      for (const l of fakeEvents) opts.onLine?.(l);
      return { out: fakeEvents.join('\n'), err: '', code: 0 };
    },
  });
  const seen = [];
  const res = await agy.runTurn({ prompt: 'hi', workDir: process.cwd(), mode: 'research' }, (ev) => seen.push(ev));
  assert.equal(res.threadId, 'agy-conv-42');
  assert.equal(res.text, '你好世界');
  assert.ok(seen.some((e) => e.type === 'text.delta' && e.delta === '你好'));
  assert.ok(seen.some((e) => e.type === 'tool.started' && e.name === 'read_file'));
});

test('codex-provider captures thread_id, streams reasoning/commands/text, and supports resume fallback', async () => {
  const fakeEvents = [
    JSON.stringify({ type: 'thread.started', thread_id: 'codex-thr-99' }),
    JSON.stringify({ type: 'turn.started' }),
    JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'node --test' } }),
    JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'node --test', exit_code: 0, aggregated_output: '2 passed' } }),
    JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '修复完成' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 8 } }),
  ];
  const codex = createCodexProvider({
    resolveBin: async () => ['fake-codex'],
    runProcess: async (bin, args, opts) => {
      for (const l of fakeEvents) opts.onLine?.(l);
      return { out: fakeEvents.join('\n'), err: '', code: 0 };
    },
  });
  const seen = [];
  const res = await codex.runTurn({ prompt: 'fix', workDir: process.cwd(), mode: 'dev' }, (ev) => seen.push(ev));
  assert.equal(res.threadId, 'codex-thr-99');
  assert.equal(res.text, '修复完成');
  assert.equal(res.commands.length, 1);
  assert.equal(res.commands[0].code, 0);
  assert.ok(seen.some((e) => e.type === 'command.completed' && e.code === 0));
});

test('missing resume retries exactly once with fallback handoff, without repeating executed commands', async () => {
  let calls = 0, fallbackCalls = 0;
  const codex = createCodexProvider({resolveBin:()=>['stub'], runProcess: async (_, args, opts) => {
    if (!calls++) { assert.ok(args.includes('resume')); throw Error('thread not found'); }
    assert.ok(!args.includes('resume'));
    assert.match(opts.stdin,/rebuilt full history/);
    opts.onLine('{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}');
    opts.onLine('{"type":"turn.completed"}');
  }});
  const result = await codex.runTurn({
    threadId:'old', mode:'dev', prompt:'next',
    resolveFallbackHandoff: async () => { fallbackCalls++; return { handoffSummary:'rebuilt full history', handoffFileRel:'' }; }
  });
  assert.equal(calls,2);
  assert.equal(fallbackCalls,1);
  assert.equal(result.warnings.length,1);
});

test('secrets split between CLI deltas never enter the persisted event stream',async()=>{
  const agy=createAgyProvider({
    resolveBin:()=>['fake'],
    runProcess:async(bin,args,{onLine})=>{
      for(const text_delta of ['你好\n','pass','word = ','FAKE_PRIVATE','\n普通文字\n','-----BEGIN PRIVATE KEY-----\n','FAKE_PEM\n','-----END PRIVATE KEY-----\n']) {
        onLine(JSON.stringify({event:'step_update',step_update:{step_type:'agent_response',text_delta}}));
      }
      onLine(JSON.stringify({event:'result',result:{status:'SUCCESS'}}));
    }
  });
  const sent=[];
  const result=await agy.runTurn({mode:'research',workDir:process.cwd(),prompt:'x'},e=>sent.push(e));
  assert.doesNotMatch(JSON.stringify(sent),/FAKE_/);
  assert.doesNotMatch(result.text,/FAKE_/);
  assert.match(sent.map(e=>e.delta).join(''),/普通文字/);
});

test('cli.probe executes commands concurrently and revalidates auth-only on matching binary fingerprint', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duorun-probe-'));
  try {
    const fakeBin = path.join(tmp, 'codex.exe');
    fs.writeFileSync(fakeBin, 'binary-v1');
    const fp = fileFingerprint([fakeBin]);
    let inFlight = 0, maxConcurrent = 0;
    const calls = [];
    const codex = createCodexProvider({
      resolveBin: async () => [fakeBin],
      runProcess: async (bin, args) => {
        calls.push(args.join(' '));
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight--;
        if (args[0] === '--version') return { out: 'codex-cli 0.177.3\n', err: '', code: 0 };
        if (args[0] === 'login') return { out: 'Logged in\n', err: '', code: 0 };
        if (args[0] === 'exec') return { out: '--sandbox --config read-only workspace-write resume\n', err: '', code: 0 };
        if (args[0] === 'sandbox') return { out: 'windows sandbox network_access\n', err: '', code: 0 };
        return { out: '', err: '', code: 0 };
      },
    });
    const full = await codex.probe();
    assert.equal(full.ok, true);
    assert.equal(full.version, 'codex-cli 0.177.3');
    assert.ok(maxConcurrent >= 2, 'full probe should run commands concurrently');
    assert.equal(calls.length, 4);
    assert.equal('bin' in full, false);
    assert.equal('fingerprint' in full, false);

    // Auth-only fast revalidation with matching fingerprint runs only 1 subprocess
    calls.length = 0;
    const fast = await codex.probe({ cachedProbe: { ...full, fingerprint: fp } });
    assert.equal(fast.ok, true);
    assert.deepEqual(calls, ['login status']);
    assert.equal(fast.version, 'codex-cli 0.177.3');
    assert.equal(fast.capabilities.supportsReadOnly, true);

    // Force probe ignores cachedProbe and runs all 4 commands
    calls.length = 0;
    const forced = await codex.probe({ force: true, cachedProbe: { ...full, fingerprint: fp } });
    assert.equal(forced.ok, true);
    assert.equal(calls.length, 4);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('providers emit transient turn.ready on init including agy resume turns, and once for codex', async () => {
  const agySeen = [];
  const agy = createAgyProvider({
    resolveBin: async () => ['fake-agy'],
    runProcess: async (bin, args, opts) => {
      opts.onLine?.(JSON.stringify({ event: 'init', conversation_id: 'same-thread' }));
      opts.onLine?.(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'ok' } }));
      opts.onLine?.(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }));
      return { out: '', err: '', code: 0 };
    },
  });
  await agy.runTurn({ prompt: 'follow up', workDir: process.cwd(), mode: 'research', threadId: 'same-thread' }, (e) => agySeen.push(e));
  assert.equal(agySeen.filter((e) => e.type === 'turn.ready').length, 1);
  assert.equal(agySeen.filter((e) => e.type === 'thread.bound').length, 0);

  const codexSeen = [];
  const codex = createCodexProvider({
    resolveBin: async () => ['fake-codex'],
    runProcess: async (bin, args, opts) => {
      opts.onLine?.(JSON.stringify({ type: 'thread.started', thread_id: 'c-1' }));
      opts.onLine?.(JSON.stringify({ type: 'turn.started' }));
      opts.onLine?.(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'done' } }));
      opts.onLine?.(JSON.stringify({ type: 'turn.completed' }));
      return { out: '', err: '', code: 0 };
    },
  });
  await codex.runTurn({ prompt: 'work', workDir: process.cwd(), mode: 'dev' }, (e) => codexSeen.push(e));
  assert.equal(codexSeen.filter((e) => e.type === 'turn.ready').length, 1);
});
