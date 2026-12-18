'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAgyProvider } = require('../../app/server/providers/agy-provider');
const menu = import('../../app/ui/modules/model-menu.js');

test('Antigravity groups the model list, orders only supported levels and sends the exact CLI variant', async () => {
  const { buildModelMenu } = await menu;
  let args;
  const agy = createAgyProvider({
    resolveBin: () => ['stub-agy'],
    runProcess: async (_, argv, opts) => {
      if (argv[0] === 'models') return {out:[
        'neon-high    Gemini 4 Neon (High)',
        'neon-xhigh   Gemini 4 Neon (XHigh)',
        'neon-medium  Gemini 4 Neon (Medium)',
        'neon-low     Gemini 4 Neon (Low)',
        'carbon-medium  Gemini 4 Carbon (Medium)',
        'carbon-high    Gemini 4 Carbon (High)',
        'carbon-low     Gemini 4 Carbon (Low)',
        'orchestrator-neon    Orchestrator (Neon)',
        'orchestrator-carbon  Orchestrator (Carbon)'
      ].join('\r\n')};
      args = argv;
      opts.onLine('{"event":"result","result":{"status":"SUCCESS","response":"ok"}}');
    }
  });
  const {items} = await agy.listModels();
  const options = [...buildModelMenu('agy',items).values()];
  assert.deepEqual(options.map(x=>x.name),
    ['沿用 CLI','Gemini 4 Neon','Gemini 4 Carbon','Orchestrator (Neon)','Orchestrator (Carbon)']);
  assert.deepEqual([...options[1].levels.keys()],['','low','medium','high','xhigh']);
  assert.deepEqual([...options[2].levels.keys()],['','low','medium','high']);
  assert.deepEqual(options[1].levels.get(''),{model:'neon-medium',effort:''});
  assert.deepEqual(options[2].levels.get(''),{model:'carbon-medium',effort:''});
  assert.deepEqual(options[3].levels.get(''),{model:'orchestrator-neon',effort:''});
  await agy.runTurn({mode:'research',prompt:'test',...options[2].levels.get('')});
  assert.equal(args[args.indexOf('--model')+1],'carbon-medium');
  assert.ok(!args.includes('--effort'));
  await agy.runTurn({mode:'research',prompt:'test',...options[2].levels.get('high')});
  assert.equal(args[args.indexOf('--model')+1],'carbon-high');
  assert.ok(!args.includes('--effort'));
});

test('Antigravity keeps a real default, resolves opaque IDs and leaves ambiguous names separate', async () => {
  const { buildModelMenu } = await menu;
  const items = [
    {id:'a',name:'A',family:{stem:'a',name:'A',level:''}},
    {id:'a-high',name:'A (High)',family:{stem:'a',name:'A',level:'high'}},
    {id:'v12',name:'Claude Opus 5.5 (Medium)'},
    {id:'v03',name:'Claude Opus 5.5 (Low)'},
    {id:'b1',name:'B (Low)'},{id:'b2',name:'B (Low)'},{id:'b3',name:'B (High)'},
    {id:'c',name:'C (High)'}
  ];
  const options = buildModelMenu('agy',items);
  const [,a,opus] = options.values();
  assert.deepEqual(a.levels.get(''),{model:'a',effort:''});
  assert.deepEqual(a.levels.get('high'),{model:'a-high',effort:''});
  assert.equal(opus.name,'Claude Opus 5.5');
  assert.deepEqual(opus.levels.get(''),{model:'v12',effort:''});
  assert.deepEqual(opus.levels.get('medium'),{model:'v12',effort:''});
  for (const key of ['b1','b2','b3','c']) assert.equal(options.get(key).levels.get('').model,key);
});

test('CLI defaults and native effort settings stay independent of Antigravity variant grouping', async () => {
  const { buildModelMenu } = await menu;
  const rows = [{id:'one',name:'Model (Low)',efforts:['low','high']},{id:'two',name:'Model (High)'}];
  for (const provider of ['agy','codex']) {
    const options = buildModelMenu(provider,rows);
    assert.deepEqual(options.get('').levels.get(''),{model:'',effort:''});
    assert.deepEqual(options.get('one').levels.get('high'),{model:'one',effort:'high'});
    assert.deepEqual(options.get('one').levels.get(''),{model:'one',effort:''});
    assert.equal(options.get('two').levels.size,1);
  }
});

test('Antigravity does not infer levels when labels contradict the CLI IDs or family stems', async () => {
  const { buildModelMenu } = await menu;
  const items = [
    {id:'a-high',name:'A (Low)'},{id:'a-low',name:'A (High)'},
    {id:'b-low',name:'Shared (Low)',family:{stem:'b',name:'Shared',level:'low'}},
    {id:'c-high',name:'Shared (High)',family:{stem:'c',name:'Shared',level:'high'}}
  ];
  const options = buildModelMenu('agy',items);
  assert.deepEqual([...options.keys()],['','a-high','a-low','b-low','c-high']);
});

test('effortLabel formats thinking levels symmetrically without Chinese explanation prefixes', async () => {
  const { effortLabel, buildModelMenu } = await menu;
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    assert.equal(effortLabel(level), level);
  }
  assert.equal(effortLabel(''), '');
  const noMedium = buildModelMenu('agy', [
    { id: 'helium-low', name: 'Gemini Helium (Low)' },
    { id: 'helium-high', name: 'Gemini Helium (High)' },
  ]);
  const helium = noMedium.get('@Gemini Helium');
  assert.deepEqual([...helium.levels.keys()], ['', 'low', 'high']);
  assert.deepEqual(helium.levels.get(''), { model: 'helium-high', effort: '' });
});
