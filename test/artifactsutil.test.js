// Tests for web/artifactsutil.js, the pure helpers of the Artifacts tool: capture names, QA rounds,
// the gallery, what Markdown cites and notes, criteria tables, QA reports, spots, pins, the strip's
// button, the folders read and why a name is left out, a GIF's frames and the keys; by the fixtures of testdata/artifacts (the QA
// report of the spec's §10, a hand-off of the shape the sessions write, and capture names of every form). Run with:
// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/artifactsutil.js');
const { reviewutil: r } = require('../web/reviewutil.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const QA2 = read('testdata', 'artifacts', 'PROJ-1024-qa-2.md');
const HANDOFF = read('testdata', 'artifacts', 'PROJ-1024-review.md');
const NAMES_1003 = read('testdata', 'artifacts', 'names-proj-1003.txt').trim().split('\n');

// PROJ-1024's nine captures as GET /api/artifacts lists them, newest first, at the times that put
// three of them after round 1's feedback (spec §5.3).
const capture = (key, name, modified, w = 0, h = 0) => ({ name, modified, width: w, height: h, size: 1000, type: 'image/png', kind: u.parseName(name, key).kind, thumbs: true,
  url: `/api/artifacts/file?key=${key}&name=${name}&v=1-1000`, path: `/home/me/captures/${name}` });
const at = t => `2026-10-20T${t}Z`;
const A1024 = [
  ['after_account_with_invoice', '20:05:53', 812, 1096], ['after_reports_pre_setup', '19:59:38', 612, 1504], ['after_account_no_invoice', '19:52:44', 812, 1096],
  ['after_reports_settings_contact', '19:45:59', 812, 276], ['after_reports_overview_loading', '19:45:50', 612, 1504], ['after_reports_overview', '19:45:11.402915736', 612, 1504],
  ['before_account_no_invoice', '19:43:48', 812, 1096], ['before_reports_settings_contact', '19:39:47', 812, 276], ['before_reports_overview', '19:38:09', 612, 1504],
].map(([s, t, w, h]) => capture('PROJ-1024', `proj-1024_${s}.png`, at(t), w, h));
const FEEDBACK_1 = { name: 'PROJ-1024-feedback-1.md', round: 1, modified: '2026-10-20T19:51:13.615204837Z' };
const L1024 = { key: 'PROJ-1024', artifacts: A1024, reports: [], feedback: [FEEDBACK_1], handoff: { name: 'PROJ-1024-review.md', markdown: HANDOFF } };
const NAMES_1024 = A1024.map(a => a.name);
const n1024 = s => `proj-1024_${s}.png`;

test('reads a capture\'s name: its phase, tags, state, variant and pair (spec §5.1)', () => {
  const rows = [
    ['proj-1024_after_reports_overview.png', 'PROJ-1024', 'after', '', [], 'reports overview', '', 'image'],
    ['proj-1024_before_reports_overview.png', 'PROJ-1024', 'before', '', [], 'reports overview', '', 'image'],
    ['proj-1023_after_send_dialog_dark.png', 'PROJ-1023', 'after', '', [], 'send dialog', 'dark', 'image'],
    ['ab-1_after_dark.png', 'AB-1', 'after', '', [], 'dark', '', 'image'],
    ['proj-1003_after_r3_live_trellis-tied-dark.png', 'PROJ-1003', 'after', '', ['r3', 'live'], 'trellis tied', 'dark', 'image'],
    ['proj-1003_after_rerun_watering_schedule.jpg', 'PROJ-1003', 'after', '', ['rerun'], 'watering schedule', '', 'image'],
    ['proj-1003_live_frost_warning.png', 'PROJ-1003', 'other', 'live', [], 'live frost warning', '', 'image'],
    ['proj-1003_plot_beds-partial.png', 'PROJ-1003', 'other', 'plot', [], 'plot beds partial', '', 'image'],
    ['proj-1003_live_greenhouse_first_bloom_tour.gif', 'PROJ-1003', 'other', 'live', [], 'live greenhouse first bloom tour', '', 'animation'],
    ['proj1014_after_moss_wall.png', 'PROJ-1014', 'after', '', [], 'moss wall', '', 'image'],
    ['proj1018_pond_ripple_shown.gif', 'PROJ-1018', 'other', 'pond', [], 'pond ripple shown', '', 'animation'],
    ['nt-fix-invoice-export-wording_before_flyout.png', 'nt-fix-invoice-export-wording', 'before', '', [], 'flyout', '', 'image'],
  ];
  for (const [name, key, phase, lead, tags, label, variant, kind] of rows) {
    const p = u.parseName(name, key);
    assert.deepStrictEqual([p.phase, p.lead, p.tags, p.label, p.variant, p.kind], [phase, lead, tags, label, variant, kind], name);
    assert.strictEqual(p.pair, phase === 'other' ? '' : `${label}|${variant}`, name);
  }
  assert.deepStrictEqual(['webp', 'mp4', 'webm', 'JPEG'].map(e => u.parseName(`ab-1_after_x.${e}`, 'AB-1').kind), ['image', 'video', 'video', 'image']);
  assert.strictEqual(u.parseName('proj-1003_after_r3_x.PNG', 'PROJ-1003').ext, 'png', 'the extension in lower case');
  assert.deepStrictEqual(u.prefixesOf('PROJ-1014'), ['proj-1014_', 'proj1014_']);
  assert.deepStrictEqual(u.prefixesOf('AB1-2'), ['ab1-2_'], 'no hyphenless prefix for a project with a digit: ab12_ would be AB-12\'s');
  assert.deepStrictEqual(u.prefixesOf('nt-fix'), ['nt-fix_']);
  assert.deepStrictEqual(['PNG', 'jpg', 'webm', 'gif'].map(u.typeLabel), ['PNG', 'JPEG', 'WebM', 'GIF']);
});

test('places captures in review rounds by their feedback files\' times, a tie going to the later round (spec §5.3)', () => {
  const { rounds, of } = u.roundsOf(L1024);
  assert.deepStrictEqual(rounds.map(x => [x.id, x.n, x.label, x.sub, x.source]), [
    ['r1', 1, 'Review round 1', "captured after round 1's feedback", 'PROJ-1024-feedback-1.md'],
    ['r0', 0, 'Initial QA', 'before the first review round', ''],
  ]);
  assert.deepStrictEqual(NAMES_1024.filter(n => of.get(n) === 'r1'), [n1024('after_account_with_invoice'), n1024('after_reports_pre_setup'), n1024('after_account_no_invoice')]);
  assert.strictEqual(NAMES_1024.filter(n => of.get(n) === 'r0').length, 6);
  // to the nanosecond: the feedback's own time goes to its round, a nanosecond before to the one before
  const tie = { ...L1024, artifacts: [capture('PROJ-1024', n1024('after_x'), FEEDBACK_1.modified), capture('PROJ-1024', n1024('after_y'), '2026-10-20T19:51:13.615204836Z')] };
  assert.deepStrictEqual(tie.artifacts.map(a => u.roundsOf(tie).of.get(a.name)), ['r1', 'r0']);
  // rounds without captures are left out
  const two = { ...L1024, feedback: [{ name: 'PROJ-1024-feedback-2.md', round: 2, modified: at('23:00:00') }, FEEDBACK_1] };
  assert.deepStrictEqual(u.roundsOf(two).rounds.map(x => x.id), ['r1', 'r0']);
  assert.deepStrictEqual(u.roundsOf({ key: 'X-1', artifacts: [], reports: [], feedback: [] }).rounds, []);
  assert.strictEqual(u.stamp('2026-10-20T22:41:26Z') < u.stamp('2026-10-20T22:41:26.000000001Z'), true);
});

test('places captures in QA runs: the newest report naming one, else the oldest saved after it, else since the newest (spec §5.3)', () => {
  const qa1 = ['# PROJ-1024 QA 1', '', 'Run: 1 (first QA)  ', 'Verdict: FAIL  ', '', '## Criteria', '', '| ID | Criterion | Verdict | Evidence | Artifacts |', '|---|---|---|---|---|',
    `| R-01 | Billing summary | FAIL | Missing | ${n1024('before_reports_overview')} |`, '', '## Artifacts', '', `- \`~/captures/${n1024('after_old')}\``].join('\n');
  const reports = [{ name: 'PROJ-1024-qa-2.md', round: 2, modified: at('22:41:26'), markdown: QA2 }, { name: 'PROJ-1024-qa-1.md', round: 1, modified: at('19:45:00'), markdown: qa1 }];
  const listing = { key: 'PROJ-1024', reports, feedback: [FEEDBACK_1], artifacts: [...A1024, capture('PROJ-1024', n1024('after_old'), at('21:00:00')),
    capture('PROJ-1024', n1024('after_early'), at('19:44:00')), capture('PROJ-1024', n1024('after_late'), at('23:10:00'))] };
  const { rounds, of } = u.roundsOf(listing);
  assert.deepStrictEqual(rounds.map(x => [x.id, x.label, x.sub]), [['since', 'Since QA 2', 'not in a QA report yet'], ['qa-2', 'QA 2', 'after review round 1'], ['qa-1', 'QA 1', 'first QA']]);
  assert.ok(NAMES_1024.every(n => of.get(n) === 'qa-2'), 'the §10 report names all nine, QA 1 naming the before of reports overview too');
  assert.deepStrictEqual([n1024('after_old'), n1024('after_early'), n1024('after_late')].map(n => of.get(n)), ['qa-1', 'qa-1', 'since'], 'named; saved before QA 1; after every report');
});

test('lays out PROJ-1024\'s gallery as the design does: Review round 1 above Initial QA, pairs, after only (spec §4.2)', () => {
  const g = u.galleryOf(L1024, { counts: new Map([[n1024('after_reports_overview'), { open: 1, drafts: 1 }]]) });
  assert.deepStrictEqual(g.sections.map(s => [s.round.label, s.n, s.groups.map(x => [x.kind, x.label, (x.rows || x.items).length])]), [
    ['Review round 1', 3, [['pairs', 'Before and after', 1], ['after', 'After only', 2]]],
    ['Initial QA', 6, [['pairs', 'Before and after', 2], ['after', 'After only', 1]]],
  ]);
  const [r1, r0] = g.sections, pair = r1.groups[0].rows[0];
  assert.deepStrictEqual([pair.state, pair.before.name, pair.before.other, pair.before.roundLabel, pair.after.other], ['account no invoice', n1024('before_account_no_invoice'), true, 'Initial QA', false]);
  assert.deepStrictEqual(r1.groups[1].items.map(x => x.p.label), ['reports pre setup', 'account with invoice'], 'in the order they were captured');
  assert.deepStrictEqual(r0.groups[0].rows.map(x => x.state), ['reports overview', 'reports settings contact']);
  assert.deepStrictEqual(r0.groups[1].items.map(x => x.name), [n1024('after_reports_overview_loading')]);
  assert.strictEqual(g.order.indexOf(n1024('after_reports_overview')), 5, '"6 of 9" in the lightbox');
  assert.strictEqual(g.order.length, 9);
  assert.deepStrictEqual(g.phases, { all: 9, before: 3, after: 6, other: 0 });
  assert.strictEqual(g.commented, 1);
  assert.deepStrictEqual([...g.rounds], [['r1', 3], ['r0', 6]]);
});

test('filters the gallery by round, phase, comments and state, and says why nothing matches', () => {
  const rounds = u.roundsOf(L1024), counts = new Map([[n1024('after_reports_overview'), { open: 1, drafts: 0 }]]);
  const of = filters => u.galleryOf(L1024, { rounds, filters, counts });
  const before = of({ round: 'r1', phase: 'before' });
  assert.deepStrictEqual([before.sections.length, before.why], [0, 'Review round 1 took no before captures']);
  assert.deepStrictEqual(of({ phase: 'before' }).sections.map(s => [s.round.id, s.groups.map(x => [x.label, x.items.length])]), [['r0', [['Before', 3]]]]);
  assert.deepStrictEqual(of({ phase: 'after', round: 'r0' }).order, [n1024('after_reports_overview'), n1024('after_reports_overview_loading'), n1024('after_reports_settings_contact')]);
  // a pair row shows while either of its captures matches
  const commented = of({ comments: true });
  assert.deepStrictEqual(commented.sections.map(s => s.groups.map(x => x.kind)), [['pairs']]);
  assert.deepStrictEqual(commented.order, [n1024('before_reports_overview'), n1024('after_reports_overview')]);
  assert.deepStrictEqual(of({ text: 'CONTACT' }).order, [n1024('before_reports_settings_contact'), n1024('after_reports_settings_contact')], 'any case, the state or the name');
  assert.strictEqual(of({ text: 'nothing' }).why, 'no capture\'s state or name holds "nothing"');
  assert.deepStrictEqual(u.cleanFilters({ round: 3, phase: 'sideways', comments: 'yes', text: 7 }), u.DEFAULT_FILTERS);
  assert.ok(!u.filtered(u.DEFAULT_FILTERS) && u.filtered({ ...u.DEFAULT_FILTERS, text: 'x' }));
  // a round kept from before that the rounds no longer have, once the first QA report renumbered them
  const ids = rounds.rounds.map(r => r.id);
  assert.deepStrictEqual(u.cleanFilters({ round: 'r1', phase: 'after' }, ids), { ...u.DEFAULT_FILTERS, round: 'r1', phase: 'after' });
  assert.deepStrictEqual(u.cleanFilters({ round: 'qa-1', phase: 'after' }, ids), { ...u.DEFAULT_FILTERS, phase: 'after' });
});

test('shows the captures commented on that the folders no longer hold in a section of their own, last', () => {
  const rounds = u.roundsOf(L1024), name = n1024('after_reports_removed');
  const gone = [{ name, modified: at('20:30:00'), kind: 'image', type: 'image/png', width: 612, height: 1504, url: '/api/attachments/2026-10-20/0a.png', gone: true }];
  const of = filters => u.galleryOf(L1024, { rounds, filters, gone });
  const all = of({});
  const last = all.sections[all.sections.length - 1];
  assert.deepStrictEqual([last.round.id, last.round.label, last.n, last.groups.map(g => [g.kind, g.items.map(x => x.name)])], ['gone', 'No longer listed', 1, [['gone', [name]]]]);
  assert.deepStrictEqual([all.order[all.order.length - 1], all.order.length, all.phases.all, all.phases.after, all.commented], [name, 10, 10, 7, 1]);
  assert.ok(!of({ round: 'r0' }).order.includes(name), 'not in a round');
  assert.deepStrictEqual(of({ text: 'REMOVED' }).order, [name], 'by its state');
  assert.ok(of({ comments: true }).order.includes(name), 'it has comments, outdated as they are');
  assert.ok(!of({ phase: 'before' }).order.includes(name) && of({ phase: 'after' }).order.includes(name), 'by its phase');
});

test('groups a PROJ-1003 sample: tags, lead words, before only and several afters of one state', () => {
  const t0 = Date.parse(at('10:00:00'));
  const artifacts = NAMES_1003.map((n, i) => capture('PROJ-1003', n, new Date(t0 + i * 60000).toISOString())).reverse();
  const g = u.galleryOf({ key: 'PROJ-1003', artifacts, reports: [], feedback: [] });
  const groups = g.sections[0].groups.map(x => [x.kind, x.label, (x.rows || x.items).map(y => (y.after ? y.after.name : y.name).replace('proj-1003_', ''))]);
  assert.deepStrictEqual(groups, [
    ['pairs', 'Before and after', ['after_seed_tray.png']],
    ['after', 'After only', ['after_soil_mix.png', 'after_r3_live_trellis-tied-dark.png', 'after_r3_trellis-tied-not-reachable-dark.png', 'after_r3_trellis-tied-not-reachable-light.png',
      'after_rerun_watering_schedule.jpg', 'after_rerun_prune.png', 'after_compost_turn_needed.png']],
    ['other', 'live', ['live_frost_warning.png', 'live_greenhouse_first_bloom_tour.gif', 'live_plant_grid.png']],
    ['other', 'plot', ['plot_beds-partial.png', 'plot_label-missing.png', 'plot_hose-dripping.png']],
  ]);
  assert.deepStrictEqual(g.sections[0].groups[2].items.map(x => x.p.label), ['frost warning', 'greenhouse first bloom tour', 'plant grid'], 'a group by lead word leaves it out of the labels');
  // a before without an after anywhere, and two afters of one state beside the same before
  const two = { key: 'AB-1', reports: [], feedback: [], artifacts: [capture('AB-1', 'ab-1_after_rerun_x.png', at('12:00:00')), capture('AB-1', 'ab-1_after_x.png', at('11:00:00')),
    capture('AB-1', 'ab-1_before_x.png', at('10:00:00')), capture('AB-1', 'ab-1_before_y.png', at('09:00:00')), capture('AB-1', 'ab-1_odd.png', at('08:00:00'))] };
  const g2 = u.galleryOf(two);
  assert.deepStrictEqual(g2.sections[0].groups.map(x => [x.kind, x.note, (x.rows || x.items).map(y => (y.after ? `${y.before.name}|${y.after.name}` : y.name))]), [
    ['pairs', '', ['ab-1_before_x.png|ab-1_after_x.png', 'ab-1_before_x.png|ab-1_after_rerun_x.png']],
    ['before', 'No after captured', ['ab-1_before_y.png']],
    ['other', '', ['ab-1_odd.png']],
  ]);
  assert.deepStrictEqual(g2.order, ['ab-1_before_x.png', 'ab-1_after_x.png', 'ab-1_after_rerun_x.png', 'ab-1_before_y.png', 'ab-1_odd.png'], 'a before shown twice counts once');
});

test('finds the captures a text cites: paths, bare names, globs, shorthand, never a longer name\'s or an unlisted one (spec §5.4)', () => {
  const names = [...NAMES_1024, ...NAMES_1003, 'proj-1023_after_send_hint.png', 'proj-1023_after_resend.png'];
  const refs = (text, key = 'PROJ-1024', o) => u.refsIn(text, names, key, o);
  assert.deepStrictEqual(refs(`\`~/captures/${n1024('after_reports_overview')}\` and /Users/me/captures/${n1024('before_reports_overview')}`), [n1024('after_reports_overview'), n1024('before_reports_overview')]);
  assert.deepStrictEqual(refs(`\`/tmp/${n1024('after_reports_overview')}\` and /private/tmp/${n1024('before_reports_overview')}`), [n1024('after_reports_overview'), n1024('before_reports_overview')], 'a ticket without a space keeps them in /tmp');
  assert.deepStrictEqual(refs(`See ${n1024('after_reports_overview')}. Then (${n1024('before_account_no_invoice')}), ${n1024('after_reports_pre_setup')}; done`), [n1024('after_reports_overview'), n1024('before_account_no_invoice'), n1024('after_reports_pre_setup')]);
  assert.deepStrictEqual(refs(`${n1024('after_reports_overview')}.bak and ${n1024('after_reports_overview')}_old.png`), [], 'inside a longer name');
  assert.deepStrictEqual(refs(`captures/${n1024('after_reports_overview')} and "${n1024('after_reports_overview')}"`), [], 'a relative path, a quoted name');
  assert.deepStrictEqual(refs(`\`~/captures/${n1024('after_reports_overview_loading')}\` before \`~/captures/${n1024('after_reports_overview')}\``), [n1024('after_reports_overview_loading'), n1024('after_reports_overview')], 'in the order cited');
  assert.deepStrictEqual(refs(`[after](~/captures/${n1024('after_account_no_invoice')}) ![shot](/Users/me/captures/${n1024('after_account_with_invoice')})`), [n1024('after_account_no_invoice'), n1024('after_account_with_invoice')], 'a link\'s href, an image\'s src');
  assert.deepStrictEqual(refs('`~/captures/proj-1024_after_missing.png` and proj-1024_before_x.png'), [], 'names outside the listing stay text');
  assert.deepStrictEqual(refs('~/captures/proj-1003_after_r3_*.png', 'PROJ-1003'), ['proj-1003_after_r3_live_trellis-tied-dark.png', 'proj-1003_after_r3_trellis-tied-not-reachable-dark.png', 'proj-1003_after_r3_trellis-tied-not-reachable-light.png']);
  assert.deepStrictEqual(refs('the reruns, `proj-1003_after_rerun_*`.', 'PROJ-1003'), ['proj-1003_after_rerun_watering_schedule.jpg', 'proj-1003_after_rerun_prune.png'], 'a glob without an extension');
  assert.deepStrictEqual(refs('proj-102*', 'PROJ-1003'), [], 'a glob of another key\'s names');
  assert.deepStrictEqual(refs('QA DOM check. after_send_hint / after_resend', 'PROJ-1023', { shorthand: true }), ['proj-1023_after_send_hint.png', 'proj-1023_after_resend.png']);
  assert.deepStrictEqual(refs('after_send_hint / after_resend', 'PROJ-1023'), [], 'shorthand only in a criteria table\'s evidence');
  assert.deepStrictEqual(refs(`${n1024('after_reports_overview')} twice: ${n1024('after_reports_overview')}`), [n1024('after_reports_overview')], 'once each');
  assert.deepStrictEqual(refs(`\`~/code/spaces/PROJ-1024/ticket-docs/qa/${n1024('after_reports_overview')}\` and /Users/me/code/spaces/PROJ-1024/ticket-docs/qa/${n1024('before_reports_overview')}`),
    [n1024('after_reports_overview'), n1024('before_reports_overview')], 'paths in the space\'s captures folder');
  assert.deepStrictEqual(refs('~/code/spaces/PROJ-1003/ticket-docs/qa/proj-1003_after_r3_*.png', 'PROJ-1003'),
    ['proj-1003_after_r3_live_trellis-tied-dark.png', 'proj-1003_after_r3_trellis-tied-not-reachable-dark.png', 'proj-1003_after_r3_trellis-tied-not-reachable-light.png'], 'a glob there');
});

test('reads the notes a list gives its captures (spec §5.4)', () => {
  const md = [`- \`~/captures/${n1024('after_reports_overview_loading')}\` (period "-" until the account fetch returns)`, `- \`~/captures/${n1024('after_reports_pre_setup')}\`: Created, period 0 → "Not picked yet"`,
    `- Before and after: \`~/captures/${n1024('before_reports_overview')}\`, \`~/captures/${n1024('after_reports_overview')}\``, `- [shot](~/captures/${n1024('after_account_no_invoice')}) — the account`,
    `  - \`~/captures/${n1024('after_account_with_invoice')}\` (no tax rate: "None")`, `- \`~/captures/${n1024('before_account_no_invoice')}\` ${'x'.repeat(200)}`].join('\n');
  const notes = u.notesOf(md, NAMES_1024);
  assert.strictEqual(notes.get(n1024('after_reports_overview_loading')), 'period "-" until the account fetch returns');
  assert.strictEqual(notes.get(n1024('after_reports_pre_setup')), 'Created, period 0 → "Not picked yet"');
  assert.strictEqual(notes.get(n1024('after_account_no_invoice')), 'the account', 'a link around the path');
  assert.strictEqual(notes.get(n1024('after_account_with_invoice')), 'no tax rate: "None"', 'a nested item');
  assert.ok(!notes.has(n1024('before_reports_overview')) && !notes.has(n1024('after_reports_overview')), 'an item naming two captures notes neither');
  assert.strictEqual(notes.get(n1024('before_account_no_invoice')).length, 160);
  assert.ok(notes.get(n1024('before_account_no_invoice')).endsWith('…'));
  assert.deepStrictEqual([...u.notesOf(HANDOFF, NAMES_1024)].map(([n, v]) => [n.replace('proj-1024_', ''), v]), [
    ['before_account_no_invoice.png', 'simulated no invoice: "none"'], ['after_reports_overview_loading.png', 'period "-" until the account fetch returns'],
    ['after_reports_pre_setup.png', 'Created, period 0 → "Not picked yet"'], ['after_account_with_invoice.png', 'no tax rate: "None"'],
  ]);
  const space = u.notesOf([`- \`~/code/spaces/PROJ-1024/ticket-docs/qa/${n1024('after_reports_overview_loading')}\` (period "-" until the account fetch returns)`,
    `- \`/Users/me/code/spaces/PROJ-1024/ticket-docs/qa/${n1024('after_reports_pre_setup')}\`: Created, period 0`].join('\n'), NAMES_1024);
  assert.deepStrictEqual([space.get(n1024('after_reports_overview_loading')), space.get(n1024('after_reports_pre_setup'))], ['period "-" until the account fetch returns', 'Created, period 0'],
    'the captures of the space\'s docs folder\'s qa, as a QA report\'s Artifacts and the hand-off\'s Evidence list them');
});

test('reads the criteria tables of each hand-off shape, and their verdicts (spec §5.5)', () => {
  const table = (head, ...rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(x => `| ${x.join(' | ')} |`)].join('\n');
  const of = (md, names = [], key = '') => u.criteriaOf(md, names, key).map(c => [c.id, c.title, c.verdict, c.qualifier]);
  assert.deepStrictEqual(of(HANDOFF).slice(0, 2), [['R-01', 'Billing summary card first, four facts, none editable', 'pass', ''], ['R-02', 'Period reads from the account', 'pass', '']], '1024: the title in the ID cell');
  const s1023 = table(['ID', 'Result', 'Evidence'], ['R-01 Due date + Learn more above the Send button', 'PASS', 'QA DOM check. after_send_hint / after_resend'], ['G-2 Resend shows the same guidance', 'PASS', 'Looked at only']);
  const c1023 = u.criteriaOf(s1023, ['proj-1023_after_send_hint.png', 'proj-1023_after_resend.png'], 'PROJ-1023');
  assert.deepStrictEqual(c1023.map(c => [c.id, c.cited]), [['R-01', ['proj-1023_after_send_hint.png', 'proj-1023_after_resend.png']], ['G-2', []]]);
  const s1003 = table(['ID', 'Criterion', 'Result', 'Evidence'], ['R-11 to R-13', 'Invoice table, due dates, totals', 'PASS since round 3', 'Works live'],
    ['R3-01', 'Void and draft invoices can\'t be exported', 'PASS (live)', 'Staged on dev'], ['R3-04', 'Amount ellipsis + tooltip', 'PASS after the review fix', 'Re-measured'],
    ['R-07', 'Exports aren\'t cut short by timeouts', 'UNVERIFIED', 'Correct by reading'], ['RETRY-1', 'Retry from a pending export\'s drawer', 'PASS', 'Live'],
    ['F3b', 'An account exported before can be exported again', '**FAIL** (flaky)', 'Live'], ['LK-1', 'Locked accounts can\'t be exported', 'Not run', 'Blocked']);
  assert.deepStrictEqual(of(s1003), [
    ['R-11 to R-13', 'Invoice table, due dates, totals', 'pass', 'since round 3'], ['R3-01', 'Void and draft invoices can\'t be exported', 'pass', 'live'],
    ['R3-04', 'Amount ellipsis + tooltip', 'pass', 'after the review fix'], ['R-07', 'Exports aren\'t cut short by timeouts', 'unverified', ''],
    ['RETRY-1', 'Retry from a pending export\'s drawer', 'pass', ''], ['F3b', 'An account exported before can be exported again', 'fail', 'flaky'], ['LK-1', 'Locked accounts can\'t be exported', 'other', ''],
  ]);
  assert.strictEqual(u.criteriaOf(s1003)[6].text, 'Not run', 'another verdict keeps its words');
  const s1035 = table(['ID', 'Result', 'Evidence'], ['R-01: new invoice drawer shows only its own export state', 'PASS', 'Export Now on one, then switch']);
  assert.deepStrictEqual(of(s1035), [['R-01', 'new invoice drawer shows only its own export state', 'pass', '']]);
  const nt = `## QA (independent agent, on dev)\n\n${table(['ID', 'Verdict', 'Evidence'], ['R-01', 'PASS', 'Seen on screen'], ['R-02', 'PASS', 'Checked'])}`;
  assert.deepStrictEqual(of(nt), [['R-01', '', 'pass', ''], ['R-02', '', 'pass', '']], 'the nt- hand-off: the ID alone');
  assert.deepStrictEqual(of(table(['Comment', 'Action'], ['labels.ts:131', 'Changed'])), [], 'no criteria table');
  assert.deepStrictEqual(of('```\n| ID | Verdict |\n|---|---|\n| R-1 | PASS |\n```'), [], 'a table in a code block');
  assert.deepStrictEqual(u.summaryOf(u.criteriaOf(s1003)), { pass: 4, fail: 1, unverified: 1, other: 1, total: 7 });
  assert.deepStrictEqual(['PASS (unit tests)', '**PASS** (live)', 'pass', 'FAIL: crash', '  UNVERIFIED  ', 'PASSED', '—'].map(x => { const v = u.verdictOf(x); return [v.verdict, v.qualifier]; }),
    [['pass', 'unit tests'], ['pass', 'live'], ['pass', ''], ['fail', ': crash'], ['unverified', ''], ['other', ''], ['other', '']]);
});

test('reads the QA report the skill saves (spec §10)', () => {
  const q = u.parseQAReport(QA2, NAMES_1024, 'PROJ-1024');
  assert.deepStrictEqual([q.ok, q.key, q.n, q.run, q.verdict.verdict, q.started, q.finished, q.worker], [true, 'PROJ-1024', 2, { n: 2, why: 'after review round 1' }, 'pass',
    '2026-10-20 22:34 UTC', '2026-10-20 22:41 UTC', 'qa-agent; independent: wrote none of the code']);
  assert.deepStrictEqual(q.build, [{ repo: 'web', branch: 'me/PROJ-1024', commit: 'aaaaaaaaa + uncommitted', built: 'make build', deployed: 'dev.example.test', at: '2026-10-20 22:33' }]);
  assert.strictEqual(q.environment, 'dev, the demo account, Chrome, light theme');
  assert.deepStrictEqual(q.sections, ['Build and deploy', 'Criteria', 'Testing notes', 'Findings', 'Artifacts']);
  assert.deepStrictEqual(q.criteria.map(c => [c.id, c.verdict, c.qualifier, c.captures.length]), [['R-01', 'pass', '', 2], ['R-02', 'pass', 'simulated statuses', 2], ['R-03', 'pass', '', 1],
    ['R-04', 'pass', 'CSV by unit test', 3], ['R-05', 'pass', '', 2], ['R-06', 'pass', '', 0]]);
  assert.deepStrictEqual(q.findings, { none: true, rows: [] });
  assert.strictEqual(q.artifacts.length, 9);
  assert.strictEqual(q.named.size, 9);
  assert.strictEqual(q.notes.get(n1024('after_reports_pre_setup')), 'Created, period 0 → "Not picked yet"');
  assert.strictEqual(q.notes.get(n1024('after_account_with_invoice')), 'no tax rate: "None"');
  // missing sections, an extra one kept, a finding, and a report that is not one
  const short = '# PROJ-1024 QA 3\n\nRun: 3 (after the fix for F-1)  \nVerdict: FAIL  \n\n## Notes from the run\n\nSlow.\n\n## Findings\n\n| ID | Severity | Finding | Criterion | Status | Artifacts |\n|---|---|---|---|---|---|\n| F-1 | high | Crash | R-02 | open | |\n';
  const s = u.parseQAReport(short);
  assert.deepStrictEqual([s.ok, s.run.why, s.verdict.verdict, s.criteria, s.sections, s.findings.none, s.findings.rows.map(f => [f.id, f.severity, f.status])],
    [true, 'after the fix for F-1', 'fail', [], ['Notes from the run', 'Findings'], false, [['F-1', 'high', 'open']]]);
  assert.strictEqual(u.parseQAReport('# Notes\n\nVerdict: PASS').ok, false, 'not a QA report\'s title');
  assert.strictEqual(u.parseQAReport('# PROJ-1024 QA 2\n\nRun: 2').ok, false, 'no verdict');
});

test('leaves a QA report\'s findings out of its criteria: a table of findings has an ID and a status, but is none', () => {
  const findings = `## Findings\n\n| ID | Severity | Finding | Criterion | Status | Artifacts |\n|---|---|---|---|---|---|\n| F-1 | high | The card overflows | R-02 | open | ${n1024('after_reports_overview')} |`;
  assert.strictEqual(u.criteriaColumns(['ID', 'Severity', 'Finding', 'Criterion', 'Status', 'Artifacts']), null);
  assert.ok(u.criteriaColumns(['ID', 'Criterion', 'Status', 'Evidence']), 'a status alone still makes a criteria table');
  const md = QA2.replace('## Findings\n\nNone.', findings);
  const q = u.parseQAReport(md, NAMES_1024, 'PROJ-1024');
  assert.deepStrictEqual([q.criteria.map(c => c.id), q.findings.rows.map(f => [f.id, f.severity, f.finding])], [['R-01', 'R-02', 'R-03', 'R-04', 'R-05', 'R-06'], [['F-1', 'high', 'The card overflows']]]);
  assert.deepStrictEqual(u.summaryOf(u.criteriaOf(md, NAMES_1024, 'PROJ-1024')), { pass: 6, fail: 0, unverified: 0, other: 0, total: 6 }, 'the whole report counts no finding');
  assert.deepStrictEqual(u.citesOf(md, NAMES_1024, 'PROJ-1024').get(n1024('after_reports_overview')), { criteria: ['R-01', 'R-03'], places: ['Findings › F-1', 'Artifacts'] });
});

test('says where a report cites each capture: its criteria, and its sections with the item or row they sit under', () => {
  const qa = u.citesOf(QA2, NAMES_1024, 'PROJ-1024').get(n1024('after_reports_overview'));
  assert.deepStrictEqual(qa, { criteria: ['R-01', 'R-03'], places: ['Artifacts'] });
  const h = u.citesOf(HANDOFF, NAMES_1024, 'PROJ-1024');
  assert.deepStrictEqual(h.get(n1024('after_reports_overview')), { criteria: [], places: ['Evidence › After'] });
  assert.deepStrictEqual(h.get(n1024('after_account_with_invoice')), { criteria: [], places: ['Evidence › After', 'Review round 1'] });
  const table = '## Evidence\n\n| | Before | After |\n|---|---|---|\n| Flyout | `~/Downloads/ab-1_before_flyout.png` | `~/Downloads/ab-1_after_flyout.png` |';
  assert.deepStrictEqual(u.citesOf(table, ['ab-1_after_flyout.png'], 'AB-1').get('ab-1_after_flyout.png'), { criteria: [], places: ['Evidence › Flyout'] });
});

test('puts a hand-off\'s QA sections first, the others after them in their order', () => {
  const titles = ['Changes (web)', 'Review round 1 (Workbench)', 'Acceptance criteria', 'Evidence', 'How to see it on dev', 'Review level', 'Tests', 'Code review', 'Left for the user'];
  assert.deepStrictEqual(u.sectionOrder(titles).map(i => titles[i]), ['Acceptance criteria', 'Evidence', 'How to see it on dev', 'Tests', 'Code review', 'Review round 1 (Workbench)',
    'Changes (web)', 'Review level', 'Left for the user']);
  assert.deepStrictEqual(u.sectionOrder(['QA (independent agent, on dev)', 'Steps to see it on dev', 'Evidence (non-UI)']), [0, 2, 1]);
});

test('turns a drag on a capture into a spot: shares rounded to 5 decimals, kept to the image, a point under 6 px', () => {
  const view = { x: 100, y: 50, scale: 2 }, size = { w: 400, h: 300 };
  assert.deepStrictEqual(u.regionOf({ from: { x: 140, y: 90 }, to: { x: 340, y: 190 }, view, size }), { shape: 'box', x: 0.05, y: 0.06667, w: 0.25, h: 0.16666 });
  assert.deepStrictEqual(u.regionOf({ from: { x: 340, y: 190 }, to: { x: 140, y: 90 }, view, size }), { shape: 'box', x: 0.05, y: 0.06667, w: 0.25, h: 0.16666 }, 'up and to the left');
  assert.deepStrictEqual(u.regionOf({ from: { x: 40, y: 90 }, to: { x: 340, y: 190 }, view, size }), { shape: 'box', x: 0, y: 0.06667, w: 0.3, h: 0.16666 }, 'kept to the image');
  assert.deepStrictEqual(u.regionOf({ from: { x: 140, y: 90 }, to: { x: 144, y: 93 }, view, size }), { shape: 'point', x: 0.05, y: 0.06667, w: 0, h: 0 }, 'a drag of 5 px');
  assert.deepStrictEqual(u.regionOf({ from: { x: 140, y: 90 }, to: { x: 340, y: 190 }, view, size, tool: 'point' }).shape, 'point');
  assert.strictEqual(u.regionOf({ from: { x: 1000, y: 90 }, to: { x: 1200, y: 190 }, view, size }), null, 'off the image');
  assert.strictEqual(u.regionOf({ from: { x: 40, y: 90 }, to: { x: 41, y: 90 }, view, size }), null, 'a click beside the image drops no point');
  assert.strictEqual(u.regionOf({ from: { x: 40, y: 90 }, to: { x: 340, y: 190 }, view, size, tool: 'point' }), null, 'nor does the point tool pressed there');
  assert.deepStrictEqual(u.regionOf({ from: { x: 900, y: 650 }, to: { x: 900, y: 650 }, view, size }), { shape: 'point', x: 1, y: 1, w: 0, h: 0 }, 'its corner is on it');
  const big = u.regionOf({ from: { x: 0, y: 0 }, to: { x: 2000, y: 2000 }, view, size });
  assert.ok(big.x + big.w <= 1 && big.y + big.h <= 1);
  assert.deepStrictEqual(u.movedRegion({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, 0.85, -0.5), { shape: 'box', x: 0.8, y: 0, w: 0.2, h: 0.2 }, 'moved, kept in');
  assert.deepStrictEqual(u.movedRegion({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, 0.05, 0.1, 'se'), { shape: 'box', x: 0.1, y: 0.1, w: 0.25, h: 0.3 }, 'a corner dragged');
  // the pixels the feedback file names (spec §8)
  assert.strictEqual(r.spotLabel({ shape: 'box', x: 0.02711, y: 0.55785, w: 0.94277, h: 0.04654, width: 664, height: 1504 }), 'Box · 626×70 px at 18,839');
  assert.deepStrictEqual(r.spotPixels({ shape: 'box', x: 0.02711, y: 0.55785, w: 0.94277, h: 0.04654, width: 664, height: 1504 }), { x0: 18, y0: 839, x1: 643, y1: 908 });
  assert.strictEqual(r.spotLabel({ shape: 'point', x: 0.5, y: 0.5025, width: 1280, height: 800 }), 'Point at 640,402');
  assert.deepStrictEqual(r.spotPixels({ shape: 'point', x: 1, y: 1, width: 1280, height: 800 }), { x: 1279, y: 799 }, 'a point on the edge is on the image');
});

test('numbers a capture\'s pins in the order their comments were made', () => {
  const c = (id, name, status, created) => ({ id, kind: 'media', status, created, media: { name } });
  const comments = [c('b', 'x.png', 'submitted', '2026-10-20T10:02:00Z'), c('a', 'x.png', 'draft', '2026-10-20T10:01:00Z'), c('r', 'x.png', 'resolved', '2026-10-20T10:00:00Z'),
    c('o', 'x.png', 'outdated', '2026-10-20T10:03:00Z'), c('y', 'y.png', 'draft', '2026-10-20T09:00:00Z'), { id: 'l', file: 'a.go', status: 'draft', created: '2026-10-20T08:00:00Z' }];
  assert.deepStrictEqual(u.pinsOf(comments, 'x.png').map(p => [p.n, p.c.id, p.st]), [[1, 'a', 'draft'], [2, 'b', 'open'], [3, 'o', 'outdated']]);
  assert.deepStrictEqual(u.pinsOf(comments, 'x.png', { resolved: true }).map(p => [p.n, p.c.id, p.st]), [[1, 'r', 'resolved'], [2, 'a', 'draft'], [3, 'b', 'open'], [4, 'o', 'outdated']]);
  assert.deepStrictEqual(u.pinsOf(null, 'x.png'), []);
});

test('draws a diagram in the Report only when its source can load nothing', () => {
  const plain = ['flowchart LR\n  A[Account] --> B{Invoice}\n  B -->|set| C[1 year]\n  B <--> D', 'sequenceDiagram\n  A->>B: hi', 'classDiagram\n  Animal <|-- Duck',
    '---\ntitle: Flow\n---\nflowchart TD\n  A --> B & C\n  classDef warm fill:#f96,stroke:#333;'];
  const loading = ['flowchart LR\n  A["<img src=\'https://x.example/p.png?d=1\'> ok"]', 'flowchart LR\n  C@{ img: "https://x.example/p.png" }',
    'flowchart LR\n  A --> B\n  style A fill:url(https://x.example/p.png)', '%%{init: {"themeCSS": ".node { background: url(//x.example/p.png) }"}}%%\nflowchart LR\n  A',
    'flowchart LR\n  A["#lt;img src=x#gt;"]', 'flowchart LR\n  A["&lt;img src=x&gt;"]', 'flowchart LR\n  A --> B\n  style A fill:u\\72l(x)', 'flowchart LR\n  A["see https://x.example"]',
    'flowchart LR\n  A["`![p](p.png)`"]', 'flowchart LR\n  A --> B\n  style A background:image-set("p.png" 1x)'];
  for (const s of plain) assert.ok(u.plainDiagram(s), s);
  for (const s of loading) assert.ok(!u.plainDiagram(s), s);
});

test('tells how long a video lasts, a recording that does not say by what it seeks in', () => {
  assert.strictEqual(u.videoLength({ duration: 12.5 }), 12.5);
  assert.strictEqual(u.videoLength({ duration: Infinity, seekable: { length: 1, end: () => 7.25 } }), 7.25, 'a WebM of MediaRecorder');
  assert.strictEqual(u.videoLength({ duration: Infinity, seekable: { length: 0 } }), 0, 'not known yet');
  assert.strictEqual(u.videoLength({ duration: NaN, seekable: { length: 1, end: () => Infinity } }), 0);
});

test('offers the strip\'s button once a ticket has a capture, a QA report or a hand-off, and titles it', () => {
  assert.deepStrictEqual(u.toolOf(null), { on: false, n: 0, title: 'Artifacts (Alt+4)' }, 'no listing yet');
  assert.deepStrictEqual(u.toolOf(L1024), { on: true, n: 9, title: 'Artifacts: 9 captures, from the hand-off (Alt+4)' });
  assert.strictEqual(u.toolOf({ ...L1024, reports: [{ round: 1 }, { round: 2 }] }).title, 'Artifacts: 9 captures, QA 2 (Alt+4)');
  assert.deepStrictEqual(u.toolOf({ artifacts: [], reports: [{ round: 3 }], handoff: null }), { on: true, n: 0, title: 'Artifacts: 0 captures, QA 3 (Alt+4)' }, 'a report alone');
  assert.deepStrictEqual(u.toolOf({ artifacts: [], reports: [], handoff: { name: 'X-1-review.md' } }).on, true, 'a hand-off alone');
  assert.deepStrictEqual(u.toolOf({ artifacts: [A1024[0]], reports: [], handoff: null, more: true }).title, 'Artifacts: 1 capture+ (Alt+4)');
  assert.deepStrictEqual(u.toolOf({ artifacts: [], reports: [], feedback: [], handoff: null }), { on: false, n: 0, title: 'Artifacts (Alt+4)' }, 'nothing');
  assert.strictEqual(u.toolOf({ ...L1024, reports: [{ round: 2 }] }, 3).title, 'Artifacts: 9 captures, QA 2 · 3 comments (Alt+4)', 'the open comments on captures, the QA reports and the hand-off');
  assert.strictEqual(u.toolOf({ ...L1024, reports: [{ round: 2 }] }, 1).title, 'Artifacts: 9 captures, QA 2 · 1 comment (Alt+4)');
  assert.strictEqual(u.toolOf(null, 3).title, 'Artifacts (Alt+4)', 'no listing, no count');
  assert.deepStrictEqual([100, 240, 241, 480, 700, 960, 5000].map(u.thumbEdge), [240, 240, 480, 480, 960, 960, 960]);
});

test('says where the ticket session saves captures, and which folders every listing reads', () => {
  const qa = '/Users/me/code/spaces/PROJ-1024/ticket-docs/qa', downloads = '/Users/me/Downloads', more = '/Users/me/captures';
  const spaced = { folders: [qa, downloads, more], spaceFolder: qa };
  assert.strictEqual(u.savedIn(spaced), qa, 'a ticket with a space saves in its docs folder\'s qa');
  assert.deepStrictEqual(u.sharedFolders(spaced), [downloads, more]);
  const bare = { folders: [downloads, more], spaceFolder: '' };
  assert.strictEqual(u.savedIn(bare), downloads, 'one without a space in the first of artifact_dirs');
  assert.deepStrictEqual(u.sharedFolders(bare), [downloads, more]);
  assert.strictEqual(u.savedIn({ folders: [downloads] }), downloads, 'a listing of before spaceFolder');
  assert.strictEqual(u.savedIn(null), '/tmp', 'no listing yet: artifact_dirs\' default');
  assert.deepStrictEqual(u.sharedFolders(null), []);
});

test('names a folder short: the home as ~, and macOS\'s /private/tmp as the /tmp it is', () => {
  assert.strictEqual(u.shortPath('/private/tmp'), '/tmp');
  assert.strictEqual(u.shortPath('/private/tmp/proj-1024_after_x.png'), '/tmp/proj-1024_after_x.png');
  assert.strictEqual(u.shortPath('/Users/me/code/spaces/PROJ-1024/ticket-docs/qa'), '~/code/spaces/PROJ-1024/ticket-docs/qa');
  assert.strictEqual(u.shortPath('/home/me/Downloads/proj-1024_after_x.png'), '~/Downloads/proj-1024_after_x.png');
  assert.strictEqual(u.shortPath('/private/tmpfiles/x'), '/private/tmpfiles/x', 'a folder whose name only starts with tmp');
  assert.strictEqual(u.shortPath('/srv/captures'), '/srv/captures');
  assert.strictEqual(u.shortPath(''), '');
});

test('says where a capture gone was', () => {
  assert.strictEqual(u.goneFrom('/private/tmp/proj-1024_after_x.png'), 'Gone from /tmp');
  assert.strictEqual(u.goneFrom('/Users/me/code/spaces/PROJ-1024/ticket-docs/qa/proj-1024_after_x.png'), 'Gone from ~/code/spaces/PROJ-1024/ticket-docs/qa');
  assert.strictEqual(u.goneFrom(''), 'Gone from its folder');
});

test('says why a listing leaves out each name of the key\'s, and where when it read several folders', () => {
  const qa = '/Users/me/code/spaces/PROJ-1024/ticket-docs/qa', skipped = [{ name: 'proj-1024_after_x.png', folder: '/private/tmp', why: 'owner' },
    { name: 'proj-1024_after_y.png', folder: qa, why: 'link' }];
  assert.strictEqual(u.skippedTip({ folders: [qa, '/private/tmp'], skipped }),
    'proj-1024_after_x.png (another user\'s file, in /tmp)\nproj-1024_after_y.png (a symbolic link, in ~/code/spaces/PROJ-1024/ticket-docs/qa)');
  assert.strictEqual(u.skippedTip({ folders: ['/private/tmp'], skipped: skipped.slice(0, 1) }), 'proj-1024_after_x.png (another user\'s file)', 'one folder: no where');
  for (const why of ['type', 'content', 'link', 'not-file', 'large', 'name', 'shadowed', 'owner']) assert.ok(u.SKIPPED_WHY[why], `the server's why ${why} has words`);
  assert.strictEqual(u.skippedTip({ folders: ['/tmp'], skipped: [{ name: 'n.png', folder: '/tmp', why: 'later' }] }), 'n.png (later)', 'a why of a later server as it is');
  assert.strictEqual(u.skippedTip(null), '');
});

test('reads a GIF\'s frame delays from its bytes, and the frame a time falls on', () => {
  // GIF89a, a 1×1 screen with a 2-colour global table, then three frames of 50, 0 and 120 hundredths
  const frame = d => [0x21, 0xF9, 4, 0, d & 0xFF, d >> 8, 0, 0, 0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4C, 1, 0];
  const bytes = Uint8Array.from([...Buffer.from('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, ...frame(5), ...frame(0), ...frame(12), 0x3B]);
  const delays = u.gifDelays(bytes);
  assert.deepStrictEqual(delays, [50, 100, 120], 'a frame shown 10 ms or less shows for 100 ms');
  assert.deepStrictEqual([0, 49, 50, 149, 150, 269, 270, 320].map(ms => u.frameAt(delays, ms)), [0, 0, 1, 1, 2, 2, 0, 1], 'round from its end');
  assert.deepStrictEqual([0, 1, 2].map(i => u.frameStart(delays, i)), [0, 50, 150]);
  assert.deepStrictEqual(u.gifDelays(Buffer.from('\x89PNG\r\n\x1a\n')), []);
});

const key = (k, mods = '') => ({ key: k, shiftKey: mods.includes('shift'), ctrlKey: mods.includes('ctrl'), metaKey: mods.includes('meta'), altKey: mods.includes('alt') });

test('runs the tab\'s keys where they apply', () => {
  const g = (k, o) => u.paneKey(key(k), { view: 'gallery', ...o });
  assert.deepStrictEqual(['g', 'R', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', '[', ']', 'Enter', ' ', 'c', '/', 'Escape', 'x'].map(k => g(k)),
    ['gallery', 'report', 'prev', 'next', 'up', 'down', 'first', 'last', 'pageUp', 'pageDown', 'prevRound', 'nextRound', 'open', 'open', 'compare', 'filter', 'clear', '']);
  assert.deepStrictEqual(['g', 'ArrowLeft', 'c', '/', 'Enter', 'Escape'].map(k => u.paneKey(key(k), { view: 'report' })), ['gallery', '', 'comment', '', 'open', ''], 'C comments in the Report');
  assert.deepStrictEqual(['g', 'ArrowLeft', '/', 'Escape'].map(k => g(k, { field: true })), ['', '', '', 'clear'], 'a field types its letters');
  assert.strictEqual(u.paneKey(key('ArrowLeft', 'alt'), { view: 'gallery' }), '', 'Alt+← is the app\'s');
});

test('runs the lightbox\'s keys in each mode (spec §12)', () => {
  const lb = (k, m = {}, mods = '') => u.lbKey(key(k, mods), m);
  assert.deepStrictEqual(['ArrowLeft', 'ArrowRight', 'Home', 'End', '+', '=', '-', '0', '1', 'v', 'B', 'p', 'c', 'n', ' '].map(k => lb(k)),
    ['prev', 'next', 'first', 'last', 'zoomIn', 'zoomIn', 'zoomOut', 'fit', 'actual', 'pan', 'box', 'point', 'compare', 'nextComment', 'space']);
  assert.strictEqual(lb('N', {}, 'shift'), 'prevComment');
  assert.deepStrictEqual(['Escape', 's', 'l', '['].map(k => lb(k)), ['close', '', '', ''], 'viewing');
  assert.deepStrictEqual(['Escape', 's', 'l', '[', ']'].map(k => lb(k, { compare: true, swipe: true })), ['leaveCompare', 'swipe', 'lock', 'dividerLeft', 'dividerRight'], 'compare, swipe');
  assert.deepStrictEqual(['Escape', 'b', 'ArrowLeft'].map(k => lb(k, { drawing: true })), ['cancelDraw', 'box', 'prev'], 'drawing');
  assert.deepStrictEqual([' ', 'Enter', 'Escape', 'ArrowLeft', 'n'].map(k => lb(k, { button: true, pin: true })), ['', '', 'close', 'prev', 'nextComment'], 'a button focused takes Space and Enter');
  assert.deepStrictEqual(['Escape', 'b', 'ArrowLeft', 'Enter'].map(k => lb(k, { composer: true, drawing: false })), ['closeComposer', '', '', ''], 'the composer types');
  assert.deepStrictEqual(['Enter', 'Delete', 'Backspace'].map(k => lb(k, { pin: true })), ['editComment', 'deleteComment', 'deleteComment'], 'a draft\'s pin picked');
  assert.deepStrictEqual(['Enter', 'Delete'].map(k => lb(k)), ['', '']);
  assert.deepStrictEqual([',', '.'].map(k => lb(k, { motion: true, paused: true })), ['stepBack', 'stepForward']);
  assert.deepStrictEqual([',', '.'].map(k => lb(k, { motion: true, paused: false })), ['', ''], 'playing');
  assert.deepStrictEqual(['=', 'ArrowLeft'].map(k => lb(k, {}, 'meta')), ['', ''], 'the browser\'s');
});
