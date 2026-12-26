// Tests for web/paneutil.js, the one pane anatomy's markup: the state glyphs, the high-level visuals
// (outcome bar and label line, progress bar, check chip, change-size bar, convergence head, spark),
// the parts of a pane, its states, and the keys of the shared row. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/paneutil.js');

const count = (html, re) => (html.match(re) || []).length;

test('a state has one glyph and one word, and an unknown state is open', () => {
  assert.match(u.glyph('ok'), /^<i class="pa-g" data-st="ok" title="Done, verified, passing"><svg/);
  assert.match(u.glyph('fail'), /data-st="fail" title="Failed"><svg/);
  assert.strictEqual(u.glyph('run'), '<i class="pa-g" data-st="run" title="The agent is on it"><b></b></i>');
  assert.strictEqual(u.glyph('bogus', ''), '<i class="pa-g" data-st="open"><b></b></i>');
  assert.strictEqual(u.glyph('none'), '<i class="pa-g" data-st="none"></i>');
  assert.deepStrictEqual(u.STATES.filter(s => s !== 'none').filter(s => !u.STATE_WORDS[s]), []);
});

test('the outcome bar: a part per count, none for zero, its width on the list\'s scale', () => {
  const parts = [['ok', 6, 'fixed'], ['rp', 1, 'replied'], ['skp', 0, 'skipped'], ['open', 1, 'open']];
  const bar = u.stack(parts);
  assert.strictEqual(count(bar, /<i class=/g), 3);
  assert.match(bar, /<i class="ok" style="flex:6"><\/i><i class="rp" style="flex:1"><\/i><i class="open" style="flex:1"><\/i>/);
  assert.match(bar, /style="width:100%"/);
  assert.match(bar, /aria-label="6 fixed, 1 replied, 1 open"/);
  assert.match(u.stack(parts, { of: 16 }), /style="width:50%"/);
  assert.match(u.stack([['ok', 1]], { of: 1000 }), /style="width:4%"/);
  assert.match(u.stack(parts, { small: true, width: '56px' }), /^<span class="pa-stack s" style="width:56px"/);
  assert.strictEqual(u.total(parts), 8);
});

test('the outcome bar is never alone: the label line says glyph, count and word', () => {
  const html = u.tally([['ok', 1, 'pass'], ['fail', 1, 'fail'], ['run', 1, 'checking'], ['open', 1, 'not yet']]);
  assert.match(html, /^<div class="pa-tally"><span class="pa-stack"/);
  assert.strictEqual(count(html, /<b>1<\/b>/g), 4);
  for (const w of ['pass', 'fail', 'checking', 'not yet']) assert.ok(html.includes(`</b> ${w}</span>`), w);
  assert.strictEqual(u.tally([['ok', 0, 'pass']]), '');
  assert.strictEqual(u.tally([['mystery', 3, 'x']]), '');
});

test('the progress bar has one segment per item, each naming its item', () => {
  const html = u.seg([{ id: 'R-01', state: 'ok' }, { id: 'R-02', state: 'run', tip: 'R-02 · checking' }, { state: 'nope' }]);
  assert.strictEqual(count(html, /class="tp-segi"/g), 3);
  assert.match(html, /data-st="run" data-pa-seg="R-02" title="R-02 · checking"/);
  assert.match(html, /<i class="tp-segi" data-st="open"><\/i><\/span>$/);
});

test('the check chip, the change-size bar and the spark', () => {
  assert.match(u.ck('fail', 'lint'), /^<span class="pa-ck" data-st="fail"><i class="pa-g" data-st="fail">.*lint<\/span>$/);
  assert.match(u.ck('ok', '<go test>'), /&lt;go test&gt;<\/span>$/);
  const d = u.diff(38, 5, { of: 86, width: 120, files: 3 });
  assert.match(d, /style="width:60px"/);
  assert.match(d, /<i style="flex:38"><\/i><i class="rm" style="flex:5"><\/i>/);
  assert.match(d, /<span class="pa-stat">\+38 −5 · 3 files<\/span>$/);
  assert.match(u.diff(0, 0, { of: 10 }), /style="width:0px"/);
  assert.match(u.spark('5 in', [['ok', 3], ['open', 2]], '3 done'), /^<span class="pa-spark"><span>5 in<\/span><span class="pa-stack s" style="width:56px".*<span>3 done<\/span><\/span>$/);
});

test('the convergence head: a column per round on one scale, the live one blue, the trend in a word', () => {
  const html = u.conv([{ label: 'R1', n: 8 }, { label: 'R2', n: 5 }, { label: 'R3', n: 2, live: true }]);
  assert.match(html, /<em>8<\/em><i style="height:24px"><\/i><u>R1<\/u>/);
  assert.match(html, /<em>5<\/em><i style="height:15px"><\/i><u>R2<\/u>/);
  assert.match(html, /<em>2<\/em><i class="run" style="height:6px"><\/i><u>R3<\/u>/);
  assert.match(html, /<div><b>Converging<\/b><br>−6 since R1<\/div>/);
  assert.strictEqual(u.convWord([2, 5]), 'growing');
  assert.strictEqual(u.convWord([3, 1, 3]), 'steady');
  assert.strictEqual(u.convWord([3]), '');
});

test('the pane head: a name with the filled caret is a menu button, a state word carries its tone', () => {
  const html = u.head({ key: 'QA 2', ui: true, menu: true, act: 'run', chip: 'sandbox', status: 'Running · 2 of 4', tone: 'prog', right: u.age('3m') });
  assert.match(html, /^<div class="tp-head"><button class="tp-key ui" data-pa="run" aria-haspopup="menu" aria-expanded="false">/);
  assert.match(html, /<span class="tp-chip" title="sandbox">sandbox<\/span><span class="tp-status" data-tone="prog">Running · 2 of 4<\/span><span class="tp-sp"><\/span><span class="pa-age">3m<\/span><\/div>$/);
  assert.match(u.head({ key: 'export-plan.md' }), /^<div class="tp-head"><span class="tp-key"><span class="pa-keyt">export-plan\.md<\/span><\/span><span class="tp-sp">/);
  assert.strictEqual(u.age('14m ago', { stale: true }), '<span class="pa-age stale">read 14m ago</span>');
  assert.strictEqual(u.age(''), '');
});

test('tabs, the toolbar and its chips folding into one Filter menu', () => {
  const tabs = u.tabs([{ id: 'criteria', label: 'Criteria', count: 4, on: true }, { id: 'report', label: 'Report' }]);
  assert.match(tabs, /<button class="tp-tab" role="tab" data-pa-tab="criteria" aria-selected="true" tabindex="0">Criteria<span class="tp-c">4<\/span><\/button>/);
  assert.match(tabs, /data-pa-tab="report" aria-selected="false" tabindex="-1">Report<\/button>/);
  const bar = u.bar({ chips: [{ id: 'all', label: 'All', count: 4, on: true }, { id: 'pairs', label: 'Pairs', count: 1 }], search: { placeholder: 'Filter by state' } });
  assert.strictEqual(count(bar, /data-pa-fc=/g), 2);
  assert.match(bar, /<button class="pa-fc pa-fcm" data-pa="filters" aria-haspopup="menu" aria-expanded="false" title="Filter">All</);
  assert.match(bar, /data-pa="search-field" placeholder="Filter by state"/);
  assert.ok(!bar.includes('data-search'), 'the field shows only once asked for');
  assert.match(u.bar({ chips: [], search: { value: 'csv' } }), /^<div class="pa-bar" data-search>/);
  assert.ok(!u.bar({ chips: [{ id: 'a', label: 'A' }] }).includes('pa-fcm'), 'one chip needs no menu');
});

test('the one row: one line that opens in place', () => {
  const shut = u.row({ id: 'R-02', st: 'fail', label: 'R-02', text: 'The file holds <the> invoices', ev: 'fail', evTone: 'fail', detail: '<p>why</p>' });
  assert.match(shut, /^<div class="pa-row" data-st="fail" data-id="R-02"><button class="tp-cr" data-pa="row" aria-expanded="false">/);
  assert.match(shut, /<span class="tp-id">R-02<\/span><span class="tp-tx wclip">The file holds &lt;the&gt; invoices<\/span><span class="tp-ev" data-st="fail">fail<\/span><\/button><\/div>$/);
  const open = u.row({ id: 'R-02', st: 'fail', text: 'x', open: true, detail: '<p>why</p>', data: { kind: 'crit' } });
  assert.match(open, /data-id="R-02" data-kind="crit" data-open>/);
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /<div class="tp-crx"><p>why<\/p><\/div><\/div>$/);
});

test('the media row, key and value, the fold line and the back line', () => {
  const mr = u.mediaRow({ thumbs: '<i></i>', one: true, name: 'invoices overview', meta: '<span>After</span>', comments: 2, sel: true, data: { name: 'a.png' }, cls: 'x' });
  assert.match(mr, /^<div class="pa-mr x sel" role="button" tabindex="-1" data-name="a\.png"><span class="th one"><i><\/i><\/span>/);
  assert.match(mr, /<span>invoices overview<\/span><span class="pa-cmt"><svg.*<\/svg>2<\/span><\/span><span class="l2"><span>After<\/span><\/span><\/span><\/div>$/);
  assert.strictEqual(u.kv('Ran', '2d ago', { mono: true }), '<div class="pa-kv"><span class="k">Ran</span><span class="v mono">2d ago</span></div>');
  // W118a: clip cuts the value as wordclip.js cuts a path or an identifier
  assert.strictEqual(u.kv('Folder', '~/ws/ACME-12', { mono: true, clip: 'path' }), '<div class="pa-kv"><span class="k">Folder</span><span class="v mono wclip wclip-path">~/ws/ACME-12</span></div>');
  assert.match(u.fold('Findings', '0', { open: true, body: 'none' }), /^<details class="tp-fold pa-fold" open><summary><svg class="pa-ic tp-ic".*<b>Findings<\/b><span class="m">0<\/span><\/summary><div class="tp-folded">none<\/div><\/details>$/);
  const crumb = u.crumb({ back: 'Captures', name: 'invoices overview', pos: '2 of 4' });
  assert.match(crumb, /<button class="bk" data-pa="back" title="Back to Captures \(Esc\)">/);
  assert.match(crumb, /<span class="pa-q">2 of 4<\/span><button class="pa-ib hit" data-pa="prev"/);
  assert.ok(!u.crumb({ nav: false }).includes('data-pa="next"'));
});

test('the states: an empty that teaches, a first load, an error over stale content', () => {
  const empty = u.empty({ title: 'No QA yet', rows: [{ icon: 'bot', text: 'The agent runs QA' }, { key: '↵', text: 'Opens a capture' }], action: u.btn('Run QA now', { act: 'run' }), foot: 'One dim sentence.' });
  assert.match(empty, /^<div class="pa-empty"><div class="eh">No QA yet<\/div>/);
  assert.strictEqual(count(empty, /class="tr"/g), 2);
  assert.match(empty, /<span class="tk"><kbd>↵<\/kbd><\/span><span>Opens a capture<\/span>/);
  assert.match(empty, /<button class="tp-btn" data-pa="run">Run QA now<\/button>/);
  assert.match(empty, /<p class="tnote">One dim sentence\.<\/p><\/div>$/);
  assert.strictEqual(count(u.skeleton(6), /class="pa-sk"/g), 6);
  const err = u.err({ title: 'GitHub did not answer', why: 'gh: rate limit', actions: u.btn('Try again') + u.btn('Copy error', { quiet: true }) });
  assert.match(err, /^<div class="pa-err" role="alert">/);
  assert.match(err, /<b>GitHub did not answer<\/b><\/div><div class="why">gh: rate limit<\/div>/);
  assert.match(err, /<button class="tp-btn tp-quiet">Copy error<\/button>/);
});

test('no builder makes an orange or a refresh control', () => {
  const all = [u.head({ key: 'k', menu: true }), u.bar({ chips: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], search: {} }), u.empty({ title: 't', action: u.btn('Go') }), u.err({ title: 't', actions: u.btn('Try again') })].join('');
  assert.ok(!/primary|refresh/i.test(all));
  const css = fs.readFileSync(path.join(__dirname, '..', 'web', 'pane.css'), 'utf8');
  assert.ok(!/\.tp-btn[^{]*\{[^}]*var\(--you\)/.test(css), 'a pane button is grey');
});

test('no pane formats a time by itself', () => {
  const files = ['ticketpane.js', 'prs.js', 'env.js', 'artifacts.js', 'changes.js', 'plan.js', 'rounds.js', 'comments.js'];
  const own = /new Date\([^)]*\)\.toLocale(Date|Time)?String|ctx\.time\(|dashutil\.ago\(/;
  const found = files.filter(f => own.test(fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8')));
  assert.deepStrictEqual(found, []);
});

test('the keys of the shared row', () => {
  const key = (k, mods = {}) => u.rowKey({ key: k, ...mods });
  assert.deepStrictEqual(['j', 'k', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape', '[', ']', '/'].map(k => key(k)),
    ['next', 'prev', 'next', 'prev', 'first', 'last', 'open', 'open', 'close', 'prevTab', 'nextTab', 'filter']);
  assert.strictEqual(key('Enter', { metaKey: true }), 'action');
  assert.strictEqual(key('Enter', { ctrlKey: true }), 'action');
  assert.strictEqual(key('F10', { shiftKey: true }), 'menu');
  assert.strictEqual(key('r'), '', 'no refresh key');
  assert.strictEqual(key('j', { altKey: true }), '');
  assert.strictEqual(key('j', { metaKey: true }), '');
  assert.strictEqual(u.rowKey({ key: 'j' }, { field: true }), '', 'a field keeps its letters');
  assert.strictEqual(u.rowKey({ key: 'Escape' }, { field: true }), 'close');
});

test('a step over the rows clamps, and the tabs wrap', () => {
  assert.strictEqual(u.move(4, 1, 'next'), 2);
  assert.strictEqual(u.move(4, 3, 'next'), 3);
  assert.strictEqual(u.move(4, 0, 'prev'), 0);
  assert.strictEqual(u.move(4, -1, 'next'), 0);
  assert.strictEqual(u.move(4, -1, 'prev'), 3);
  assert.strictEqual(u.move(4, 2, 'first'), 0);
  assert.strictEqual(u.move(4, 0, 'last'), 3);
  assert.strictEqual(u.move(0, 0, 'next'), -1);
  const ids = ['criteria', 'gallery', 'report'];
  assert.strictEqual(u.tabStep(ids, 'criteria', 1), 'gallery');
  assert.strictEqual(u.tabStep(ids, 'criteria', -1), 'report');
  assert.strictEqual(u.tabStep(ids, 'report', 1), 'criteria');
  assert.strictEqual(u.tabStep([], 'x', 1), '');
});

test('index.html loads the anatomy before the panes that draw with it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const at = name => html.indexOf(`<script src="${name}"></script>`);
  assert.ok(at('paneutil.js') > 0 && at('paneutil.js') < at('pane.js') && at('pane.js') < at('artifacts.js'));
  assert.ok(at('ctxmenu.js') < at('pane.js'), 'the row menu is CB.menu');
  assert.ok(html.indexOf('href="ticketpane.css"') < html.indexOf('href="pane.css"'));
});

// ---- pa-drill and the shared comment row (D42)

test('a detail pushes over its list in one column and stands beside it where the tier has columns', () => {
  assert.deepStrictEqual([u.drillMode(404), u.drillMode(759), u.drillMode(760), u.drillMode(480, 247), u.drillMode(479, 247), u.drillMode(404, 247), u.drillMode(600, 800)], ['push', 'push', 'split', 'split', 'push', 'push', 'push']);
});

test('← and → step to the item before and after, and stop at the ends', () => {
  const ids = ['1', '2', '3'];
  assert.deepStrictEqual([u.drillStep(ids, '2', 1), u.drillStep(ids, '2', -1), u.drillStep(ids, '3', 1), u.drillStep(ids, '1', -1), u.drillStep(ids, '9', 1)], ['3', '1', '', '', '']);
  assert.deepStrictEqual(u.drillPos(ids, '2'), { at: 2, n: 3, prev: true, next: true, text: '2 of 3' });
  assert.deepStrictEqual(u.drillPos(ids, '3'), { at: 3, n: 3, prev: true, next: false, text: '3 of 3' });
  assert.strictEqual(u.drillPos([], 'x'), null);
});

test('the drill keeps the list\'s scroll and cursor for back, and each item\'s view and scroll', () => {
  let s = u.drillReduce(undefined, { type: 'items', ids: ['1', '2'] });
  assert.deepStrictEqual(s, { open: '', auto: false, mode: 'push', list: { scroll: 0, cursor: '' }, memo: {} });
  s = u.drillReduce(s, { type: 'open', id: '1', scroll: 40, view: 'checks' });
  assert.deepStrictEqual(s, { open: '1', auto: false, mode: 'push', list: { scroll: 40, cursor: '1' }, memo: { 1: { view: 'checks', scroll: 0 } } });
  s = u.drillReduce(u.drillReduce(s, { type: 'view', view: 'note' }), { type: 'scroll', scroll: 12 });
  assert.deepStrictEqual(s.memo, { 1: { view: 'note', scroll: 12 } });
  s = u.drillReduce(s, { type: 'step', id: '2' });
  assert.deepStrictEqual([s.open, s.list, s.memo[2]], ['2', { scroll: 40, cursor: '2' }, { view: 'note', scroll: 0 }], 'a step keeps the view chip and moves the cursor back lands on');
  s = u.drillReduce(s, { type: 'step', id: '1' });
  assert.deepStrictEqual([s.open, s.memo[1]], ['1', { view: 'note', scroll: 12 }], 'an item seen before comes back as it was left');
  assert.strictEqual(u.drillReduce(s, { type: 'items', ids: ['2'] }).open, '', 'an item that is gone closes its detail');
  s = u.drillReduce(s, { type: 'close' });
  assert.deepStrictEqual([s.open, s.list], ['', { scroll: 40, cursor: '1' }]);
  const split = u.drillReduce(u.drillReduce(s, { type: 'mode', mode: 'split' }), { type: 'open', id: '2', auto: true });
  assert.deepStrictEqual([split.open, split.auto, split.mode], ['2', true, 'split']);
});

test('the back line names where back goes, the item and its place, its arrows off at the ends', () => {
  const html = u.drillCrumb({ back: 'Rounds', name: 'Round 2', pos: u.drillPos(['1', '2'], '2') });
  assert.match(html, /^<div class="pa-crumb"><button class="bk" data-pa-drill="back" title="Back to Rounds \(Esc\)">/);
  assert.match(html, /<span class="nm" title="Round 2">Round 2<\/span><span class="pa-q">2 of 2<\/span>/);
  assert.match(html, /data-pa-drill="prev" title="The one before \(←\)" aria-label="The one before \(←\)">/);
  assert.match(html, /data-pa-drill="next" title="The one after \(→\)" aria-label="The one after \(→\)" disabled>/);
});

test('the view chips mark the one shown and a failing one, and the small convergence lights one column', () => {
  const chips = u.drillChips([{ id: 'note', label: 'Note', on: true }, { id: 'checks', label: 'Checks', count: 3, st: 'fail' }]);
  assert.match(chips, /<button class="pa-fc" data-pa-dv="note" aria-pressed="true">Note<\/button>/);
  assert.match(chips, /<button class="pa-fc" data-pa-dv="checks" aria-pressed="false"><i class="pa-g" data-st="fail">.*<\/i>Checks<em>3<\/em><\/button>/);
  assert.strictEqual(u.convMini([{ id: '1', label: 'R1', n: 4, of: 4 }, { id: '2', label: 'R2', n: 2, of: 4, cur: true }]),
    '<span class="pa-conv pa-conv-mini" role="img" aria-label="R1: 4, R2: 2"><span><em>4</em><i style="height:20px"></i><u>R1</u></span><span class="cur"><em>2</em><i style="height:10px"></i><u>R2</u></span></span>');
});

test('the shared comment row: its glyph, place and words, its ⋯, and what it opens to in place', () => {
  const shut = u.commentRow({ id: 'c<1', st: 'draft', place: 'store.go:12', text: 'Retry <on> 503', word: 'edited' });
  assert.match(shut, /^<div class="pa-row pa-cr" data-st="draft" data-id="c&lt;1"><button class="tp-cr" data-pa="row" aria-expanded="false">/);
  assert.match(shut, /<span class="pa-pl" title="store.go:12"><span class="f">store.go<\/span><span class="n">:12<\/span><\/span><span class="tp-tx wclip">Retry &lt;on&gt; 503<\/span>/);
  assert.match(shut, /<button class="pa-ib pa-more hit" data-pa="more" tabindex="-1" aria-haspopup="menu"/);
  assert.ok(!shut.includes('tp-crx'));
  const open = u.commentRow({ id: 'c1', st: 'you', place: 'a.go:1', text: 't', open: true, detail: '<p>why</p>', menu: false });
  assert.match(open, /data-open><button class="tp-cr" data-pa="row" aria-expanded="true">/);
  assert.match(open, /<div class="tp-crx"><p>why<\/p><\/div><\/div>$/);
  assert.ok(!open.includes('pa-more'));
});

test('the reply box, the code line and the round line', () => {
  assert.strictEqual(u.replyBox({}), '<button class="pa-rbox" data-pa="reply">Reply…<kbd>R</kbd></button>');
  assert.match(u.replyBox({ editing: true }), /^<div class="pa-rbox on"><textarea data-pa="reply-field" rows="2" placeholder="Reply…"/);
  assert.strictEqual(u.codeLine('12', 'x := 1 < 2'), '<div class="pa-snb"><span class="ln">12</span><code>x := 1 &lt; 2</code></div>');
  const fold = u.foldLine({ id: 'r2', st: 'ok', label: 'Round 2', meta: 'sent 09:02', right: '<i>bar</i>', open: true, body: 'ROWS' });
  assert.match(fold, /^<details class="tp-fold pa-fold pa-rf" open data-fold="r2"><summary>/);
  assert.match(fold, /<b>Round 2<\/b><span class="m wclip wclip-gone" title="sent 09:02">sent 09:02<\/span><span class="pa-sp"><\/span><i>bar<\/i><\/summary><div class="pa-rfb">ROWS<\/div><\/details>$/);
  assert.match(u.foldLine({ id: 'r1', label: 'Round 1', dim: true }), /^<details class="tp-fold pa-fold pa-rf dim" data-fold="r1">/);
  // w123d: its tip is the line's tooltip, which keeps the summary's words when it gives way (wclip-gone)
  assert.match(u.foldLine({ id: 'r3', label: 'Round 3', meta: 'sent <09:02>', tip: 'sent <09:02>' }), /<summary title="sent &lt;09:02&gt;">/);
  // the hint's shortcut, for a screen reader (walkthrough #11)
  assert.match(u.foldLine({ id: 'r3', label: 'Round 3', keys: 'Meta+Enter' }), /<summary aria-keyshortcuts="Meta\+Enter">/);
});

// pa-scale (D43)
test('tierOf: the tier of a pane from its own width and height', () => {
  const P = require('../web/paneutil.js');
  assert.deepStrictEqual([[380, 800], [420, 800], [421, 800], [600, 800], [421, 300], [479, 247], [480, 247], [600, 300], [759, 300], [760, 300], [962, 247], [760, 419], [760, 420], [1302, 800], [0, 0], [NaN, 500], [404, 247], ['900', '500']].map(([w, h]) => P.tierOf(w, h)),
    ['narrow', 'narrow', 'medium', 'medium', 'medium', 'medium', 'short', 'short', 'short', 'short', 'short', 'short', 'wide', 'wide', 'narrow', 'narrow', 'narrow', 'wide']);
  assert.deepStrictEqual(P.TIERS.map(P.colsAt), [false, false, true, true]);
  assert.deepStrictEqual([1099, 1100, 1302].map(P.ctxAt), [false, true, true]);
});
test('summary: a pane registers its collapsed line, summaryOf answers it', () => {
  const P = require('../web/paneutil.js');
  P.summary('t-prs', d => `${d.n} PRs · CI ${d.ok}/${d.all}`);
  assert.strictEqual(P.summaryOf('t-prs', { n: 2, ok: 3, all: 4 }), '2 PRs · CI 3/4');
  assert.strictEqual(P.summaryOf('t-none'), '');
  P.summary('t-bad', () => { throw new Error('x'); });
  assert.strictEqual(P.summaryOf('t-bad'), '');
  P.summary('t-empty', () => null);
  assert.strictEqual(P.summaryOf('t-empty'), '');
  P.summary('t-long', () => 'Round 12 · 13 of 25 comments fixed');
  assert.strictEqual(P.summaryOf('t-long'), 'Round 12 · 13 of 25 com…');
  assert.ok(P.summaryOf('t-long').length <= P.SUMMARY_MAX);
  P.summary('t-prs', null);
  assert.strictEqual(P.summaryOf('t-prs', { n: 1 }), '');
});
test('collapsedLine: the name, then the summary, the name said once', () => {
  const P = require('../web/paneutil.js');
  assert.deepStrictEqual([['Plan', 'Plan · 4 comments'], ['Changes', '2 of 10 reviewed'], ['QA', 'QA 2 · 4/4 pass'], ['Find', ''], ['', 'e1 ready']].map(([t, l]) => P.collapsedLine(t, l)),
    ['Plan · 4 comments', 'Changes · 2 of 10 reviewed', 'QA 2 · 4/4 pass', 'Find', 'e1 ready']);
});

// Every pane's stylesheet takes its tiers from paneutil.TIER: a `@container pane` query with another
// number, or one that reads the height without the low width floor, is a layout the script's tier
// does not know (a docked-bottom pane 480 wide once stacked its tabs over a list with no height).
test('every `@container pane` query in web/*.css uses paneutil.TIER\'s numbers, and a low query its width floor', () => {
  const fs = require('node:fs'), path = require('node:path');
  const P = require('../web/paneutil.js'), dir = path.join(__dirname, '..', 'web');
  const FINE = new Set([300, 339, 340]); // a toolbar's and a thumb's own folds, below narrow
  const OWN = { 'changespane.css': [229, 279, 319, 399, 459], 'prs.css': [400] }; // a head's own folds
  const tiers = new Set([P.TIER.narrow, P.TIER.low, P.TIER.cols, P.TIER.ctx, P.TIER.tall]);
  const bad = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.css'))) {
    for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/@container pane ([^{]+)\{/g)) {
      const q = m[1].trim();
      for (const n of q.matchAll(/(\d+(?:\.\d+)?)px/g)) { const v = Math.ceil(+n[1]); if (!tiers.has(v) && !FINE.has(v) && !(OWN[f] || []).includes(v)) bad.push(`${f}: ${q}: ${n[1]}px`); }
      if (/height/.test(q) && /max-height/.test(q) && !q.includes(`min-width: ${P.TIER.low}px`)) bad.push(`${f}: ${q}: a low query without (min-width: ${P.TIER.low}px)`);
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('when: one time format for every pane', () => {
  const P = require('../web/paneutil.js');
  const now = new Date(2026, 11, 18, 5, 0, 0);
  const at = (d, h, m) => new Date(2026, 11, d, h, m, 0);
  assert.deepStrictEqual([new Date(2026, 11, 18, 4, 59, 30), at(18, 4, 38), at(18, 2, 0), at(17, 4, 20), at(12, 9, 5), at(10, 9, 0), new Date(2025, 5, 3), at(18, 5, 5), at(18, 9, 0), at(20, 5, 0), '', 'nope'].map(t => P.when(t, now)),
    ['now', '22m ago', '3h ago', 'Thu 04:20', 'Sat 09:05', 'Dec 10', 'Jun 3 2025', 'in 5m', 'in 4h', 'in 2d', '', '']);
  // W65-3: one full stamp, 24-hour, the year once it is another; whenTip is it; clock its time
  assert.deepStrictEqual([P.stamp(at(17, 23, 20), now), P.stamp(at(18, 14, 19), now), P.stamp(new Date(2025, 11, 18, 2, 5), now), P.stamp('', now), P.stamp('nope', now)],
    ['Dec 17, 23:20', 'Dec 18, 14:19', 'Dec 18 2025, 02:05', '', '']);
  assert.strictEqual(P.whenTip(at(17, 23, 20)), P.stamp(at(17, 23, 20)));
  assert.deepStrictEqual([P.clock(at(18, 14, 19)), P.clock(at(18, 0, 5)), P.clock('')], ['14:19', '00:05', '']);
  for (const [ms, want] of [
    [0, ''], [-5, ''], [40000, '40s'], [59999, '59s'], [90000, '1m'], [19 * 60000 + 50000, '19m'], [2 * 3600000, '2h'],
    // floored, days from 48h as a bare age is (TB9)
    [36 * 3600000, '36h'], [47.9 * 3600000, '47h'], [49 * 3600000, '2d'], [3 * 86400000, '3d'],
  ]) assert.strictEqual(P.took(ms), want, String(ms));
});

test('leadLine: the row leads with the words, the tag is apart', () => {
  const cases = [
    ['Bot: **Blocking** · support (also architect, engineer)\n\n#### Perceived Problem\nThe alert says nothing an operator can act on.', 'The alert says nothing an operator can act on.', 'Blocking · support (also architect, engineer)'],
    ['Bot: **Disagreement** · rules (worker .claude/rules/testing.md)\nTable-driven tests are the rule here.', 'Table-driven tests are the rule here.', 'Disagreement · rules (worker .claude/rules/testing.md)'],
    ['Bot: **Disagreement** · hunt: contracts\nThe caller passes nil.', 'The caller passes nil.', 'Disagreement · hunt: contracts'],
    ['Bot: Disagreement · edge-case-hunt · contracts (weak assertion)\n#### Why\nThe test asserts only the length.', 'The test asserts only the length.', 'Disagreement · edge-case-hunt · contracts (weak assertion)'],
    ['**Disagreement · evidence**\nCite the right lines.', 'Cite the right lines.', 'Disagreement · evidence'],
    ['Bot: Blocking · rules\nThe guard is missing.', 'The guard is missing.', 'Blocking · rules'],
    ['Bot: Disagreement · product', 'Bot: Disagreement · product', ''],
    ['bOT: Blocking · rules', 'bOT: Blocking · rules', ''],
    ['## Looks wrong', 'Looks wrong', ''],
    ['Retry · then give up.\nSecond line.', 'Retry · then give up. Second line.', ''],
    ['Link it\nfrom Reports?', 'Link it from Reports?', ''],
    ['nit: rename this\nplease', 'Rename this please', ''],
    ['Blocking: the retry never stops', 'The retry never stops', ''],
    ['Use `http.MaxBytesReader`? **No** body [here](http://x/y).', 'Use http.MaxBytesReader? No body here.', ''],
    ['```go\nx := 1\n```\nthe guard is missing', 'The guard is missing', ''],
    ['`exportColumns` reads as a verb', 'exportColumns reads as a verb', ''],
    ['| a | b |\n|---|---|\n| 1 | 2 |', 'A · b', ''],
    ['- first point\n- second point', 'First point', ''],
    ['a * b * c, not *this*', 'A * b * c, not this', ''],
    ['sAI: **Blocking** · rules\n\n```go\n\n  return fmt.Errorf("x: %w", err)\n```', 'return fmt.Errorf("x: %w", err)', 'Blocking · rules'],
    ['sAI: Blocking · rules\n```suggestion\nreturn nil\n```', 'Suggested change: return nil', 'Blocking · rules'],
    ['sAI: Blocking · rules\n```suggestion\n```', 'Suggests removing these lines', 'Blocking · rules'],
    ['sAI: Blocking · rules\n```\n```', 'Code suggestion', 'Blocking · rules'],
    ['sAI: Blocking · rules\n~~~yaml\nretries: 3\n~~~', 'retries: 3', 'Blocking · rules'],
    ['sAI:\n\n```go\nx := 1\n```', 'x := 1', ''],
    ['```suggestion\nreturn nil\n```', 'Suggested change: return nil', ''],
    ['sAI: Blocking · rules\n#### Fix\n```go\nx := 1\n```', 'Fix', 'Blocking · rules'],
    ['', '', ''],
  ];
  for (const [body, text, tag] of cases) assert.deepStrictEqual((({ text: t, tag: g }) => ({ text: t, tag: g }))(u.leadLine(body)), { text, tag }, JSON.stringify(body));
  assert.strictEqual(u.leadLine('nit: rename this\nplease').raw, 'rename this please');
  const long = u.leadLine('word '.repeat(60));
  assert.deepStrictEqual([long.raw.length, long.raw.endsWith('…')], [200, true]);
});

test('placeCols: the place column is its longest place, 8 to 44 characters; 17 with none', () => {
  assert.deepStrictEqual([u.placeCols(['store.go:7', 'alerts-config.yaml:120']), u.placeCols([]), u.placeCols(['x'.repeat(56) + ':120']), u.placeCols(['a:1'])], [22, 17, 44, 8]);
  assert.strictEqual(u.commentRow({ place: 'alerts-config.yaml:120', text: 'x' }).includes('<span class="pa-pl" title="alerts-config.yaml:120"><span class="f"><span class="fh">alerts-confi</span><span class="ft">g.yaml</span></span><span class="n">:120</span></span>'), true);
});

test('placeCell: a long name gives way in its middle, its last 6 characters and line number kept whole', () => {
  const cell = place => { const m = /<span class="pa-pl"[^>]*>(.*)<\/span><span class="tp-tx wclip">/.exec(u.commentRow({ place, text: 'x' })); return m ? m[1] : ''; };
  const cases = [
    ['en.ts:8801', '<span class="f">en.ts</span><span class="n">:8801</span>'],
    ['handler.go:5', '<span class="f"><span class="fh">hand</span><span class="ft">ler.go</span></span><span class="n">:5</span>'],
    ['store.go:7', '<span class="f">store.go</span><span class="n">:7</span>'],
    ['account_graph.go:572', '<span class="f"><span class="fh">account_gr</span><span class="ft">aph.go</span></span><span class="n">:572</span>'],
    ['retarget_test.go:13-20', '<span class="f"><span class="fh">retarget_t</span><span class="ft">est.go</span></span><span class="n">:13-20</span>'],
    ['plan § Approach', '<span class="f fw"><span class="fh">plan §</span><span class="ft">&nbsp;Approach</span></span>'],
    ['shot.png', '<span class="f">shot.png</span>'],
    // a heading: between words, both halves 4 characters or more, else cut at its end
    ['Build and deploy', '<span class="f fw"><span class="fh">Build and</span><span class="ft">&nbsp;deploy</span></span>'],
    ['Criteria › R-03', '<span class="f fw"><span class="fh">Criteria ›</span><span class="ft">&nbsp;R-03</span></span>'],
    ['Recommendation', '<span class="f">Recommendation</span>'],
    ['Review level', '<span class="f fw"><span class="fh">Review</span><span class="ft">&nbsp;level</span></span>'],
    ['How to see it on dev', '<span class="f">How to see it on dev</span>'],
    ['Changes (api)', '<span class="f fw"><span class="fh">Changes</span><span class="ft">&nbsp;(api)</span></span>'],
    ['Out of a very_long_identifier_word', '<span class="f">Out of a very_long_identifier_word</span>'],
    ['after_export.webm', '<span class="f"><span class="fh">after_expor</span><span class="ft">t.webm</span></span>'],
  ];
  for (const [place, want] of cases) assert.strictEqual(cell(place), want, place);
});

test('placeSplits: files of a list that begin alike give way in what they share, so they never read alike (a3-64)', () => {
  const places = ['service_m365_group_site_test.go:1', 'service_m365_test.go:1', 'handler.go:5', 'Build and deploy', 'service_m365_test.go:9'];
  const sp = u.placeSplits(places);
  assert.deepStrictEqual(places.map(p => sp.get(p)), [13, 13, 0, 0, 13]);
  const cell = (place, shared) => { const m = /<span class="pa-pl"[^>]*>(.*)<\/span><span class="tp-tx wclip">/.exec(u.commentRow({ place, shared, text: 'x' })); return m ? m[1] : ''; };
  const cases = [
    ['service_m365_group_site_test.go:1', 13, '<span class="f fd"><span class="fh">service_m365_</span><span class="ft"><span>group_site_test.go</span></span></span><span class="n">:1</span>'],
    ['service_m365_test.go:1', 13, '<span class="f fd"><span class="fh">service_m365_</span><span class="ft"><span>test.go</span></span></span><span class="n">:1</span>'],
    // little shared (4 or fewer), or all but the tail: the name's own cut, its last 6 kept
    ['account_graph.go:572', 3, '<span class="f"><span class="fh">account_gr</span><span class="ft">aph.go</span></span><span class="n">:572</span>'],
    ['store_test.go:3', 9, '<span class="f"><span class="fh">store_t</span><span class="ft">est.go</span></span><span class="n">:3</span>'],
  ];
  for (const [place, shared, want] of cases) assert.strictEqual(cell(place, shared), want, place);
});

test('unprefixed: a card\'s body drops its writer\'s prefix on its tag line, nothing else', () => {
  const cases = [
    ['sAI: Disagreement · product\nThe export reads rows twice.', 'Disagreement · product\nThe export reads rows twice.'],
    ['Bot: Blocking · rules\nFix it.', 'Blocking · rules\nFix it.'],
    ['Note: the cache is cold here.', 'Note: the cache is cold here.'],
    ['TODO: Disagreement here', 'TODO: Disagreement here'],
    ['Disagreement · product\nWords.', 'Disagreement · product\nWords.'],
    ['', ''],
  ];
  for (const [body, want] of cases) assert.strictEqual(u.unprefixed(body), want, body);
});

test('tagChip: the category bold, the rest apart, the whole tag its tooltip; rows carry it after their words', () => {
  const chip = u.tagChip('Blocking · support (also architect)');
  assert.deepStrictEqual([chip.includes('<b>Blocking</b>'), chip.includes('<span class="r"> · support (also architect)</span>'), chip.includes('title="Blocking · support (also architect)"'), u.tagChip(''), u.tagChip('Blocking')],
    [true, true, true, '', '<span class="pa-tag" data-k="fail" title="Blocking" role="img" aria-label="Blocking"><i class="pa-tag-dot"></i><b>Blocking</b></span>']);
  for (const html of [u.commentRow({ text: 'The words', tag: 'Blocking · rules' }), u.row({ text: 'The words', tag: 'Blocking · rules' })]) assert.match(html, /<span class="tp-tx(?: wclip)?">The words<\/span><span class="pa-tag" data-k="fail" title="Blocking · rules" role="img" aria-label="Blocking · rules">/);
  assert.ok(!u.row({ text: 'x' }).includes('pa-tag'));
  // the dot's colour is the category's kind, by its first word: red for a blocker, grey for every
  // other kind (never yellow, which waits: Z6-19); any other is plain
  const kinds = [['Blocking', 'fail'], ['Bug', 'fail'], ['Disagreement', 'skp'], ['**Disagreement**', 'skp'], ['Concern', 'skp'], ['Risk', 'skp'], ['Question', 'skp'], ['Q', 'skp'], ['Nit', 'skp'], ['FYI', 'skp'], ['Praise', 'skp'], ['Point', 'open'], ['', 'open']];
  for (const [category, want] of kinds) assert.strictEqual(u.tagKind(category), want, category);
});

test('a tab may carry a state glyph', () => {
  const html = u.tabs([{ id: 'a', label: 'A', st: 'ok', stTip: 'Done' }, { id: 'b', label: 'B' }]), g = u.glyph('ok', 'Done');
  assert.deepStrictEqual([html.split(g).length - 1, count(html, /class="pa-g"/g), html.indexOf(g) > html.indexOf('data-pa-tab="a"'), html.indexOf(g + 'A') > 0, html.indexOf(g) < html.indexOf('data-pa-tab="b"')], [1, 1, true, true, true]);
});

test('a tab may carry its compact words, kept beside the whole ones for CB.pane.tabsFit', () => {
  const cases = [
    { item: { id: 'p', label: 'Pull requests', short: 'PRs', count: 7 }, want: ['<span data-s="PRs">Pull requests</span>', '<span class="tp-c">7</span>'] },
    { item: { id: 'm', label: 'Merge', count: '1 of 7', countShort: '1/7' }, want: ['>Merge<', '<span class="tp-c"><span data-s="1/7">1 of 7</span></span>'] },
    { item: { id: 'f', label: 'Feedback', count: 11 }, want: ['>Feedback<', '<span class="tp-c">11</span>'] },
    { item: { id: 's', label: 'Pull requests', short: 'PRs', st: 'you', stTip: '' }, want: ['<span class="tp-tl"><i class="pa-g" data-st="you"><b></b></i><span data-s="PRs">Pull requests</span></span>'] },
  ];
  for (const { item, want } of cases) {
    const html = u.tabs([item]);
    assert.deepStrictEqual(want.filter(w => !html.includes(w)), [], item.id);
  }
});

test('conv: the columns carry the counts; the words beside them only the trend and the change', () => {
  const P = require('../web/paneutil.js');
  const html = P.conv([35, 35, 28, 29, 39, 27, 23, 22].map((n, i) => ({ label: `R${i + 1}`, n, live: i === 7 })));
  assert.ok(!html.replace(/(aria-label|title)="[^"]*"/g, '').includes('→'), 'no arrow sentence beside the columns');
  assert.ok(html.includes('aria-label="35 → 35 → 28 → 29 → 39 → 27 → 23 → 22 comments"'));
  assert.ok(html.includes('<b>Converging</b>') && html.includes('−13 since R1'));
  assert.deepStrictEqual(P.convSays([5]), { word: '', delta: '' });
  assert.deepStrictEqual(P.convSays([5, 5]), { word: 'Steady', delta: '' });
  assert.deepStrictEqual(P.convSays([5, 9], { since: 'R1' }), { word: 'Growing', delta: '+4 since R1' });
});

test('answerOf: empty only once the server answered with nothing; unreachable is one sentence and Try again', () => {
  const P = require('../web/paneutil.js');
  const down = Object.assign(new TypeError('Failed to fetch'));
  assert.deepStrictEqual([{}, { answered: true }, { answered: true, rows: 3 }, { error: down }, { answered: true, rows: 3, error: down }, { error: new Error('500: boom') }].map(P.answerOf), ['loading', 'empty', 'ready', 'down', 'down', 'error']);
  assert.deepStrictEqual(['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'timed out'].map(m => P.unreached(new Error(m))), [true, true, true, true]);
  assert.strictEqual(P.unreached(new Error('404: no such plan')), false);
  const html = P.unreachable();
  assert.ok(html.includes(require('../web/connutil.js').WORDS.title.replace(/'/g, '&#39;')) && html.includes('Try again') && html.includes('data-pa="retry"') && !/fetch/i.test(html));
  assert.strictEqual(P.LOADING_AFTER, 300);
});

test('one answer state: what a wait shows, by its length', () => {
  const P = require('../web/paneutil.js');
  const stages = [[0, 'quiet'], [299, 'quiet'], [300, 'skeleton'], [2999, 'skeleton'], [3000, 'still'], [7999, 'still'], [8000, 'slow']];
  for (const [ms, want] of stages) assert.strictEqual(P.waitOf(ms), want, String(ms));
  assert.deepStrictEqual([P.LOADING_AFTER, P.WAIT.skeleton, P.WAIT.still, P.WAIT.slow], [300, 300, 3000, 8000]);
  assert.strictEqual(P.loading({ waited: 100 }), '');
  const sk = P.loading({ rows: 2, waited: 400 });
  assert.deepStrictEqual([count(sk, /class="pa-sk"/g), sk.includes('pa-still')], [2, false]);
  const still = P.loading({ waited: 3000 });
  assert.deepStrictEqual([count(still, /class="pa-sk"/g), still.includes('>Still loading…<'), still.includes('data-pa="retry"')], [4, true, false]);
  const slow = P.loading({ waited: 8000 });
  assert.deepStrictEqual([slow.includes('Still loading…'), count(slow, /data-pa="retry"/g), /data-pa="retry"[^>]*>Try again</.test(slow), slow.includes('title="Asks the server again now"')], [true, 1, true, true]);
  assert.ok(slow.includes('<div class="pa-still" role="status">'));
  const dots = P.loading({ rows: 4, waited: 400, kind: 'dot' });
  assert.deepStrictEqual([dots.includes('data-kind="dot"'), count(dots, /<i><\/i>/g), dots.includes('pa-sk"')], [true, 4, false]);
  assert.strictEqual(P.skeleton(3), P.skeleton(3, {}), 'the default skeleton is unchanged');
});

test('a long job\'s clock (the loading standard): nothing under JOB.clockAfter, then minutes and seconds', () => {
  const at = [0, 9999, 10000, 42000, 59999, 60000, 61000, 754000].map(u.jobClock);
  assert.deepStrictEqual([u.JOB.clockAfter, at], [10000, ['', '', '0:10', '0:42', '0:59', '1:00', '1:01', '12:34']]);
});

test('a skeleton drawn at once waits out the first quarter of --motion-wait (data-late); one drawn late shows', () => {
  assert.deepStrictEqual([u.skeleton(2, { late: true }).includes(' data-late'), u.skeleton(2).includes('data-late')], [true, false]);
});

test('a hovered row keeps room for its ⋯ as an open one does: it never covers the state word (Z6-21)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'web', 'pane.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const room = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, , body]) => /padding-right:\s*32px/.test(body)).flatMap(([, sel]) => sel.split(',').map(s => s.trim()));
  for (const shown of ['.pa .pa-cr:hover > .tp-cr', '.pa .pa-cr[data-open] > .tp-cr', '.pa .pa-cr > .tp-cr:focus-visible']) assert.ok(room.includes(shown), shown);
});
