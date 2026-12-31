// Tests for web/apputil.js, app.js's pure helpers. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/apputil.js');
const minidom = require('./minidom.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

// key builds a keydown: modifiers in a string ('ctrl', 'meta', 'alt', 'shift'), code from the key.
const key = (k, mods = '', code) => ({
  key: k, code: code || (/^[a-z]$/i.test(k) ? 'Key' + k.toUpperCase() : /^\d$/.test(k) ? 'Digit' + k : k),
  ctrlKey: mods.includes('ctrl'), metaKey: mods.includes('meta'), altKey: mods.includes('alt'), shiftKey: mods.includes('shift'),
});

test('outside editors the app keys run', () => {
  const cases = [
    [key('g', 'ctrl'), 'usages'], [key('g', 'meta'), 'usages'], [key('b', 'meta'), 'declaration'], [key('B', 'meta shift'), 'typeDefinition'],
    [key('b', 'meta alt'), 'implementation'], [key('p', 'ctrl'), 'files'], [key('N', 'meta shift'), 'symbols'], [key('e', 'meta'), 'recent'],
    [key('F12', 'meta'), 'structure'], [key('s', 'meta'), 'save'], [key('s', 'ctrl'), 'save'], [key('F7'), 'nextChange'], [key('F7', 'shift'), 'prevChange'], [key('ArrowDown', 'alt'), 'nextChange'],
    [key('ArrowUp', 'alt'), 'prevChange'], [key('ArrowUp', 'ctrl alt shift'), 'prevFileChange'], [key('ArrowDown', 'meta alt shift'), 'nextFileChange'],
    [key('x'), 'toggleReviewed'], [key('Y', 'shift'), 'toggleFileReviewed'], [key('u'), 'filter'], [key('d'), 'oldCode'],
    [key('Ç', 'alt shift', 'KeyC'), 'copyLink'], [key('F1', 'alt'), 'locate'], [key('ArrowLeft', 'alt'), 'back'], [key('ArrowRight', 'ctrl alt'), 'forward'],
    [key('¡', 'alt', 'Digit1'), 'tree'], [key('Escape'), 'escape'],
  ];
  for (const [e, want] of cases) assert.strictEqual(u.appKey(e), want, `${e.key} ${e.code} → ${want}`);
});

test('walkthrough steps, dialogs, fields and the preview zoom', () => {
  assert.strictEqual(u.appKey(key('F8')), '', 'no walkthrough shown');
  assert.strictEqual(u.appKey(key('F8'), { tour: true }), 'nextStep');
  assert.strictEqual(u.appKey(key('F8', 'shift'), { tour: true }), 'prevStep');
  assert.strictEqual(u.appKey(key('x'), { modal: true }), '', 'letters stay out of a dialog');
  assert.strictEqual(u.appKey(key('x'), { input: true }), '', 'a field types its letters');
  assert.strictEqual(u.appKey(key('p', 'meta'), { input: true }), '', 'Go to file is not taken from a field');
  assert.strictEqual(u.appKey(key('Escape'), { input: true }), '', 'a field handles its own Esc');
  assert.strictEqual(u.appKey(key('0', 'meta')), '', 'Cmd+0 zooms the page back elsewhere');
  assert.strictEqual(u.appKey(key('0', 'meta'), { preview: true }), 'zoomReset');
});

test('in an editor only the keys that open the palette on a scope are the app’s', () => {
  const edit = { scope: 'edit' };
  assert.strictEqual(u.appKey(key('p', 'meta'), edit), 'files');
  assert.strictEqual(u.appKey(key('N', 'ctrl shift'), edit), 'symbols');
  assert.strictEqual(u.appKey(key('e', 'meta'), edit), 'recent');
  assert.strictEqual(u.appKey(key('E', 'meta shift'), edit), '', 'Cmd+Shift+E is the editor\'s');
  for (const e of [key('x'), key('g', 'meta'), key('b', 'meta'), key('F7'), key('F8'), key('ArrowDown', 'alt'), key('ArrowLeft', 'alt'), key('Escape'), key('≈', 'alt', 'KeyX'), key('F12', 'meta')]) {
    assert.strictEqual(u.appKey(e, { ...edit, tour: true }), '', `${e.key} with ${e.code} is the editor's`);
  }
});

test('in a read-only editor the review letters work, by key code', () => {
  const read = { scope: 'read' };
  assert.strictEqual(u.appKey(key('x'), read), 'toggleReviewed');
  assert.strictEqual(u.appKey(key('ч', '', 'KeyX'), read), 'toggleReviewed', 'another keyboard layout');
  assert.strictEqual(u.appKey(key('Y', 'shift'), read), 'toggleFileReviewed');
  assert.strictEqual(u.appKey(key('u'), read), 'filter');
  assert.strictEqual(u.appKey(key('d'), read), 'oldCode');
  assert.strictEqual(u.appKey(key('D', 'shift'), read), '');
  assert.strictEqual(u.appKey(key('x', 'alt'), read), '', 'Alt+X is an editor action');
  assert.strictEqual(u.appKey(key('x'), { ...read, modal: true }), '');
  assert.strictEqual(u.appKey(key('p', 'meta'), read), 'files');
  assert.strictEqual(u.appKey(key('F7'), read), '', 'the editor actions step through changes');
});

test('in the Plan tab\'s and the Report\'s documents the review letters are left alone, beside their comment keys', () => {
  const doc = { doc: true };
  for (const e of [key('x'), key('y'), key('X', 'shift'), key('d'), key('u')]) assert.strictEqual(u.appKey(e, doc), '', `${e.key} would act unseen on the editor's review tab`);
  assert.strictEqual(u.appKey(key('Escape'), doc), 'escape', 'Esc is still the app\'s');
  assert.strictEqual(u.appKey(key('p', 'meta'), doc), 'files', 'and so are the chords');
  assert.strictEqual(u.appKey(key('F7'), doc), 'nextChange');
  assert.strictEqual(u.appKey(key('x')), 'toggleReviewed', 'elsewhere X marks the change reviewed as ever');
});

test('the lines a link names', () => {
  const sel = (a, ac, b, bc) => ({ startLineNumber: a, startColumn: ac, endLineNumber: b, endColumn: bc });
  assert.deepStrictEqual(u.linkRanges(sel(3, 2, 5, 4), null, 0), [[2, 4]]);
  assert.deepStrictEqual(u.linkRanges(sel(3, 2, 6, 1), [[0, 0]], 0), [[2, 4]], 'a selection ending at the start of a line leaves it out');
  assert.deepStrictEqual(u.linkRanges(sel(3, 2, 3, 2), [[9, 12], [20, 20]], 2), [[9, 12], [20, 20]], 'no selection: the marks');
  assert.deepStrictEqual(u.linkRanges(sel(3, 2, 3, 2), null, 2), [[2, 2]], 'else the caret line');
  assert.deepStrictEqual(u.linkRanges(null, [], 7), [[7, 7]]);
});

test('status bar details', () => {
  assert.strictEqual(u.eolLabel('\n'), 'LF');
  assert.strictEqual(u.eolLabel('\r\n'), 'CRLF');
  assert.strictEqual(u.indentLabel({ insertSpaces: false, tabSize: 4, indentSize: 4 }), 'Tab');
  assert.strictEqual(u.indentLabel({ insertSpaces: true, tabSize: 4, indentSize: 2 }), '2 spaces');
  assert.strictEqual(u.indentLabel(null), '');
});

test('breadcrumbs: the containers around a line, outermost first', () => {
  const syms = [
    { name: 'Server', kind: 23, start: 2, end: 8 }, { name: 'handle', kind: 6, start: 10, end: 30, detail: 'func(w http.ResponseWriter) error' },
    { name: 'inner', kind: 12, start: 12, end: 14, detail: 'func()' }, { name: 'x', kind: 13, start: 11, end: 11 }, { name: 'Run', kind: 12, start: 40, end: 50, detail: 'func Run()' },
  ];
  assert.deepStrictEqual(u.enclosing(syms, 13).map(s => s.name), ['handle', 'inner']);
  assert.deepStrictEqual(u.enclosing(syms, 11).map(s => s.name), ['handle'], 'variables are no crumbs');
  assert.deepStrictEqual(u.enclosing(syms, 35), []);
  assert.deepStrictEqual(u.enclosing(null, 3), []);
  assert.strictEqual(u.crumbLabel(syms[1]), 'handle(w http.ResponseWriter) error');
  assert.strictEqual(u.crumbLabel(syms[0]), 'Server');
  assert.strictEqual(u.crumbLabel(syms[4]), 'Run', 'a detail that is no signature');
});

test('scroll sync between a Markdown file and its preview', () => {
  const pts = [[0, 0], [10, 200], [20, 600], [40, 1000]];
  assert.strictEqual(u.scrollMap(pts, 5, true), 100);
  assert.strictEqual(u.scrollMap(pts, 15, true), 400);
  assert.strictEqual(u.scrollMap(pts, 40, true), 1000);
  assert.strictEqual(u.scrollMap(pts, 400, false), 15);
  assert.strictEqual(u.scrollMap(pts, 1000, false), 40);
  assert.strictEqual(u.scrollMap([[0, 0], [5, 0], [9, 300]], 2, true), 0, 'blocks without height');
  assert.strictEqual(u.scrollMap([[0, 0]], 3, true), 0, 'one point');
});

test('the line at the top of an editor holds still through a view zone above it', () => {
  assert.strictEqual(u.scrollLine(11, 210, 200, 20), 10.5, 'half way into line 11');
  assert.strictEqual(u.scrollLine(11, 200, 200, 20), 10);
  assert.strictEqual(u.scrollLine(11, 120, 200, 20), 10, 'in a diff’s padding above line 11: its start, not lines before it');
  assert.strictEqual(u.scrollLine(1, 0, 0, 20), 0);
});

test('Markdown modes: GoLand’s names in file tabs, the diff’s in review tabs, the same ids', () => {
  assert.deepStrictEqual(u.mdModeList('file'), [{ id: 'source', title: 'Editor' }, { id: 'split', title: 'Editor and Preview' }, { id: 'preview', title: 'Preview' }]);
  assert.deepStrictEqual(u.mdModeList('review'), [{ id: 'source', title: 'Diff' }, { id: 'split', title: 'Diff and Preview' }, { id: 'preview', title: 'Preview' }]);
  assert.deepStrictEqual(u.mdModeList().map(m => m.title), ['Editor', 'Editor and Preview', 'Preview'], 'a file tab’s by default');
  assert.deepStrictEqual(u.MD_MODE_IDS, ['source', 'split', 'preview'], 'the ids saved choices keep');
});

test('Markdown modes are remembered per kind of tab, a review starting on its diff', () => {
  assert.strictEqual(u.mdModeKey('file'), 'mdMode');
  assert.strictEqual(u.mdModeKey('review'), 'mdReviewMode', 'apart from the file tabs’ default');
  assert.strictEqual(u.mdModeOf('file', undefined, null), 'split', 'a file tab: Editor and Preview until a pick');
  assert.strictEqual(u.mdModeOf('review', undefined, null), 'source', 'a review tab: Diff until a pick');
  assert.strictEqual(u.mdModeOf('review', undefined, 'preview'), 'preview', 'the last pick in review tabs');
  assert.strictEqual(u.mdModeOf('review', 'split', 'preview'), 'split', 'the file’s own pick first');
  assert.strictEqual(u.mdModeOf('file', 'Rendered', 'nonsense'), 'split', 'unknown modes fall back to the first');
  assert.strictEqual(u.mdModeOf('file', undefined, null, '', true), 'preview', 'a narrow editor shows the Preview alone where it would split');
  assert.strictEqual(u.mdModeOf('file', 'split', null, '', true), 'split', 'the file’s own pick holds in a narrow editor');
  assert.strictEqual(u.mdModeOf('file', undefined, 'source', '', true), 'source', 'narrow changes only a split');
  assert.strictEqual(u.mdModeOf('file', undefined, null, 'split', true), 'split', 'a tab that shows it split already stays');
  assert.strictEqual(u.mdModeOf('file', null, 'source'), 'source');
});

test('a Markdown tab keeps the mode it shows a file in: a pick on another file is the default for files shown later', () => {
  assert.strictEqual(u.mdModeOf('review', undefined, 'source', 'preview'), 'preview', 'the default went to Diff: an open preview stays');
  assert.strictEqual(u.mdModeOf('review', undefined, 'preview', 'source'), 'source', 'and a tab showing the diff keeps it');
  assert.strictEqual(u.mdModeOf('review', 'source', 'source', 'preview'), 'source', 'the file’s own pick first');
  assert.strictEqual(u.mdModeOf('review', undefined, 'preview', ''), 'preview', 'a file the tab shows anew takes the default');
  assert.strictEqual(u.mdModeOf('file', undefined, null, 'Rendered'), 'split', 'an unknown mode shown counts for nothing');
});

test('what brings a Markdown tab to its mode', () => {
  // a review tab moved to another group took its preview along, after another file's pick made Diff the default
  assert.strictEqual(u.mdStep(u.mdModeOf('review', undefined, 'source', 'preview'), 'preview'), '', 'its preview stays as it is');
  // its Diff button: the file's pick, Diff, is the default already
  assert.strictEqual(u.mdStep(u.mdModeOf('review', 'source', 'source', 'preview'), 'preview'), 'close', 'the preview goes all the same');
  assert.strictEqual(u.mdStep('split', 'preview'), 'set');
  assert.strictEqual(u.mdStep('preview', ''), 'open');
  assert.strictEqual(u.mdStep('source', ''), '', 'Diff, and no preview');
  assert.strictEqual(u.mdStep('preview', 'preview', true), 'open', 'the preview of the file the tab showed before: a new one replaces it');
  assert.strictEqual(u.mdStep('source', 'split', true), 'close');
});

test('how a Markdown mode lays the preview out, how it keeps up with the editor or diff, and where it lands', () => {
  assert.deepStrictEqual(['source', 'split', 'preview'].map(u.mdAsideMode), ['', 'split', 'only']);
  assert.deepStrictEqual(['source', 'split', 'preview'].map(m => u.mdScrolls('file', m)), ['', 'both', '']);
  assert.deepStrictEqual(['source', 'split', 'preview'].map(m => u.mdScrolls('review', m)), ['', 'both', 'caret'], 'shown alone over a review’s diff: the diff’s steps move it');
  assert.strictEqual(u.mdAlign('file', 'source', 'split'), 'source');
  assert.strictEqual(u.mdAlign('file', 'preview', 'split'), 'source');
  assert.strictEqual(u.mdAlign('review', 'preview', 'split'), 'preview', 'the diff comes in where the preview was');
  assert.strictEqual(u.mdAlign('review', 'source', 'preview'), 'source', 'the preview comes in where the diff was');
  assert.strictEqual(u.mdAlign('review', 'split', 'preview'), '', 'a preview in view stays where it is');
  assert.strictEqual(u.mdAlign('file', 'source', 'preview'), '');
  assert.strictEqual(u.mdAlign('review', 'split', 'split'), '');
  assert.strictEqual(u.mdAlign('review', 'preview', 'source'), '');
});

test('the blank lines at the ends of a change show in no block of the preview', () => {
  const blank = l => [0, 3, 4, 7].includes(l);
  assert.deepStrictEqual(u.mdTrim([0, 3], blank), [1, 3]);
  assert.deepStrictEqual(u.mdTrim([3, 8], blank), [5, 7]);
  assert.deepStrictEqual(u.mdTrim([3, 5], blank), [3, 3], 'blank lines alone: empty where they start');
  assert.deepStrictEqual(u.mdTrim([2, 2], blank), [2, 2]);
});

test('line ranges land on the preview’s blocks', () => {
  // a heading on line 0, a paragraph on 2, a quote on 4 holding a paragraph, a tight list on 8, a paragraph on 12
  const lines = [0, 2, 4, 4, 8, 12];
  assert.deepStrictEqual(u.mdBlocksOf(lines, [[2, 3]]), [{ first: 1, own: [1] }]);
  assert.deepStrictEqual(u.mdBlocksOf(lines, [[5, 9]]), [{ first: 3, own: [3, 4] }], 'the quote’s paragraph, not the quote around it, and the list');
  assert.deepStrictEqual(u.mdBlocksOf(lines, [[9, 10]]), [{ first: 4, own: [4] }], 'an item of a tight list: the list');
  assert.deepStrictEqual(u.mdBlocksOf(lines, [[12, 12]]), [{ first: 4, own: [] }], 'lines gone after line 11: the block above the gap, none of its own');
  assert.deepStrictEqual(u.mdBlocksOf(lines, [[0, 0]]), [{ first: 0, own: [] }], 'a gap at the top');
  assert.deepStrictEqual(u.mdBlocksOf(lines, [[0, 20]])[0].own, [0, 1, 3, 4, 5], 'the whole file');
  assert.deepStrictEqual(u.mdBlocksOf([3], [[0, 1]]), [{ first: 0, own: [] }], 'lines above the first block: by it, not its own');
  assert.deepStrictEqual(u.mdBlocksOf([], [[0, 1]]), [{ first: -1, own: [] }]);
});

// A flowchart Mermaid rendered as id: its ids, the references to them and its style's selectors
// start with the render's id, its accessible title's too.
const flowchartSVG = id => `<svg id="${id}" aria-labelledby="chart-title-${id}"><title id="chart-title-${id}">Zone</title>` +
  `<style>#${id}{fill:#ccc;}#${id} .marker{fill:lightgrey;}</style><marker id="${id}_flowchart-v2-pointEnd" class="marker"></marker>` +
  `<path id="${id}-L_A_B_0" marker-end="url(#${id}_flowchart-v2-pointEnd)"></path>` +
  `<g class="node" id="${id}-flowchart-A-0" style="filter:url(#${id}-drop-shadow)"></g><filter id="${id}-drop-shadow"></filter></svg>`;
// A Sankey diagram, whose nodes and gradients Mermaid names without it.
const sankeySVG = id => `<svg id="${id}"><style>#${id} .node rect{opacity:1;}</style><g class="node" id="node-1"></g>` +
  `<linearGradient id="linearGradient-4"></linearGradient><path stroke="url(#linearGradient-4)"></path></svg>`;
const svgIds = svg => [...svg.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);

test('each copy of a Mermaid diagram gets ids of its own, its references and style following', () => {
  assert.strictEqual(u.mermaidCopy(flowchartSVG('cb-mermaid-1'), 'cb-mermaid-1', 'cb-mermaid-7'), flowchartSVG('cb-mermaid-7'));
  assert.strictEqual(u.mermaidCopy(sankeySVG('cb-mermaid-3'), 'cb-mermaid-3', 'cb-mermaid-8'),
    '<svg id="cb-mermaid-8"><style>#cb-mermaid-8 .node rect{opacity:1;}</style><g class="node" id="node-1-cb-mermaid-8"></g>' +
    '<linearGradient id="linearGradient-4-cb-mermaid-8"></linearGradient><path stroke="url(#linearGradient-4-cb-mermaid-8)"></path></svg>',
    'the ids made without the render\'s take the copy\'s as a suffix, the gradients\' references too');
  for (const svg of [flowchartSVG('cb-mermaid-1'), sankeySVG('cb-mermaid-1')]) {
    const a = svgIds(u.mermaidCopy(svg, 'cb-mermaid-1', 'cb-mermaid-2')), b = svgIds(u.mermaidCopy(svg, 'cb-mermaid-1', 'cb-mermaid-3'));
    assert.deepStrictEqual(a.filter(x => b.includes(x)), [], 'two copies share no id');
  }
  assert.strictEqual(u.mermaidCopy('<svg id="cb-mermaid-1"><symbol id="icon"></symbol><use href="#icon"></use><line id="actor0" data-id="actor0"></line><text>cb-mermaid-12</text></svg>', 'cb-mermaid-1', 'cb-mermaid-2'),
    '<svg id="cb-mermaid-2"><symbol id="icon-cb-mermaid-2"></symbol><use href="#icon-cb-mermaid-2"></use><line id="actor0-cb-mermaid-2" data-id="actor0"></line><text>cb-mermaid-12</text></svg>',
    'a link follows its id; another attribute and another render\'s id stay');
});

test('coloured code gets its own text back', () => {
  const html = '<span><span class="mtk6">if</span><span class="mtk1"> x &lt; y {</span></span>';
  assert.strictEqual(u.codeHTML(html, 'if x < y {'), '<span><span class="mtk6">if</span><span class="mtk1"> x &lt; y {</span></span>');
  const tabbed = '<span><span class="mtk1">    </span><span class="mtk6">return</span><span class="mtk1">  x</span></span>';
  assert.strictEqual(u.codeHTML(tabbed, '\treturn\tx'), '<span><span class="mtk1">\t</span><span class="mtk6">return</span><span class="mtk1">\tx</span></span>', 'tabs expanded to the next stop come back as tabs');
  assert.strictEqual(u.codeHTML('<span><span>&amp;&#160;b</span></span>', '& b'), '<span><span>&amp; b</span></span>');
  assert.strictEqual(u.codeHTML('<span></span>', ''), '<span></span>');
  assert.strictEqual(u.codeHTML('<span>abc</span>', 'ab'), null, 'longer HTML');
  assert.strictEqual(u.codeHTML('<span>ab</span>', 'abc'), null, 'shorter HTML');
});

test('a match marked in coloured code', () => {
  const html = '<span class="a">foo</span><span class="b">(bar)</span>';
  assert.strictEqual(u.markHTML(html, 0, 3), '<span class="a"><mark>foo</mark></span><span class="b">(bar)</span>');
  assert.strictEqual(u.markHTML(html, 2, 5), '<span class="a">fo<mark>o</mark></span><span class="b"><mark>(b</mark>ar)</span>', 'across a tag');
  assert.strictEqual(u.markHTML('<span>a&lt;b</span>', 1, 2), '<span>a<mark>&lt;</mark>b</span>', 'an entity is one character');
  assert.strictEqual(u.markHTML('<span>ab</span>', 1, 1), '<span>ab</span>', 'an empty match');
  assert.strictEqual(u.markHTML('<span>x😀y</span>', 1, 3), '<span>x<mark>😀</mark>y</span>', 'UTF-16 offsets, as gopls counts');
});

test('a reload\'s own address leaves the restored editor alone; a link to lines does not', () => {
  const spot = { path: '/w/util/strs.go', kind: 'file', line: 6 };
  const link = { pid: 'w', path: '/w/util/strs.go', ranges: [], caret: 6, tour: null, step: 0 };
  assert.ok(u.ownLink(link, spot), 'the caret line of the file shown');
  assert.ok(u.ownLink(link, { ...spot, kind: 'review' }), 'of its review tab too');
  assert.ok(!u.ownLink({ ...link, caret: 9 }, spot), 'another line: the link was edited');
  assert.ok(!u.ownLink({ ...link, path: '/w/main.go' }, spot), 'another file');
  assert.ok(!u.ownLink({ ...link, ranges: [[4, 6]] }, spot), 'highlighted lines');
  assert.ok(!u.ownLink({ ...link, tour: 'abc' }, spot), 'a walkthrough');
  assert.ok(!u.ownLink(link, { ...spot, line: null }), 'a tab without its caret');
  assert.ok(!u.ownLink(link, null) && !u.ownLink(null, spot) && !u.ownLink({ pid: 'w' }, spot));
});

test('a reload brings its walkthrough back apart from the rest of its address; a link followed shows it', () => {
  const spot = { path: '/w/util/strs.go', kind: 'file', line: 6 };
  const link = { pid: 'w', path: '/w/util/strs.go', ranges: [], caret: 6, tour: 'abc', step: 2 };
  const split = u.reloadLink(link, 'reload');
  assert.deepStrictEqual(split, { link: { ...link, tour: null }, tour: { raw: 'abc', step: 2 } });
  assert.ok(u.ownLink(split.link, spot), 'the rest is the reload\'s own address: the layout puts the editor back');
  assert.deepStrictEqual(u.reloadLink(link, 'back_forward'), split, 'Back or Forward into the page alike');
  for (const nav of ['navigate', 'prerender', undefined]) assert.deepStrictEqual(u.reloadLink(link, nav), { link, tour: null }, `a link followed (${nav}) keeps its walkthrough`);
  assert.deepStrictEqual(u.reloadLink({ tour: 'abc', step: 0 }, 'reload'), { link: null, tour: { raw: 'abc', step: 0 } }, 'a walkthrough alone leaves no link');
  const plain = { pid: 'w', path: '/w/main.go', ranges: [[3, 4]], caret: 0, tour: null, step: 0 };
  assert.deepStrictEqual(u.reloadLink(plain, 'reload'), { link: plain, tour: null });
  assert.deepStrictEqual(u.reloadLink(null, 'reload'), { link: null, tour: null });
});

// slots is a stored v3 place, the defaults where a slot is not given.
const slots = (over = {}) => ({ left: { tab: 'project', shown: true, w: 340, max: false }, right: { tab: 'comments', shown: false, w: 0, max: false }, bottom: { tab: 'terminal', shown: true, h: 280, max: false }, at: 0, ...over });

test('each place keeps its three slots in storage, what makes no sense taken from its defaults', () => {
  const stored = {
    'ws:/h/ws/A': { left: { tab: 'find', shown: true, w: 412.4, max: true }, right: { tab: 'plan', shown: true, w: 900, max: true }, bottom: { tab: 'agent', shown: false, h: 200 }, at: 3 },
    'ws:/h/ws/B': { left: { tab: 'files', w: 10 }, right: { tab: 'terminal', shown: 'yes' }, bottom: { tab: 'plan', h: 20 }, at: 'x' },
    'ws:/h/ws/C': { right: { tab: 'probe-pane', shown: true, w: 500 }, at: 4 },
    'ws:/h/ws/D': null,
    board: { bottom: { tab: 'agent', shown: true, h: 300 }, at: 5 },
  };
  assert.deepStrictEqual(u.cleanPlaces(stored), {
    'ws:/h/ws/A': { left: { tab: 'find', shown: true, w: 412, max: true }, right: { tab: 'plan', shown: true, w: 900, max: true }, bottom: { tab: 'agent', shown: false, h: 200, max: false }, at: 3 },
    'ws:/h/ws/B': slots(),
    'ws:/h/ws/C': slots({ right: { tab: 'probe-pane', shown: true, w: 500, max: false }, at: 4 }),
    board: slots({ bottom: { tab: 'agent', shown: true, h: 300, max: false }, at: 5 }),
  });
  for (const bad of [null, 'junk', 3, [{ tab: 'agent', shown: true }], undefined]) assert.deepStrictEqual(u.cleanPlaces(bad), {}, JSON.stringify(bad));
  assert.strictEqual(u.PLACES_V, 3);
});

test('a place keeps the side slot it kept (its fold in a narrow window), left or right, nothing else', () => {
  const at = kept => u.cleanPlaces({ 'ws:/h/ws/A': { right: { tab: 'prs', shown: true, w: 700 }, kept, at: 1 } })['ws:/h/ws/A'];
  assert.strictEqual(at('left').kept, 'left');
  assert.strictEqual(at('right').kept, 'right');
  for (const bad of ['bottom', '', 'LEFT', 1, null, undefined]) assert.ok(!('kept' in at(bad)), JSON.stringify(bad));
});

test('v1 and v2 places migrate: a right Terminal or Agent goes to the bottom, the sidebar to the left, a bottom Find to the left Find', () => {
  const v2 = {
    'ws:/h/ws/A': { tab: 'terminal', shown: true, w: 600, max: true, at: 10, side: '', sideW: 500, bot: true, botTab: 'find', botH: 400 },
    'ws:/h/ws/B': { tab: 'walkthrough', shown: false, w: 900, at: 20, side: 'changes', sideW: 200 },
    'ws:/h/ws/C': { tab: 'files', shown: true, w: 1, at: 1 },
    board: { tab: 'agent', shown: true, w: 0, at: 30 },
    editor: { tab: 'walkthrough', shown: true, at: 2, side: 'project', bot: true, botTab: 'usages' },
  };
  assert.deepStrictEqual(u.cleanPlaces(v2), {
    'ws:/h/ws/A': { left: { tab: 'find', shown: true, w: 500, max: false }, right: { tab: 'comments', shown: false, w: 600, max: false }, bottom: { tab: 'terminal', shown: true, h: 400, max: true }, at: 10 },
    'ws:/h/ws/B': { left: { tab: 'changes', shown: true, w: 200, max: false }, right: { tab: 'walkthrough', shown: false, w: 900, max: false }, bottom: { tab: 'terminal', shown: false, h: 280, max: false }, at: 20 },
    board: { left: { tab: 'project', shown: true, w: 340, max: false }, right: { tab: 'comments', shown: false, w: 0, max: false }, bottom: { tab: 'agent', shown: true, h: 280, max: false }, at: 30 },
    editor: { left: { tab: 'project', shown: true, w: 340, max: false }, right: { tab: 'walkthrough', shown: true, w: 0, max: false }, bottom: { tab: 'terminal', shown: false, h: 280, max: false }, at: 2 },
  }, 'only Find of the old bottom panel comes back');
  assert.deepStrictEqual(u.cleanPlaces({ board: { tab: 'walkthrough', shown: true, w: 1, at: 1 } }), {}, 'the board never had a Walkthrough tab');
  const legacy = { side: 'changes', sideW: 420, bot: true, botTab: 'find', botH: 300, w: 760 };
  assert.deepStrictEqual(u.cleanPlaces({ 'ws:/h/ws/B': { tab: 'prs', shown: true, at: 3 } }, legacy)['ws:/h/ws/B'],
    { left: { tab: 'find', shown: true, w: 420, max: false }, right: { tab: 'prs', shown: true, w: 760, max: false }, bottom: { tab: 'terminal', shown: false, h: 300, max: false }, at: 3 }, 'v1: the frame and width every place had then');
});

test('a place not left yet: the board with its Agent hidden at the bottom, a workspace with the Terminals, where the agent runs, never as another left it', () => {
  const places = u.cleanPlaces({ 'ws:/h/ws/DEMO-7': { right: { tab: 'prs', shown: true, w: 700 }, at: 9 } });
  assert.strictEqual(u.placeState(places, 'ws:/h/ws/DEMO-7'), places['ws:/h/ws/DEMO-7'], 'a workspace seen before keeps its own');
  assert.deepStrictEqual(u.placeState(places, 'ws:/h/ws/notes'), slots(), 'Project at 340 px, the right hidden, the Terminals at the bottom');
  assert.deepStrictEqual(u.placeState({}, 'board'), slots({ bottom: { tab: 'agent', shown: false, h: 280, max: false } }));
  assert.deepStrictEqual(u.placeState({}, 'editor'), slots({ bottom: { tab: 'terminal', shown: false, h: 280, max: false } }), 'the editor of no workspace keeps the bottom hidden');
  assert.deepStrictEqual(u.SLOTS.left, { tab: 'project', shown: true, w: 340, max: false });
});

test('entering a place keeps its slots; a right tool the place does not offer leaves the right slot hidden', () => {
  const at = (place, tab, ticket = false) => u.placeEntry(place, slots({ right: { tab, shown: true, w: 0, max: true } }), ticket).right;
  assert.deepStrictEqual(at('editor', 'walkthrough'), { tab: 'walkthrough', shown: true, w: 0, max: true });
  assert.deepStrictEqual(at('editor', 'ticket', true), { tab: 'ticket', shown: true, w: 0, max: true }, 'a workspace with a ticket');
  assert.deepStrictEqual(at('editor', 'ticket'), { tab: 'comments', shown: false, w: 0, max: false }, 'one without hides the right slot');
  assert.deepStrictEqual(at('board', 'prs').shown, false, 'a top-tab view has no right slot');
  const entry = u.placeEntry('board', slots({ bottom: { tab: 'terminal', shown: true, h: 300, max: false } }));
  assert.deepStrictEqual(entry.bottom, { tab: 'terminal', shown: true, h: 300, max: false }, 'the bottom slot opens under the board');
});

test('the right slot offers the workspace\'s tools in strip order, the Ticket tab only with a ticket; the Terminal and Agent are the bottom slot\'s', () => {
  assert.strictEqual(u.TICKET_TAB, 'ticket');
  assert.deepStrictEqual(u.placeTabs('editor', { ticket: true }), ['walkthrough', 'comments', 'ticket', 'rounds', 'prs', 'plan', 'artifacts', 'stacks', 'env']);
  assert.deepStrictEqual(u.placeTabs('editor'), ['walkthrough', 'comments', 'rounds', 'prs', 'plan', 'artifacts', 'stacks', 'env'], 'no ticket unless told');
  assert.deepStrictEqual(u.placeTabs('board', { ticket: true }), [], 'nothing on the right of a top-tab view');
  assert.deepStrictEqual(['project', 'changes', 'find', 'agent', 'terminal', 'plan', 'comments'].map(u.slotOf), ['left', 'left', 'left', 'bottom', 'bottom', 'right', 'right']);
  assert.deepStrictEqual(u.BOTTOM_TABS, ['agent', 'terminal']);
  assert.deepStrictEqual(u.BOTTOM_KEPT, ['find']);
});

test('a frame of a v2 place keeps what makes sense, the rest from the fallback', () => {
  assert.deepStrictEqual(u.cleanFrame({}), u.FRAME);
  assert.deepStrictEqual(u.cleanFrame({ side: 'files', sideW: 100, bot: 'yes', botTab: 'find', botH: 'tall' }), u.FRAME, 'none of it');
  assert.deepStrictEqual(u.cleanFrame({ side: 'changes', sideW: 412.4, bot: true, botTab: 'find', botH: 81 }), { side: 'changes', sideW: 412, bot: true, botTab: 'find', botH: 81 });
  assert.deepStrictEqual(u.SIDE_VIEWS, ['', 'project', 'changes']);
});

test('the Stacks tab has its pane, its strip button and its scripts in the page', () => {
  const html = read('web', 'index.html');
  assert.match(html, /<div class="rp-body hidden" id="rpStacks" data-rp-pane="stacks" tabindex="-1"><\/div>/);
  assert.match(html, /<button class="hidden" data-rtool="stacks" title="Stacks \(Alt\+5\)">/);
  assert.ok(html.indexOf('src="stackstatus.js"') > html.indexOf('src="prsutil.js"') && html.indexOf('src="stacks.js"') > html.indexOf('src="stackstatus.js"'), 'after prsutil, whose chunks it takes');
  assert.match(html, /href="stacks\.css"/);
});

test('the right strip\'s Walkthrough button is titled with the walkthrough loaded and the step shown', () => {
  const tour = (title, step, n) => ({ title, step, steps: Array.from({ length: n }, (_, i) => ({ rel: `step${i}.go` })) });
  assert.strictEqual(u.walkTitle(tour('How a request is handled', 2, 7)), 'Walkthrough: How a request is handled · 3/7');
  assert.strictEqual(u.walkTitle(tour('How a request is handled', 0, 1)), 'Walkthrough: How a request is handled · 1/1');
  assert.strictEqual(u.walkTitle(tour('Walkthrough', 1, 3)), 'Walkthrough · 2/3', 'an untitled one, which loadTour names Walkthrough');
  assert.strictEqual(u.walkTitle(tour(' ', 0, 2)), 'Walkthrough · 1/2');
  for (const none of [null, undefined, tour('No steps', 0, 0), { title: 'No steps' }]) assert.strictEqual(u.walkTitle(none), 'Walkthrough', 'none loaded: the tab\'s name');
});

test('the walkthrough opens from the right strip\'s button; the status bar has no Walkthroughs item', () => {
  const page = minidom.document.createElement('template');
  page.innerHTML = read('web', 'index.html');
  const [bar] = page.content.querySelectorAll('footer[id="statusbar"]'), [strip] = page.content.querySelectorAll('nav[id="rstrip"]');
  assert.strictEqual(bar.querySelectorAll('span[id="sbGopls"]').length, 1, 'the status bar parsed');
  assert.doesNotMatch(bar.outerHTML, /walkthrough|sbTour/i, 'nothing in the status bar names or opens a walkthrough');
  assert.strictEqual(strip.querySelectorAll('button[data-rtool="walkthrough"]').length, 1, 'the strip\'s button does');
  assert.doesNotMatch(read('web', 'app.js'), /#sbTour/, 'app.js looks up no status bar item for it');
  const rpanel = /`rpanel` `\{tab, via\}`[^)]*\)/.exec(read('docs', 'frontend.md'));
  assert.ok(rpanel, 'docs/frontend.md tells of cb:rpanel');
  assert.doesNotMatch(rpanel[0], /`status`/, 'whose via is never status');
});

test('File Structure selects the name typed, its case first, keeping the outline\'s order', () => {
  const names = ['Server', 'count', 'NewServer', '(*Server).Count', '(*Server).Counter', 'counted'];
  assert.strictEqual(u.structureBest(names, 'Count'), 3, 'the method named Count, not the field count');
  assert.strictEqual(u.structureBest(names, 'count'), 1, 'the field, typed in its case');
  assert.strictEqual(u.structureBest(names, 'COUNT'), 1, 'no case matches: the first whatever the case');
  assert.strictEqual(u.structureBest(names, 'Counte'), 4, 'a name it starts, in its case');
  assert.strictEqual(u.structureBest(names, 'srv'), 0, 'only fuzzy matches: the first');
  assert.strictEqual(u.structureBest(names, 'newserver'), 2);
  assert.strictEqual(u.structureBest(names, ''), 0);
  assert.strictEqual(u.structureBest([], 'x'), 0);
});

test('the side slots fit the window: the editor keeps its width and nothing passes the edge', () => {
  const total = w => w.left + w.right;
  assert.deepStrictEqual(u.fitWidths({ room: 1300, left: 240, right: 560 }), { left: 240, right: 560 }, 'room for all');
  const tight = u.fitWidths({ room: 1200, left: 300, right: 560 });
  assert.ok(total(tight) <= 1200 - u.EDITOR_MIN, 'the editor keeps its minimum');
  assert.strictEqual(tight.left, 300, 'the right slot gives first');
  const opened = u.fitWidths({ room: 1200, left: 300, right: 560, keep: 'right' });
  assert.ok(opened.right > tight.right && opened.left >= u.SIDE_MIN, 'the slot just opened keeps more, the other gives');
  assert.ok(total(opened) <= 1200 - u.EDITOR_MIN);
  assert.deepStrictEqual(u.fitWidths({ room: 1300, left: 0, right: 2000 }), { left: 0, right: 1300 - u.EDITOR_MIN }, 'one slot alone leaves the editor its width too');
  assert.deepStrictEqual(u.fitWidths({ room: 1300, left: 40, right: 50 }), { left: u.SIDE_MIN, right: u.RIGHT_MIN }, 'never narrower than the minimum');
  assert.deepStrictEqual(u.fitWidths({ room: 1300 }), { left: 0, right: 0 }, 'hidden slots take nothing');
  const laptop = u.fitWidths({ room: 1150, left: 340, right: 486 });
  assert.strictEqual(1150 - total(laptop), u.EDITOR_MIN, 'a laptop window with both slots open leaves the editor a readable width');
  assert.ok(u.EDITOR_MIN >= 480);
  assert.deepStrictEqual(laptop, { left: 290, right: 380 }, 'the right slot gives first, to where its pane still reads, then the left');
  assert.deepStrictEqual(u.fitWidths({ room: 1150, left: 340, right: 486, keep: 'right' }), { left: 240, right: 430 }, 'the slot that gives first stops where its pane still reads, then the other gives');
  const narrow = u.fitWidths({ room: 600, left: 340, right: 486 });
  assert.deepStrictEqual(narrow, { left: u.SIDE_MIN, right: u.RIGHT_MIN }, 'a window too narrow for all keeps the slots at their minimums');
  // a window too narrow for both minimums side by side (412px: 260 between the strips, 380px: 228)
  assert.deepStrictEqual(u.fitWidths({ room: 260, left: 340, right: 486 }), { left: 0, right: 260, fold: 'left' }, 'with none kept the left folds: the right pane was opened for the work, and takes the room');
  assert.deepStrictEqual(u.fitWidths({ room: 260, left: 340, right: 486, keep: 'left' }), { left: u.SIDE_MIN, right: 0, fold: 'right' }, 'the left kept (its strip button), the right folds, the left at its minimum');
  assert.deepStrictEqual(u.fitWidths({ room: 260, left: 340, right: 486, keep: 'right' }), { left: 0, right: 260, fold: 'left' }, 'the slot just opened stays, under its minimum to fit the room; the other folds');
  assert.deepStrictEqual(u.fitWidths({ room: 228, left: 0, right: 486 }), { left: 0, right: 228 }, 'a slot alone takes the room, under its minimum, and folds nothing');
  // the Tree kept open in a 412px window leaves 130 between the strips: the left slot's minimum does not fit
  assert.deepStrictEqual(u.fitWidths({ room: 130, left: 340 }), { left: 0, right: 0, fold: 'left' }, 'the left slot alone with no room for its minimum folds, the room the editor\'s');
  assert.deepStrictEqual(u.fitWidths({ room: 130, left: 340, keep: 'left' }), { left: 0, right: 0, fold: 'left' }, 'kept too: never drawn under its minimum (the Tree gives for it, app.js fitTree)');
  assert.deepStrictEqual(u.fitWidths({ room: 200, left: 340 }), { left: 160, right: 0 }, 'with room for its minimum it shows, at its minimum');
  for (const room of [228, 260, 300, 439]) {
    for (const keep of ['', 'left', 'right']) assert.ok(total(u.fitWidths({ room, left: 340, right: 486, keep })) <= room, `nothing passes a room of ${room} (keep ${keep || 'none'})`);
  }
});

test('the Tree folds before the side slots lose more than a fifth of the width asked', () => {
  const sides = { left: 340, right: 547 };
  assert.strictEqual(u.squeezed({ room: 1310, ...sides }), false, 'beside the rail the slots nearly keep their widths');
  assert.strictEqual(u.squeezed({ room: 1088, ...sides }), true, 'beside the Tree they would be cut to their minimums');
  assert.strictEqual(u.squeezed({ room: 928, left: 0, right: 547 }), false, 'one slot beside the Tree still fits');
  assert.strictEqual(u.squeezed({ room: 500 }), false, 'no slot open: nothing to give');
});

test('w134f: the sidebar becomes a drawer where it would leave the editor under 240px', () => {
  // room: the window less the rail (76) and both strips (38 each)
  const room = w => w - 76 - 38 - 38;
  assert.deepStrictEqual([1440, 552, 551, 412, 380, 360].map(w => u.leftDrawer(room(w))), [false, false, true, true, true, true]);
  assert.strictEqual(u.NARROW_CENTER, 240);
});

test('the right slot opens wide enough to read a ticket, narrower on a small window', () => {
  assert.strictEqual(u.rightDefault(1440), 547);
  assert.strictEqual(u.rightDefault(1920), 600);
  assert.strictEqual(u.rightDefault(1280), 486);
  assert.strictEqual(u.rightDefault(800), 380);
});

test('the bottom slot leaves the editor its rows', () => {
  assert.strictEqual(u.fitBottom(300, 900), 300);
  assert.strictEqual(u.fitBottom(2000, 900), 740);
  assert.strictEqual(u.fitBottom(10, 900), 80);
});

test('a stored place may hold any pane in a slot once panes dock', () => {
  const stored = { 'ws:/w/PROJ-12': { left: { tab: 'agent', shown: true, w: 300 }, right: { tab: 'ticket', shown: true, w: 560 }, bottom: { tab: 'terminal', shown: true, h: 260 }, at: 4 } };
  assert.strictEqual(u.cleanPlaces(stored, null, { docked: true })['ws:/w/PROJ-12'].left.tab, 'agent');
  assert.notStrictEqual(u.cleanPlaces(stored)['ws:/w/PROJ-12'].left.tab, 'agent', 'not without docking');
});

test('a Markdown file opens on its preview alone in an editor too narrow to split, side by side where there is room', () => {
  assert.strictEqual(u.mdModeOf('file', undefined, null, '', 960), 'preview', 'a 960px editor: the preview half would cut tables');
  assert.strictEqual(u.mdModeOf('file', undefined, null, '', u.MD_SPLIT_MIN), 'split');
  assert.strictEqual(u.mdModeOf('file', undefined, null, '', 0), 'split', 'no width known: as before');
  assert.strictEqual(u.mdModeOf('file', undefined, 'split', '', 960), 'split', 'a pick made before wins');
  assert.strictEqual(u.mdModeOf('file', 'source', null, '', 960), 'source');
  assert.strictEqual(u.mdModeOf('review', undefined, null, '', 960), 'source', 'a review still starts on its diff');
});

test('the tree hoists a branch every repo shares', () => {
  const repo = (name, branch) => ({ name, dir: true, branch });
  const eight = Array.from({ length: 8 }, (_, i) => repo(`r${i}`, 'me/KEY-1'));
  const plain = [{ name: 'docs', dir: true }, { name: 'notes', dir: true }, { name: 'README.md' }];
  for (const [entries, root, want] of [
    [[...eight, ...plain], '', { branch: 'me/KEY-1', except: [] }],
    [[...eight.slice(0, 7), repo('r7', 'main'), ...plain], '', { branch: 'me/KEY-1', except: ['r7'] }],
    [[repo('a1', 'a'), repo('a2', 'a'), repo('b1', 'b'), repo('b2', 'b')], '', { branch: '', except: ['a1', 'a2', 'b1', 'b2'] }],
    [[repo('api', 'me/KEY-1'), ...plain], '', { branch: '', except: ['api'] }],
    [plain, '', { branch: '', except: [] }],
    [eight.slice(0, 2), 'main', { branch: '', except: ['r0', 'r1'] }],
    [null, '', { branch: '', except: [] }],
  ]) assert.deepStrictEqual(u.sharedBranch(entries, root), want);
});

test("a tree row's change colour has its words in its tooltip", () => {
  for (const [cls, want] of [['chg-M', 'Modified, not reviewed yet'], ['chg-A', 'Added, not reviewed yet'], ['chg-done', 'Changed, reviewed'], ['', ''], ['test', '']]) {
    assert.strictEqual(u.changeTitle(cls), want, cls);
  }
});

test("a tree row's change mark is a Changes row's status letter, a tick once reviewed whole (Z6-20)", () => {
  for (const [cls, want] of [['chg-M', 'M'], ['chg-A', 'A'], ['chg-D', 'D'], ['chg-done', '✓'], ['', ''], ['chg-', '']]) assert.strictEqual(u.changeMark(cls), want, cls);
});

test('the first index finishing leaves the changes the switch read standing', () => {
  const ready = { files: [] };
  const cases = [
    ['indexing, then ready, one bump', { index: 'indexing' }, { index: 'ready', version: 4 }, 3, ready, true],
    ['two bumps: a file moved as well', { index: 'indexing' }, { index: 'ready', version: 5 }, 3, ready, false],
    ['ready before: an edit or a commit', { index: 'ready' }, { index: 'ready', version: 4 }, 3, ready, false],
    ['still indexing', { index: 'indexing' }, { index: 'indexing', version: 4 }, 3, ready, false],
    ['the changes came back while it indexed', { index: 'indexing' }, { index: 'ready', version: 4 }, 3, { indexing: true }, false],
    ['no changes read yet', { index: 'indexing' }, { index: 'ready', version: 4 }, 3, null, false],
    ['the first poll of the project', {}, { index: 'ready', version: 4 }, 3, ready, false],
  ];
  for (const [name, prev, st, was, changes, want] of cases) assert.strictEqual(u.indexedOnly(prev, st, was, changes), want, name);
});
