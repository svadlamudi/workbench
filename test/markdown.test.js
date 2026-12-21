// Tests for web/markdown.js, the Markdown preview renderer. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { renderMarkdownDoc, mdAttachments, mdAttachmentURL, mdIsAttachment, mdCommentFragment } = require('../web/markdown.js');
const minidom = require('./minidom.js');

const md = (src, opts) => renderMarkdownDoc(src, opts).replace(/ data-line="\d+"/g, '');
// withFolder runs fn with the attachments folder known at FOLDER, on ORIGIN, as attach.js sets it.
const FOLDER = '/Users/me/notes/docs/attachments', ORIGIN = 'http://127.0.0.1:7878';
const HASH = '0123456789abcdef0123456789abcdef';
function withFolder(fn, where = { prefix: FOLDER, origin: ORIGIN }) {
  const was = mdAttachments();
  mdAttachments(where);
  try { fn(); } finally { mdAttachments(was); }
}

test('headings get anchors and source lines', () => {
  assert.strictEqual(renderMarkdownDoc('# Hello World\n\ntext'), '<h1 data-line="0" data-anchor="hello-world">Hello World</h1>\n<p data-line="2">text</p>\n');
  assert.strictEqual(md('Title\n=====\nSub\n---'), '<h1 data-anchor="title">Title</h1>\n<h2 data-anchor="sub">Sub</h2>\n');
  assert.strictEqual(md('## Foo ##'), '<h2 data-anchor="foo">Foo</h2>\n');
});

test('duplicate heading anchors are numbered like GitHub', () => {
  assert.match(md('# A\n# A'), /data-anchor="a".*data-anchor="a-1"/s);
});

test('inline formatting', () => {
  assert.strictEqual(md('**b** *i* _i_ ~~s~~ `c<d>` snake_case_word'), '<p><strong>b</strong> <em>i</em> <em>i</em> <del>s</del> <code>c&lt;d&gt;</code> snake_case_word</p>\n');
  assert.strictEqual(md('a\\*b\\*'), '<p>a*b*</p>\n');
  assert.strictEqual(md('line one  \nline two'), '<p>line one<br>line two</p>\n');
});

test('links, images, autolinks and references', () => {
  assert.strictEqual(md('[x](docs/a.md "T")'), '<p><a href="docs/a.md" title="T">x</a></p>\n');
  assert.strictEqual(md('![alt](img.png)'), '<p><img src="img.png" alt="alt"></p>\n');
  assert.strictEqual(md('[![badge](b.svg)](https://ci)'), '<p><a href="https://ci"><img src="b.svg" alt="badge"></a></p>\n');
  assert.strictEqual(md('see https://example.com/a_b.'), '<p>see <a href="https://example.com/a_b">https://example.com/a_b</a>.</p>\n');
  assert.strictEqual(md('<https://x.org>'), '<p><a href="https://x.org">https://x.org</a></p>\n');
  assert.strictEqual(md('[a][r] and [r]\n\n[r]: http://r.io'), '<p><a href="http://r.io">a</a> and <a href="http://r.io">r</a></p>\n');
});

test('a link\'s label keeps its code, escapes and emphasis, as an answer names code it links', () => {
  assert.strictEqual(md('[`Refresher.Run`](api/auth/refresh.go:24-39) ticks every [`RefreshEvery`](api/auth/refresh.go:11).'),
    '<p><a href="api/auth/refresh.go:24-39"><code>Refresher.Run</code></a> ticks every <a href="api/auth/refresh.go:11"><code>RefreshEvery</code></a>.</p>\n');
  assert.strictEqual(md('[the **`x<y>`** check](https://ci) and [a\\*b](z.md)'), '<p><a href="https://ci">the <strong><code>x&lt;y&gt;</code></strong> check</a> and <a href="z.md">a*b</a></p>\n');
  assert.strictEqual(md('[`code`][r]\n\n[r]: http://r.io'), '<p><a href="http://r.io"><code>code</code></a></p>\n');
});

test('fenced code is highlighted via the callback, mermaid is left for the diagram renderer', () => {
  const opts = { highlight: (code, lang) => `[${lang}:${code}]` };
  assert.strictEqual(md('```go\nx := 1\n```', opts), '<pre data-lang="go">[go:x := 1]</pre>\n');
  assert.strictEqual(md('~~~\n<a>\n~~~'), '<pre>&lt;a&gt;</pre>\n');
  assert.strictEqual(md('```mermaid\ngraph TD\n  A-->B\n```'), '<div class="mermaid-block"><pre class="mermaid-src">graph TD\n  A--&gt;B</pre></div>\n');
  assert.strictEqual(md('    indented\n    code'), '<pre>indented\ncode</pre>\n');
});

test('lists: nested, ordered, tasks, loose', () => {
  assert.strictEqual(md('- a\n- b\n  - c\n- d'), '<ul>\n<li>a</li>\n<li>b<ul>\n<li>c</li>\n</ul>\n</li>\n<li>d</li>\n</ul>\n');
  assert.strictEqual(md('3. x\n4. y'), '<ol start="3">\n<li>x</li>\n<li>y</li>\n</ol>\n');
  assert.strictEqual(md('- [ ] todo\n- [x] done'), '<ul class="tasks">\n<li class="task"><input type="checkbox" disabled> todo</li>\n<li class="task"><input type="checkbox" disabled checked> done</li>\n</ul>\n');
  assert.strictEqual(md('- a\n\n- b'), '<ul>\n<li><p>a</p>\n</li>\n<li><p>b</p>\n</li>\n</ul>\n');
  assert.strictEqual(md('- item\n\n  ```\n  code\n  ```'), '<ul>\n<li><p>item</p>\n<pre>code</pre>\n</li>\n</ul>\n');
});

test('blockquotes, rules and tables', () => {
  assert.strictEqual(md('> quoted\n> **text**'), '<blockquote>\n<p>quoted\n<strong>text</strong></p>\n</blockquote>\n');
  assert.strictEqual(md('a\n\n---\n\nb'), '<p>a</p>\n<hr>\n<p>b</p>\n');
  assert.strictEqual(md('| A | B |\n|:--|--:|\n| 1 | `a\\|b` |'), '<table>\n<thead><tr><th align="left">A</th><th align="right">B</th></tr></thead>\n<tbody>\n<tr><td align="left">1</td><td align="right"><code>a|b</code></td></tr>\n</tbody>\n</table>\n');
});

// LINES_DOC holds a block of each kind the Plan tab and the Report map a selection's lines in: a
// heading, a paragraph a code span wraps a line of, a nested list, a table, fenced code, raw HTML
// naming a line of its own, a raw tag over two lines and a diagram.
const LINES_DOC = ['# T', '', 'Para one', '`code', 'span` tail', '', '- a', '- b', '  - c', '', '| H |', '|---|', '| r |', '', '```sh', 'x', 'y', '```', '',
  '<div data-line="999">', 'raw', '</div>', '', 'Wrapped <span', 'title="x">in</span> out', '', '```mermaid', 'graph TD', '```'].join('\n');

test('with lines, blocks carry their last line, items and rows their own, raw HTML a marker, fenced code data-fence, a <pre>\'s text a leading line break, and a wrapped code span or raw tag an empty comment of its breaks', () => {
  assert.strictEqual(renderMarkdownDoc(LINES_DOC, { lines: true }), [
    '<h1 data-line="0" data-end="0" data-anchor="t">T</h1>',
    '<p data-line="2" data-end="4">Para one\n<code>code span</code><!--\n--> tail</p>',
    '<ul data-line="6" data-end="9">\n<li data-line="6" data-end="6">a</li>\n<li data-line="7" data-end="8">b<ul data-line="8" data-end="8">\n<li data-line="8" data-end="8">c</li>\n</ul>\n</li>\n</ul>',
    '<table data-line="10" data-end="12">\n<thead><tr data-line="10" data-end="10"><th>H</th></tr></thead>\n<tbody>\n<tr data-line="12" data-end="12"><td>r</td></tr>\n</tbody>\n</table>',
    '<pre data-line="14" data-end="17" data-fence data-lang="sh">\nx\ny</pre>',
    '<span data-line="19" data-end="21"></span><div data-x-line="999">\nraw\n</div>',
    '<p data-line="23" data-end="24">Wrapped <span\ntitle="x"><!--\n-->in</span> out</p>',
    '<div class="mermaid-block" data-line="26" data-end="28" data-fence><pre class="mermaid-src">\ngraph TD</pre></div>',
  ].join('\n') + '\n');
  const hl = renderMarkdownDoc('```go\nx := 1\n```', { lines: true, highlight: (code, lang) => `[${lang}:${code}]` });
  assert.strictEqual(hl, '<pre data-line="0" data-end="2" data-fence data-lang="go">\n[go:x := 1]</pre>\n', 'highlighted the same way');
  assert.strictEqual(renderMarkdownDoc('    indented\n    code', { lines: true }), '<pre data-line="0" data-end="1">\nindented\ncode</pre>\n', 'indented code is no fence');
  assert.match(renderMarkdownDoc('a <!-- two\nlines --> b', { lines: true }), /<!-- two\nlines --> b/, 'a raw comment keeps its line breaks itself');
  for (const raw of ['<div/data-line="9">x</div>', '<p title="a"data-line="9">x</p>', '<P DATA-LINE="9" data-end="9" data-fence>x</P>']) {
    assert.doesNotMatch(renderMarkdownDoc(raw, { lines: true }).replace(/^<span data-line="0" data-end="0"><\/span>/, ''), /[\s/"']data-(line|end|fence)\b/i, raw);
  }
});

test('without lines the output is as before: no data-end, no markers, no comments, no forged attribute renamed', () => {
  assert.strictEqual(renderMarkdownDoc(LINES_DOC), '<h1 data-line="0" data-anchor="t">T</h1>\n<p data-line="2">Para one\n<code>code span</code> tail</p>\n<ul data-line="6">\n<li>a</li>\n'
    + '<li>b<ul data-line="8">\n<li>c</li>\n</ul>\n</li>\n</ul>\n<table data-line="10">\n<thead><tr><th>H</th></tr></thead>\n<tbody>\n<tr><td>r</td></tr>\n</tbody>\n</table>\n'
    + '<pre data-line="14" data-lang="sh">x\ny</pre>\n<div data-line="999">\nraw\n</div>\n<p data-line="23">Wrapped <span\ntitle="x">in</span> out</p>\n'
    + '<div class="mermaid-block" data-line="26"><pre class="mermaid-src">graph TD</pre></div>\n');
  assert.strictEqual(renderMarkdownDoc(LINES_DOC, { highlight: (c, l) => `[${l}:${c}]` }), renderMarkdownDoc(LINES_DOC).replace('>x\ny</pre>', '>[sh:x\ny]</pre>'));
});

test('raw HTML passes through for the DOM sanitizer', () => {
  assert.strictEqual(md('<p align="center">\n  <img src="x.png">\n</p>'), '<p align="center">\n  <img src="x.png">\n</p>\n');
  assert.strictEqual(md('a <kbd>Ctrl</kbd> b'), '<p>a <kbd>Ctrl</kbd> b</p>\n');
});

test('an image of the attachments folder loads from Workbench, lazily, in a link that opens it full size', () => {
  const path = `${FOLDER}/2026-10-19/${HASH}.png`, url = `${ORIGIN}/api/attachments/2026-10-19/${HASH}.png`;
  withFolder(() => {
    assert.strictEqual(md(`![image](${path})`), `<p><a href="${url}" class="md-attach" title="${path.split('/').pop()}"><img src="${url}" alt="image" loading="lazy" class="md-attach"></a></p>\n`);
    assert.strictEqual(md(`![shot](${path} "Login")`), `<p><a href="${url}" class="md-attach" title="${path.split('/').pop()}"><img src="${url}" alt="shot" title="Login" loading="lazy" class="md-attach"></a></p>\n`);
    assert.strictEqual(md(`[![image](${path})](https://ci)`), `<p><a href="https://ci"><img src="${url}" alt="image" loading="lazy" class="md-attach"></a></p>\n`, 'in a link: no link of its own');
    assert.strictEqual(md(`![image][s]\n\n[s]: ${path}`), `<p><a href="${url}" class="md-attach" title="${path.split('/').pop()}"><img src="${url}" alt="image" loading="lazy" class="md-attach"></a></p>\n`, 'a reference');
    for (const jpeg of ['jpg', 'jpeg', 'gif', 'webp']) assert.match(md(`![image](${FOLDER}/2026-10-19/${HASH}.${jpeg})`), /class="md-attach"/, jpeg);
  });
  const spaced = '/Users/me/My Files/docs/attachments';
  withFolder(() => {
    assert.match(md(`![image](<${spaced}/2026-10-19/${HASH}.png>)`), new RegExp(`<img src="${ORIGIN}/api/attachments/2026-10-19/${HASH}\\.png"`), 'a folder with spaces, in angle brackets');
  }, { prefix: spaced, origin: ORIGIN });
});

test('other images stay as they were: elsewhere, not named as the folder names them, remote, or the folder unknown', () => {
  const path = `${FOLDER}/2026-10-19/${HASH}.png`;
  assert.strictEqual(md(`![image](${path})`), `<p><img src="${path}" alt="image"></p>\n`, 'the folder unknown');
  withFolder(() => {
    for (const other of [`/Users/me/Desktop/${HASH}.png`, `${FOLDER}/2026-10-19/shot.png`, `${FOLDER}/2026-10-19/${HASH}.svg`, `${FOLDER}/2026-10-19/../x/${HASH}.png`,
      `${FOLDER}/latest/${HASH}.png`, `${FOLDER}x/2026-10-19/${HASH}.png`, `docs/attachments/2026-10-19/${HASH}.png`, 'https://example.com/x.png']) {
      assert.strictEqual(md(`![image](${other})`), `<p><img src="${other}" alt="image"></p>\n`, other);
    }
    assert.strictEqual(md(`<img src="${path}">`), `<img src="${path}">\n`, 'raw HTML is not mapped');
    assert.strictEqual(md(`[the shot](${path})`), `<p><a href="${path}">the shot</a></p>\n`, 'a link to one stays a link');
  });
});

test('knows the attachments folder\'s addresses', () => {
  withFolder(() => {
    assert.strictEqual(mdAttachmentURL(`${FOLDER}/2026-10-19/${HASH}.webp`), `${ORIGIN}/api/attachments/2026-10-19/${HASH}.webp`);
    assert.strictEqual(mdAttachmentURL(`${FOLDER}/2026-10-19/${HASH}.png/x`), '');
    assert.strictEqual(mdAttachmentURL(42), '');
    assert.strictEqual(mdIsAttachment(`${ORIGIN}/api/attachments/2026-10-19/${HASH}.png`), true);
    assert.strictEqual(mdIsAttachment(`/api/attachments/2026-10-19/${HASH}.png`), true, 'as the server answers it');
    assert.strictEqual(mdIsAttachment(`https://evil.example/api/attachments/2026-10-19/${HASH}.png`), false, 'another origin');
    assert.strictEqual(mdIsAttachment(`/api/attachments/2026-10-19/${HASH}.png?x=1`), false);
    assert.strictEqual(mdIsAttachment(`/api/raw?path=${FOLDER}/2026-10-19/${HASH}.png`), false);
    assert.strictEqual(mdIsAttachment(undefined), false);
  });
  assert.deepStrictEqual(mdAttachments(), { prefix: '', origin: '' }, 'unknown until attach.js names it');
  assert.strictEqual(mdAttachmentURL(`${FOLDER}/2026-10-19/${HASH}.png`), '');
});

// comment renders an untrusted comment's Markdown as the cards do (mdCommentFragment), in the tests'
// tiny DOM, and answers its HTML.
function comment(src) {
  const done = minidom.install();
  try { return mdCommentFragment(src).innerHTML; } finally { done(); }
}

test('a comment\'s Markdown, a GitHub reviewer\'s words, renders with no script, handler, style, form or remote load', () => {
  const attacks = [
    '<script>alert(1)</script>',
    'Fine <img src=x onerror=alert(1)> here',
    '<a href="javascript:alert(1)">click</a> and [md link](javascript:alert(2)) and [data](data:text/html,<b>x</b>)',
    '<iframe src="https://evil.example"></iframe><object data="x.swf"></object><embed src="x">',
    '<style>body { display: none }</style><link rel="stylesheet" href="https://evil.example/x.css">',
    '<div class="modal toast" style="position:fixed;inset:0" onclick="steal()">covers the page</div>',
    '<svg onload="alert(1)"><circle r="9"/></svg><math><mi>x</mi></math>',
    '<form action="https://evil.example"><input type="password" name="p"><button>Log in</button></form>',
    '![tracker](https://evil.example/pixel.png) <img src="https://evil.example/p.gif" alt="pixel">',
    '<details open><summary onmouseover="x()">More</summary><a href="https://ok.example" target="_self">fine</a></details>',
  ];
  for (const src of attacks) {
    const html = comment(src);
    assert.doesNotMatch(html, /<(script|iframe|object|embed|style|link|svg|math|form|button|img)\b/i, src);
    assert.doesNotMatch(html, /\son\w+=|\s(href|src|action|data)="\s*(javascript|vbscript|data):|\sstyle=|class="(modal|toast)/i, src);
    assert.doesNotMatch(html, /type="password"/, src);
  }
  assert.strictEqual(comment('<script>alert(1)</script>').trim(), '', 'a script goes with its text');
  assert.match(comment('Fine <img src=x onerror=alert(1)> here'), /^<p data-line="0">Fine  here<\/p>/, 'an image of elsewhere goes, its alt text stays');
  assert.match(comment('![tracker](https://evil.example/pixel.png)'), /<p data-line="0">tracker<\/p>/, 'a remote image is its alt text: nothing loads');
  const links = comment('[md link](javascript:alert(2)) and <a href="javascript:alert(1)">click</a> and [the doc](docs/a.md)');
  assert.match(links, /<a>md link<\/a> and <a>click<\/a> and <a title="docs\/a\.md">the doc<\/a>/, 'a link that would run script loses its target, one into the repo stays text');
  assert.match(comment('<div class="modal" onclick="steal()">covers the page</div>'), /^<div>covers the page<\/div>/, 'no class to borrow the app\'s styles, no handler');
  assert.match(comment('<details open><summary>More</summary>[GitHub](https://github.com/x/y/pull/1)</details>'), /<details open="">/, 'GitHub\'s own HTML for long comments stays');
});

test('a comment\'s web and mail links open in a new tab with neither opener nor referrer, its Markdown otherwise as the preview renders it', () => {
  const html = comment('See [the run](https://github.com/x/y/actions/runs/1) or [mail me](mailto:me@example.com), and `code` in **bold**:\n\n```suggestion\nreturn err\n```');
  assert.match(html, /<a href="https:\/\/github.com\/x\/y\/actions\/runs\/1" target="_blank" rel="noopener noreferrer">the run<\/a>/);
  assert.match(html, /<a href="mailto:me@example.com" target="_blank" rel="noopener noreferrer">mail me<\/a>/);
  assert.match(html, /<code>code<\/code> in <strong>bold<\/strong>/);
  assert.match(html, /<pre data-line="2" data-lang="suggestion">return err<\/pre>/, 'a suggestion is code, for the caller to colour');
  withFolder(() => {
    const shot = `${FOLDER}/2026-10-19/${HASH}.png`;
    assert.match(comment(`![shot](${shot})`), /<img src="http:\/\/127\.0\.0\.1:7878\/api\/attachments\/2026-10-19\/[0-9a-f]{32}\.png"/, 'an image of the attachments folder shows');
  });
});

test('a flow fence is left as source for the explainer, kept by the sanitizer', () => {
  assert.strictEqual(md('```flow\nlanes: [a]\n```'), '<div class="flow-block"><pre class="flow-src">lanes: [a]</pre></div>\n');
  assert.match(renderMarkdownDoc('```flow\nx\n```', { lines: true }), /<div class="flow-block" data-line="0" data-end="2" data-fence><pre class="flow-src">\nx<\/pre><\/div>/);
});
