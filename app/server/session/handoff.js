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
const MAX_HANDOFF_CHARS = 16000;
const MAX_INLINE_TEXT_ATTACHMENT_BYTES = 32768;
const TEXT_MIME_RE = /^(?:text\/|application\/(?:json|xml|javascript|x-javascript|toml|yaml|x-yaml|csv)\b)/i;
const TEXT_EXT_RE = /\.(?:txt|md|markdown|json|ya?ml|toml|ini|cfg|conf|xml|csv|tsv|log|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|css|scss|html|htm|sql|sh|ps1|cmd|bat)$/i;

function isSmallTextAttachment(att, bytes) {
  return !att.isImage && bytes.length <= MAX_INLINE_TEXT_ATTACHMENT_BYTES && !bytes.includes(0) &&
    (TEXT_MIME_RE.test(att.mime || '') || TEXT_EXT_RE.test(att.name || ''));
}

function safeTail(str, maxLen) {
  if (maxLen <= 0 || str.length <= maxLen) return maxLen <= 0 ? '' : str;
  let start = str.length - maxLen;
  const code = str.charCodeAt(start);
  if (code >= 0xDC00 && code <= 0xDFFF && start + 1 < str.length) start++;
  return str.slice(start);
}

function buildMessageBlocks(recentMessages, budget) {
  if (!recentMessages.length || budget <= 0) return [];
  const formatted = recentMessages.map(msg => '## ' + msg.who + '\n\n' + msg.text);
  const kept = [];
  let used = 0;
  for (let i = formatted.length - 1; i >= 0; i--) {
    const block = formatted[i];
    const sep = kept.length ? 2 : 0;
    if (used + sep + block.length <= budget) {
      kept.push(block);
      used += sep + block.length;
    } else {
      if (!kept.length) {
        const prefix = '## ' + recentMessages[i].who + '\n\n（过长已截取尾部）\n';
        const avail = Math.max(0, budget - prefix.length);
        kept.push(avail > 0 ? prefix + safeTail(recentMessages[i].text, avail) : safeTail(block, budget));
      }
      break;
    }
  }
  kept.reverse();
  const omitted = formatted.length - kept.length;
  if (omitted > 0) kept.unshift('（更早的 ' + omitted + ' 条历史消息已省略以节省额度）');
  return kept;
}

function writeHandoffFile(manager,ws,{title,planText,recentMessages=[],diffSummary,reviewFeedback,evidenceText,incremental=false,maxChars=MAX_HANDOFF_CHARS}) {
  const fixedHead = ['# ' + title];
  if (incremental) fixedHead.push('（以下为自你上次发言以来的增量交接记录）');
  if (planText) {
    manager.syncInternalFile(ws,'plan.md',clean(planText));
    fixedHead.push('## 方案\n\n' + planText);
  }
  const fixedTail = [];
  if (diffSummary) fixedTail.push('## 工作区变动\n\n' + diffSummary);
  if (reviewFeedback) fixedTail.push('## 审查与批注\n\n' + reviewFeedback);
  if (evidenceText) fixedTail.push('## 测试证据\n\n' + evidenceText);
  const fixedLen = [...fixedHead, ...fixedTail].join('\n\n').length;
  const budget = Math.max(0, maxChars - fixedLen - (fixedTail.length ? 4 : 2));
  const msgBlocks = buildMessageBlocks(recentMessages, budget);
  const full = clean([...fixedHead, ...msgBlocks, ...fixedTail].join('\n\n'));
  manager.syncInternalFile(ws,'handoff.md',full);
  if (ws.type === 'direct') {
    const prefix = incremental ? '以下是自你上次发言以来的增量交接记录：\n\n' : '以下是当前会话交接记录：\n\n';
    return { relPath:'', summary: prefix + full };
  }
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
