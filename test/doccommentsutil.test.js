// Tests for web/doccommentsutil.js, the pure helpers of the comments on a ticket's documents in the
// Plan tab and the Report (doccomments.js): finding a passage again (docLocate, on the fixture the Go
// tests read too), the headings a line sits under, the line math of a point of the rendered document,
// the words a selection quotes, where the comments go, the strip's rows, the outline's counts, and
// what holds a re-render. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/doccommentsutil.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const QA = u.linesOf(read('testdata', 'artifacts', 'PROJ-1024-qa-2.md'));
const HANDOFF = u.linesOf(read('testdata', 'artifacts', 'PROJ-1024-review.md'));
const PLAN = u.linesOf(read('test', 'browser', 'DEMO-1-export-plan.md'));

const doc = (id, name, status, start, end, anchor, extra = {}) => ({
  id, kind: 'doc', file: '', side: '', start, end, anchor, status, round: status === 'draft' ? 0 : 1, body: `Comment ${id}\nmore`, created: `2026-10-21T10:0${id.length}:00Z`,
  ...extra, doc: { key: 'PROJ-1024', name, role: 'plan', heading: '', ...extra.doc },
});

test('finds a passage again as the Go side does: the cases of testdata/reviews/doc-anchors.json', () => {
  const cases = JSON.parse(read('testdata', 'reviews', 'doc-anchors.json'));
  assert.ok(cases.length >= 12, 'doclocate.js\'s eight and the spec\'s four');
  for (const c of cases) {
    const got = u.docLocate(c.lines, c.start, c.anchor, c.heading);
    assert.deepStrictEqual(got && [got.at, got.end], c.want, c.label);
    if (got) assert.strictEqual(got.text, c.lines.slice(got.at - 1, got.end).join('\n'), `${c.label}: the text there`);
  }
});

test('finds a passage exactly, then trimmed, the text found kept', () => {
  const lines = ['a', '  x  ', 'b'];
  assert.deepStrictEqual(u.docLocate(lines, 2, '  x  '), { at: 2, end: 2, text: '  x  ' });
  assert.deepStrictEqual(u.docLocate(lines, 2, 'x'), { at: 2, end: 2, text: '  x  ' }, 're-indented: the new text');
  assert.deepStrictEqual(u.docLocate(['a', 'b'], 1, 'a\r\nb\n'), { at: 1, end: 2, text: 'a\nb' }, 'an anchor\'s line ends');
  assert.strictEqual(u.docLocate([], 1, 'a'), null);
  assert.strictEqual(u.docLocate(['a'], 1, 'a\nb'), null, 'past the end');
});

test('a line without what a revision changes around its words', () => {
  assert.deepStrictEqual(['  - [x] Write it', '> > 12. Step  two', '* item', '+ [ ] task', '1) one', 'plain   words ', '-not a marker', '-', '- '].map(u.normLine),
    ['Write it', 'Step two', 'item', 'task', 'one', 'plain words', '-not a marker', '-', '']);
});

test('the headings a line sits under, as the testdata\'s documents have them', () => {
  const qa = [[4, ''], [13, 'Build and deploy'], [22, 'Criteria › R-01'], [25, 'Criteria › R-04'], [31, 'Testing notes'], [37, 'Findings']];
  assert.deepStrictEqual(qa.map(([l]) => u.docHeading(QA, l)), qa.map(x => x[1]), 'QA 2');
  const handoff = [[8, 'Changes (web)'], [15, 'Acceptance criteria › R-01'], [39, 'How to see it on dev'], [53, 'Review round 1']];
  assert.deepStrictEqual(handoff.map(([l]) => u.docHeading(HANDOFF, l)), handoff.map(x => x[1]), 'the hand-off');
  assert.strictEqual(u.docHeading(PLAN, 31), 'Loose list', 'inside a fence in a list item');
  assert.strictEqual(u.docHeading(PLAN, 40), 'Table', 'a table without an ID column');
  assert.strictEqual(u.docHeading(PLAN, 59), 'Code', 'a setext heading is not named');
  const all = u.headingsAt(QA);
  assert.strictEqual(all.length, QA.length);
  assert.deepStrictEqual([all[3], all[24], all[36]], ['', 'Criteria › R-04', 'Findings']);
});

test('the headings: fences ignored, a heading\'s own line, levels popping, a findings row, the cut', () => {
  const lines = ['# Title', '## A', '### A1', '```', '## not one', '```', 'x', '## B', 'y', '#### deep', 'z', '### B1', 'w', '~~~~', '# hidden', '~~~', 'still in', '~~~~', 'out'];
  assert.deepStrictEqual(u.headingsAt(lines), ['', 'A', 'A › A1', 'A › A1', 'A › A1', 'A › A1', 'A › A1', 'B', 'B', 'B › deep', 'B › deep', 'B › B1', 'B › B1',
    'B › B1', 'B › B1', 'B › B1', 'B › B1', 'B › B1', 'B › B1']);
  const findings = ['## Findings', '', '| ID | Severity | Finding |', '|---|---|---|', '| **F-2** | low | x |', '| `F-3` | low | y |', '', '| Id | x |', '|-|-|', '| 7 | n |'];
  assert.deepStrictEqual([5, 6, 3, 4, 10].map(l => u.docHeading(findings, l)), ['Findings › F-2', 'Findings › F-3', 'Findings', 'Findings', 'Findings'], 'an ID must start with a letter');
  assert.strictEqual(u.docHeading(['## ' + 'é'.repeat(600)], 1).length, 512, '1 KiB of UTF-8, on a character');
  assert.strictEqual(u.docHeading(['##', '### Sub'], 2), 'Sub', 'an empty heading pops, names nothing');
});

test('a passage\'s range without its trailing blank lines', () => {
  assert.deepStrictEqual(u.trimEnd(['a', 'b', '', '  '], 0, 3), [0, 1]);
  assert.deepStrictEqual(u.trimEnd(['', ''], 0, 1), [0, 0], 'never above its first line');
});

test('the line of a point in each kind of owner', () => {
  assert.deepStrictEqual(u.lineIn({ tag: 'TR', a: 39, e: 39, whole: true }), { line: 39, from: 39, to: 39 }, 'a row is one place');
  assert.deepStrictEqual(u.lineIn({ tag: 'SPAN', a: 59, e: 60, whole: true, breaks: 3 }), { line: 59, from: 59, to: 60 }, 'a marker: the raw HTML block');
  assert.deepStrictEqual(u.lineIn({ tag: 'H2', a: 56, e: 57, breaks: 1 }), { line: 56, from: 56, to: 56 }, 'a setext heading is its text');
  assert.deepStrictEqual(u.lineIn({ tag: 'P', a: 7, e: 8, breaks: 1 }), { line: 8, from: 8, to: 8 }, 'a paragraph\'s second line');
  assert.deepStrictEqual(u.lineIn({ tag: 'PRE', a: 43, e: 46, fenced: true, breaks: 1 }).line, 45, 'fenced: its fence line counts');
  assert.deepStrictEqual(u.lineIn({ tag: 'PRE', a: 48, e: 49, breaks: 1 }).line, 49, 'indented code');
  assert.deepStrictEqual([u.lineIn({ tag: 'UL', a: 12, e: 16, breaks: 3 }).line, u.lineIn({ tag: 'BLOCKQUOTE', a: 51, e: 54, breaks: 1 }).line], [14, 51], 'the line break after the open tag');
  assert.deepStrictEqual(u.lineIn({ tag: 'P', a: 24, e: 26, breaks: 9 }).line, 26, 'clamped to the block');
  assert.deepStrictEqual(u.lineIn({ tag: 'OL', a: 3, e: 5, breaks: 0 }).line, 3, 'never above it');
});

test('trusts lines within those of the element holding them', () => {
  assert.ok(u.trusts(null, { a: 3, e: 4 }), 'none holds them');
  assert.ok(u.trusts({ a: 2, e: 9 }, { a: 3, e: 9 }));
  assert.ok(!u.trusts({ a: 2, e: 9 }, { a: 900, e: 900 }), 'forged');
  assert.ok(!u.trusts(null, { a: 5, e: 4 }), 'out of order');
});

test('cuts the words selected at 200 characters, on a word', () => {
  assert.strictEqual(u.quoteText('  above   the\nInvoice card '), 'above the Invoice card');
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '), cut = u.quoteText(long);
  assert.ok(cut.endsWith('…') && cut.length <= 201, cut);
  assert.ok(long.startsWith(cut.slice(0, -1)) && long[cut.length - 1] === ' ', 'on a word');
  assert.strictEqual(u.quoteText('x'.repeat(300)), 'x'.repeat(200) + '…', 'one long word');
});

test('keeps no control character of the words selected or the headings, which the server refuses', () => {
  assert.strictEqual(u.quoteText('API\u0000 by\u0085 unit \u001ftest'), 'API by unit test');
  assert.strictEqual(u.plainText(' Criteria › R-04\u0007 '), 'Criteria › R-04');
  assert.strictEqual(u.plainText('Run and go'), 'Run and go', 'white space collapsed, as the server collapses it');
});

test('places a document\'s comments where its text has them now, the others outdated', () => {
  const lines = ['# P', '', '## Steps', '', '1. Read the invoice.', '2. Render it.', '3. Wire it.'];
  const comments = [
    doc('a', 'P-plan.md', 'draft', 5, 5, '1. Render it.', { doc: { heading: 'Steps' } }),
    doc('bb', 'P-plan.md', 'submitted', 7, 7, '3. Wire it.'),
    doc('ccc', 'P-plan.md', 'submitted', 2, 2, 'Gone now'),
    doc('dddd', 'P-plan.md', 'outdated', 6, 6, '2. Render it.', { doc: { gone: 'changed' } }),
    doc('eeeee', 'P-plan.md', 'resolved', 7, 7, '3. Wire it.'),
    doc('f', 'Other-plan.md', 'draft', 6, 6, '2. Render it.'),
    { id: 'l', file: 'P-plan.md', start: 6, end: 6, anchor: '2. Render it.', status: 'draft' },
  ];
  const p = u.placed(comments, 'PROJ-1024', 'P-plan.md', lines);
  assert.deepStrictEqual(p.placed.map(x => [x.c.id, x.start, x.end]), [['a', 6, 6], ['bb', 7, 7]], 'moved by its normalized text; found where it was');
  assert.deepStrictEqual(p.outdated.map(c => c.id), ['ccc', 'dddd'], 'not found, and outdated by the server');
  const all = u.placed(comments, 'PROJ-1024', 'P-plan.md', lines, { resolved: true });
  assert.deepStrictEqual(all.placed.map(x => x.c.id), ['a', 'bb', 'eeeee'], 'resolved ones with Show resolved');
  assert.deepStrictEqual(u.placed(null, 'X', 'y', []), { placed: [], outdated: [] });
});

test('lists the strip\'s rows: this document\'s outdated, the others\' in the picker\'s order, those gone, a box put aside', () => {
  const qa = (id, name, status, start, extra = {}) => doc(id, name, status, start, start, 'x', { ...extra, doc: { role: 'qa', run: +name.match(/qa-(\d+)/)[1], heading: 'Criteria › R-02', ...extra.doc } });
  const comments = [
    qa('a', 'S-qa-2.md', 'outdated', 25, { doc: { gone: 'changed' } }),
    qa('b', 'S-qa-1.md', 'outdated', 23, { doc: { gone: 'superseded' } }),
    doc('c', 'S-review.md', 'submitted', 39, 39, 'y', { doc: { role: 'handoff', heading: 'How to see it on dev' } }),
    qa('d', 'S-qa-1.md', 'resolved', 20),
    qa('e', 'S-qa-0.md', 'draft', 3, { doc: { heading: '' } }),
    doc('f', 'S-plan.md', 'draft', 3, 3, 'z'),
  ];
  const docs = [{ name: 'S-qa-2.md', role: 'qa', run: 2, label: 'QA 2' }, { name: 'S-qa-1.md', role: 'qa', run: 1, label: 'QA 1' }, { name: 'S-review.md', role: 'handoff', label: 'the hand-off' }];
  const shown = { key: 'PROJ-1024', name: 'S-qa-2.md' };
  const rows = u.stripRows(comments, shown, docs, { outdated: [comments[0]], roles: ['qa', 'handoff'], boxes: [{ key: 'PROJ-1024', name: 'S-qa-9.md', text: 'half' }] });
  assert.deepStrictEqual(rows.map(r => [r.kind, r.c ? r.c.id : '', r.name, r.label]), [
    ['outdated', 'a', 'S-qa-2.md', 'was L25 · Criteria › R-02 · Comment a more'],
    ['other', 'b', 'S-qa-1.md', 'On QA 1 · QA 2 ran since · L23 · Criteria › R-02 · Comment b more'],
    ['other', 'c', 'S-review.md', 'On the hand-off · L39 · How to see it on dev · Comment c more'],
    ['gone', 'e', 'S-qa-0.md', 'On S-qa-0.md, no longer there · L3 · Comment e more'],
    ['box', '', 'S-qa-9.md', 'A comment you were writing on S-qa-9.md, which is no longer there'],
  ]);
  const resolved = u.stripRows(comments, shown, docs, { outdated: [comments[0]], roles: ['qa', 'handoff'], resolved: true });
  assert.ok(resolved.some(r => r.c && r.c.id === 'd'), 'Show resolved');
  assert.deepStrictEqual(u.stripRows([], shown, docs), []);
});

test('a strip row reads a comment as its row in every pane does: the words, never the tag line or its marks', () => {
  const c = doc('t', 'S-review.md', 'submitted', 4, 4, 'y', { body: 'Bot: **Disagreement** · evidence review\nThe table has no source.', doc: { role: 'handoff', heading: '' } });
  const [row] = u.stripRows([c], { key: 'PROJ-1024', name: 'S-qa-2.md' }, [{ name: 'S-review.md', role: 'handoff', label: 'the hand-off' }]);
  assert.strictEqual(row.label, 'On the hand-off · L4 · The table has no source.');
  assert.ok(!row.label.includes('*'));
});

test('counts each outline entry\'s open comments, by the first line of their passages', () => {
  const entries = [{ line: 2 }, { line: 10 }, { line: 20 }];
  const p = (status, start) => ({ c: { status }, start, end: start });
  assert.deepStrictEqual(u.outlineCounts(entries, [p('draft', 1), p('draft', 3), p('submitted', 11), p('draft', 15), p('resolved', 22), p('submitted', 25)]),
    [{ open: 1, drafts: 1 }, { open: 2, drafts: 1 }, { open: 1, drafts: 0 }], 'above the first entry: none; at its heading: its');
  assert.deepStrictEqual(u.outlineCounts([], [p('draft', 3)]), []);
});

test('steps through the comments, wrapping; the first or the last with none picked', () => {
  assert.deepStrictEqual([u.step(['a', 'b', 'c'], 'b', 1), u.step(['a', 'b', 'c'], 'c', 1), u.step(['a', 'b', 'c'], 'a', -1)], ['c', 'a', 'c']);
  assert.deepStrictEqual([u.step(['a', 'b'], '', 1), u.step(['a', 'b'], 'x', -1), u.step([], 'a', 1)], ['a', 'b', null]);
});

test('takes no comment on the last line of a document cut short', () => {
  assert.strictEqual(u.commentable({ truncated: false, lines: ['a', 'b', 'c'] }), 2);
  assert.strictEqual(u.commentable({ truncated: true, lines: ['a', 'b', 'c'] }), 1);
  assert.strictEqual(u.commentable({ lines: [] }), -1);
});

test('holds a re-render while a selection is in the document or a box has the focus or typed text', () => {
  assert.ok(u.holds({ selecting: true, boxes: [] }));
  assert.ok(u.holds({ selecting: false, boxes: [{ focused: true, text: '' }] }));
  assert.ok(u.holds({ boxes: [{ focused: false, text: 'half a thought' }] }));
  assert.ok(!u.holds({ selecting: false, boxes: [{ focused: false, text: '  ' }] }), 'emptied and left');
  assert.ok(!u.holds({}));
});
