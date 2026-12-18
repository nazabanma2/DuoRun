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
  manager.syncInternalFile(ws,'handoff.md',clean(sections.join('\n\n')));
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
    const absPath = manager.syncInternalFile(ws,rel,bytes);
    return {id:key,relPath:'.duorun/'+rel,absPath,mime:att.mime,isImage:att.isImage};
  });
}
module.exports = { writeHandoffFile, syncSessionAttachments, parseStructuredVerdict };
