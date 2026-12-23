// Tests for web/planutil.js, the pure helpers of the Plan tab: which plans it lists and in what
// order, the one it shows and when it reads it again, whether the strip offers it and its title, the
// outline of a plan, the entry a heading is under and the one a scroll position or a jump marks, the
// counterpart of a control drawn again, where its links and images lead, and sizes in words. Run
// with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/planutil.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const FOLDER = '/Users/me/notes/docs';
const plan = (name, modified, extra = {}) => ({ name, path: `${FOLDER}/${name}`, modified, size: 1200, ...extra });
// GET /api/tickets/plans' answer for PROJ-1003: two plans and, as for a no-ticket item, a brief
const ANSWER = { plans: [
  plan('PROJ-1003-spike-plan.md', '2026-10-18T09:00:00Z'),
  plan('PROJ-1003-export-plan.md', '2026-10-20T12:42:00Z', { size: 61377 }),
  plan('PROJ-1003-brief.md', '2026-10-07T12:00:00Z', { brief: true }),
  plan('PROJ-1003-b-plan.md', '2026-10-18T09:00:00Z'),
] };
const names = plans => plans.map(p => p.name);

test('lists the plans newest first, by name at the same time, as the picker shows them', () => {
  const plans = u.plansOf(ANSWER);
  assert.deepStrictEqual(names(plans), ['PROJ-1003-export-plan.md', 'PROJ-1003-b-plan.md', 'PROJ-1003-spike-plan.md', 'PROJ-1003-brief.md']);
  assert.deepStrictEqual(plans[0], { name: 'PROJ-1003-export-plan.md', path: `${FOLDER}/PROJ-1003-export-plan.md`, modified: '2026-10-20T12:42:00Z', size: 61377, brief: false });
  assert.strictEqual(plans[3].brief, true, 'a no-ticket item\'s brief counts, marked');
  assert.deepStrictEqual(names(u.plansOf({ plans: [null, { name: '' }, { size: 3 }, plan('A-1-plan.md', 'not a time')] })), ['A-1-plan.md'], 'what names no file is left out');
  assert.deepStrictEqual(u.plansOf({ plans: [{ name: 'A-1-x.md', size: -4 }] })[0], { name: 'A-1-x.md', path: '', modified: '', size: 0, brief: false });
  for (const none of [null, undefined, {}, { plans: 'x' }]) assert.deepStrictEqual(u.plansOf(none), []);
});

test('shows the plan picked while it is there, else the newest', () => {
  const plans = u.plansOf(ANSWER);
  assert.strictEqual(u.pick(plans).name, 'PROJ-1003-export-plan.md');
  assert.strictEqual(u.pick(plans, 'PROJ-1003-spike-plan.md').name, 'PROJ-1003-spike-plan.md');
  assert.strictEqual(u.pick(plans, 'PROJ-1003-gone-plan.md').name, 'PROJ-1003-export-plan.md', 'one gone: the newest');
  assert.strictEqual(u.pick([], 'x'), null);
  assert.strictEqual(u.pick(null), null, 'before they were listed');
});

test('reads the plan shown again only once it is another, or changed on disk', () => {
  const p = u.plansOf(ANSWER)[0], shown = { name: p.name, sig: u.sig(p) };
  assert.strictEqual(u.sig(p), '2026-10-20T12:42:00Z|61377');
  assert.strictEqual(u.sig(null), '');
  assert.strictEqual(u.stale(shown, p), false, 'as it was read');
  assert.strictEqual(u.stale(shown, { ...p, modified: '2026-10-20T19:54:10Z' }), true, 'written again');
  assert.strictEqual(u.stale(shown, { ...p, size: 61300 }), true, 'a size of its own, the same second');
  assert.strictEqual(u.stale(shown, u.plansOf(ANSWER)[1]), true, 'another plan picked');
  assert.strictEqual(u.stale(null, p), true, 'nothing read yet');
  assert.strictEqual(u.stale(shown, null), false, 'no plan to show');
});

test('the strip offers the tab while the ticket has a plan or a brief, and while it shows; its title names the plan and the shortcut', () => {
  const plans = u.plansOf(ANSWER);
  assert.strictEqual(u.offered(plans), true);
  assert.strictEqual(u.offered([]), false, 'a ticket with no plan yet');
  assert.strictEqual(u.offered(null), false, 'before they were listed');
  assert.strictEqual(u.offered([], true), true, 'shown, its plans gone: the button stays');
  assert.strictEqual(u.offered(u.plansOf({ plans: [plan('nt-fix-brief.md', '2026-10-07T12:00:00Z', { brief: true })] })), true, 'a brief alone');
  assert.strictEqual(u.SHORTCUT, 'Alt+3');
  assert.strictEqual(u.title(plans), 'Plan: PROJ-1003-export-plan.md (Alt+3)');
  assert.strictEqual(u.title(plans, 'PROJ-1003-spike-plan.md'), 'Plan: PROJ-1003-spike-plan.md (Alt+3)', 'the one picked');
  assert.strictEqual(u.title([]), 'Plan (Alt+3)');
  assert.deepStrictEqual([u.title(plans, '', 2), u.title(plans, '', 1), u.title(plans, '', 0)],
    ['Plan: PROJ-1003-export-plan.md · 2 comments (Alt+3)', 'Plan: PROJ-1003-export-plan.md · 1 comment (Alt+3)', 'Plan: PROJ-1003-export-plan.md (Alt+3)'], 'the open comments on the plans and the brief');
});

test('outlines a plan\'s headings: its title left out, three levels, the shallowest listed at the left', () => {
  const plan1003 = [[1, 'PROJ-1003 — CSV export of invoices'], [2, 'Decisions (user, 2026-10-14)'], [2, 'Approach'], [3, 'Api (ship first)'],
    [4, 'The export cursor'], [3, 'Worker'], [2, 'Review round 2 (GitHub comments),\n 2026-10-17']].map(([level, text]) => ({ level, text }));
  assert.deepStrictEqual(u.outlineOf(plan1003), [
    { i: 1, depth: 0, text: 'Decisions (user, 2026-10-14)' }, { i: 2, depth: 0, text: 'Approach' }, { i: 3, depth: 1, text: 'Api (ship first)' },
    { i: 5, depth: 1, text: 'Worker' }, { i: 6, depth: 0, text: 'Review round 2 (GitHub comments), 2026-10-17' },
  ]);
  assert.strictEqual(u.OUTLINE_LEVELS, 3);
  const h = (level, text) => ({ level, text });
  assert.deepStrictEqual(u.outlineOf([h(1, 'One'), h(2, 'a'), h(1, 'Two')]).map(o => [o.depth, o.text]), [[0, 'One'], [1, 'a'], [0, 'Two']], 'several of level 1: no title');
  assert.deepStrictEqual(u.outlineOf([h(2, 'Plan'), h(3, 'Step')]).map(o => [o.depth, o.text]), [[0, 'Plan'], [1, 'Step']], 'no title');
  assert.deepStrictEqual(u.outlineOf([h(1, 'Only a title')]).map(o => o.text), ['Only a title'], 'a title alone stays');
  assert.deepStrictEqual(u.outlineOf([h(2, '   '), h(2, 'Kept')]).map(o => o.i), [1], 'an empty heading is none');
  assert.deepStrictEqual(u.outlineOf([h(4, 'Deep')]), [], 'none of the levels listed');
  assert.deepStrictEqual(u.outlineOf(null), []);
});

test('marks the outline\'s entry of the section scrolled to', () => {
  const outline = u.outlineOf([{ level: 1, text: 'Title' }, { level: 2, text: 'A' }, { level: 3, text: 'A.1' }, { level: 2, text: 'B' }]);
  const tops = [0, 40, 400, 900]; // the headings' tops, by heading index
  assert.strictEqual(u.currentOf(outline, tops, 0), -1, 'above the first listed');
  assert.strictEqual(u.currentOf(outline, tops, 30), 0, 'a heading just under the top counts as reached');
  assert.strictEqual(u.currentOf(outline, tops, 600), 1);
  assert.strictEqual(u.currentOf(outline, tops, 5000), 2);
  assert.strictEqual(u.currentOf([], tops, 100), -1);
  assert.strictEqual(u.currentOf(outline, [0, 40, Infinity, 900], 600), 0, 'a heading folded away, in a closed <details>, is never reached');
});

test('a jump marks the entry jumped to while the pane and its heading stay where it left them', () => {
  // PROJ-1047's plan maximized: its last sections are too short for their headings to reach the top,
  // so the jump to Open decisions stops at the end, 2773, with Review round 1 at the top
  const h = (level, text) => ({ level, text });
  const outline = u.outlineOf([h(1, 'Plan'), h(2, 'Risks'), h(2, 'Review round 1 (api), 2026-10-19'), h(3, 'Deploy and QA'),
    h(2, 'Review round 2, 2026-10-20'), h(3, 'Requirements (proposed)'), h(3, 'Open decisions (recommendation first)')]);
  const tops = [0, 2100, 2773, 2885, 2997, 3056, 3141], end = 2773, last = outline.length - 1;
  const jumped = { k: last, text: 'Open decisions (recommendation first)', y: end, top: 3141 };
  assert.strictEqual(u.currentOf(outline, tops, end), 1, 'by the top alone: Review round 1');
  assert.strictEqual(u.currentOf(outline, tops, end, jumped), last, 'the entry jumped to');
  assert.strictEqual(u.currentOf(outline, tops, end + 0.5, jumped), last, 'a pane at the same place, rounded');
  assert.strictEqual(u.currentOf(outline, tops, end - 120, jumped), 0, 'scrolled away: by the top again, Risks');
  assert.strictEqual(u.currentOf(outline, tops.map((t, i) => (i === 6 ? t + 40 : t)), end, jumped), 1, 'its heading moved, as a re-read lengthened the section above it');
  assert.strictEqual(u.currentOf(outline, [...tops.slice(0, 6), Infinity], end, jumped), 1, 'its heading folded away');
  assert.strictEqual(u.currentOf(outline.slice(0, last), tops, end, jumped), 1, 'a re-read left no such entry');
  const shifted = u.outlineOf([h(1, 'Plan'), h(2, 'Risks'), h(2, 'Review round 1 (api), 2026-10-19'), h(3, 'Deploy and QA'),
    h(2, 'Review round 2, 2026-10-20'), h(3, 'Requirements (proposed)'), h(3, 'Added above it'), h(3, 'Open decisions (recommendation first)')]);
  assert.strictEqual(u.currentOf(shifted, [...tops, 3200], end, jumped), 1, 'a re-read put another entry in its place, one added above it');
  assert.strictEqual(u.currentOf(outline, tops, end, null), 1);
});

test('the entry of the outline a heading is under: its own, or its section\'s for one left out', () => {
  const h = (level, text) => ({ level, text });
  const outline = u.outlineOf([h(1, 'Plan'), h(2, 'Approach'), h(3, 'Api'), h(4, 'The export cursor'), h(2, 'Risks')]);
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(i => u.entryOf(outline, i)), [-1, 0, 1, 1, 2], 'the title is above the first listed; the level-4 heading is under Api');
  assert.strictEqual(u.entryOf(outline, -1), -1, 'no heading');
  assert.strictEqual(u.entryOf([], 3), -1);
});

test('the counterpart of a control once the plan is drawn again: at its place with its text, else the first with it', () => {
  const links = ['PROJ-1047-review.md', 'Risks', 'the Jira issue'];
  assert.strictEqual(u.counterpart(links, 2, 'the Jira issue'), 2, 'at its place');
  assert.strictEqual(u.counterpart(['A link added above it', ...links], 2, 'the Jira issue'), 3, 'moved down by one added above it');
  assert.strictEqual(u.counterpart(['Risks', 'Steps', 'Risks'], 2, 'Risks'), 2, 'of two with its text, the one at its place');
  assert.strictEqual(u.counterpart(links, 0, 'PROJ-1047-feedback-1.md'), -1, 'gone');
  assert.strictEqual(u.counterpart(null, 0, 'x'), -1);
});

test('a plan\'s links: headings, the web, the folder\'s documents in the editor; anything else is text', () => {
  assert.deepStrictEqual(u.linkOf('#review-round-1', FOLDER), { kind: 'anchor', to: 'review-round-1' });
  assert.deepStrictEqual(u.linkOf('#caf%C3%A9', FOLDER), { kind: 'anchor', to: 'café' });
  assert.deepStrictEqual(u.linkOf('https://example.atlassian.net/browse/PROJ-1003', FOLDER), { kind: 'web', to: 'https://example.atlassian.net/browse/PROJ-1003' });
  assert.deepStrictEqual(u.linkOf('mailto:dana@example.com', FOLDER).kind, 'web');
  for (const href of ['PROJ-1003-review.md', './PROJ-1003-review.md', 'PROJ-1003-review.md#what-changed', '../docs/PROJ-1003-review.md', `${FOLDER}/PROJ-1003-review.md`]) {
    assert.deepStrictEqual(u.linkOf(href, FOLDER), { kind: 'doc', to: `${FOLDER}/PROJ-1003-review.md` }, href);
  }
  assert.deepStrictEqual(u.linkOf('PROJ-1003%20notes.md', FOLDER), { kind: 'doc', to: `${FOLDER}/PROJ-1003 notes.md` });
  assert.deepStrictEqual(u.linkOf('../api/export/time.go', FOLDER), { kind: 'none', to: '/Users/me/notes/api/export/time.go' }, 'out of the folder');
  assert.deepStrictEqual(u.linkOf('attachments/notes.md', FOLDER), { kind: 'none', to: `${FOLDER}/attachments/notes.md` }, 'in a folder of it');
  assert.deepStrictEqual(u.linkOf('PROJ-1003-notes.txt', FOLDER), { kind: 'none', to: `${FOLDER}/PROJ-1003-notes.txt` }, 'not Markdown');
  assert.deepStrictEqual(u.linkOf('../../../../../../etc/passwd.md', FOLDER), { kind: 'none', to: '/etc/passwd.md' });
  for (const href of ['javascript:alert(1)', 'data:text/html,x', '//evil.example/x.md', 'file:///etc/hosts', '', '   ']) {
    assert.deepStrictEqual(u.linkOf(href, FOLDER), { kind: 'none', to: '' }, href);
  }
  assert.deepStrictEqual(u.linkOf('PROJ-1003-review.md', ''), { kind: 'none', to: '' }, 'a plan of no known folder');
  const space = '/Users/me/code/spaces/PROJ-1003/ticket-docs';
  assert.deepStrictEqual(u.linkOf('PROJ-1003-review.md', space), { kind: 'doc', to: `${space}/PROJ-1003-review.md` }, 'the hand-off beside a plan of the space');
  assert.deepStrictEqual(u.linkOf('qa/proj-1003_after_x.png', space), { kind: 'none', to: `${space}/qa/proj-1003_after_x.png` }, 'a capture of the space');
  assert.deepStrictEqual(u.linkOf('../web/README.md', space), { kind: 'none', to: '/Users/me/code/spaces/PROJ-1003/web/README.md' }, 'a worktree\'s file');
});

test('a plan\'s images: from the web, or the file it names, relative to its folder', () => {
  assert.deepStrictEqual(u.imageOf('https://example.com/a.png', FOLDER), { kind: 'web', to: 'https://example.com/a.png' });
  assert.deepStrictEqual(u.imageOf('attachments/2026-10-19/0123456789abcdef0123456789abcdef.png', FOLDER),
    { kind: 'file', to: `${FOLDER}/attachments/2026-10-19/0123456789abcdef0123456789abcdef.png` });
  assert.deepStrictEqual(u.imageOf('/abs/shot.png?raw=1', ''), { kind: 'file', to: '/abs/shot.png' });
  for (const src of ['data:image/png;base64,AAAA', 'javascript:x', '//cdn.example/a.png', '']) assert.deepStrictEqual(u.imageOf(src, FOLDER), { kind: 'none', to: '' }, src);
  assert.deepStrictEqual(u.imageOf('shot.png', ''), { kind: 'none', to: '' });
});

test('resolves a relative path within its folder, never above the root', () => {
  assert.strictEqual(u.resolve('/a/b', './c/../d.md'), '/a/b/d.md');
  assert.strictEqual(u.resolve('/a/b', '../../../../x.md'), '/x.md');
  assert.strictEqual(u.resolve('/a/b', '/c//d/./e.md'), '/c/d/e.md');
});

test('words a size, and the most the tab reads', () => {
  assert.deepStrictEqual([0, 812, 1024, 61377, 2 << 20, 3565158].map(u.sizeText), ['0 B', '812 B', '1 KB', '60 KB', '2 MB', '3.4 MB']);
  assert.strictEqual(u.sizeText(undefined), '0 B');
  assert.strictEqual(u.READ_MAX, 2 << 20, 'as jira.go\'s maxPlanDoc');
});

test('index.html loads the Plan tab after the scripts it calls, its helpers first, its button between the PRs and Artifacts tools\'', () => {
  const html = read('web', 'index.html'), at = x => html.indexOf(x);
  for (const before of ['src="markdown.js"', 'src="dashutil.js"', 'src="app.js"', 'src="groups.js"', 'src="workspaces.js"', 'src="dashboard.js"', 'src="prs.js"', 'src="doccommentsutil.js"', 'src="doccomments.js"']) {
    assert.ok(at('src="planutil.js"') > at(before), before);
  }
  assert.ok(at('src="doccomments.js"') > at('src="doccommentsutil.js"') && at('src="doccommentsutil.js"') > at('src="prs.js"'), 'the comments on documents after the PRs tool');
  assert.ok(at('href="doccomments.css"') > at('href="plan.css"'), 'their styles after the Plan tab\'s');
  assert.ok(at('src="plan.js"') > at('src="planutil.js"'));
  assert.ok(at('href="plan.css"') > 0);
  assert.ok(at('id="rpPlan"') > 0 && at('data-rp-pane="plan"') > 0, 'its pane');
  assert.ok(at('data-rtool="plan"') > at('data-rtool="prs"'), 'its button after the PRs tool\'s');
  assert.ok(at('data-rtool="artifacts"') > at('data-rtool="plan"') && at('id="rpArtifacts"') > at('id="rpPlan"'), 'and before the Artifacts tool\'s');
});

// ---- the plan as a stage page

const stagePlan = () => read('test', 'fixtures', 'plan-proj-12.md');

test('decisionsOf reads the Decisions block: questions, options, recommended, answers', () => {
  const ds = u.decisionsOf(stagePlan());
  assert.deepStrictEqual(ds.map(d => [d.id, d.text, d.options.length, d.answer]), [['D1', 'Approval age', 2, ''], ['D2', 'Ship behind a flag?', 3, ''], ['D3', 'Single-client hint', 2, '']]);
  assert.deepStrictEqual(ds[1].options[0], { label: 'Global flag, off by default', detail: '`admin_approval`: ship dark, turn on per rollout.', recommended: true, chosen: false });
  const answered = u.decisionsOf('## Decisions\n### D1 Age\n- One\n- (chosen) Two — b\n### D2 Flag\n- [x] Yes\n- No\n### D3 Hint\n- A\nAnswer: in my words\n## Steps\n### D4 not a decision\n');
  assert.deepStrictEqual(answered.map(d => d.answer), ['Two', 'Yes', 'in my words']);
  assert.deepStrictEqual(u.decisionsOf('# no decisions\n```\n## Decisions\n### D1 in a fence\n```\n'), []);  // an Answer line may name who answered, or be bold: a plan answered so must not ask again
  const worded = u.decisionsOf('## Decisions\n### D37 Timed out\n- (recommended) Check\n- Follow-up\n\nAnswer (the owner, in their words): "close out the run"\n### D38 Edit\n- A\n**Answer:** append instead\n### D39 Stop\n- A\nAnswered in round 16 by the owner\n');
  assert.deepStrictEqual(worded.map(d => d.answer), ['"close out the run"', 'append instead', '']);
});

test('answeredOf counts the plan\'s answers and the user\'s picks; pickOf prefers the pick', () => {
  const ds = u.decisionsOf(stagePlan());
  assert.deepStrictEqual(u.answeredOf(ds), { answered: 0, total: 3, open: ['D1', 'D2', 'D3'], mine: [] });
  const picks = { D1: { option: 0 }, D3: { option: -1, text: 'Say it once' } };
  assert.deepStrictEqual(u.answeredOf(ds, picks), { answered: 2, total: 3, open: ['D2'], mine: ['D1', 'D3'] });
  assert.deepStrictEqual(u.pickOf(ds[0], picks), { option: 0, text: 'Accept any age', mine: true });
  assert.deepStrictEqual(u.pickOf(ds[2], picks), { option: -1, text: 'Say it once', mine: true });
  assert.strictEqual(u.pickOf(ds[1], picks), null);
  assert.strictEqual(u.askId('PROJ-12', 2), 'plan:PROJ-12:D2');
});

test('metaOf words the plan\'s and the research\'s meta lines', () => {
  const plan = { name: 'PROJ-12-consent-plan.md', modified: '2026-12-10T12:00:00Z' };
  assert.strictEqual(u.metaOf(plan, stagePlan(), { picks: { D1: { option: 0 }, D3: { option: 0 } } }),
    'Plan v1 · Approach A · 3 decisions for you · asked Dec 10 · 2 of 3 answered · decision 2 open');
  const now = Date.parse('2026-12-10T12:01:00Z');
  assert.strictEqual(u.metaOf({ name: 'PROJ-12-research.md', modified: '2026-12-10T12:00:00Z' }, '# Why\nAgents: 3 of 4 done\n', { key: 'PROJ-12', now }), 'Research · being written live · 3 of 4 agents done');
  assert.match(u.metaOf({ name: 'PROJ-12-research.md', modified: '2026-12-10T10:00:00Z' }, '# Why\n', { key: 'PROJ-12', now }), /^Research · written Dec 10$/);
  assert.match(u.metaOf({ name: 'PROJ-12-research.md', modified: '2026-12-10T12:00:00Z' }, '# Why\n', { key: 'PROJ-12', now, working: false }), /^Research · written Dec 10$/);
  assert.ok(u.isResearch('PROJ-12-research-consent.md', 'PROJ-12'));
  assert.ok(!u.isResearch('PROJ-12-consent-plan.md', 'PROJ-12'));
});

test('titleOf is the first heading and the paragraph under it', () => {
  assert.deepStrictEqual(u.titleOf(stagePlan()), { title: 'Add "Approve as admin": one grant, then sign-in just works', lede: 'The approach: one organization-wide grant by an admin, then every sign-in takes the same scopes.' });
  assert.deepStrictEqual(u.titleOf('no heading'), { title: '', lede: '' });
});

test('versionOf: the Version line, else v1 plus one per revision', () => {
  assert.strictEqual(u.versionOf('# P\n\nVersion: 3\n'), 'v3');
  assert.strictEqual(u.versionOf('# P\n\nVersion: v2\n'), 'v2');
  assert.strictEqual(u.versionOf('# P\n\n## Revisions\n- one\n- two\n\n## Steps\n- a\n'), 'v3');
  assert.strictEqual(u.versionOf('# P\n'), 'v1');
});

test('headOf: the file name and one grey chip', () => {
  assert.deepStrictEqual(u.headOf({ name: 'PROJ-12-export-plan.md' }, '# P\n\nStatus: Approved\n'), { name: 'PROJ-12-export-plan.md', chip: 'approved' });
  assert.deepStrictEqual(u.headOf({ name: 'PROJ-12-export-plan.md' }, '# P\n\n## Revisions\n- one\n'), { name: 'PROJ-12-export-plan.md', chip: 'v2' });
  assert.deepStrictEqual(u.headOf({ name: 'nt-1-brief.md', brief: true }, '# B\n'), { name: 'nt-1-brief.md', chip: 'brief' });
  assert.deepStrictEqual(u.headOf({ name: 'PROJ-12-research.md', research: true }), { name: 'PROJ-12-research.md', chip: 'research' });
  assert.deepStrictEqual(u.headOf(null), { name: '', chip: '' });
  assert.strictEqual(u.tabOf('outline'), 'outline');
  assert.strictEqual(u.tabOf('nope'), 'document');
});

test('threadRow: the glyph says the state; the word only the round, or outdated; the line is plain words', () => {
  assert.deepStrictEqual(u.threadRow({ status: 'draft', body: 'Link it\nfrom Reports?' }), { st: 'draft', word: '', text: 'Link it from Reports?', tag: '' });
  assert.deepStrictEqual(u.threadRow({ status: 'submitted', round: 2, body: 'x' }), { st: 'open', word: 'R2', text: 'X', tag: '' });
  assert.deepStrictEqual(u.threadRow({ status: 'submitted', body: 'x' }), { st: 'open', word: 'sent', text: 'X', tag: '' });
  assert.deepStrictEqual(u.threadRow({ status: 'draft', round: 1, body: 'x' }), { st: 'open', word: 'R1', text: 'X', tag: '' });
  assert.deepStrictEqual(u.threadRow({ status: 'resolved', round: 4, body: 'Use `http.MaxBytesReader`? **No** body [here](http://x/y).' }), { st: 'ok', word: 'R4', text: 'Use http.MaxBytesReader? No body here.', tag: '' });
  assert.deepStrictEqual(u.threadRow({ status: 'resolved', body: 'x' }), { st: 'ok', word: '', text: 'X', tag: '' });
  assert.deepStrictEqual(u.threadRow({ status: 'outdated', body: 'x' }), { st: 'old', word: 'outdated', text: 'X', tag: '' });
  assert.deepStrictEqual(['- a *b* c', '> q', 'snake_case_name stays', 'a * b * c', '2. two'].map(b => u.threadRow({ status: 'draft', body: b }).text), ['A b c', 'Q', 'snake_case_name stays', 'A * b * c', 'Two']);
  assert.deepStrictEqual(u.threadRow({ status: 'submitted', round: 2, body: 'Bot: **Disagreement** · evidence review\n#### Perceived Problem\nThe table has no source.' }),
    { st: 'open', word: 'R2', text: 'The table has no source.', tag: 'Disagreement · evidence review' });
});

test('threadSplit, colsOf, shortName: one count with its split, the columns of a tier, the name without the key', () => {
  const rows = [{ st: 'draft' }, { st: 'open' }, { st: 'old' }, { st: 'ok' }, { st: 'ok' }];
  assert.deepStrictEqual([u.threadSplit(rows).open.length, u.threadSplit(rows).resolved.length, u.threadSplit(null).open.length], [3, 2, 0]);
  assert.deepStrictEqual([['narrow', 380], ['medium', 600], ['short', 480], ['short', 1099], ['short', 1100], ['wide', 760], ['wide', 1400]].map(([t, w]) => u.colsOf(t, w)), [1, 1, 2, 2, 3, 3, 3]);
  assert.deepStrictEqual([u.shortName('PROJ-12-export-plan.md', 'PROJ-12'), u.shortName('nt-1-brief.md', 'PROJ-12'), u.shortName('PROJ-12.md', 'PROJ-12'), u.shortName('plan.md', '')], ['export-plan', 'nt-1-brief', 'PROJ-12', 'plan']);
});

test('threadsOf: only the plan\'s own comments, drafts first, the resolved last', () => {
  const doc = name => ({ key: 'PROJ-12', name });
  const cs = [
    { id: 'a', status: 'resolved', round: 1, start: 2, body: 'a', doc: doc('p.md') },
    { id: 'b', status: 'submitted', round: 1, start: 9, body: 'b', doc: doc('p.md') },
    { id: 'c', status: 'draft', start: 12, body: 'c', doc: doc('p.md') },
    { id: 'd', status: 'draft', start: 4, body: 'd', doc: doc('p.md') },
    { id: 'e', status: 'draft', start: 1, body: 'e', doc: doc('other.md') },
    { id: 'f', status: 'draft', start: 1, body: 'f', doc: { key: 'PROJ-13', name: 'p.md' } },
    { id: 'g', status: 'outdated', start: 1, body: 'g', doc: doc('p.md') },
  ];
  const rows = u.threadsOf(cs, 'PROJ-12', 'p.md');
  assert.deepStrictEqual(rows.map(r => r.id), ['d', 'c', 'b', 'g', 'a']);
  assert.strictEqual(u.openThreads(rows), 4);
  assert.deepStrictEqual(u.threadsOf(cs, 'PROJ-12', 'p.md', { resolved: false }).map(r => r.id), ['d', 'c', 'b', 'g']);
  assert.deepStrictEqual(u.threadsOf(null, 'PROJ-12', 'p.md'), []);
});

test('outlineRows: the comments of each section, the question on the decisions', () => {
  const outline = [{ i: 1, depth: 0, text: 'Goal' }, { i: 2, depth: 0, text: 'Decisions for you' }, { i: 3, depth: 1, text: 'Steps' }];
  assert.strictEqual(u.askEntry(outline), 1);
  assert.strictEqual(u.askEntry([{ text: 'Goal' }]), -1);
  const rows = u.outlineRows(outline, [{ open: 2, drafts: 1 }, { open: 0, drafts: 0 }], { ask: 1, questions: 1 });
  assert.deepStrictEqual(rows.map(r => [r.k, r.text, r.depth, r.comments, r.st, r.word]), [[0, 'Goal', 0, 2, 'none', ''], [1, 'Decisions for you', 0, 0, 'you', '1 question'], [2, 'Steps', 1, 0, 'none', '']]);
  assert.strictEqual(u.outlineRows(outline, [], { ask: 1, questions: 3 })[1].word, '3 questions');
  assert.deepStrictEqual([u.sectionOf([2, 6, 10], 1), u.sectionOf([2, 6, 10], 3), u.sectionOf([2, 6, 10], 8), u.sectionOf([2, 6, 10], 40)], [-1, 0, 1, 2]);
});

test('otherRows: the ticket\'s other plans and a word each', () => {
  const plans = [{ name: 'a-plan.md', path: '/d/a-plan.md' }, { name: 'b-plan.md' }, { name: 'r.md', research: true }, { name: 'brief.md', brief: true }];
  assert.deepStrictEqual(u.otherRows(plans, 'a-plan.md').map(r => [r.name, r.word]), [['b-plan.md', 'parked'], ['r.md', 'research'], ['brief.md', 'brief']]);
});

test('summaryLine: the collapsed line of the Plan pane', () => {
  assert.deepStrictEqual([{ plan: true, comments: 4 }, { plan: true, comments: 1 }, { plan: true, comments: 4, questions: 1 }, { plan: true, questions: 2 }, { plan: true }, { comments: 3 }, undefined].map(u.summaryLine),
    ['Plan · 4 comments', 'Plan · 1 comment', 'Plan · 1 question', 'Plan · 2 questions', 'Plan · no comments', '', '']);
});

test('outlineGroups: a run of like headings is one fold whose rows are the tails that tell them apart', () => {
  const U = require('../web/planutil.js');
  const rows = [{ k: 0, text: 'Goal', depth: 2 }, ...Array.from({ length: 4 }, (_, i) => ({ k: i + 1, text: `Code review decisions (2026-12-0${i + 1}, pass ${i + 5})`, depth: 2, comments: i })),
    { k: 5, text: 'Risks', depth: 2 }, { k: 6, text: 'R-01 post guarantees', depth: 3 }, { k: 7, text: 'R-02 bump pins', depth: 3 }, { k: 8, text: 'R-03 a card', depth: 3 }];
  const g = U.outlineGroups(rows);
  assert.deepStrictEqual(g.map(x => (x.group ? [x.group, x.n, x.comments, x.rows.map(r => r.tail)] : x.row.text)),
    ['Goal', ['Code review decisions', 4, 6, ['2026-12-01, pass 5', '2026-12-02, pass 6', '2026-12-03, pass 7', '2026-12-04, pass 8']], 'Risks', 'R-01 post guarantees', 'R-02 bump pins', 'R-03 a card']);
  assert.deepStrictEqual(g[1].rows.map(r => r.k), [1, 2, 3, 4], 'each row keeps its entry, so a click goes to its heading');
  const two = [{ k: 0, text: 'Code review decisions one', depth: 2 }, { k: 1, text: 'Code review decisions two', depth: 2 }];
  assert.deepStrictEqual(U.outlineGroups(two).map(x => !!x.group), [false, false], 'two alike stay rows');
  const same = Array.from({ length: 3 }, (_, k) => ({ k, text: 'Review round notes', depth: 2 }));
  assert.deepStrictEqual(U.outlineGroups(same)[0].rows.map(r => r.tail), ['1', '2', '3'], 'identical headings are numbered');
  assert.strictEqual(U.answeredLine(30, 30), '30 of 30 answered');
});

test('threadRow leads with the comment, not the tag line over it', () => {
  const U = require('../web/planutil.js');
  assert.deepStrictEqual(['**Disagreement** · support\nThe real text.', 'Reviewer: Disagreement · support\n\nUse the `reader`.', 'Reviewer: Disagreement · product', 'Note: this is a sentence that goes on.\nMore.'].map(b => U.threadRow({ body: b, status: 'resolved', round: 4 }).text),
    ['The real text.', 'Use the reader.', 'Reviewer: Disagreement · product', 'Note: this is a sentence that goes on. More.']);
});

test('a plan comment\'s row takes its line and tag from the same rule as the Comments pane, keeping a prefix as typed', () => {
  const U = require('../web/planutil.js'), C = require('../web/commentsutil.js');
  const body = 'Bot: Disagreement · evidence\n#### Percentages\nThe plan says 5%';
  assert.strictEqual(C.tagOf({ body }), 'Disagreement · evidence');
  assert.deepStrictEqual([U.threadRow({ body }), U.threadRow({ body: 'Keep it.\n\n#### Why ##\nbecause', round: 17 }).text, U.threadRow({ body: 'tag: as typed' }).text, U.threadRow({ body: 'Bot: Disagreement · evidence' }).text],
    [{ st: 'open', word: 'sent', text: 'The plan says 5%', tag: 'Disagreement · evidence' }, 'Keep it.', 'tag: as typed', 'Bot: Disagreement · evidence']);
});

test('a comment row leads with its first paragraph; a table reads as its cells, a code fence never', () => {
  const U = require('../web/planutil.js');
  assert.strictEqual(U.threadRow({ body: 'Three callers:\n\n| Caller | status |\n|---|---|\n| Page | yes |\n\n```go\nreturn err\n```', status: 'draft' }).text,
    'Three callers:');
  assert.strictEqual(U.threadRow({ body: '| Caller | status |\n|---|---|\n| Page | yes |\n\n```go\nreturn err\n```', status: 'draft' }).text, 'Caller · status');
});

test('threadCounts and threadsTip: the open comments, the outdated among them, the resolved', () => {
  const rows = [{ st: 'draft' }, { st: 'open' }, { st: 'old' }, { st: 'old' }, { st: 'ok' }];
  assert.deepStrictEqual(u.threadCounts(rows), { open: 4, outdated: 2, resolved: 1 });
  // the outdated are among the open, and the words say so (Z6-30: "· 1 outdated" read as one more)
  const cases = [[rows, '4 comments on this plan · 2 of them outdated'], [[{ st: 'open' }], '1 comment on this plan'], [[], 'No open comments on this plan']];
  for (const [r, want] of cases) assert.strictEqual(u.threadsTip(r), want);
});
