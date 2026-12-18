'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAgyProvider } = require('../../app/server/providers/agy-provider');
const { createCodexProvider } = require('../../app/server/providers/codex-provider');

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
