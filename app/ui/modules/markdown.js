const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(doc, paths) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'code-copy-icon');
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export function parseMarkdownBlocks(text) {
  const lines = String(text).replace(/\r/g, '').split('\n'), blocks = [];
  const cells = s => s.trim().replace(/^\||\|$/g, '').split('|').map(x => x.trim());
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,6})\s+(.+)/);
    const fence = line.match(/^\s*\x60{3}([^\s]*)/);
    const bullet = line.match(/^\s*([-*+]|\d+\.)\s+(.+)/);
    const quote = line.match(/^\s*>\s?(.*)$/);
    const hr = /^\s*(?:[-*_]\s*){3,}$/.test(line);
    if (fence) {
      const content = [];
      while (i < lines.length && !/^\s*\x60{3}\s*$/.test(lines[i])) content.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', lang: fence[1], text: content.join('\n') });
    } else if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
    } else if (hr) {
      blocks.push({ type: 'hr' });
    } else if (quote) {
      const qLines = [quote[1]];
      while (i < lines.length && /^\s*>\s?(.*)$/.test(lines[i])) {
        qLines.push(lines[i++].replace(/^\s*>\s?/, ''));
      }
      blocks.push({ type: 'quote', text: qLines.join('\n') });
    } else if (line.includes('|') && lines[i]?.includes('|') && cells(lines[i]).every(x => /^:?-{3,}:?$/.test(x))) {
      const rows = [cells(line)];
      i++;
      while (lines[i]?.includes('|')) rows.push(cells(lines[i++]));
      blocks.push({ type: 'table', rows });
    } else if (bullet) {
      const ordered = /^\d/.test(bullet[1]);
      let list = blocks.at(-1);
      if (list?.type !== 'list' || list.ordered !== ordered) {
        list = { type: 'list', ordered, items: [] };
        blocks.push(list);
      }
      list.items.push(bullet[2]);
    } else {
      blocks.push({ type: 'paragraph', text: line });
    }
  }
  return blocks;
}

const INLINE_RE = /(\x60[^\x60]+\x60|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\((?:https?|file):\/\/[^)\s]+\))/g;

function formatLocalPath(rawUrl) {
  let pathStr = String(rawUrl || '').replace(/^file:\/\/\//i, '');
  if (!/^[a-zA-Z]:[\\/]/.test(pathStr) && /^file:\/\//i.test(rawUrl)) {
    pathStr = '/' + String(rawUrl).replace(/^file:\/+/i, '');
  }
  try { return decodeURIComponent(pathStr); } catch { return pathStr; }
}

function filePill(doc, label, rawUrl) {
  const localPath = formatLocalPath(rawUrl);
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'md-file-ref';
  const defaultTitle = '本地路径：' + localPath + '（点击复制路径）';
  btn.title = defaultTitle;
  btn.setAttribute('aria-label', '复制路径 ' + localPath);
  const glyph = icon(doc, ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5']);
  glyph.setAttribute('class', 'md-file-icon');
  const txt = doc.createElement('span');
  txt.textContent = label;
  btn.append(glyph, txt);
  btn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(localPath);
      btn.classList.add('is-copied');
      btn.title = '已复制：' + localPath;
    } catch {
      btn.title = localPath;
    }
    setTimeout(() => {
      btn.classList.remove('is-copied');
      btn.title = defaultTitle;
    }, 1400);
  };
  return btn;
}

export function renderMarkdown(doc, text) {
  function el(tag, value) {
    const node = doc.createElement(tag);
    if (value !== undefined) node.textContent = value;
    return node;
  }
  function inline(tag, str, depth = 0) {
    const node = el(tag);
    for (const part of String(str).split(INLINE_RE)) {
      if (!part) continue;
      if (/^\x60.+\x60$/.test(part)) {
        node.append(el('code', part.slice(1, -1)));
      } else if (depth < 3 && /^\*\*[^*\n]+\*\*$/.test(part)) {
        node.append(inline('strong', part.slice(2, -2), depth + 1));
      } else if (depth < 3 && /^~~[^~\n]+~~$/.test(part)) {
        node.append(inline('del', part.slice(2, -2), depth + 1));
      } else if (depth < 3 && /^\*[^*\n]+\*$/.test(part)) {
        node.append(inline('em', part.slice(1, -1), depth + 1));
      } else {
        const webLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
        const fileLink = !webLink && part.match(/^\[([^\]]+)\]\((file:\/\/[^)\s]+)\)$/i);
        if (webLink) {
          const a = el('a', webLink[1]);
          a.href = webLink[2];
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          node.append(a);
        } else if (fileLink) {
          node.append(filePill(doc, fileLink[1], fileLink[2]));
        } else {
          node.append(doc.createTextNode(part));
        }
      }
    }
    return node;
  }
  const body = el('div');
  body.className = 'markdown';
  for (const b of parseMarkdownBlocks(text)) {
    if (b.type === 'code') {
      const box = el('section'), header = el('header'), lang = el('span', b.lang || '代码');
      const btn = el('button');
      btn.type = 'button';
      btn.className = 'code-copy';
      const copyPaths = ['M8 8h11v12H8z', 'M5 16H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v1'];
      const checkPaths = ['M5 13l4 4L19 7'];
      const setBtn = (copied, label) => {
        btn.classList.toggle('is-copied', copied);
        btn.replaceChildren(icon(doc, copied ? checkPaths : copyPaths), el('span', label));
      };
      setBtn(false, '复制');
      box.className = 'code-block';
      lang.className = 'code-lang';
      btn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(b.text);
          setBtn(true, '已复制');
        } catch {
          setBtn(false, '请手动复制');
        }
        setTimeout(() => setBtn(false, '复制'), 1800);
      };
      header.append(lang, btn);
      box.append(header, el('pre', b.text));
      body.append(box);
    } else if (b.type === 'hr') {
      body.append(el('hr'));
    } else if (b.type === 'quote') {
      body.append(inline('blockquote', b.text));
    } else if (b.type === 'table') {
      const table = el('table'), wrap = el('div');
      b.rows.forEach((cells, i) => {
        const tr = el('tr');
        cells.forEach(c => tr.append(inline(i ? 'td' : 'th', c)));
        table.append(tr);
      });
      wrap.className = 'table-wrap';
      wrap.append(table);
      body.append(wrap);
    } else if (b.type === 'list') {
      const list = el(b.ordered ? 'ol' : 'ul');
      for (const item of b.items) list.append(inline('li', item));
      body.append(list);
    } else {
      body.append(inline(b.type === 'heading' ? 'h' + Math.max(b.level, 3) : 'p', b.text));
    }
  }
  return body;
}
