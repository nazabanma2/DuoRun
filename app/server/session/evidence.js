'use strict';

// Parse only a single, recognisable launch. Never evaluate shell input or
// infer a successful test from an argument, a file listing or a filename alone.
const executable=s=>s.split(/[\\/]/).at(-1).replace(/\.(?:cmd|exe|bat)$/i,'').toLowerCase();
const unquote=s=>s.replace(/^(["'])([\s\S]*)\1$/,'$2');
const script=/^(?:selftest|(?:test[s]?|smoke|verify|assert)(?:[._-][\w.-]+)?|[\w.-]+[._-](?:test[s]?|spec|smoke))\.(?:[cm]?[jt]sx?|py|rb|ps1|sh|php)$/i;
const skip=/^(?:--?(?:h|help|version|if-present|collect[-_]?only|list(?:[-_]?tests)?|passWithNoTests|dry[-_]?run|no[-_]?run|showConfig|printConfig|check|syntax-check|test-list-tests)|-D(?:maven\.test\.skip|skipTests))(?:=|$)/i;

function words(command){
  let s=command.trim();
  for(let depth=0;depth<4;depth++){
    const m=s.match(/^("[^"]+"|'[^']+'|[^\s"']+)\s+(.+)$/);
    if(!m)break;
    const exe=executable(unquote(m[1]));
    let inner;
    if(/^(?:powershell|pwsh)$/.test(exe))
      inner=m[2].match(/^(?:-(?:nologo|noprofile|noninteractive|nop)\s+)*-(?:command|c)\s+(.+)$/i);
    else if(exe==='cmd')inner=m[2].match(/^(?:\/[dsq]\s+)*\/c\s+(.+)$/i);
    else if(/^(?:bash|sh|zsh)$/.test(exe))inner=m[2].match(/^-(?:l?c|cl)\s+(.+)$/);
    if(!inner)break;
    s=unquote(inner[1].trim()).trim();
  }
  s=s.replace(/^&\s+(?=["'])/,'');
  if(/[;|&<>`#$\r\n]/.test(s))return [];
  const tokens=s.match(/"[^"]*"|'[^']*'|[^\s"']+|\S/g)||[];
  if(tokens.some(t=>t==='"'||t==="'"))return [];
  return tokens.map(unquote);
}

function unpackRunner(bin,args) {
  const exe = executable(bin);
  if (exe === 'pnpm' && args[0] === 'exec') args.shift();
  else if (!['npx','bunx'].includes(exe)) return exe;
  while (['--no-install','--yes','-y'].includes(args[0])) args.shift();
  return executable(args.shift() || '');
}

function inspectionOnly(exe,args) {
  if (args.some(a=>skip.test(a))) return true;
  if (exe === 'ctest' ? args.includes('-N') : args.includes('-V')) return true;
  if (args.includes('-v') && /^(?:node|nodejs|npm|pnpm|yarn|bun|vitest|jest|playwright)$/.test(exe)) return true;
  const pytest = /^(?:pytest(?:-[\d.]+)?|py\.test)$/.test(exe) || args.includes('pytest');
  return pytest && args.some(a=>/^--(?:fixtures(?:-per-test)?|markers|setup-plan)(?:=|$)/.test(a));
}

function testScript(name='') {
  return script.test(name.split(/[\\/]/).at(-1));
}
function pythonTest(args) {
  while (/^(?:-\d(?:\.\d+)?|-B|-u|-I)$/.test(args[0])) args.shift();
  if (args[0] === '-m') return /^(?:pytest|unittest|unittest\.discover|nose2)$/.test(args[1]);
  if (args[0] === 'manage.py') return args[1] === 'test';
  return testScript(args[0]);
}
function packageTest(exe,args) {
  if (exe === 'npm' && args[0] === 't') return true;
  if (['run','run-script'].includes(args[0])) args.shift();
  return /^(?:test[s]?|selftest|verify|smoke)(?:[:._-][\w:.-]+)?$/i.test(args[0] || '');
}
function runnerMatches(exe,args) {
  if (/^(?:npm|pnpm|yarn|bun)$/.test(exe)) return packageTest(exe,args);
  if (/^(?:node|nodejs|tsx|ts-node)$/.test(exe) && args[0] === '--test')
    return !args.some(a=>/^(?:-[ecp]|--(?:eval|print))(?:=|$)/.test(a));
  if (/^(?:python(?:\d+(?:\.\d+)?)?|py)$/.test(exe)) return pythonTest(args);
  if (/^(?:node|nodejs|tsx|ts-node|ruby|php|bash|sh)$/.test(exe)) return testScript(args[0]);
  if (/^(?:go|cargo|dotnet|playwright|deno|swift|flutter|dart)$/.test(exe)) return args[0] === 'test';
  if (/^(?:mvnw?|gradlew?)$/.test(exe)) return args.some(a=>/^(?:test|verify|:.*:test)$/.test(a));
  if (exe === 'cypress') return args[0] === 'run';
  if (exe === 'vitest') return !args[0] || args[0] === 'run' || args[0].startsWith('-');
  return /^(?:pytest(?:-[\d.]+)?|py\.test|jest|mocha|ctest|rspec|phpunit|ava|tap|nose2)$/.test(exe);
}

function isTestCommand(command) {
  if (typeof command !== 'string' || command.length > 4096 || /[\r\n\0]/.test(command)) return false;
  const [bin,...args] = words(command);
  if (!bin) return false;
  const exe = unpackRunner(bin,args);
  return !inspectionOnly(exe,args) && runnerMatches(exe,args);
}

// A zero exit code may still mean no test ran, e.g. node --test in an
// empty directory. Match runner summaries rather than arbitrary "error" text.
function invalidSummary(output){
  const s=String(output||'');
  const dotnet = /\bFailed:\s*([0-9]+),\s*Passed:\s*([0-9]+),\s*Skipped:/gi;
  const batches = [...s.matchAll(dotnet)];
  if (batches.length && (batches.some(m=>Number(m[1]) > 0) || !batches.some(m=>Number(m[2]) > 0))) return true;
  if(/^(?:[#ℹ]\s*)?(?:fail(?:ed|ures)?|cancelled|errors?)\s*[:=]?\s+[1-9]\d*\b|(?:^|[=:;(,|])\s*[1-9]\d* (?:failed|failures?|errors?|failing|cancelled)\b|^not ok \d+\b|^FAIL(?:ED)?\s*(?:\(|$)/im.test(s))return true;
  // Go packages and Rust doc-test batches may be empty alongside real tests.
  const empty=/^(?:[#ℹ]\s*)?(?:tests?|pass(?:ed)?)\s*[:=]?\s+0\b|^1\.\.0\b|\[no test files\]|\b(?:no tests? (?:ran|found|collected|discovered|were found)|collected 0 items|ran 0 tests?|0 tests? (?:passed|run)|0 passed\b)/im;
  const skipped=/^[ \t]*(?:=+[ \t]*)?(?:Tests?:?[ \t]+)?[1-9]\d* (?:skipped|pending|todo)\b/im;
  // A TAP "ok 1 ... # SKIP" is not a successful Go package.
  const positive=/^(?:[#ℹ]\s*)?pass(?:ed)?\s*[:=]?\s+[1-9]\d*\b|\b[1-9]\d* passed\b|^ok[ \t]+(?!\d+\b)\S+/im;
  return (empty.test(s)||skipped.test(s))&&!positive.test(s);
}

function testEvidence(work){
  const runs=(work.commands||[]).filter(c=>isTestCommand(c.command));
  const latest=runs.at(-1);
  let reason='';
  if(!latest)reason='未识别到实际执行的测试命令';
  else if(latest.code!==0)reason='最近一次测试没有返回成功退出码';
  else if(latest.invalid||invalidSummary(latest.tail))reason='测试未完成、输出显示失败或没有执行用例';
  else if(work.changedAfterTest || work.lastEdit > (work.commands || []).lastIndexOf(latest))reason='测试后又有文件变动，请重新测试';
  const format=c=>'退出码 '+(c.code??'未知')+' '+c.command+'\n'+(c.tail||'');
  // Reserve the latest test separately so long, unrelated commands cannot
  // displace either its exit code or its output from the review prompt.
  const recent=(work.commands||[]).filter(c=>c!==latest).slice(-6).map(format).join('\n');
  const evidence=(latest?'最近测试\n'+format(latest)+'\n':'')+
    (reason?'自动核验未通过：'+reason+'\n':'')+'其他最近命令\n'+recent.slice(-3000);
  return {passed:!reason,reason,evidence};
}

module.exports={isTestCommand,invalidSummary,testEvidence};
