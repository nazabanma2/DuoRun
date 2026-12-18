'use strict';
const fs = require('node:fs');
const { clean } = require('../shared/redact');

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
const MAX_INLINE_HANDOFF_CHARS = 20000;
const MAX_INLINE_TEXT_ATTACHMENT_BYTES = 32768;
const TEXT_MIME_RE = /^(?:text\/|application\/(?:json|xml|javascript|x-javascript|toml|yaml|x-yaml|csv)\b)/i;
const TEXT_EXT_RE = /\.(?:txt|md|markdown|json|ya?ml|toml|ini|cfg|conf|xml|csv|tsv|log|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|css|scss|html|htm|sql|sh|ps1|cmd|bat)$/i;

function isSmallTextAttachment(att, bytes) {
  return !att.isImage && bytes.length <= MAX_INLINE_TEXT_ATTACHMENT_BYTES && !bytes.includes(0) &&
    (TEXT_MIME_RE.test(att.mime || '') || TEXT_EXT_RE.test(att.name || ''));
}

function writeHandoffFile(manager,ws,{title,planText,recentMessages=[],diffSummary,reviewFeedback,evidenceText}) {
  const sections = ['# '+title];
  if (planText) {
    manager.syncInternalFile(ws,'plan.md',clean(planText));
    sections.push('## 方案',planText);
  }
  for (const msg of recentMessages) sections.push('## '+msg.who,msg.text);
  if (diffSummary) sections.push('## 工作区变动',diffSummary);
  if (reviewFeedback) sections.push('## 审查与批注',reviewFeedback);
  if (evidenceText) sections.push('## 测试证据',evidenceText);
  const full = clean(sections.join('\n\n'));
  manager.syncInternalFile(ws,'handoff.md',full);
  if (ws.type === 'direct') {
    const summary = full.length > MAX_INLINE_HANDOFF_CHARS
      ? '以下是最近交接记录（过长已截取尾部）：\n\n' + full.slice(-(MAX_INLINE_HANDOFF_CHARS - 500))
      : '以下是当前会话交接记录：\n\n' + full;
    return { relPath:'', summary };
  }
  return { relPath:'.duorun/handoff.md', summary:'请先读取 .duorun/handoff.md，核对当前文件后继续。' };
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
