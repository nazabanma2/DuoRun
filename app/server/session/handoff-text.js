'use strict';
const { clean } = require('../shared/redact');

function tail(text,limit) {
  if (limit <= 0) return '';
  return text.slice(-limit).replace(/^[\uDC00-\uDFFF]/,'');
}
function shorten(text,limit) {
  if (text.length <= limit) return text;
  const marker = '\n（中间已省略）\n';
  if (limit < 32) return tail(text,limit);
  const head = text.slice(0,Math.ceil((limit-marker.length)/2)).replace(/[\uD800-\uDBFF]$/,'');
  return head + marker + tail(text,limit-head.length-marker.length);
}

function messageBlock(msg) {
  return '## ' + clean(msg.who) + '\n\n' + clean(msg.text);
}
function history(messages,latest,budget) {
  if (latest.length > budget) return shorten(latest,budget);
  const kept = [latest];
  let used = latest.length;
  // Stop at the first message that cannot fit. Never trim a credential
  // before redacting it, even if only the final few characters will fit.
  for (let i=messages.length-2; i>=0; i--) {
    const block = messageBlock(messages[i]);
    if (used + 2 + block.length > budget) break;
    used += 2 + block.length;
    kept.push(block);
  }
  while (kept.length < messages.length) {
    const note = '（更早的 ' + (messages.length-kept.length) + ' 条历史消息已省略以节省额度）';
    if (used + 2 + note.length <= budget) { kept.push(note); break; }
    if (kept.length === 1) break;
    used -= 2 + kept.pop().length;
  }
  return kept.reverse().join('\n\n');
}

// Short sections keep their full text. Share the rest among oversized
// sections and the latest message, then use spare space for older messages.
function formatHandoff({title,plan,recentMessages,diffSummary,reviewFeedback,evidenceText,incremental},limit) {
  const intro = '# ' + clean(title) + (incremental ? '\n\n（以下为自你上次发言以来的增量交接记录）' : '');
  const latest = recentMessages.length ? messageBlock(recentMessages.at(-1)) : '';
  const blocks = [
    intro, plan && '## 方案\n\n' + plan, latest,
    diffSummary && '## 工作区变动\n\n' + clean(diffSummary),
    reviewFeedback && '## 审查与批注\n\n' + clean(reviewFeedback),
    evidenceText && '## 测试证据\n\n' + clean(evidenceText)
  ];
  const sections = blocks.map((text,index)=>({text,index})).filter(b=>b.text);
  if (limit < sections.length * 16) return tail(latest || intro,limit);
  let remaining = limit - (sections.length-1)*2;
  const sorted = [...sections].sort((a,b)=>a.text.length-b.text.length);
  for (const [i,block] of sorted.entries()) {
    const share = Math.floor(remaining/(sorted.length-i));
    block.text = shorten(block.text,share);
    remaining -= block.text.length;
  }
  if (latest) {
    const messages = sections.find(b=>b.index === 2);
    messages.text = history(recentMessages,latest,messages.text.length+remaining);
  }
  return sections.map(b=>b.text).join('\n\n');
}
module.exports = { formatHandoff };
