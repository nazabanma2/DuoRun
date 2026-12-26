'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {VERSION,APP_ROOT} = require('../../app/server/shared/constants');
const {runProcess} = require('../../app/server/shared/proc');
const {createAgyProvider} = require('../../app/server/providers/agy-provider');
const {createCodexProvider} = require('../../app/server/providers/codex-provider');
const read = file=>fs.readFileSync(path.join(APP_ROOT,file),'utf8');

test('entry, documentation, workflow and version metadata agree on one v2 release',()=>{
  const cmd=read('Start.cmd');
  assert.match(cmd,/^[\x00-\x7f]+$/);
  assert.ok(cmd.includes('title DuoRun v'+VERSION+'\r\n'));
  assert.doesNotMatch(cmd,/(?<!\r)\n/);
  assert.ok(read('README.txt').startsWith('DuoRun '+VERSION));
  assert.ok(read('app/ui/index.html').includes('<title>DuoRun v'+VERSION));
  assert.ok(read('app/ui/index.html').includes('id="ver">v'+VERSION));
  assert.ok(read('docs/GEMINI_HANDOFF.md').includes('v'+VERSION));
  const workflow = read('.github/workflows/auto-release.yml');
  assert.match(workflow,/fs\.readFileSync\("app\/server\/shared\/constants\.js"/);
  assert.doesNotMatch(workflow,/core\.js/);
  const source=read('app/server/shared/constants.js');
  const parser=workflow.match(/const match = content\.match\(\/(.+)\/\);/)[1];
  assert.equal(source.match(new RegExp(parser))[1],VERSION);
  const changelog=read('CHANGELOG.md');
  const notes=changelog.split(/^---$/m)[1].trim();
  assert.ok(notes.startsWith('## ['+VERSION+'] - '));
  assert.ok(notes.length > 20);
  assert.ok(changelog.includes('## [2.0.0] - ') && changelog.includes('回写'));
});

test('server dependencies resolve, stay within the design layers and have no cycles',()=>{
  const base = path.join(APP_ROOT,'app','server');
  const allowed = {shared:[],platform:['shared'],providers:['shared'],workspace:['shared'],
    session:['shared','providers'],http:['shared','providers','workspace','session','platform']};
  const checked = new Set();
  function visit(name,stack=[]) {
    if (checked.has(name)) return;
    assert.ok(!stack.includes(name),'cycle: '+[...stack,name].join(' -> '));
    const file = path.join(base,name), layer = name.split(path.sep)[0];
    const code = fs.readFileSync(file,'utf8');
    for (const [,ref] of code.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (ref.startsWith('node:')) continue;
      assert.ok(ref.startsWith('.'),name+' -> '+ref);
      const target = require.resolve(path.resolve(path.dirname(file),ref));
      const relative = path.relative(base,target), other = relative.split(path.sep)[0];
      assert.ok(other !== '..' && !path.isAbsolute(relative),name+' -> '+ref);
      if (allowed[layer]) assert.ok(layer===other || allowed[layer].includes(other),name+' -> '+ref);
      visit(relative,[...stack,name]);
    }
    checked.add(name);
  }
  visit('server.js');
  for (const layer of Object.keys(allowed)) {
    for (const file of fs.readdirSync(path.join(base,layer))) {
      if (file.endsWith('.js')) visit(path.join(layer,file));
    }
  }
});

test('UI modules do not assign HTML strings to innerHTML',()=>{
  for (const name of fs.readdirSync(path.join(APP_ROOT,'app/ui/modules'))) {
    if (name.endsWith('.js')) assert.doesNotMatch(read('app/ui/modules/'+name),/\.innerHTML\s*=/);
  }
});

test('offline child CLIs receive prompts on stdin, scoped cwd, sandbox arguments and persistent thread IDs',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'duorun-cli-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'中文 路径');
  fs.mkdirSync(cwd);
  const fake=path.join(root,'fake.cjs');
  fs.writeFileSync(fake,[
    "const assert=require('node:assert/strict'),fs=require('node:fs');",
    "const [kind,...args]=process.argv.slice(2);",
    "const input=fs.readFileSync(0,'utf8'),emit=e=>console.log(JSON.stringify(e));",
    "assert.ok(!args.join(' ').includes('问题'));",
    "assert.ok(input.includes('问题') && !input.includes('FAKE_SECRET'));",
    "assert.equal(process.cwd(),process.env.EXPECTED);",
    "if (kind==='agy') {",
    " assert.equal(JSON.parse(input).event,'user');",
    " assert.ok(args.includes('--sandbox') && args.includes('--mode=plan') && args.includes('agy-prev'));",
    " emit({event:'init',conversation_id:'agy-prev'});",
    " emit({event:'result',result:{status:'SUCCESS',response:'建议'}});",
    "} else {",
    " assert.ok(args.includes('workspace-write') && args.includes('resume') && args.includes('codex-prev'));",
    " assert.ok(args.includes('mcp_servers={}') && args.includes('never'));",
    " emit({type:'thread.started',thread_id:'codex-prev'});",
    " emit({type:'item.completed',item:{type:'agent_message',text:'完成'}});",
    " emit({type:'turn.completed'});",
    "}"
  ].join('\n'));
  for (const [id,factory,mode] of [['agy',createAgyProvider,'research'],['codex',createCodexProvider,'dev']]) {
    const provider=factory({resolveBin:()=>[process.execPath,fake,id],runProcess});
    const result=await provider.runTurn({prompt:'问题\npassword=FAKE_SECRET',mode,workDir:cwd,
      threadId:id+'-prev',env:{...process.env,EXPECTED:cwd}});
    assert.equal(result.threadId,id+'-prev');
    assert.equal(result.text,id==='agy'?'建议':'完成');
  }
});
