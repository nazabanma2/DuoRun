'use strict';
const fs = require('node:fs');
const { clean } = require('../shared/redact');
const { formatHandoff } = require('./handoff-text');

function marker(t){
  const lines=String(t||'').trim().split(/\r?\n/);
  while(lines.length&&(!lines.at(-1).trim()||/^\s*`{3,}\s*$/.test(lines.at(-1))))lines.pop();
  const unwrap=s=>s.replace(/^(`{1,3}|\*{1,2}|_{1,2})(.+)\1$/,'$2').trim();
  let last=unwrap((lines.pop()||'').trim().replace(/[.。!！]+$/,''));
  last=unwrap(last.replace(/^(?:结论|审查结论|状态|结果|最终结论|Verdict|Status)\s*[:：]\s*/,''));
  return /^(?:PASS|FIX|TESTED|RETRY|BLOCKED)$/.test(last)?last:'';
}


function parseStructuredVerdict(text) {
  const raw = String(text || '').trim();
  const suffix = raw.match(/(?:^|\n)\x60{3}json\s*(\{[^]*?\})\s*\x60{3}$/i);
  if (suffix) {
    try {
      const {verdict} = JSON.parse(suffix[1]);
      return /^(PASS|FIX|TESTED|RETRY|BLOCKED)$/.test(verdict) ? verdict : '';
    } catch { return ''; }
  }
  const tag = raw.match(/(?:^|\n)\s*<verdict>\s*(PASS|FIX|TESTED|RETRY|BLOCKED)\s*<\/verdict>$/);
  if (tag) return tag[1];
  if ((raw.match(/^\s*\x60{3}/gm) || []).length % 2 || raw.endsWith('\x60\x60\x60')) return '';
  return marker(raw);
}
const MAX_HANDOFF_CHARS = 16000;
const MAX_INLINE_TEXT_ATTACHMENT_BYTES = 32768;
const TEXT_MIME_RE = /^(?:text\/|application\/(?:json|xml|javascript|x-javascript|toml|yaml|x-yaml|csv)\b)/i;
const TEXT_EXT_RE = /\.(?:txt|md|markdown|json|ya?ml|toml|ini|cfg|conf|xml|csv|tsv|log|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|css|scss|html|htm|sql|sh|ps1|cmd|bat)$/i;

function isSmallTextAttachment(att, bytes) {
  return !att.isImage && bytes.length <= MAX_INLINE_TEXT_ATTACHMENT_BYTES && !bytes.includes(0) &&
    (TEXT_MIME_RE.test(att.mime || '') || TEXT_EXT_RE.test(att.name || ''));
}

function writeHandoffFile(manager,ws,context) {
  const {planText,recentMessages=[],incremental=false,maxChars=MAX_HANDOFF_CHARS} = context;
  const limit = Number.isFinite(maxChars) ? Math.max(0,Math.floor(maxChars)) : MAX_HANDOFF_CHARS;
  const plan = clean(planText);
  if (plan) manager.syncInternalFile(ws,'plan.md',plan);
  const direct = ws.type === 'direct';
  const prefix = direct && limit >= 64
    ? (incremental ? '以下是自你上次发言以来的增量交接记录：\n\n' : '以下是当前会话交接记录：\n\n') : '';
  const full = formatHandoff({...context,plan,recentMessages},limit-prefix.length);
  manager.syncInternalFile(ws,'handoff.md',full);
  if (direct) return {relPath:'',summary:prefix + full};
  const summary = incremental
    ? '请先读取 .duorun/handoff.md（增量交接记录），核对当前文件后继续。'
    : '请先读取 .duorun/handoff.md，核对当前文件后继续。';
  return { relPath:'.duorun/handoff.md', summary };
}
function syncSessionAttachments(manager,ws,store,id,ids=[]) {
  if (!Array.isArray(ids) || ids.length > 20) throw Error('附件列表无效');
  const attached = new Map(store.listAttachments(id).map(a=>[a.id,a]));
  return [...new Set(ids)].map(key => {
    const att = attached.get(key);
    if (!att) throw Error('附件不属于当前会话');
    const rel = 'attachments/'+att.safeName;
    const bytes = fs.readFileSync(att.absPath);
    if (bytes.length !== att.size) throw Error('附件已变更');
    if (ws.type === 'direct' && isSmallTextAttachment(att, bytes)) {
      return {id:key,name:att.name,relPath:'',absPath:'',mime:att.mime,isImage:false,inlineText:clean(bytes.toString('utf8'))};
    }
    const absPath = manager.syncInternalFile(ws,rel,bytes,{inWorkDir:ws.type === 'direct'});
    return {id:key,name:att.name,relPath:'.duorun/'+rel,absPath,mime:att.mime,isImage:att.isImage};
  });
}
module.exports = { writeHandoffFile, syncSessionAttachments, parseStructuredVerdict };
