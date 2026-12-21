// Tests for the ⌘K palette's pure helpers (web/paletteutil.js): what a query asks, the matching and
// its highlights, the ranking (frecency, context, weights, the top hit, the fixed sections), the row
// Enter runs (never a write it was not typed for), the recents, the Board's menu items as rows, and
// the keys: the chord on the Mac and off it, a terminal's Ctrl+K Ctrl+K window off the Mac, the
// scopes the keys that search open it on, and Monaco's ⌘K chords held to the vendored bundle's. Run
// with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/paletteutil.js');

const row = (id, title, extra = {}) => ({ id, title, section: 'Commands', effect: 'read', ...extra });
const cand = (r, extra = {}) => ({ row: r, weight: 1, order: 0, ...extra });
const ids = ranked => ranked.map(r => r.row.id);

test('parse reads the scope a prefix names and the shape of what follows', () => {
  for (const s of u.SCOPES) assert.strictEqual(u.parse(s.prefix + 'x').scope, s.prefix, s.name);
  assert.deepStrictEqual(u.parse('  >  refresh  '), { scope: '>', text: 'refresh', shape: '', key: '', pr: null, path: '', line: 0, col: 0 });
  assert.deepStrictEqual(u.parse(''), { scope: '', text: '', shape: '', key: '', pr: null, path: '', line: 0, col: 0 });
  assert.strictEqual(u.parse('proj-123').key, 'PROJ-123', 'a key, in any case');
  assert.strictEqual(u.parse('#PROJ-123').scope, '#');
  assert.strictEqual(u.parse('https://acme.example.com/browse/PROJ-7').key, 'PROJ-7', 'an issue link');
  assert.strictEqual(u.parse('https://acme.example.com/jira/board?selectedIssue=PROJ-8').key, 'PROJ-8');
  assert.deepStrictEqual(u.parse('https://github.com/acme/api/pull/12/files').pr, { repo: 'acme/api', number: 12, url: 'https://github.com/acme/api/pull/12' });
  assert.deepStrictEqual(['path', 'line', 'col'].map(k => u.parse('api/upload.go:42:7')[k]), ['api/upload.go', 42, 7]);
  assert.deepStrictEqual(['shape', 'path', 'line'].map(k => u.parse('/worker/retry.go')[k]), ['path', 'worker/retry.go', 0], 'the / prefix takes the rest');
  assert.strictEqual(u.parse('upload.go').shape, 'path', 'a file name');
  assert.deepStrictEqual(['shape', 'line', 'col'].map(k => u.parse(':42:7')[k]), ['line', 42, 7]);
  assert.strictEqual(u.parse(':abc').shape, '', 'no line');
  assert.strictEqual(u.parse('retry the upload').shape, '', 'words');
  assert.strictEqual(u.parse('https://example.com/elsewhere').shape, '', 'another link');
});

test('match scores by how the query matches, ignoring case and accents, with the ranges to bold', () => {
  assert.deepStrictEqual(u.match('terminal', 'Terminal'), { score: 1000, hits: [[0, 8]] });
  assert.deepStrictEqual(u.match('refr', 'Refresh the Board'), { score: 900, hits: [[0, 4]] });
  assert.deepStrictEqual(u.match('boa', 'Refresh the Board'), { score: 820, hits: [[12, 15]] }, 'a word\'s start');
  assert.deepStrictEqual(u.match('upl', 'api/upload.go'), { score: 820, hits: [[4, 7]] }, 'after a /');
  assert.deepStrictEqual(u.match('ticket', 'newTicketSession'), { score: 850, hits: [[3, 9]] }, 'a camelCase hump');
  assert.deepStrictEqual(u.match('sel proj', 'Select in Project view'), { score: 760, hits: [[0, 3], [10, 14]] }, 'words in order');
  assert.deepStrictEqual(u.match('ntw', 'New ticket workspace'), { score: 700, hits: [[0, 1], [4, 5], [11, 12]] }, 'initials');
  assert.deepStrictEqual(u.match('fresh', 'Refresh the Board'), { score: 500, hits: [[2, 7]] }, 'anywhere');
  assert.strictEqual(u.match('rtb', 'Refresh the Board').score, 700, 'its initials');
  const sub = u.match('rfb', 'Refresh the Board');
  assert.ok(sub.score >= 100 && sub.score < 500, 'in order: ' + sub.score);
  assert.ok(u.match('rfb', 'Refresh the Board').score > u.match('rfd', 'Refresh the Board').score, 'tighter is better');
  assert.deepStrictEqual(u.match('cafe', 'Café crème'), { score: 900, hits: [[0, 4]] }, 'accents');
  assert.deepStrictEqual(u.match('CAFÉ', 'cafe'), { score: 1000, hits: [[0, 4]] });
  assert.strictEqual(u.match('zzqx', 'Refresh the Board'), null);
  assert.deepStrictEqual(u.match('', 'anything'), { score: 0, hits: [] });
});

test('matchRow takes a key exactly, then the title, then the keywords and subtitle at 0.8', () => {
  const t = { id: 't:PROJ-123', title: 'PROJ-123  Retry the upload worker', key: 'PROJ-123', keywords: ['flaky'], subtitle: 'In Progress' };
  assert.deepStrictEqual(u.matchRow('proj-123', t), { score: 1000, hits: [[0, 8]], exact: true });
  assert.strictEqual(u.matchRow('flaky', t).score, 800, 'a keyword, exactly');
  assert.deepStrictEqual(u.matchRow('flaky', t).hits, [], 'bolds nothing');
  assert.strictEqual(u.matchRow('progress', t).score, Math.round(870 * 0.8), 'the subtitle');
  assert.strictEqual(u.matchRow('retry', t).score, 840, 'the title first');
  assert.strictEqual(u.matchRow('nothing', t), null);
});

test('the keywords and the subtitle match by words or the text itself, so a long subtitle\'s scattered letters match nothing', () => {
  const refresh = row('cmd:board.refresh', 'Refresh the Board', { effect: 'write', keywords: ['jira', 'sync', 'pull', 'ledger', 'prs', 'reload'],
    subtitle: 'Pull the Jira issues of To Do, then Jira status (tix board --refresh); then move the issues of the merged tickets on to Ready to Ship in Jira, and close out the merged tickets Done in Jira: kill their idle terminals, clean them up (tix clean) and mark them done' });
  assert.ok(u.match('retrycountx', refresh.subtitle), 'its letters are there in order');
  assert.strictEqual(u.matchRow('retrycountx', refresh), null, 'which is no match');
  assert.strictEqual(u.matchRow('rtb', row('a', 'Alpha', { subtitle: 'Retry the Board' })), null, 'nor are the initials of the subtitle\'s words');
  assert.deepStrictEqual(u.matchRow('idle term', refresh), { score: 704, hits: [], exact: false, other: true, partial: true }, 'its words are, "term" begun (partial: it goes beside a title\'s hit)');
  assert.strictEqual(u.matchRow('merged', refresh).score, 680);
  assert.strictEqual(u.topHit(u.rank([cand(refresh), cand(row('ask', 'Ask the agent: “retrycountx”', { section: 'Ask' }), { fallback: true })], 'retrycountx')), '', 'no top hit for nonsense');
  const deep = row('x', 'Export', { section: 'Places', subtitle: 'the ledger of the uploads' });
  assert.strictEqual(u.topHit(u.rank([cand(deep)], 'dger')), '', 'a subtitle matched within a word is no top hit');
  assert.strictEqual(u.topHit(u.rank([cand(deep)], 'uploads')), 'x', 'one of its words may be');
});

test('frecency halves every three days and saturates at four recent picks', () => {
  const now = 1e12, day = 24 * 3600 * 1000;
  let rec = u.remember([], row('cmd:a', 'A', { recent: { kind: 'command', ref: 'a' } }), now);
  assert.strictEqual(u.frecency(rec[0], now), 63);
  assert.strictEqual(u.frecency(rec[0], now + 3 * day), 31);
  for (let i = 0; i < 3; i++) rec = u.remember(rec, row('cmd:a', 'A', { recent: { kind: 'command', ref: 'a' } }), now);
  assert.strictEqual(rec[0].n, 4);
  assert.strictEqual(u.frecency(rec[0], now), 250);
  assert.strictEqual(u.frecency(undefined, now), 0);
});

test('rank adds frecency and context to the match, weighs it, and keeps the order as letters are added', () => {
  const rows = [row('cmd:term', 'Terminal'), row('cmd:theme', 'Theme'), row('cmd:tour', 'Walkthrough', { keywords: ['tour'] })];
  assert.deepStrictEqual(ids(u.rank(rows.map(r => cand(r)), 't')), ['cmd:theme', 'cmd:term', 'cmd:tour'], 'the shorter title first on a tie');
  for (const q of ['te', 'ter', 'term', 'termi']) assert.strictEqual(ids(u.rank(rows.map(r => cand(r)), q))[0], 'cmd:term', q);
  const now = 1e12;
  const recents = u.recentsById(u.remember([], { ...rows[1], recent: { kind: 'command', ref: 'theme' } }, now));
  assert.strictEqual(ids(u.rank(rows.map(r => cand(r)), 't', { recents, now }))[0], 'cmd:theme', 'picked before, on a tie of the match');
  const near = [row('cmd:a', 'Alpha'), row('cmd:b', 'Alpha', { context: 150 })];
  assert.strictEqual(ids(u.rank(near.map(r => cand(r)), 'alp'))[0], 'cmd:b', 'tied to where it opened');
  const heavy = u.rank([cand(row('a', 'Alpha'), { weight: 1.2 }), cand(row('b', 'Alpha'), { weight: 0.8 })], 'alpha');
  assert.deepStrictEqual(heavy.map(r => [r.row.id, r.score]), [['a', 1200], ['b', 800]]);
  const kept = u.rank([cand(row('f:1', 'zeta.go', { section: 'Files' }), { ranked: true }), cand(row('ask', 'Ask the agent: “q”', { section: 'Ask' }), { fallback: true }), cand(row('x', 'Other'))], 'q');
  assert.deepStrictEqual(ids(kept).sort(), ['ask', 'f:1'], 'a ranked or fallback row stays unmatched; others go');
  const asked = u.rank([cand(row('ask', 'Ask the agent: “add line comm”', { section: 'Ask' }), { fallback: true }), cand(row('ed', 'Add Line Comment'), { weight: 0.8 })], 'add line comm');
  assert.deepStrictEqual(asked.map(r => [r.row.id, r.score > 0]), [['ed', true], ['ask', false]], 'a fallback repeating the query scores nothing for it: a match, however weighed, comes first');
  const write = u.rank([cand(row('w', 'Refresh the Board', { effect: 'write' }))], 'refr', { recents: { w: { s: 4, at: 1e12 } }, now: 1e12 });
  assert.strictEqual(write[0].score, 900, 'a write gains no frecency');
  const over = u.rank([cand(row('w', 'Refresh the Board', { effect: 'write', context: 150 })), cand(row('v', 'Board', { section: 'Places' }))], 'boa');
  assert.deepStrictEqual(over.map(r => [r.row.id, r.score]), [['v', 900], ['w', 820]], 'nor any context: opened over the Board, a word of its name finds the Board first');
});

test('topHit lifts the best row when it is clearly best or matches exactly, never a fallback', () => {
  const r = (id, title, section, extra) => cand(row(id, title, { section }), extra);
  assert.strictEqual(u.topHit(u.rank([r('a', 'Terminal', 'Places'), r('b', 'Tests', 'Commands')], 'terminal')), 'a', 'exact');
  assert.strictEqual(u.topHit(u.rank([r('a', 'Board', 'Places'), r('b', 'Bring Out All', 'Commands')], 'boa')), 'a', '900 against 700');
  assert.strictEqual(u.topHit(u.rank([r('a', 'Board', 'Places'), r('b', 'Refresh the Board', 'Commands')], 'bo')), '', '900 against 810: too close');
  assert.strictEqual(u.topHit(u.rank([r('a', 'Board', 'Places'), r('b', 'Boa', 'Places')], 'bo')), 'b', 'one section: nothing to beat (the shorter title first on a tie)');
  assert.strictEqual(u.topHit(u.rank([r('ask', 'Ask the agent: “q”', 'Ask', { fallback: true })], 'q')), '');
  assert.strictEqual(u.topHit(u.rank([cand(row('off', 'Board', { section: 'Places', off: 'Not now' }))], 'board')), '');
});

test('sections come in a fixed order, capped, the top hit above them and not again in its section', () => {
  const mk = (section, n, extra = {}) => Array.from({ length: n }, (_, i) => cand(row(`${section}:${i}`, `${section} item ${i}`, { section }), extra));
  const ranked = u.rank([...mk('Ask', 2, { fallback: true }), ...mk('Jira', 2), ...mk('Tickets', 8), ...mk('Commands', 2), ...mk('Mine', 1), ...mk('Places', 1)], 'item');
  const secs = u.sections(ranked, { top: 'Places:0', prefixes: { Tickets: '#' } });
  assert.deepStrictEqual(secs.map(s => [s.name, s.rows.length]), [['Top hit', 1], ['Commands', 2], ['Tickets', 6], ['Jira', 2], ['Mine', 1], ['Ask', 2]]);
  const tickets = secs.find(s => s.name === 'Tickets').rows;
  assert.deepStrictEqual(tickets[5].row, { id: 'more:Tickets', kind: 'more', section: 'Tickets', title: 'More tickets…', scope: '#', keys: '#' }, 'the cap\'s last row switches scope');
  assert.ok(!secs.some(s => s.name === 'Places'), 'the top hit\'s section, left with nothing, goes');
  const scoped = u.sections(u.rank(mk('Tickets', 60), 'item'), { top: 'Tickets:0', scope: '#' });
  assert.deepStrictEqual(scoped.map(s => [s.name, s.rows.length]), [['Tickets', 50]], 'a scope: no top hit, 50 rows');
  const commands = u.sections(u.rank([...mk('Commands', 40), ...mk('Editor', 260), ...mk('Places', 10)], ''), { scope: '>' });
  assert.deepStrictEqual(commands.map(s => [s.name, s.rows.length]), [['Commands', 40], ['Places', 10], ['Editor', 260]], 'the > scope: every command, Workbench\'s first, the editor\'s actions after');
  const at = name => u.SECTION_ORDER.indexOf(name);
  assert.ok(at('Recent Files') < at('Files') && at('Structure') < at('Symbols') && at('Text') > 0, 'each scope\'s own sections in a fixed order too');
  const files = u.rank([cand(row('f:b', 'b.go', { section: 'Files' }), { ranked: true }), cand(row('f:a', 'a.go', { section: 'Files' }), { ranked: true })], 'a.go');
  assert.deepStrictEqual(u.sections(files, {})[0].rows.map(r => r.row.id), ['f:b', 'f:a'], 'files keep the server\'s order');
  const asks = u.rank([cand(row('find:text', 'Find in files: “zq”', { section: 'Ask' }), { fallback: true, order: 1 }),
    cand(row('ask:agent', 'Ask the agent: “zq”', { section: 'Ask' }), { fallback: true, ranked: true, order: 2 }), cand(row('ask:code', 'Ask a question about the code: “zq”…', { section: 'Ask', effect: 'dialog' }), { fallback: true, ranked: true, order: 2 })], 'zq');
  const shown = u.sections(asks, {})[0].rows.map(r => ({ ...r.row, fallback: r.fallback, match: r.match, score: r.score }));
  assert.deepStrictEqual(shown.map(r => r.id), ['ask:agent', 'find:text', 'ask:code'], 'Ask the agent leads the Ask section, Find in files beside it');
  assert.strictEqual(shown[u.pick(shown, { query: 'zq', best: true })].id, 'ask:agent', 'and is the active row when nothing matches');
});

test('the @ scope lists the file\'s outline whole, as File Structure did, and caps the workspace\'s symbols after it; the % scope keeps its last row', () => {
  const mk = (section, n) => Array.from({ length: n }, (_, i) => cand(row(`${section}:${i}`, `step${i + 1}`, { section }), { ranked: true }));
  const secs = u.sections(u.rank([...mk('Structure', 80), ...mk('Symbols', 60)], ''), { scope: '@' });
  assert.deepStrictEqual(secs.map(s => [s.name, s.rows.length]), [['Structure', 80], ['Symbols', 50]], 'every symbol of an 80-symbol file, then 50 of the workspace\'s');
  assert.deepStrictEqual(secs[0].rows.map(r => r.row.id), Array.from({ length: 80 }, (_, i) => `Structure:${i}`), 'in the outline\'s order');
  const typed = u.sections(u.rank(mk('Structure', 80), 'step'), { scope: '@' });
  assert.strictEqual(typed[0].rows.length, 80, 'every symbol the query matches');
  const lines = u.sections(u.rank([...mk('Text', 50), cand(row('text:all', 'Find in Files: “step”', { section: 'Text' }), { ranked: true })], 'step'), { scope: '%' });
  assert.deepStrictEqual([lines[0].rows.length, lines[0].rows[50].row.id], [51, 'text:all'], 'the % scope\'s 50 lines, then its last row, Find in Files on every one');
});

test('the empty state orders its sections and keeps to 16 rows', () => {
  const rows = n => Array.from({ length: n }, (_, i) => ({ id: 'r' + i + n, title: 'R' }));
  const out = u.emptySections([{ name: 'Suggested', rows: rows(9) }, { name: 'Needs you', rows: rows(5) }, { name: 'Recent', rows: rows(9) }, { name: 'This ticket', rows: rows(4) }, { name: 'Other', rows: [] }]);
  assert.deepStrictEqual(out.map(s => [s.name, s.rows.length]), [['Recent', 5], ['This ticket', 4], ['Needs you', 5], ['Suggested', 2]]);
  const many = u.emptySections([{ name: 'Recent', rows: rows(5) }, { name: 'This ticket', rows: rows(6) }, { name: 'Needs you', rows: rows(9) }, { name: 'Suggested', rows: rows(4) }]);
  assert.deepStrictEqual(many.map(s => [s.name, s.rows.length]), [['Recent', 5], ['This ticket', 6], ['Needs you', 5]], 'Needs you lists up to six asks, as far as the 16 rows go');
  assert.strictEqual(many.reduce((n, s) => n + s.rows.length, 0), 16);
});

test('a layout reset, as a write, is never recalled: no Recent row, no lift from its picks', () => {
  const now = Date.UTC(2026, 11, 18);
  const recents = { 'cmd:dock.sizes': { id: 'cmd:dock.sizes', s: 8, at: now }, 'cmd:theme': { id: 'cmd:theme', s: 8, at: now } };
  const reset = row('cmd:dock.sizes', 'Reset Pane Sizes', { recent: null }), theme = row('cmd:theme', 'Theme', { recent: { kind: 'command', ref: 'theme' } });
  assert.strictEqual(u.recallable(reset), false);
  assert.strictEqual(u.recallable(row('w', 'Clean up', { effect: 'write', recent: null })), false, 'as a write');
  assert.strictEqual(u.recallable(theme), true);
  assert.strictEqual(u.recallable(row('f', 'main.go')), true, 'a row that says nothing is');
  const ranked = u.rank([cand(reset), cand(theme)], '', { recents, now });
  assert.deepStrictEqual(ranked.map(r => [r.row.id, r.score]), [['cmd:theme', 250], ['cmd:dock.sizes', 0]], 'its picks lift it no more: Enter on an empty palette never resets the panes');
  assert.strictEqual(u.remember([], { ...reset, effect: 'read' }, now).length, 0, 'and a pick of it is not kept');
});

test('a match inside a word of a subtitle or keywords alone drops beside better hits', () => {
  assert.strictEqual(u.wholeWords('Yesterday and today as bullets, to the clipboard', [[42, 47]]), false, '"board" in clipboard');
  assert.strictEqual(u.wholeWords("Pull the Board's tickets", [[9, 14]]), true, '"board" in Board\'s');
  assert.strictEqual(u.wholeWords('PROJ-12-qa-1.md', [[0, 6]]), false, '"proj-1" ends inside 12');
  assert.strictEqual(u.wholeWords('PROJ-12-qa-1.md', [[0, 7]]), true, '"proj-12" does not');
  const board = u.tidy(u.rank([
    cand(row('board', 'Board', { section: 'Places' })),
    cand(row('standup', 'Copy standup', { subtitle: 'Yesterday and today as bullets, to the clipboard' })),
    cand(row('setup', 'Run Setup Again', { keywords: 'wizard keyboard theme' })),
    cand(row('keys', 'Keyboard Shortcuts')),
    cand(row('refresh', 'Refresh', { subtitle: "Pull the Board's tickets" })),
  ], 'board'));
  assert.deepStrictEqual(board.map(r => r.row.id).sort(), ['board', 'keys', 'refresh'], 'clipboard and keyboard go; a title inside a word, and a whole word of a subtitle, stay');
  const proj = u.tidy(u.rank([cand(row('t:PROJ-12', 'PROJ-12  Export invoices as CSV', { section: 'Tickets' })), cand(row('save', 'Save', { subtitle: 'PROJ-12-qa-1.md' })), cand(row('close', 'Close tab', { subtitle: 'PROJ-12-qa-1.md' }))], 'proj-1'));
  assert.deepStrictEqual(proj.map(r => r.row.id), ['t:PROJ-12'], '"proj-1": the ticket, not Save and Close Tab by their file\'s name');
  const alone = u.tidy(u.rank([cand(row('standup', 'Copy standup', { subtitle: 'to the clipboard' }))], 'board'));
  assert.deepStrictEqual(alone.map(r => r.row.id), ['standup'], 'with nothing better it still shows');
});

test('~ with nothing typed: the workspaces that need you, then the others in their provider\'s order, then the other places', () => {
  const r = (id, i, o = {}) => ({ i, row: { id, title: id, ...o } });
  const ranked = [r('Board', 9), r('ws:b', 2, { kind: 'workspace' }), r('Home', 8), r('ws:a', 1, { kind: 'workspace' }), r('ws:c', 3, { kind: 'workspace', you: true }), r('ws:d', 4, { kind: 'workspace' })];
  assert.deepStrictEqual(u.placesOrder(ranked).map(x => x.row.id), ['ws:c', 'ws:a', 'ws:b', 'ws:d', 'Board', 'Home']);
  assert.deepStrictEqual(u.placesOrder([]), []);
  const here = [r('ws:a', 1, { kind: 'workspace', you: true, here: true }), r('ws:b', 2, { kind: 'workspace' }), r('ws:c', 3, { kind: 'workspace', you: true })];
  assert.deepStrictEqual(u.placesOrder(here).map(x => x.row.id), ['ws:c', 'ws:a', 'ws:b'], 'the one you are in does not lead: you are there');
  const home = [r('ws:a', 1, { kind: 'workspace', you: 2 }), r('ws:b', 2, { kind: 'workspace' }), r('ws:c', 3, { kind: 'workspace', you: 0 }), r('ws:d', 4, { kind: 'workspace', you: 1 })];
  assert.deepStrictEqual(u.placesOrder(home).map(x => x.row.id), ['ws:c', 'ws:d', 'ws:a', 'ws:b'], 'in Home\'s order where it gives one: its stopped agent first, not ninth');
});

test('a large screen lists more: 10 rows a section in the All scope, Ask still 3; the empty state 24, 8 of them recent', () => {
  const mk = (section, n) => Array.from({ length: n }, (_, i) => cand(row(`${section}:${i}`, `${section} item ${i}`, { section })));
  const ranked = u.rank([...mk('Files', 14), ...mk('Commands', 3), ...mk('Ask', 5)], 'item');
  const count = o => u.sections(ranked, { prefixes: { Files: '/' }, ...o }).map(s => [s.name, s.rows.length]);
  assert.deepStrictEqual(count({}), [['Commands', 3], ['Files', 6], ['Ask', 3]]);
  assert.deepStrictEqual(count({ roomy: true }), [['Commands', 3], ['Files', 10], ['Ask', 3]]);
  const rows = n => Array.from({ length: n }, (_, i) => ({ id: 'r' + i + n, title: 'R' }));
  const secs = [{ name: 'Recent', rows: rows(12) }, { name: 'This ticket', rows: rows(6) }, { name: 'Needs you', rows: rows(9) }, { name: 'Suggested', rows: rows(4) }];
  assert.deepStrictEqual(u.emptySections(secs, { roomy: true }).map(s => [s.name, s.rows.length]), [['Recent', 8], ['This ticket', 6], ['Needs you', 6], ['Suggested', 4]]);
  assert.deepStrictEqual(u.emptySections(secs).map(s => [s.name, s.rows.length]), [['Recent', 5], ['This ticket', 6], ['Needs you', 5]]);
});

test('tidy: letters merely scattered through a title do not list it beside real hits, and an item two providers offer shows once', () => {
  const cmd = (id, title, o = {}) => ({ row: { id, title, section: 'Commands', ...o } });
  const cands = [
    cmd('clean.this', 'Clean up this ticket…'), cmd('clean.done', 'Clean up finished tickets…'), cmd('term.clear', 'Clear terminal history'),
    { row: { id: 'ws:/s/PROJ-13', title: 'PROJ-13  Call them customers in the API, not clients', section: 'Places', same: 'ticket:PROJ-13' } },
    { row: { id: 't:PROJ-13', key: 'PROJ-13', title: 'PROJ-13  Call them customers in the API, not clients', section: 'Tickets', same: 'ticket:PROJ-13' } },
    { row: { id: 'ask:agent', title: 'Ask the agent: “clean”', section: 'Ask' }, fallback: true },
    { row: { id: 'f:1', title: 'zeta.go', section: 'Files' }, ranked: true },
  ];
  assert.ok(u.match('clean', 'PROJ-13  Call them customers in the API, not clients').scattered, 'c-l-e-a-n in order, in no word');
  assert.ok(!u.match('clean', 'Clean up this ticket…').scattered);
  const ids = q => u.tidy(u.rank(cands, q)).map(r => r.row.id);
  assert.deepStrictEqual(ids('clean'), ['clean.this', 'clean.done', 'f:1', 'ask:agent'], 'the two commands; a fallback and a provider\'s own ranking stay');
  assert.deepStrictEqual(ids('PROJ-13'), ['t:PROJ-13', 'f:1', 'ask:agent'], 'the ticket and its workspace are one item: the better ranked shows');
  assert.deepStrictEqual(ids('cltrm'), ['term.clear', 'f:1', 'ask:agent'], 'with no real hit, the scattered one is what there is');
  assert.deepStrictEqual(u.tidy(u.rank(cands, '')).filter(r => r.row.same).map(r => r.row.id).length, 1, 'once with nothing typed too');
});

test('pick keeps the active row by id, and makes a write active only when typed for', () => {
  const refresh = row('w', 'Refresh the Board', { effect: 'write' });
  const read = row('r', 'Rename Symbol');
  assert.strictEqual(u.pick([refresh, read], { query: '' }), 1, 'the empty state never pre-selects a write');
  assert.strictEqual(u.pick([refresh, read], { query: 're' }), 1, '"re" never refreshes');
  assert.strictEqual(u.pick([refresh, read], { query: 'refr' }), 0, '"refr" does');
  assert.strictEqual(u.pick([refresh, read], { query: 'boa' }), 0, 'three characters of one of its words');
  assert.strictEqual(u.pick([refresh, read], { query: 'bo' }), 1);
  assert.strictEqual(u.pick([refresh, read], { query: 'refresh the board' }), 0, 'its title');
  assert.strictEqual(u.pick([refresh, row('w2', 'Move to In Review', { effect: 'write' })], { query: '' }), -1, 'a list of writes waits for a move');
  assert.strictEqual(u.pick([refresh, read], { keep: 'w', query: 're' }), 0, 'kept by id across a redraw');
  assert.strictEqual(u.pick([read, refresh], { keep: 'gone', query: '' }), 0);
  assert.strictEqual(u.pick([{ id: 'msg', kind: 'message', title: 'No match' }, row('off', 'Off', { off: 'Not now' }), row('ask', 'Ask the agent')], {}), 2, 'nothing that cannot run');
  const scored = [row('weak', 'Ticket', { score: 720 }), row('strong', 'PROJ-124', { score: 1080 }), row('w', 'Refresh the Board', { effect: 'write', score: 2000 })];
  assert.strictEqual(u.pick(scored, { query: 'proj', best: true }), 1, 'after a keystroke the best row, wherever its section is, but a write not typed for');
  assert.strictEqual(u.pick(scored, { query: 'proj' }), 0, 'else the first');
  assert.ok(u.deliberate('rev', 'Move to In Review') && !u.deliberate('ins', 'Move to In Review') && !u.deliberate('ns', 'Move to In Review') && !u.deliberate('', 'Move'));
  const ask = row('ask:agent', 'Ask the agent: “invoices_test.go”', { fallback: true, match: 0, score: 0 });
  const unmatched = row('file:a', 'handler.go', { match: 0, score: 0 });
  const file = row('file:b', 'invoices_test.go', { match: 1000, score: 1200 });
  assert.strictEqual(u.pick([unmatched, ask], { query: 'why', best: true }), 1, 'a fallback before a server\'s row that matched nothing');
  assert.strictEqual(u.pick([unmatched, file, ask], { query: 'invoices_test.go', best: true }), 1, 'a row the query matched before a fallback');
});

test('a list of choices made of writes and dialogs only has no active row until one is typed for', () => {
  const lanes = [row('todo', 'To Do…', { effect: 'dialog' }), row('here', 'Implementing', { checked: true, off: 'It is there now' }), row('rev', 'In Review', { effect: 'write' }), row('ship', 'Ready to Ship…', { effect: 'dialog' })];
  assert.strictEqual(u.pick(lanes, { choices: true }), -1, 'not even a lane that asks first');
  assert.strictEqual(u.pick(lanes, { query: 'rev', choices: true, best: true }), 2);
  assert.strictEqual(u.pick(lanes, { query: 'ready', choices: true, best: true }), 3);
  assert.strictEqual(u.pick(lanes, { query: 'to', choices: true, best: true }), -1, 'two letters pick none');
  assert.strictEqual(u.pick(lanes, { keep: 'todo', choices: true }), 0, 'one moved to stays');
  assert.strictEqual(u.pick(lanes), 0, 'among actions, the first that is no write');
  assert.strictEqual(u.pick([...lanes, row('theme', 'Light')], { choices: true }), 0, 'choices with a read among them: the first that is no write');
});

test('step moves among the rows that can be active, wrapping or clamping', () => {
  const rows = [row('a', 'A'), { id: 'l', kind: 'loading', title: 'Searching…' }, row('b', 'B'), row('c', 'C')];
  assert.strictEqual(u.step(rows, 0, 1), 2, 'over the loading row');
  assert.strictEqual(u.step(rows, 3, 1), 0, 'wraps');
  assert.strictEqual(u.step(rows, 0, -1), 3);
  assert.strictEqual(u.step(rows, 0, 8, true), 3, 'Page Down stops at the end');
  assert.strictEqual(u.step(rows, -1, 1), 0);
  assert.strictEqual(u.step(rows, -1, -1), 3);
  assert.strictEqual(u.step([], 0, 1), -1);
});

test('the recents keep 50 items, newest first, never a write, and leave out where the palette opened', () => {
  let rec = [];
  for (let i = 0; i < 55; i++) rec = u.remember(rec, row('cmd:' + i, 'C' + i, { recent: { kind: 'command', ref: String(i) } }), 1000 + i);
  assert.strictEqual(rec.length, 50);
  assert.strictEqual(rec[0].id, 'cmd:54');
  assert.strictEqual(u.remember(rec, row('w', 'Refresh the Board', { effect: 'write' }), 2000), rec, 'a write is not kept');
  assert.strictEqual(u.remember(rec, row('w', 'Track on board', { effect: 'write', recent: { kind: 'ticket', ref: 'PROJ-1' } }), 2000), rec, 'nor its recent, without the item\'s id');
  const item = u.remember([], row('w', 'Move to In Review', { effect: 'write', recent: { id: 't:PROJ-1', kind: 'ticket', ref: 'PROJ-1', title: 'PROJ-1' } }), 2000);
  assert.deepStrictEqual(item.map(e => [e.id, e.kind, e.title]), [['t:PROJ-1', 'ticket', 'PROJ-1']], 'the item a write acted on');
  const order = u.recentOrder([{ id: 'a', at: 1 }, { id: 'b', at: 3 }, { id: 'here', at: 4 }], ['here']);
  assert.deepStrictEqual(order.map(e => e.id), ['b', 'a']);
});

test('menuRows turns the Board\'s menu items into rows, effects and submenus included', () => {
  const h = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mi = (icon, label, sub = '') => `<span class="mcheck">${icon}</span><span>${h(label)}</span>${sub ? `<span class="msub">${h(sub)}</span>` : ''}`;
  let called = 0;
  const items = [
    { html: mi('', 'Open workspace', '~/code/spaces/PROJ-1'), action: () => { called++; } },
    'sep',
    { html: mi('', 'Clean up…'), title: 'Removes the workspace', action: () => {} },
    { html: mi('↗', 'Move to'), items: () => [{ html: mi('✓', 'In Progress'), title: 'Where it is', action: () => {}, write: ['ledger', 'Jira'] }, { html: mi('', 'In Review'), title: 'Moves it', action: () => {}, write: ['ledger', 'Jira'] }], action: () => { called += 100; } },
    { html: '<span class="mcheck"></span><span class="bm-off">Archive…</span>', title: 'Only a finished ticket', action: () => true },
    { html: mi('', 'Copy <Key> & Link'), action: () => {} },
  ];
  const rows = u.menuRows(items);
  assert.deepStrictEqual(rows.map(r => [r.title, r.subtitle, r.effect, r.off]), [
    ['Open workspace', '~/code/spaces/PROJ-1', 'read', ''], ['Clean up…', 'Removes the workspace', 'dialog', ''], ['Move to', '', 'read', ''],
    ['Archive…', 'Only a finished ticket', 'dialog', 'Only a finished ticket'], ['Copy <Key> & Link', '', 'read', '']]);
  rows[0].run();
  assert.strictEqual(called, 1);
  assert.strictEqual(rows[2].run, undefined, 'a submenu drills, its action never called');
  const lanes = rows[2].choices();
  assert.deepStrictEqual(lanes.map(r => [r.title, r.checked, r.effect, r.writes]), [['In Progress', true, 'write', ['ledger', 'Jira']], ['In Review', false, 'write', ['ledger', 'Jira']]]);
  assert.strictEqual(called, 1);
  assert.strictEqual(rows[3].run, undefined, 'a refused item runs nothing');
  assert.strictEqual(new Set(rows.map(r => r.id)).size, rows.length);
});

test('the chord is ⌘K on the Mac and Ctrl+K elsewhere, ⌘⇧P on the commands, never while composing', () => {
  const k = (code, mods = {}) => ({ code, key: code.slice(-1).toLowerCase(), metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
  assert.strictEqual(u.chordKey(k('KeyK', { metaKey: true }), true), 'open');
  assert.strictEqual(u.chordKey(k('KeyK', { ctrlKey: true }), true), '', 'Ctrl+K on the Mac is the shell\'s');
  assert.strictEqual(u.chordKey(k('KeyK', { ctrlKey: true }), false), 'open');
  assert.strictEqual(u.chordKey(k('KeyK', { metaKey: true }), false), '');
  assert.strictEqual(u.chordKey(k('KeyP', { metaKey: true, shiftKey: true }), true), 'commands');
  assert.strictEqual(u.chordKey(k('KeyP', { ctrlKey: true, shiftKey: true }), false), 'commands');
  assert.strictEqual(u.chordKey(k('KeyK', { metaKey: true, shiftKey: true }), true), '');
  assert.strictEqual(u.chordKey(k('KeyK', { metaKey: true, altKey: true }), true), '');
  assert.strictEqual(u.chordKey(k('KeyK', { metaKey: true, isComposing: true }), true), '');
  assert.strictEqual(u.secondKey(k('KeyC', { metaKey: true }), true), 'Mod+KeyC');
  assert.strictEqual(u.secondKey(k('KeyC', { ctrlKey: true }), false), 'Mod+KeyC');
  assert.strictEqual(u.secondKey(k('KeyL', { metaKey: true, shiftKey: true }), true), 'Mod+Shift+KeyL');
  assert.strictEqual(u.secondKey(k('F12'), true), 'F12');
  assert.strictEqual(u.secondKey(k('KeyK', { metaKey: true }), true), '', '⌘K ⌘K closes instead');
  assert.strictEqual(u.secondKey(k('KeyQ', { metaKey: true }), true), '');
});

test('off the Mac, a second Ctrl+K within 600 ms of the first is the terminal\'s own Ctrl+K, later only closes', () => {
  assert.strictEqual(u.termChord(1000, 1599), true);
  assert.strictEqual(u.termChord(1000, 1600), true);
  assert.strictEqual(u.termChord(1000, 1601), false);
  assert.strictEqual(u.termChord(1000, 999), false);
});

test('MONACO_CMDK holds the vendored Monaco\'s ⌘K chords but ⌘K ⌘K', () => {
  const dir = path.join(__dirname, '..', 'web', 'vendor', 'monaco-0.57.0', 'vs');
  const texts = fs.readdirSync(dir).filter(f => f.endsWith('.js')).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).filter(t => t.includes('KeyChord(2089,'));
  assert.ok(texts.length >= 1);
  // Monaco's KeyCode numbers as event codes, its KeyMod bits as the table's modifiers
  const code = n => (n >= 21 && n <= 30 ? 'Digit' + (n - 21) : n >= 31 && n <= 56 ? 'Key' + String.fromCharCode(65 + n - 31) : n >= 59 && n <= 70 ? 'F' + (n - 58)
    : { 86: 'Equal', 87: 'Comma', 88: 'Minus', 89: 'Period', 90: 'Slash', 92: 'BracketLeft', 94: 'BracketRight' }[n]);
  const keyOf = n => (n & 2048 ? 'Mod+' : '') + (n & 1024 ? 'Shift+' : '') + code(n & 255);
  const bound = new Set();
  for (const t of texts) {
    for (const [, n] of t.matchAll(/KeyChord\(2089,(\d+)\)/g)) bound.add(keyOf(+n));
    if (/KeyChord\(2089,2048\|21\+c\)/.test(t)) for (let c = 1; c <= 7; c++) bound.add(keyOf(2048 | (21 + c))); // the fold levels, one per digit
  }
  assert.ok(bound.has('Mod+KeyK'), 'the bundle binds ⌘K ⌘K');
  bound.delete('Mod+KeyK');
  assert.deepStrictEqual(Object.keys(u.MONACO_CMDK).sort(), [...bound].sort());
  const all = texts.join('\n');
  for (const id of new Set(Object.values(u.MONACO_CMDK))) assert.ok(all.includes(`"${id}"`) || /^editor\.foldLevel\d$/.test(id), id);
});

test('the keys that search set their scope: Go to File and Recent Files the files, Go to Symbol and File Structure the symbols', () => {
  const k = (key, mods = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
  for (const mac of [true, false]) {
    const mod = mac ? { metaKey: true } : { ctrlKey: true };
    assert.deepStrictEqual([k('p', mod), k('e', mod), k('N', { ...mod, shiftKey: true }), k('F12', mod)].map(e => u.scopeKey(e, mac)), ['/', '/', '@', '@'], mac ? 'the Mac' : 'elsewhere');
    for (const e of [k('p'), k('p', { ...mod, altKey: true }), k('P', { ...mod, shiftKey: true }), k('n', mod), k('k', mod), k('E', { ...mod, shiftKey: true }), k('p', { ...mod, isComposing: true })]) assert.strictEqual(u.scopeKey(e, mac), null, JSON.stringify(e));
  }
  assert.strictEqual(u.scopeKey(k('e', { ctrlKey: true }), true), null, 'the Mac\'s Ctrl+E moves the caret to the end of the input');
  assert.strictEqual(u.scopeKey(k('p', { ctrlKey: true }), true), null, 'and its Ctrl+P up');
  assert.strictEqual(u.scopeOf('%').name, 'Text', 'the files\' text has a scope of its own');
  assert.strictEqual(u.parse('%retry count').scope, '%');
});

test('with nothing typed a list is alphabetical, after what was picked lately', () => {
  const now = Date.parse('2026-10-30T12:00:00Z');
  const ranked = u.rank(['Toggle Fold', 'Add Line Comment', 'Format Document', 'Copy'].map((t, i) => cand(row('c' + i, t))), '', { recents: { c2: { id: 'c2', s: 1, at: now } }, now });
  assert.deepStrictEqual(ranked.map(r => r.row.title), ['Format Document', 'Add Line Comment', 'Copy', 'Toggle Fold']);
  assert.deepStrictEqual(u.rank(['Toggle Fold', 'Copy'].map((t, i) => cand(row('c' + i, t))), 'o').map(r => r.row.title), ['Copy', 'Toggle Fold'], 'typed, the shorter title first among equals');
});

test('pick prefers the row its provider prefers among those that match, File Structure\'s pick', () => {
  const rows = [{ ...row('a', 'counted'), match: 900, score: 1050 }, { ...row('b', '(*Server).Counter', { prefer: true }), match: 850, score: 1000 }, { ...row('c', 'Ask the agent: “Counte”', { fallback: true }), match: 0, score: 0, fallback: true }];
  assert.strictEqual(u.pick(rows, { query: 'Counte', best: true }), 1);
  assert.strictEqual(u.pick(rows.map(r => ({ ...r, prefer: false })), { query: 'Counte', best: true }), 0, 'else the best score');
});

test('a write says what it writes', () => {
  assert.strictEqual(u.markText(['ledger', 'Jira']), 'ledger · Jira');
  assert.strictEqual(u.writesText(['ledger', 'Jira']), 'writes the ledger and Jira');
  assert.strictEqual(u.writesText(['terminal']), 'writes the terminal');
  assert.strictEqual(u.writesText(['ledger', 'Jira', 'GitHub']), 'writes the ledger, Jira and GitHub');
  assert.strictEqual(u.writesText([]), '');
});

test('goplsMissing: a symbol search without gopls is one plain line with the fix', () => {
  const U = require('../web/paletteutil.js');
  const fix = 'Workspace symbols need gopls, which is not installed: run go install golang.org/x/tools/gopls@latest';
  assert.strictEqual(U.goplsMissing('fork/exec /home/me/go/bin/gopls: no such file or directory'), fix);
  assert.strictEqual(U.goplsMissing('exec: "gopls": executable file not found in $PATH'), fix);
  assert.strictEqual(U.goplsMissing('gopls: context deadline exceeded'), '');
  assert.strictEqual(U.goplsMissing('open /x: no such file or directory'), '');
  assert.strictEqual(U.goplsMissing(null), '');
});
