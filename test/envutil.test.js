// Tests for web/envutil.js, the pure helpers of the Env tab: the ledger's envs of a ticket (its
// sandbox, its place with the dev env), merged with those the skills set, as cards; tones, expiry and
// the strip's tip and dot. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/envutil.js');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const at = h => new Date(NOW + h * 3600e3).toISOString();

test('toneOf: the given tone, expired as bad, else guessed from the status words', () => {
  assert.strictEqual(u.toneOf({ tone: 'info', status: 'failed' }, NOW), 'info');
  assert.strictEqual(u.toneOf({ tone: 'ok', expires: at(-1) }, NOW), 'bad', 'expired wins');
  const cases = { ready: 'ok', created: 'ok', 'up since 9:00': 'ok', creating: 'info', 'deploying edge': 'info', 'deploy failed': 'bad', 'error: timeout': 'bad',
    parked: 'warn', 'state unknown': 'warn', 'being made': 'dim', '': 'dim', updating: 'info', 'set up': 'ok' };
  for (const [status, tone] of Object.entries(cases)) assert.strictEqual(u.toneOf({ status }, NOW), tone, status);
  assert.strictEqual(u.toneOf({ tone: 'purple', status: 'ready' }, NOW), 'ok', 'an unknown tone is guessed');
});

test('expiresText: ahead with the clock, past as ran out, soon within a day', () => {
  assert.deepStrictEqual(u.expiresText('', NOW), { text: '', soon: false, past: false });
  const soon = u.expiresText(at(3), NOW);
  assert.ok(soon.soon && !soon.past && /^expires in 3h \(\d\d:\d\d\)$/.test(soon.text), soon.text);
  assert.ok(!u.expiresText(at(48), NOW).soon);
  assert.deepStrictEqual(u.expiresText(at(-2), NOW), { text: 'ran out 2h ago', soon: false, past: true });
});

test('safeURL takes http and https only; slug names an env', () => {
  assert.strictEqual(u.safeURL('https://e1.example.test/x?a=1'), 'https://e1.example.test/x?a=1');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url', '', null]) assert.strictEqual(u.safeURL(bad), '', String(bad));
  assert.strictEqual(u.slug('Dev Env'), 'dev-env');
  assert.strictEqual(u.slug('42'), 'env-42');
  assert.strictEqual(u.slug(''), '');
});

const TICKET = {
  key: 'DEMO-7',
  sandbox: { id: 'e1', state: 'created', expires: at(30), url: 'https://e1-web.example.test', label: 'from main', deployed: [{ app: 'api', commit: 'abc1234', at: at(-1) }] },
  deploy: { apps: ['api', 'web'], at: at(-2), onDevEnv: true },
  devEnvLock: 'active',
};
const LOCK = { ticket: 'DEMO-7', reason: 'qa', expires: at(1) };

test('fromTicket: its sandbox, then its place with the dev env', () => {
  const [sb, dev] = u.fromTicket(TICKET, 'dev', LOCK, NOW);
  assert.deepStrictEqual({ name: sb.name, kind: sb.kind, title: sb.title, status: sb.status, tone: sb.tone, url: sb.url, source: sb.source },
    { name: 'sandbox', kind: 'sandbox', title: 'Sandbox e1', status: 'up', tone: 'ok', url: 'https://e1-web.example.test/', source: 'ledger' });
  assert.deepStrictEqual(sb.fields, [{ label: 'Id', value: 'e1' }, { label: 'Made', value: 'from main' }]);
  assert.deepStrictEqual(sb.deployed, [{ app: 'api', commit: 'abc1234', at: at(-1) }]);
  assert.deepStrictEqual({ name: dev.name, title: dev.title, status: dev.status, tone: dev.tone, expires: dev.expires },
    { name: 'dev', title: 'dev', status: 'holds the lock', tone: 'ok', expires: at(1) });
  assert.deepStrictEqual(dev.fields, [{ label: 'Why', value: 'qa' }]);
  assert.deepStrictEqual(dev.deployed.map(d => d.app), ['api', 'web']);

  assert.deepStrictEqual(u.fromTicket(TICKET, '', null, NOW).map(e => e.name), ['sandbox'], 'no dev env without its name');
  assert.deepStrictEqual(u.fromTicket({ key: 'X-1' }, 'dev', null, NOW), [], 'nothing to tell');
  const queued = u.devEnvEnv({ key: 'X-1', devEnvQueue: 2 }, 'dev', LOCK);
  assert.deepStrictEqual([queued.status, queued.tone, queued.expires, queued.fields], ['#2 in the queue', 'wait', '', []], "another's lock tells nothing of it");
  assert.strictEqual(u.devEnvEnv({ key: 'X-1', devEnvParked: at(-1) }, 'dev').status, 'parked in the queue');
  assert.strictEqual(u.devEnvEnv({ key: 'X-1', deploy: { apps: ['api'], at: at(-5), onDevEnv: false } }, 'dev').status, 'ran its build before');
  assert.strictEqual(u.devEnvEnv({ key: 'X-1', devEnvLock: 'expired' }, 'dev').tone, 'bad');
});

test('merge: a skill\'s env takes the place of the ledger\'s of its name; the rest follow in order', () => {
  const derived = u.fromTicket(TICKET, 'dev', LOCK, NOW);
  const set = [{ name: 'local', status: 'running' }, { name: 'sandbox', status: 'ready', author: 'ticket' }];
  const out = u.merge(set, derived);
  assert.deepStrictEqual(out.map(e => [e.name, e.source, !!e.alsoLedger]), [['sandbox', 'set', true], ['dev', 'ledger', false], ['local', 'set', false]]);
  assert.deepStrictEqual(u.merge(null, null), []);
});

test('overlay: a skill\'s hosts and commands on the dev env keep the ledger\'s live lock', () => {
  const [, dev] = u.fromTicket(TICKET, 'dev', LOCK, NOW);
  const s = { name: 'dev', kind: 'dev-env', author: 'ticket', fields: [{ label: 'Why', value: 'qa: api' }, { label: 'api host', value: 'dev-api.example.test' }],
    commands: [{ label: 'SSH api', cmd: 'ssh dev-api.example.test' }], source: 'set' };
  const o = u.overlay(s, dev);
  assert.deepStrictEqual([o.status, o.tone, o.expires, o.title, o.source, o.alsoLedger, o.author], ['holds the lock', 'ok', at(1), 'dev', 'set', true, 'ticket']);
  assert.deepStrictEqual(o.fields, [{ label: 'Why', value: 'qa: api' }, { label: 'api host', value: 'dev-api.example.test' }]);
  assert.deepStrictEqual(o.deployed.map(d => d.app), ['api', 'web'], 'the ledger\'s builds while the skill lists none');
  const own = u.overlay({ ...s, status: 'broken', deployed: [{ app: 'worker', commit: 'x' }] }, dev);
  assert.deepStrictEqual([own.status, own.tone, own.deployed.map(d => d.app)], ['broken', undefined, ['worker']], 'a status of its own goes with its own tone, guessed when it gives none');
  assert.strictEqual(u.card(own, NOW).tone, 'bad');
});

test('card: links (main first, unsafe dropped), fields, commands, builds, who and when', () => {
  const c = u.card({ name: 'sb', kind: 'sandbox', status: 'ready', url: 'https://e1.example.test', expires: at(3), author: 'ticket', updated: at(-0.5),
    links: [{ label: 'Mail', url: 'https://mail.example.test' }, { label: 'Bad', url: 'javascript:x' }, { label: '', url: 'https://x.test' }],
    fields: [{ label: 'Region', value: 'us' }, { label: '', value: 'x' }], commands: [{ label: 'SSH', cmd: 'ssh e1' }, { label: 'Empty', cmd: '' }],
    deployed: [{ app: 'api', commit: 'abc', ref: 'main', at: at(-1) }], note: 'Hi', source: 'set' }, NOW);
  assert.strictEqual(c.title, 'sb', 'the name without a title');
  assert.strictEqual(c.tone, 'warn', 'ready but expiring within a day');
  assert.deepStrictEqual(c.links.map(l => l.label), ['Mail'], 'the main page apart, unsafe ones dropped');
  assert.deepStrictEqual([c.url, c.urlText], ['https://e1.example.test/', 'e1.example.test']);
  assert.deepStrictEqual(c.fields, [{ label: 'Region', value: 'us' }]);
  assert.deepStrictEqual(c.commands, [{ label: 'SSH', cmd: 'ssh e1' }]);
  assert.deepStrictEqual(c.deployed, [{ app: 'api', commit: 'abc', build: { hash: 'abc', full: 'abc', dirty: false, text: 'abc' }, ref: 'main', when: '1h ago', at: at(-1), here: true }]);
  assert.strictEqual(c.by, 'ticket');
  assert.strictEqual(c.updated, '30m ago');
  assert.strictEqual(u.card({ name: 'x', source: 'ledger' }, NOW).by, 'the ticket tool');
});

test('shortURL and loginsView: a URL as a card shows it; logins without their passwords', () => {
  assert.strictEqual(u.shortURL('https://e1-web.example.test/'), 'e1-web.example.test');
  assert.strictEqual(u.shortURL('http://h.test/a/b?c=1'), 'h.test/a/b?c=1');
  assert.strictEqual(u.shortURL('https://h.test/' + 'x'.repeat(80), 20), 'h.test/xxxxxxxxxxxx…');
  const v = u.loginsView({ file: '~/.cache/l.json', logins: [{ label: 'partner', user: 'p@x.test', password: 'pw', url: 'https://in.test' },
    { label: '', user: 'a@x.test', password: 'pw2', url: 'javascript:x' }, { label: 'none', password: 'x' }] }, 'https://main.test');
  assert.deepStrictEqual(v, { file: '~/.cache/l.json', missing: false, logins: [
    { label: 'partner', user: 'p@x.test', url: 'https://in.test/' }, { label: 'login', user: 'a@x.test', url: 'https://main.test/' }] });
  assert.ok(!JSON.stringify(v).includes('pw'), 'no password in the view');
  assert.deepStrictEqual(u.loginsView({ file: 'f', missing: true, logins: [] }), { file: 'f', missing: true, logins: [] });
  assert.strictEqual(u.card({ name: 'x', credsFile: '/h/l.json' }, NOW).credsFile, '/h/l.json');
  assert.strictEqual(u.overlay({ name: 'sandbox', credsFile: '/h/l.json' }, { name: 'sandbox', status: 'up' }).credsFile, '/h/l.json');
});

test('model, stripTitle and stripTone sum the cards up', () => {
  const m = u.model([{ name: 'a', status: 'failed' }, { name: 'b', status: 'parked' }, { name: 'c', status: 'ready' }], [], NOW);
  assert.deepStrictEqual([m.cards.length, m.bad, m.warn], [3, 1, 1]);
  assert.strictEqual(u.stripTone(m.cards), 'bad');
  assert.strictEqual(u.stripTone([m.cards[2]]), 'ok');
  assert.strictEqual(u.stripTone([]), '');
  assert.strictEqual(u.stripTitle([]), 'Env (Alt+7)\nnone set for this workspace');
  assert.strictEqual(u.stripTitle([m.cards[0]]), 'Env (Alt+7)\na: failed');
});

test('workspaceOf: a stack group shows its ticket\'s envs', () => {
  assert.strictEqual(u.workspaceOf(null), '');
  assert.strictEqual(u.workspaceOf({ path: '/ws/DEMO-7' }), '/ws/DEMO-7');
  assert.strictEqual(u.workspaceOf({ path: '/ws/DEMO-7-stack/G1', stack: { parent: '/ws/DEMO-7' } }), '/ws/DEMO-7');
});

test('affixes: what values share at both ends, each keeping something of its own', () => {
  assert.deepStrictEqual(u.affixes(['e1-api.x.test', 'e1-web.x.test', 'e1-worker.x.test']), { pre: 'e1-', suf: '.x.test' });
  assert.deepStrictEqual(u.affixes(['solo']), { pre: '', suf: '' });
  assert.deepStrictEqual(u.affixes(['a', 'ab']), { pre: '', suf: '' });
  assert.deepStrictEqual(u.affixes(['x-1', 'x-1']), { pre: 'x-', suf: '' });
  assert.deepStrictEqual(u.affixes(['host-a', 'host-ab']), { pre: 'host-', suf: '' });
});

test('fieldSections gathers fields ending in one word, three or more, the rest as Details', () => {
  const secs = u.fieldSections([{ label: 'Id', value: 'e1' }, { label: 'api host', value: 'e1-api.t' }, { label: 'web host', value: 'e1-web.t' },
    { label: 'Port', value: '80' }, { label: 'worker host', value: 'e1-worker.t' }, { label: 'db url', value: 'pg://' }, { label: 'cache url', value: 'redis://' }]);
  assert.deepStrictEqual(secs.map(s => [s.title, s.rows.map(r => [r.label, r.j])]),
    [['Details', [['Id', 0], ['Port', 3], ['db url', 5], ['cache url', 6]]], ['Hosts', [['api', 1], ['web', 2], ['worker', 4]]]]);
  assert.deepStrictEqual(secs[1].rows.map(r => [r.pre, r.mid, r.suf, r.value]),
    [['e1-', 'api', '.t', 'e1-api.t'], ['e1-', 'web', '.t', 'e1-web.t'], ['e1-', 'worker', '.t', 'e1-worker.t']]);
  assert.deepStrictEqual(u.fieldSections([{ label: 'Port', value: '80' }])[0].rows[0], { label: 'Port', value: '80', j: 0, pre: '', mid: '80', suf: '' });
  assert.deepStrictEqual(u.fieldSections([]), []);
  assert.deepStrictEqual(u.fieldSections([{ label: 'a status', value: '1' }, { label: 'b status', value: '2' }, { label: 'c status', value: '3' }]).map(s => s.title), ['Status']);
});

test('commandSections gathers commands starting with one word, three or more, in a section of it', () => {
  const secs = u.commandSections([{ label: 'Status', cmd: 's' }, { label: 'SSH api', cmd: 't ssh api' }, { label: 'Logs api', cmd: 'l' }, { label: 'SSH web', cmd: 't ssh web' },
    { label: 'SSH worker', cmd: 't ssh worker' }, { label: 'Logs web', cmd: 'l2' }]);
  assert.deepStrictEqual(secs.map(s => [s.title, s.rows.map(r => [r.label, r.j])]),
    [['Commands', [['Status', 0], ['Logs api', 2], ['Logs web', 5]]], ['SSH', [['api', 1], ['web', 3], ['worker', 4]]]]);
  assert.deepStrictEqual(secs[1].rows.map(r => [r.pre, r.mid, r.suf, r.cmd]), [['t ssh ', 'api', '', 't ssh api'], ['t ssh ', 'web', '', 't ssh web'], ['t ssh ', 'worker', '', 't ssh worker']]);
  assert.deepStrictEqual(u.commandSections([]), []);
});

test('cardSections puts a command named for a gathered row beside it, the rest in sections', () => {
  const p = u.cardSections([{ label: 'Id', value: 'e1' }, { label: 'api host', value: 'e1-api.t' }, { label: 'web host', value: 'e1-web.t' }, { label: 'worker host', value: 'e1-worker.t' }],
    [{ label: 'Status', cmd: 's' }, { label: 'SSH api', cmd: 'ssh a' }, { label: 'SSH Web', cmd: 'ssh w' }, { label: 'Logs api', cmd: 'l' }, { label: 'SSH db', cmd: 'ssh d' }, { label: 'Id e1', cmd: 'x' }]);
  assert.deepStrictEqual(p.fields.map(s => [s.title, s.rows.map(r => [r.label, (r.cmds || []).map(c => [c.label, c.cmd, c.j])])]),
    [['Details', [['Id', []]]], ['Hosts', [['api', [['SSH', 'ssh a', 1], ['Logs', 'l', 3]]], ['web', [['SSH', 'ssh w', 2]]], ['worker', []]]]]);
  assert.deepStrictEqual(p.commands.map(s => [s.title, s.rows.map(r => [r.label, r.j])]), [['Commands', [['Status', 0], ['SSH db', 4], ['Id e1', 5]]]]);
});

test('a place in the dev env queue is a wait on others (yellow), worse than ok and below a warning on the strip', () => {
  assert.strictEqual(u.devEnvEnv({ key: 'X-1', devEnvQueue: 1 }, 'dev').tone, 'wait');
  assert.strictEqual(u.toneOf({ tone: 'wait', status: '#1 in the queue' }, NOW), 'wait');
  assert.strictEqual(u.stripTone([{ tone: 'ok' }, { tone: 'wait' }]), 'wait');
  assert.strictEqual(u.stripTone([{ tone: 'wait' }, { tone: 'warn' }]), 'warn');
});

// ---- the pane (one environment per tab, in the shared pane anatomy)

const paneCard = (o = {}) => u.card({ name: 'sandbox', kind: 'sandbox', title: 'Sandbox e1', status: 'ready', url: 'https://e1-web.example.test', author: 'ticket', updated: at(-1), ...o }, NOW);

test('headState: the title, the kind as the chip, one state word with its tone, when it goes', () => {
  const ready = u.headState(paneCard({ expires: at(30) }));
  assert.deepStrictEqual([ready.key, ready.chip, ready.status, ready.tone, ready.stale], ['Sandbox e1', '', 'Ready', 'done', false], 'the title names its kind: no chip says it again');
  assert.strictEqual(u.headState(paneCard({ title: 'e1' })).chip, 'sandbox', 'a title that does not name its kind keeps the chip');
  assert.match(ready.right, /^expires in 1d$/);
  assert.match(ready.rightTip, /^expires in 1d \(.+\)$/, 'the clock stays in the tip');
  const cases = { 'deploy failed': ['Deploy failed', 'fail'], '#2 in the queue': ['#2 in the queue', ''], parked: ['Parked', ''], '': ['', ''] };
  for (const [status, want] of Object.entries(cases)) { const h = u.headState(paneCard({ status })); assert.deepStrictEqual([h.status, h.tone], want, status); }
  assert.strictEqual(u.headState(paneCard({ status: 'queued', tone: 'wait' })).tone, 'wait', 'yellow only for a wait on someone else');
  const gone = u.headState(paneCard({ expires: at(-2) }));
  assert.deepStrictEqual([gone.tone, gone.right, gone.stale], ['fail', 'ran out 2h ago', true]);
  assert.strictEqual(u.headState(paneCard()).right, '1h ago', 'without an expiry, when it was set');
});

test('steps: an env being made shows what it has so far, the first it lacks at work; none otherwise', () => {
  assert.deepStrictEqual(u.steps(paneCard()), []);
  const making = paneCard({ status: 'creating' });
  assert.deepStrictEqual(u.steps(making).map(s => [s.id, s.state, s.note]), [['env', 'ok', 'Sandbox e1'], ['links', 'ok', ''], ['logins', 'run', 'creating'], ['deployed', 'open', '']]);
  assert.strictEqual(u.headState(making).status, 'Creating · 2 of 4');
  assert.strictEqual(u.headState(making).tone, 'prog');
  const all = paneCard({ status: 'deploying', credsFile: '/x.json', deployed: [{ app: 'api' }] });
  assert.deepStrictEqual(u.steps(all).map(s => s.state), ['ok', 'ok', 'ok', 'ok']);
});

test('paneTabs: one per env, the one named shown, else the first; each with its state glyph, its state and when it goes', () => {
  const cards = [paneCard({ expires: at(30) }), paneCard({ name: 'dev', title: 'dev', status: 'handed the lock, not taken up yet', tone: 'warn' }), paneCard({ name: 'old', title: 'old', expires: at(-2) })];
  const t = u.paneTabs(cards, 'dev');
  assert.strictEqual(t.pick, 'dev');
  assert.deepStrictEqual(t.tabs.map(x => [x.id, x.label, x.st, x.count, x.on]), [['sandbox', 'Sandbox e1', 'ok', 'ready · 1d left', false], ['dev', 'dev', 'open', 'handed the lock, not taken up yet', true], ['old', 'old', 'fail', 'ready', false]]);
  assert.match(t.tabs[0].tip, /^Sandbox e1: ready, expires in 1d \(.+\)$/, 'the clock stays in the tip');
  assert.strictEqual(u.paneTabs(cards, 'gone').pick, 'sandbox');
  assert.deepStrictEqual(u.paneTabs([], 'x'), { pick: '', tabs: [] });
});

test('linkRows: the main page first, then the others, each with its place', () => {
  const c = paneCard({ links: [{ label: 'Mail', url: 'https://e1-mail.example.test' }, { label: 'Bad', url: 'javascript:alert(1)' }] });
  assert.deepStrictEqual(u.linkRows(c).map(l => [l.label, l.text, l.j]), [['Main', 'e1-web.example.test', -1], ['Mail', 'e1-mail.example.test', 0]]);
  assert.deepStrictEqual(u.linkRows(paneCard({ url: '' })), []);
});

test('foldSummary, setBy and failure word the fold lines, the foot and the error line', () => {
  const parts = u.cardSections([{ label: 'Id', value: 'e1' }, ...['api', 'web', 'worker'].map(a => ({ label: `${a} host`, value: `e1-${a}.example.test` }))],
    [{ label: 'Status', cmd: 'tool status' }, { label: 'SSH api', cmd: 'tool ssh api' }]);
  assert.strictEqual(u.foldSummary(parts.fields), '4');
  assert.strictEqual(u.foldSummary(parts.commands), '1');
  assert.strictEqual(u.foldSummary([]), '');
  assert.strictEqual(u.setBy(paneCard()), 'Set by ticket 1h ago');
  assert.strictEqual(u.setBy({ ...paneCard(), alsoLedger: true }), 'Set by ticket 1h ago (replaces the ticket tool\'s values)');
  assert.strictEqual(u.setBy({ source: u.SOURCE_LEDGER }), 'From the ticket tool');
  assert.strictEqual(u.failure(paneCard()), null);
  assert.deepStrictEqual(u.failure(paneCard({ status: 'deploy failed' })), { title: 'Sandbox e1: deploy failed', why: '' });
  assert.deepStrictEqual(u.failure(paneCard({ expires: at(-2) })), { title: 'Sandbox e1: ready', why: 'ran out 2h ago' });
});

test('summaryLine: the collapsed line is the env\'s short name and its state', () => {
  const U = require('../web/envutil.js');
  assert.strictEqual(U.summaryLine({ name: 'sandbox', title: 'Sandbox e1', kind: 'sandbox', status: 'Ready' }), 'e1 ready');
  assert.strictEqual(U.summaryLine({ name: 'sandbox', title: 'Sandbox e1', kind: 'sandbox', status: 'Ready', expires: 'expires in 1d (Dec 20 01:11)' }), 'e1 ready · 1d left', 'and in how long it goes, where it fits');
  assert.strictEqual(U.summaryLine({ title: 'Sandbox e1', kind: 'sandbox', status: 'ran out', expired: true, expires: 'ran out 2h ago' }), 'e1 ran out');
  assert.strictEqual(U.summaryLine({ name: 'dev', title: 'dev', kind: 'vm', status: 'queued' }), 'dev queued');
  assert.strictEqual(U.summaryLine({ name: 'x', title: '', kind: '', status: '', expired: true }), 'x expired');
  assert.ok(U.summaryLine({ title: 'A very long environment title indeed', status: 'creating' }).length <= 24);
  assert.strictEqual(U.summaryLine(null), '');
});

test('cutAddress: one line, cut in the middle with its @domain kept; the domain\'s last labels where it alone is too wide; at its end with no @', () => {
  const ink = t => t.length * 10; // ten pixels a letter
  const addr = 'verylongmailboxname@accounts.sandbox.example.test';
  assert.deepStrictEqual(u.cutAddress('admin@example.test', 500, ink), ['admin@example.test', '', '']);
  assert.deepStrictEqual(u.cutAddress(addr, 400, ink), ['verylongm', '\u2026', '@accounts.sandbox.example.test']);
  assert.deepStrictEqual(u.cutAddress(addr, 320, ink), ['v', '\u2026', '@accounts.sandbox.example.test']);
  assert.deepStrictEqual(u.cutAddress(addr, 280, ink), ['ve', '\u2026@\u2026', 'sandbox.example.test']);
  assert.deepStrictEqual(u.cutAddress(addr, 170, ink), ['ve', '\u2026@\u2026', 'example.test']);
  assert.deepStrictEqual(u.cutAddress(addr, 40, ink), ['ve', '\u2026@\u2026', 'test']);
  assert.deepStrictEqual(u.cutAddress('a@accounts.sandbox.example.test', 200, ink), ['a', '@\u2026', 'example.test']);
  assert.deepStrictEqual(u.cutAddress('nobody-at-all-here', 100, ink), ['nobody-at', '\u2026', '']);
  assert.deepStrictEqual([u.cutAddress('', 100, ink), u.cutAddress(null, 100, ink), u.cutAddress('x@y.test', 0, ink)], [['', '', ''], ['', '', ''], ['x@y.test', '', '']]);
  for (const room of [400, 320, 280, 170]) { const [h, m, t] = u.cutAddress(addr, room, ink); assert.ok(ink(h + m + t) <= room, `fits ${room}`); }
});

test('labelWidth is the longest label, from 52 to 200', () => {
  const ink = s => s.length * 6.5;
  const cases = [[['Main', 'Extend a week from today'], 158], [[], 52], [['x'.repeat(40)], 200], [['Id'], 52]];
  for (const [labels, want] of cases) assert.strictEqual(u.labelWidth(labels, ink), want, labels.join('|'));
});

test('foldSummary is the count; setBy takes its moment in words', () => {
  assert.deepStrictEqual([u.foldSummary([{ title: 'Details', rows: [{ label: 'a' }, { label: 'b' }] }, { title: 'Hosts', rows: [{ label: 'c' }] }]), u.foldSummary([])], ['3', '']);
  assert.strictEqual(u.setBy({ by: 'ticket', updated: '1d ago', alsoLedger: true }, 'Wed 14:02'), "Set by ticket Wed 14:02 (replaces the ticket tool's values)");
  assert.strictEqual(u.setBy({ source: u.SOURCE_LEDGER }, 'Wed 14:02'), 'From the ticket tool');
});
