'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { WIN:win, APP_ROOT:appRoot, DATA_ROOT, LEGACY_PROJECTS_DIR:root } = require('./constants');
const dirSkip=/^(?:\.duorun|\.git|\.svn|\.hg|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.config|\.npmrc|\.pypirc|\.netrc|\.venv|venv|node_modules|\.next|\.nuxt|\.svelte-kit|\.turbo|\.parcel-cache|\.cache|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|coverage|\.codex|\.gemini|\.antigravity|\.agent|\.agents|\.vscode|\.idea|\.mcp\.json|\.gitconfig|\.git-credentials|\.DS_Store|Thumbs\.db)$/i;
const envAllow=/^\.env\.(?:example|sample|template|defaults)$/i;
const keyFile=/^(?:(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\..+)?|.*\.(?:pem|key|ppk|pfx|p12|db|sqlite3?|kdbx|jks|keystore))$/i;
const credentialFile=/^(?:(?:secrets?|tokens?|auth)(?:[._-](?:dev|local|prod|private|production|staging))?|(?:credentials?|client[-_.]?secret|service[-_.]?account)(?:[-_.][\w.-]+)?)(?:\.(?:json|ya?ml|toml|ini|cfg|conf|txt|xml|csv|env|bak|properties))$/i;

function shouldIgnore(name,isDir=false){
  if(dirSkip.test(name))return true;
  if(/^\.env(?:rc)?(?:[._~-].*)?$/i.test(name))return isDir||!envAllow.test(name);
  if(!isDir&&(keyFile.test(name)||credentialFile.test(name)||/^(?:secrets?|credentials?|tokens?|auth|service[-_.]?account|client[-_.]?secret)$/i.test(name)))return true;
  return false;
}

function inside(a,b){
  const rel=path.relative(a,b);
  return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));
}

function tryRealpath(p){try{return fs.realpathSync(p)}catch{return null}}

// Refuse junctions at a boundary, including redirected parents. Inside a
// source project links are listed as skipped and are never traversed.
function safeDirectory(dir){
  const resolved=path.resolve(dir),real=tryRealpath(resolved);
  if(!real||!fs.lstatSync(resolved).isDirectory()||path.relative(resolved,real)!=='')
    throw Error('目录不存在、不是普通目录或使用了链接/联接：'+dir);
  return real;
}

function validateSource(source){
  if(!source)return '';
  if(!path.isAbsolute(source)||(win&&!/^[a-z]:[\\/]/i.test(source)))throw Error('请填写本机项目文件夹的完整路径');
  const from=safeDirectory(source);
  const home=tryRealpath(os.homedir())||os.homedir(),appDir=tryRealpath(appRoot)||appRoot;
  const sysDirs=win?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramData].filter(Boolean):[];
  const resultPath=path.relative(root,from).split(path.sep);
  if(inside(DATA_ROOT,from)||inside(from,DATA_ROOT)||from===path.parse(from).root||inside(from,home)||inside(from,appDir)||inside(appDir,from)||
    inside(from,root)||inside(path.join(home,'.duorun-jobs'),from)||(inside(root,from)&&resultPath[1]!=='project')||shouldIgnore(path.basename(from),true)||
    from.split(path.sep).some(d=>/^\.(?:ssh|aws|azure|gnupg|kube|git)$/i.test(d))||
    ['Downloads','Documents','Desktop','AppData'].some(d=>path.relative(path.join(home,d),from)==='')||
    sysDirs.some(d=>inside(d,from)))
    throw Error('请指定独立的单个项目子目录，不能使用整个用户目录、桌面/下载根目录、系统目录、DuoRun 自身目录或输出目录的上级。');
  return from;
}

function resolveSubPath(baseDir, relPath) {
  if (typeof relPath !== 'string' || !relPath || /^[\\/]|^[a-z]:/i.test(relPath))
    throw Error('需要相对路径');
  const base = safeDirectory(baseDir);
  let dest = base;
  for (const part of relPath.split(/[\\/]/)) {
    if (!part || /[ .]$|[\x00-\x1f:<>?"*|]|^(?:con|nul|aux|prn|com\d|lpt\d)(?:\.|$)/i.test(part))
      throw Error('路径无效或越界');
    dest = path.join(dest, part);
    const st = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (st && !st.isDirectory() && (!st.isFile() || st.nlink !== 1))
      throw Error('不允许链接、联接或特殊文件');
  }
  if (!inside(base, dest)) throw Error('路径越界');
  return dest;
}

// Never create a directory through a redirected ancestor.
function ensureDirectory(dir) {
  const full = path.resolve(dir);
  if (!fs.existsSync(full)) {
    ensureDirectory(path.dirname(full));
    fs.mkdirSync(full);
  }
  return safeDirectory(full);
}
module.exports = { shouldIgnore, inside, tryRealpath, safeDirectory, validateSource, resolveSubPath, ensureDirectory };
