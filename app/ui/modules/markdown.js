export function parseMarkdownBlocks(text) {
  const lines = String(text).replace(/\r/g,'').split('\n'), blocks = [];
  const cells = s=>s.trim().replace(/^\||\|$/g,'').split('|').map(x=>x.trim());
  for (let i=0;i<lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,6})\s+(.+)/);
    const fence = line.match(/^\s*\x60{3}([^\s]*)/);
    const bullet = line.match(/^\s*([-*+]|\d+\.)\s+(.+)/);
    if (fence) {
      const content = [];
      while (i<lines.length && !/^\s*\x60{3}\s*$/.test(lines[i])) content.push(lines[i++]);
      i++;
      blocks.push({type:'code',lang:fence[1],text:content.join('\n')});
    } else if (heading) blocks.push({type:'heading',level:heading[1].length,text:heading[2]});
    else if (line.includes('|') && lines[i]?.includes('|') && cells(lines[i]).every(x=>/^:?-{3,}:?$/.test(x))) {
      const rows = [cells(line)];
      i++;
      while (lines[i]?.includes('|')) rows.push(cells(lines[i++]));
      blocks.push({type:'table',rows});
    } else if (bullet) {
      const ordered = /^\d/.test(bullet[1]);
      let list = blocks.at(-1);
      if (list?.type !== 'list' || list.ordered !== ordered) {
        list = {type:'list',ordered,items:[]};
        blocks.push(list);
      }
      list.items.push(bullet[2]);
    } else blocks.push({type:'paragraph',text:line});
  }
  return blocks;
}

export function renderMarkdown(doc,text) {
  function el(tag,value) {
    const node = doc.createElement(tag);
    if (value !== undefined) node.textContent = value;
    return node;
  }
  function inline(tag,str) {
    const node = el(tag);
    for (const part of str.split(/(\x60[^\x60]+\x60|\*\*[^*]+\*\*)/g)) {
      if (/^\x60.+\x60$/.test(part)) node.append(el('code',part.slice(1,-1)));
      else if (/^\*\*.+\*\*$/.test(part)) node.append(el('strong',part.slice(2,-2)));
      else node.append(doc.createTextNode(part));
    }
    return node;
  }
  const body = el('div');
  body.className = 'markdown';
  for (const b of parseMarkdownBlocks(text)) {
    if (b.type === 'code') {
      const box = el('section'), header = el('header'), btn = el('button','复制');
      box.className = 'code-block';
      btn.onclick = async () => {
        try { await navigator.clipboard.writeText(b.text); btn.textContent='已复制'; }
        catch { btn.textContent='请手动复制'; }
        setTimeout(()=>{btn.textContent='复制';},1700);
      };
      header.append(el('span',b.lang || '代码'),btn);
      box.append(header,el('pre',b.text));
      body.append(box);
    } else if (b.type === 'table') {
      const table = el('table'), wrap = el('div');
      b.rows.forEach((cells,i)=>{
        const tr = el('tr');
        cells.forEach(c=>tr.append(inline(i ? 'td':'th',c)));
        table.append(tr);
      });
      wrap.className = 'table-wrap';
      wrap.append(table);
      body.append(wrap);
    } else if (b.type === 'list') {
      const list = el(b.ordered ? 'ol':'ul');
      for (const item of b.items) list.append(inline('li',item));
      body.append(list);
    } else body.append(inline(b.type === 'heading' ? 'h'+Math.max(b.level,3):'p',b.text));
  }
  return body;
}
