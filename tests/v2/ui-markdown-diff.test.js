'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

test('markdown parser treats HTML/script tags as literal text and parses fenced code blocks', async () => {
  const { parseMarkdownBlocks } = await import(pathToFileURL(path.resolve('app/ui/modules/markdown.js')).href);
  const blocks = parseMarkdownBlocks('### 标题\n<script>alert(1)</script>\n```js\nconst a = 1;\n```');
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  assert.equal(blocks[1].text, '<script>alert(1)</script>');
  assert.equal(blocks[2].type, 'code');
  assert.equal(blocks[2].lang, 'js');
  const extended = parseMarkdownBlocks('> 引用一行\n> 第二行\n---\n正常段落');
  assert.equal(extended[0].type, 'quote');
  assert.equal(extended[0].text, '引用一行\n第二行');
  assert.equal(extended[1].type, 'hr');
  assert.equal(extended[2].type, 'paragraph');
});

test('renderMarkdown collapses file:/// links (including nested inside bold) into compact file pills and blocks unsafe schemes', async () => {
  const { renderMarkdown } = await import(pathToFileURL(path.resolve('app/ui/modules/markdown.js')).href);
  function makeNode(tag) {
    const el = {
      tag, className: '', title: '', textContent: '', attrs: {}, children: [],
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...nodes) { this.children.push(...nodes); },
    };
    return el;
  }
  const fakeDoc = {
    createElement: makeNode,
    createElementNS: (_, tag) => makeNode(tag),
    createTextNode: text => ({ text }),
  };
  const collectText = n => (n.text || n.textContent || '') + (n.children || []).map(collectText).join('');
  const findAll = (n, pred, out = []) => {
    if (pred(n)) out.push(n);
    for (const c of n.children || []) findAll(c, pred, out);
    return out;
  };
  const md = '- **[design](file:///C:/Work/.agents/skills/design/SKILL.md)**：综合设计技能\n- [bad](javascript:alert(1))';
  const root = renderMarkdown(fakeDoc, md);
  const pills = findAll(root, n => n.className === 'md-file-ref');
  assert.equal(pills.length, 1);
  assert.equal(collectText(pills[0]), 'design');
  assert.match(pills[0].title, /C:\/Work\/\.agents\/skills\/design\/SKILL\.md/);
  assert.doesNotMatch(collectText(root), /file:\/\/\//);
  const anchors = findAll(root, n => n.tag === 'a');
  assert.equal(anchors.length, 0);
});

test('parseUnifiedDiff computes exact old/new line numbers for hunks, additions, and deletions', async () => {
  const { parseUnifiedDiff } = await import(pathToFileURL(path.resolve('app/ui/modules/diff-drawer.js')).href);
  const lines = parseUnifiedDiff('@@ -10,2 +10,3 @@\n keep\n-old\n+new1\n+new2\n');
  assert.equal(lines[0].type, 'hunk');
  assert.deepEqual(lines[1], { type: 'ctx', oldLine: 10, newLine: 10, text: 'keep' });
  assert.deepEqual(lines[2], { type: 'del', oldLine: 11, newLine: null, text: 'old' });
  assert.deepEqual(lines[3], { type: 'add', oldLine: null, newLine: 11, text: 'new1' });
  assert.deepEqual(lines[4], { type: 'add', oldLine: null, newLine: 12, text: 'new2' });
});
