import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownView } from '../ui/components/MarkdownView.js';

const render = (text: string, variant: 'prompt' | 'reply' = 'prompt') =>
  renderToStaticMarkup(createElement(MarkdownView, {
    text, variant, onTaskClick() {}, onLinkClick() {},
  }));

it('renders nested emphasis around code, task buttons and links without nested controls', () => {
  const html = render('前**粗体*斜体*和`code`**后 ***组合*** **[去*看*`TASK-76`](https://example.org/a(b))** `TASK-76`');
  assert.match(html, /前<strong>粗体<em>斜体<\/em>和<code class="ws-inline-code">code<\/code><\/strong>后/);
  assert.match(html, /<em><strong>组合<\/strong><\/em>/);
  assert.ok(html.includes('<strong><a href="https://example.org/a(b)" class="ws-link">去<em>看</em><code class="ws-inline-code">TASK-76</code></a></strong>'));
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.doesNotMatch(html, /\*/);
});

it('preserves literal examples, escaped delimiters, unmatched tokens and large star runs', () => {
  const stars = '*'.repeat(10000);
  const html = render('`**literal**` \\*literal\\* ' + stars + ' **unclosed');
  assert.ok(html.includes('>**literal**</code> \\*literal\\* ' + stars + ' **unclosed'));
  assert.doesNotMatch(html, /<strong>|<em>/);
});

it('renders six heading levels and ordered and unordered sublists across blank lines', () => {
  const titles = Array.from({ length: 6 }, (_, i) => '#'.repeat(i + 1) + ' **标题**');
  const html = render([...titles, '3. 步骤', '  + 一', '    2. 甲', '  * 二', '', '1. 结束'].join('\r\n'));
  for (let i = 1; i <= 6; i++) {
    assert.ok(html.includes('<h' + i + ' class="ws-md-h ws-md-h' + i + '"><strong>标题</strong></h' + i + '>'));
  }
  assert.ok(html.includes('<ol start="3" class="ws-md-ol"><li>步骤<ul class="ws-md-ul ws-md-sub"><li>一' +
    '<ol start="2" class="ws-md-ol ws-md-sub"><li>甲</li></ol></li><li>二</li></ul></li><li>结束</li></ol>'));
});

it('retains handoff examples in prompts and only removes duplicates in replies', () => {
  const example = '```json\r{"whatWasImplemented":"示例"}\r```';
  assert.match(render(example), /<pre class="ws-pre"><code>.*whatWasImplemented/);
  assert.doesNotMatch(render(example, 'reply'), /whatWasImplemented/);
});

it('matches fence type and length and keeps unfinished blocks literal through EOF', () => {
  const html = render('~~~~js\n  **bold**\n\n~~~\n```\n~~~~ extra\n~~~~~\n*after*\n```\n`TASK-76` https://example.org <img>');
  assert.ok(html.includes('<code>  **bold**\n\n~~~\n```\n~~~~ extra</code></pre><p class="ws-md-p"><em>after</em></p>'));
  assert.ok(html.includes('<code>`TASK-76` https://example.org &lt;img&gt;</code>'));
  assert.doesNotMatch(html, /<a |<button|<img|<strong>/);
});

it('accepts only absolute HTTP(S) links, keeps punctuation outside and escapes HTML', () => {
  const invalid = ['javascript:alert(1)', 'data:text/html,<script>', '//x', '/x', 'https:///x',
    'http://', 'http://bad host', 'https://x\n.test', 'https://x\u0000', 'http://[', 'https://x\\y'];
  for (const url of invalid) assert.doesNotMatch(render('[go](' + url + ')'), /<a |<script>/, url);
  const html = render('<img onerror="x"> <script>alert(1)</script> HTTPS://example.org/a(b)。[**文档**](http://example.org)');
  assert.doesNotMatch(html, /<img|<script/);
  assert.ok(html.includes('href="HTTPS://example.org/a(b)" class="ws-link">HTTPS://example.org/a(b)</a>。'));
  assert.ok(html.includes('href="http://example.org" class="ws-link"><strong>文档</strong></a>'));
  const passive = renderToStaticMarkup(createElement(MarkdownView, { text: '[文档](https://example.org) `TASK-76`' }));
  assert.match(passive, /文档/);
  assert.doesNotMatch(passive, /<a |<button/);
});

it('keeps unmatched stars and malformed link targets local to their context', () => {
  const html = render('**共 2*3 次测试** *斜体**加粗**斜体* **检查 src/**/*.ts 文件**\n[示例](未闭合\n**下一步** `pnpm test`');
  assert.ok(html.includes('<strong>共 2*3 次测试</strong> <em>斜体<strong>加粗</strong>斜体</em>'));
  assert.ok(html.includes('<strong>检查 src/**/*.ts 文件</strong>'));
  assert.ok(html.includes('[示例](未闭合\n<strong>下一步</strong> <code class="ws-inline-code">pnpm test</code>'));
});

it('closes emphasis after directories and bare URLs without consuming glob wildcards', () => {
  for (const variant of ['prompt', 'reply'] as const) {
    const html = render('Use **src/**. See **https://example.org/**. 目录 *lib/*。', variant);
    assert.ok(html.includes('Use <strong>src/</strong>. See <strong>' +
      '<a href="https://example.org/" class="ws-link">https://example.org/</a></strong>. 目录 <em>lib/</em>。'), html);
    assert.doesNotMatch(html, /\*/);
    assert.ok(render('**https://example.org/**.Next', variant).includes('</a></strong>.Next'));
    const mixed = render('src/**/*.ts 与 **src/**/*.ts**，**检查 lib/*.js 和 src/**. `src/**/*.ts`', variant);
    assert.ok(mixed.includes('src/**/*.ts 与 <strong>src/**/*.ts</strong>，<strong>检查 lib/*.js 和 src/</strong>. ' +
      '<code class="ws-inline-code">src/**/*.ts</code>'), mixed);
  }
});

it('skips paired inline code when scanning a link label for its closing bracket', () => {
  const html = render('[查看 `arr[0]`](https://example.org)');
  assert.ok(html.includes('<a href="https://example.org" class="ws-link">查看 <code class="ws-inline-code">arr[0]</code></a>'), html);
  assert.doesNotMatch(html, /\]\(/);
  const nested = render('**[查看 `arr[0]` 和 `let x = "](<img>"`](https://example.org/a(b))**', 'reply');
  assert.match(nested, /<strong><a href="https:\/\/example.org\/a\(b\)".*<\/a><\/strong>/);
  assert.equal(nested.match(/<code /g)?.length, 2);
  assert.doesNotMatch(nested, /<img|\*\*/);
  assert.doesNotMatch(render('[查看 `arr[0]`](javascript:alert(1))'), /<a /);
});

it('keeps root globs literal beside other globs and valid emphasis', () => {
  for (const variant of ['prompt', 'reply'] as const) {
    const globs = '匹配 **/*.ts、**/*.js';
    assert.ok(render(globs, variant).includes('<p class="ws-md-p">' + globs + '</p>'));
    const html = render('**/*.ts 和（**/*.js）\n**匹配 **/*.ts、**/*.js**。Use **src/**. See **https://example.org/**.', variant);
    assert.ok(html.includes('**/*.ts 和（**/*.js）\n<strong>匹配 **/*.ts、**/*.js</strong>。'), html);
    assert.ok(html.includes('Use <strong>src/</strong>. See <strong><a href="https://example.org/" class="ws-link">https://example.org/</a></strong>.'), html);
  }
});

it('ends a numbered list before blank-separated peer bullets but retains nested steps and numbering', () => {
  const peer = render('1. 甲\n\n- 乙');
  assert.ok(peer.includes('<li>甲</li></ol><ul class="ws-md-ul"><li>乙</li></ul>'), peer);
  const numbered = render('3. 甲\n\n  - 子项\n\n1. 乙\n- 兼容子项\n\n1. 丙\n \t\n+ 丁');
  assert.ok(numbered.includes('<ol start="3" class="ws-md-ol"><li>甲<ul class="ws-md-ul ws-md-sub"><li>子项</li></ul></li>' +
    '<li>乙<ul class="ws-md-ul ws-md-sub"><li>兼容子项</li></ul></li><li>丙</li></ol><ul class="ws-md-ul"><li>丁</li></ul>'), numbered);
  for (const children of ['  - 子项', '- 子项\n- 子项二']) {
    const html = render('1. 甲\n' + children + '\n\n- 乙');
    assert.ok(html.includes('</ul></li></ol><ul class="ws-md-ul"><li>乙</li></ul>'), html);
  }
});

it('balances nested brackets in link labels while skipping code and escapes', () => {
  const html = render('[文档 [中文]](https://example.org)');
  assert.ok(html.includes('<a href="https://example.org" class="ws-link">文档 [中文]</a>'), html);
  const mixed = render('[**文档 [中文 [繁体]]** \\] `a[0]]` \\[](https://example.org/a(b))', 'reply');
  assert.ok(mixed.includes('<a href="https://example.org/a(b)" class="ws-link"><strong>文档 [中文 [繁体]]</strong> ' +
    '\\] <code class="ws-inline-code">a[0]]</code> \\[</a>'), mixed);
  assert.equal(mixed.match(/<a /g)?.length, 1);
  assert.doesNotMatch(render('[文档 [<img>]](javascript:alert(1))'), /<a |<img/);
});
