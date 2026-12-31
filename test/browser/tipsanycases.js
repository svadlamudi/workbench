'use strict';
// tipsanycases.js: W133j, run in tipsany.html (index.html on overviewstub.js, tiprest.js's rest). On
// s/lead-t23-g tips.js took a title only from a control (or words marked .tip-host): about 238 of the
// views' templates still titled a word, mark or cell outside one (b8deep2's w133c-static-left list), so
// their titles showed only as the browser's slow tooltip, and a titled word inside a titled control
// gave way to the control's. A title the page wrote while its tip was waiting (Home's morph drawing
// hm-caret again) left the popover empty, and one the page took off (pane.js fitHead un-cutting
// pa-keyt) came back stale when the pointer left. It holds: a sample of those templates, as the views
// draw them (paneutil's own, the rest copied from their files), each shows its title in the app's
// popover; the nearest title wins, a row's only where no child has one; a screen reader is given a
// control's name only for a control the title alone named, anything else keeps the title as its
// description; a title written while the tip waits or shows is the one shown, one taken off ends the
// tip, and none goes back stale. W133l: with an element's title away, the titles around it stayed,
// and the browser's tooltip fell back to the nearest (Envs' cells in their row, a lane's name in its
// fold button, a card's age in its card), so both showed; now they are lifted with it, up to one the
// page left empty, and put back as the page has them, entered from inside or from the host. It writes
// {cases: [{label, ok, got, want}], error} into #out. Grafted from b8deep2's w133c (tipkinds): an
// untitled control inside a titled box shows no tip (a row's title was put over its buttons), a
// label's field is the label's; a box over 320×64 has its tip beside the pointer, not at its corner.
// W133o: a scroll put the title back under a still pointer and nothing took it again, so the browser's
// tooltip had it once the scroll stopped; now the titles stay away and the scroll's end takes the
// titled element under the pointer again.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const pop = () => document.getElementById('pop');
  const popText = () => (pop().classList.contains('hidden') ? '' : norm(pop().innerText));
  const P = paneutil;

  // SAMPLES are templates of the static-left list, as their files draw them (file:line on
  // s/lead-t23-g), and which of the markup's titled elements it is (else its first): none is a
  // control, so none was taken
  const SAMPLES = [
    ['paneutil.js:93 pa-ck', P.ck('fail', 'lint', 'golangci-lint: 3 issues')],
    ['paneutil.js:215 crumb nm', P.crumb({ back: 'Rounds', name: 'Round 3 of PROJ-12', nav: false }), '.nm'],
    ['paneutil.js:494 pa-tag', P.tagChip('Bug · regression')],
    ['paneutil.js:501 pa-av bot', P.avatar('bot')],
    ['dashboard.js:600 lane-note', '<span class="lane-note" title="Tickets the agent is on now">2 working</span>'],
    ['dashboard.js:1195 bc-status', '<span class="bc-status" title="In Progress in Jira">In Progress</span>'],
    ['dashboard.js:6352 dd-branch', '<span class="dd-branch" title="me/PROJ-12-export-invoices">me/PROJ-12-export…</span>'],
    ['env.js:180 ev-when', '<span class="ev-when" title="Dec 30, 14:19">2h ago</span>'],
    ['overview.js:319 ov-ago', '<span class="ov-ago" title="Last active Dec 30, 14:19">2h</span>'],
    ['prs.js:613 pp-base', '<span class="pp-base" title="Into main">main</span>'],
    ['prs.js:1453 ps-ci', '<span class="ps-ci" data-ci="none" title="No checks ran on this PR">no checks</span>'],
    ['queue.js:245 q-title', '<span class="q-title" title="PROJ-12: Export invoices as CSV">Export invoices as CSV</span>'],
    ['reviewboard.js:998 rb-revs', '<span class="rb-revs" title="2 reviews, 1 approving">2</span>'],
    ['rounds.js:275 pa-stat', '<span class="pa-stat" title="12 files changed">12</span>'],
    ['comments.js:329 cm-bar', '<span class="cm-bar" role="img" aria-label="3 open, 2 resolved" title="3 open, 2 resolved">▮▮▮▯▯</span>'],
    ['agent.js:1530 ag-card-to', '<span class="ag-card-to" title="To PROJ-12 in Jira">PROJ-12</span>'],
    ['artifacts.js:817 af-file', '<span class="af-file" title="docs/plan/export-invoices.md">export-invoices.md</span>'],
  ];

  // fixture is a box over the page the cases draw in, so the pointer lands on what they put there
  let fixture;
  const draw = html => { fixture.innerHTML = html; return fixture; };
  // over puts the pointer on t, as a hover does; rest waits the tip's rest after it
  const over = t => t.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body, view: window }));
  const out = t => t.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body, view: window }));
  const rest = () => sleep(tiputil.DELAY + 80);
  const took = () => { const c = CB.tips.current(); return c ? c.dataset.n || c.className || c.tagName.toLowerCase() : null; };
  const aria = el => [el.hasAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('aria-description')];

  async function samples() {
    const bad = [];
    for (const [where, html, sel = '[title]'] of SAMPLES) {
      const el = draw(`<div class="tsx-one">${html}</div>`).querySelector(sel);
      const got = el ? await tipRest(el) : 'no titled element';
      if (got !== 'popover') bad.push(`${where}: ${got}`);
    }
    check(`W133j a sample of ${SAMPLES.length} templates that title a word, mark or cell outside any control: each shows its title in the app's popover`, bad, []);
  }

  async function names() {
    // [what, markup (the element looked at is [data-n="it"]), while the title is away, once the pointer left]
    const CASES = [
      ['a word outside any control: its title as its description, no name', '<span data-n="it" title="Into main">main</span>', [false, null, 'Into main'], [true, null, null]],
      ['words marked tip-host: the same', '<span class="tip-host" data-n="it" title="12 files changed">12</span>', [false, null, '12 files changed'], [true, null, null]],
      ['a mark with a role of its own and its name: its title as its description', '<span role="img" aria-label="3 open" data-n="it" title="3 open, 2 resolved">▮▮▮</span>', [false, '3 open', '3 open, 2 resolved'], [true, '3 open', null]],
      ['an icon control the title alone names: the title its name, no description', '<button data-n="it" title="Close (Esc)"><svg width="12" height="12"></svg></button>', [false, 'Close', null], [true, null, null]],
      ['a control with words of its own: the title its description', '<button data-n="it" title="Copy the path (Ctrl+Shift+C)">Copy</button>', [false, null, 'Copy the path (Ctrl+Shift+C)'], [true, null, null]],
      ['an element with a description of its own: kept as it is', '<span data-n="it" aria-description="Mine" title="Theirs">x</span>', [false, null, 'Mine'], [true, null, 'Mine']],
    ];
    for (const [what, html, during, after] of CASES) {
      const el = draw(html).querySelector('[data-n="it"]');
      over(el);
      const d = aria(el);
      out(el);
      check(`W133j ${what}`, [d, aria(el)], [during, after]);
    }
  }

  async function nearest() {
    // a titled word inside a titled control: the word's own title
    let el = draw('<button data-n="btn" title="Open the pull request">PR <span data-n="word" title="acme/api#43: Stream the export">#43</span></button>').querySelector('[data-n="word"]');
    check('W133j a titled word inside a titled control shows its own title, not the control\'s', await tipRest(el), 'popover');
    // a titled row: its title where no child has one, a child's own where it has
    const row = draw('<div class="tsx-row" data-n="row" title="PROJ-12: Export invoices as CSV"><span data-n="plain">Export invoices</span> <span data-n="kid" title="2 asks open">2</span> <b data-n="bold">CSV</b></div>').firstElementChild;
    const [plain, kid, bold] = ['plain', 'kid', 'bold'].map(n => row.querySelector(`[data-n="${n}"]`));
    const seen = [];
    for (const t of [plain, kid, plain, bold, kid]) { over(t); await rest(); seen.push([took(), popText()]); }
    out(kid);
    check('W133j a titled row: its title over its untitled words, a child\'s own over that child, as the pointer moves between them',
      seen, [['row', 'PROJ-12: Export invoices as CSV'], ['kid', '2 asks open'], ['row', 'PROJ-12: Export invoices as CSV'], ['row', 'PROJ-12: Export invoices as CSV'], ['kid', '2 asks open']]);
    check('W133j off the row, every title is back where it was', [row.getAttribute('title'), kid.getAttribute('title'), CB.tips.current(), popText()], ['PROJ-12: Export invoices as CSV', '2 asks open', null, '']);
  }

  async function written() {
    // the page writes the title while the tip waits (setAttribute), then while it shows (the property)
    const host = draw('<div data-n="host"><button class="hm-caret hit" data-act="expand" aria-label="Show the question here" title="Show the question here (Space)">›</button></div>').firstElementChild;
    let b = host.firstElementChild;
    over(b);
    b.setAttribute('title', 'Fold (Space)');
    await rest();
    const waited = [popText(), b.hasAttribute('title'), b.title];
    b.title = 'Fold the question (Space)';
    const shown = [popText(), b.hasAttribute('title')];
    out(b);
    check('W133j a title the page writes while the tip waits, then while it shows, is the one the popover shows, never the browser\'s too',
      [waited, shown, b.getAttribute('title')], [['Fold (Space)', false, 'Fold (Space)'], ['Fold the question (Space)', false], 'Fold the question (Space)']);
    // Home draws the row again while the pointer rests on its caret (homeutil.morph: every attribute as
    // drawn, data-tip taken off): the caret's title shows
    const fresh = () => { const t = document.createElement('div'); t.innerHTML = '<div data-n="host"><button class="hm-caret hit" data-act="expand" aria-label="Show the question here" title="Show the question here (Space)">›</button></div>'; return t.firstElementChild; };
    draw('');
    fixture.append(fresh());
    const h2 = fixture.firstElementChild;
    b = h2.firstElementChild;
    over(b);
    homeutil.morph(h2, fresh());
    await rest();
    const morphed = [h2.firstElementChild === b, popText(), b.hasAttribute('title')];
    homeutil.morph(h2, fresh());
    const again = [popText(), b.hasAttribute('title')];
    out(b);
    check('W133j Home drawing the row again while the pointer rests on its caret: the caret\'s title shows, and stays as it is drawn again',
      [morphed, again, b.getAttribute('title')], [[true, 'Show the question here (Space)', false], ['Show the question here (Space)', false], 'Show the question here (Space)']);
  }

  // titled is every element from the pointer's up with a title attribute: what the browser's tooltip
  // could show
  const titled = t => { const out = []; for (let e = t; e; e = e.parentElement) if (e.hasAttribute('title')) out.push(`${e.dataset.n || e.tagName.toLowerCase()}: ${e.getAttribute('title')}`); return out; };
  const NEST = '<div data-n="row" title="Sandbox e7: its logins, hosts and builds"><div data-n="blank" title=""><span data-n="cell2" title="Under a blank title">c2</span></div>'
    + '<button data-n="btn" title="Fold To Do in every epic">Fold <span data-n="name" title="To Do: 1 card">To Do</span> <span data-n="count">1</span></button></div>';
  async function lifted() {
    const root = draw(NEST).firstElementChild, $ = n => root.querySelector(`[data-n="${n}"]`);
    const [btn, name, count, cell2] = ['btn', 'name', 'count', 'cell2'].map($);
    // from inside: the pointer straight onto the name in the fold button in the row
    over(name);
    await rest();
    const inside = [took(), popText(), titled(name), [btn, root].map(e => [e.getAttribute('aria-description'), e.getAttribute('aria-label')])];
    // to the host: the button's own words (the name's title back, the button's away, the row's lifted)
    over(count);
    await rest();
    const host = [took(), popText(), titled(count), titled(name)];
    // and back into the child from its host
    over(name);
    await rest();
    const back = [took(), popText(), titled(name)];
    out(name);
    const after = [root, btn, name].map(e => [e.getAttribute('title'), e.getAttribute('aria-description'), e.getAttribute('aria-label')]);
    check('W133l a titled word in a titled control in a titled row: its tip alone, no title left above it for the browser, the row and the control described meanwhile',
      inside, ['name', 'To Do: 1 card', [], [['Fold To Do in every epic', null], ['Sandbox e7: its logins, hosts and builds', null]]]);
    check("W133l from the word onto its control's own words: the control's tip alone, the word's title back, the row's lifted",
      host, ['btn', 'Fold To Do in every epic', [], ['name: To Do: 1 card']]);
    check('W133l back from the control into the titled word: the word is taken again, its tip alone', back, ['name', 'To Do: 1 card', []]);
    check('W133l off them all, every title and description as it was', after,
      [['Sandbox e7: its logins, hosts and builds', null, null], ['Fold To Do in every epic', null, null], ['To Do: 1 card', null, null]]);
    // a title the page left empty stops the browser's tooltip: the ones above it are left as they are
    over(cell2);
    await rest();
    const blank = [took(), popText(), titled(cell2)];
    out(cell2);
    check('W133l under a title the page left empty, the titles above it stay (the browser\'s tooltip stops there)',
      blank, ['cell2', 'Under a blank title', ['blank: ', 'row: Sandbox e7: its logins, hosts and builds']]);
    // the page writes the lifted titles meanwhile: kept for when the pointer leaves
    over(name);
    btn.title = 'Fold To Do';
    root.setAttribute('title', 'Sandbox e8');
    const during = [titled(name), btn.title, root.title, popText()];
    out(name);
    const kept = [btn.getAttribute('title'), root.getAttribute('title')];
    over(name);
    root.removeAttribute('title');
    out(name);
    check('W133l titles the page writes on the lifted ones while the tip shows: none reaches the browser meanwhile, each kept as written, one taken off stays off',
      [during, kept, root.hasAttribute('title'), btn.getAttribute('title')], [[[], 'Fold To Do', 'Sandbox e8', ''], ['Fold To Do', 'Sandbox e8'], false, 'Fold To Do']);
  }

  // at puts the pointer on t at x, y (the page's coordinates), as a hover there does
  const at = (t, x, y) => t.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body, clientX: x, clientY: y, view: window }));
  const QUIET = '<div data-n="wrap" title="Sandbox e7: its logins, hosts and builds"><div data-n="row" title="ACME-12: Remind customers of overdue invoices" style="display:flex;gap:30px;align-items:center">'
    + '<span data-n="words">ACME-12 Remind customers</span><button data-n="open">Open <span data-n="openw">it</span></button></div></div>'
    + '<label data-n="label" title="Search the tickets: a key or words of a title"><input data-n="field" style="width:120px"></label>'
    + '<button data-n="refresh" title="Refresh every pane">Refresh <b data-n="all">all</b></button>';
  async function quiet() {
    const root = draw(QUIET), $ = n => root.querySelector(`[data-n="${n}"]`);
    const [row, words, open, openw] = ['row', 'words', 'open', 'openw'].map($);
    over(words);
    await rest();
    const onWords = [took(), popText()];
    over(open);
    await rest();
    const onBtn = [took(), popText(), titled(open)];
    over(openw);
    row.title = 'ACME-12: Remind customers of invoices';
    await rest();
    const onBtnWords = [took(), popText(), titled(openw)];
    over(words);
    await rest();
    const back = [took(), popText()];
    out(words);
    check('graft quietOn: a titled row\'s words show its title; over its untitled button (and that button\'s words) no tip, not even after the page writes the row\'s title, and no title left for the browser; back on its words, its tip again',
      [onWords, onBtn, onBtnWords, back],
      [['row', 'ACME-12: Remind customers of overdue invoices'], ['row', '', []], ['row', '', []], ['row', 'ACME-12: Remind customers of invoices']]);
    over(words);
    over(open);
    await rest();
    const cut = [took(), popText()];
    out(open);
    check('graft quietOn: onto the row\'s button before the rest, the waiting tip never shows', cut, ['row', '']);
    over($('field'));
    await rest();
    const label = [took(), popText()];
    out($('field'));
    over($('all'));
    await rest();
    const words2 = [took(), popText()];
    out($('all'));
    check('graft quietOn: a label\'s own field shows the label\'s title, a button\'s untitled words the button\'s', [label, words2],
      [['label', 'Search the tickets: a key or words of a title'], ['refresh', 'Refresh every pane']]);
  }
  // BIGS: a whole row (over 320 wide), a tall box (over 64 high) and a small mark
  const BIGS = '<div data-n="wide" title="Show Sandbox e7: its logins, hosts and builds" style="width:480px;height:24px">e7</div>'
    + '<div data-n="tall" title="Round 3: 12 files, 2 comments" style="width:120px;height:160px">r3</div>'
    + '<span data-n="mark" title="Running" style="display:inline-block;width:14px;height:14px;background:currentColor"></span>';
  async function big() {
    const root = draw(BIGS), $ = n => root.querySelector(`[data-n="${n}"]`);
    const place = async (el, x, y) => {
      at(el, x, y);
      await rest();
      const p = pop().getBoundingClientRect(), got = [took(), popText(), Math.round(p.left), Math.round(p.top)];
      out(el);
      return got;
    };
    const w = $('wide').getBoundingClientRect(), wx = w.left + 400, wy = w.top + w.height / 2, gw = await place($('wide'), wx, wy);
    check('graft BIG: a whole row\'s title shows beside the pointer, under it, not at the row\'s far corner',
      [gw[0], gw[1], Math.abs(gw[2] - (wx - 8)) <= 2, gw[3] >= wy && gw[3] - wy < 30], ['wide', 'Show Sandbox e7: its logins, hosts and builds', true, true]);
    const t = $('tall').getBoundingClientRect(), tx = t.left + 20, ty = t.top + 130, gt = await place($('tall'), tx, ty);
    check('graft BIG: a tall box\'s title shows by the pointer, not under the box', [gt[0], gt[3] >= ty && gt[3] - ty < 30], ['tall', true]);
    const m = $('mark').getBoundingClientRect(), g1 = await place($('mark'), m.left + 1, m.top + 1), g2 = await place($('mark'), m.right - 1, m.bottom - 1);
    check('graft BIG: a small mark\'s tip is put by the mark, wherever the pointer is on it', [g1[0], g1[1], g1[2] === g2[2] && g1[3] === g2[3]], ['mark', 'Running', true]);
  }

  // SCROLLER: titled rows in a scroll box in a titled pane; row 1 has untitled words of its own, a gap is untitled
  const SCROLLER = '<div data-n="pane" title="Environments: every sandbox you hold"><div data-n="sc" style="height:60px;width:380px;overflow:hidden"><div data-n="in">'
    + '<div data-n="r1" title="Sandbox e7: its logins" style="height:30px;width:360px">e7 <span data-n="w1">up</span></div>'
    + '<div data-n="r2" title="Sandbox e8: its logins" style="height:30px;width:360px">e8</div>'
    + '<div data-n="gap" style="height:30px;width:360px"></div><div data-n="r4" title="Sandbox e9" style="height:90px;width:360px">e9</div></div></div></div>';
  // point moves the pointer to x, y on what is there, as the browser does: mousemove, and a mouseover
  // when it comes onto something new
  const point = (x, y, over = true) => { const u = document.elementFromPoint(x, y), o = { bubbles: true, clientX: x, clientY: y, view: window };
    u.dispatchEvent(new MouseEvent('mousemove', o)); if (over) u.dispatchEvent(new MouseEvent('mouseover', { ...o, relatedTarget: document.body })); return u; };
  const fire = (el, type) => el.dispatchEvent(new Event(type));
  // scrollTo moves sc's rows up by top and sends its scroll and scrollend, as a scroll does. Not a
  // scrollTop: under run.mjs's virtual time the browser's own scroll and scrollend for one come in some
  // runs and not others, after these (o-a11y2's w133o probe), and would end the tip at random.
  const scrollTo = (sc, top) => { sc.firstElementChild.style.marginTop = -top + 'px'; fire(sc, 'scroll'); fire(sc, 'scrollend'); return top; };
  async function scrolled() {
    const root = draw(SCROLLER), $ = n => root.querySelector(`[data-n="${n}"]`), sc = $('sc');
    const at1 = () => { const r = $('r1').getBoundingClientRect(); return [r.left + 40, r.top + 15]; };
    // the same row under the pointer when the scroll ends
    let [x, y] = at1();
    point(x, y);
    await rest();
    const before = [took(), popText()];
    fire(sc, 'scroll');
    const during = [took(), popText(), titled($('r1'))];
    await rest();
    const still = popText();
    fire(sc, 'scrollend');
    await rest();
    const after = [took(), popText(), titled($('r1'))];
    out($('r1'));
    check('W133o a scroll under a still pointer: its tip goes, no title is left for the browser meanwhile, and at the scroll\'s end the row is taken again and its tip shows',
      [before, during, still, after], [['r1', 'Sandbox e7: its logins'], ['r1', '', []], '', ['r1', 'Sandbox e7: its logins', []]]);
    // a real scroll brings the next row under the pointer
    [x, y] = at1();
    point(x, y);
    await rest();
    const how = scrollTo(sc, 30);
    await rest();
    const next = [how, took(), popText(), titled($('r2')), $('r1').getAttribute('title')];
    out($('r2'));
    check('W133o a scroll that brings another row under the pointer: at its end that row is taken and shows its tip, no title left above it, the first row\'s title back',
      next, [30, 'r2', 'Sandbox e8: its logins', [], 'Sandbox e7: its logins']);
    // onto the untitled gap: nothing is held, every title back
    scrollTo(sc, 0);
    await rest();
    [x, y] = at1();
    point(x, y);
    await rest();
    scrollTo(sc, 60);
    await rest();
    const gap = [took(), popText(), $('r1').getAttribute('title'), titled($('gap'))];
    out($('pane'));
    const off = [took(), $('pane').getAttribute('title')];
    check('W133o a scroll that leaves the pointer on an untitled gap of the pane: the pane is taken and shows its tip, the row\'s title back, none left for the browser; off it, the pane\'s back',
      [gap, off], [['pane', 'Environments: every sandbox you hold', 'Sandbox e7: its logins', []], [null, 'Environments: every sandbox you hold']]);
    scrollTo(sc, 0);
    await rest();
    // a take while it scrolls (the browser's mouseover on what came under the pointer) leaves a tip
    // waiting: the next scroll event ends it, and the scroll's end shows it
    [x, y] = at1();
    point(x, y);
    await rest();
    fire(sc, 'scroll');
    point(x, y + 30);
    fire(sc, 'scroll');
    await rest();
    const mid = [took(), popText()];
    fire(sc, 'scrollend');
    await rest();
    const end = [took(), popText()];
    out($('r2'));
    check('W133o a take while the page scrolls shows no tip until the scroll ends, then the one under the pointer', [mid, end], [['r2', ''], ['r2', 'Sandbox e8: its logins']]);
    // no scrollend comes (a browser without it): moving on within the row shows its tip again
    [x, y] = at1();
    point(x, y);
    await rest();
    fire(sc, 'scroll');
    const w = $('w1').getBoundingClientRect();
    point(w.left + 2, w.top + 4);
    await rest();
    const noEnd = [took(), popText()];
    out($('w1'));
    check('W133o with no scrollend, the pointer moving on within the row shows its tip again', noEnd, ['r1', 'Sandbox e7: its logins']);
    // the pointer moved within the big row after coming onto it: the tip again is by where it is now
    [x, y] = at1();
    point(x, y);
    point(x + 280, y, false);
    await rest();
    fire(sc, 'scroll');
    fire(sc, 'scrollend');
    await rest();
    const pr = pop().getBoundingClientRect();
    out($('r1'));
    check('W133o a big row taken again at the scroll\'s end has its tip by the pointer where it is now', [took(), Math.abs(pr.left - (x + 280 - 8)) <= 2], [null, true]);
    // the pointer left the page while it scrolled: nothing is taken at its end
    point(x, y);
    await rest();
    fire(sc, 'scroll');
    $('r1').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null, view: window }));
    fire(sc, 'scrollend');
    await rest();
    check('W133o the pointer gone from the page during a scroll: its end takes nothing, every title back', [took(), popText(), $('r1').getAttribute('title')], [null, '', 'Sandbox e7: its logins']);
    // the scroll ends with the pointer on no title at all (the pane moved out from under it)
    point(x, y);
    await rest();
    $('pane').style.marginLeft = '600px';
    fire(sc, 'scroll');
    fire(sc, 'scrollend');
    await rest();
    const offAll = [took(), popText(), $('r1').getAttribute('title'), $('pane').getAttribute('title')];
    $('pane').style.marginLeft = '';
    check('W133o a scroll that ends with the pointer on no title: nothing held, every title back', offAll, [null, '', 'Sandbox e7: its logins', 'Environments: every sandbox you hold']);
    // a key ended the tip (the user types): a scroll after it brings none back
    point(x, y);
    await rest();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    fire(sc, 'scroll');
    fire(sc, 'scrollend');
    await rest();
    check('W133o after a key ended the tip, a scroll\'s end takes nothing again', [took(), popText()], [null, '']);
    // a scroll that ends while a workspace switch is timed takes nothing (the switch's frames carry no tip work)
    point(x, y);
    await rest();
    const perf = CB.switchPerf, timing = perf && perf.timing;
    fire(sc, 'scroll');
    CB.switchPerf = Object.assign(perf || {}, { timing: () => true });
    fire(sc, 'scrollend');
    if (perf) perf.timing = timing; else delete CB.switchPerf;
    await rest();
    const sw = [took(), popText(), $('r1').getAttribute('title')];
    out($('r1'));
    check('W133o a scroll that ends during a timed workspace switch takes nothing, every title back', sw, [null, '', 'Sandbox e7: its logins']);
  }

  async function takenOff() {
    // pane.js fitHead un-cuts a pane head's key while its tip shows: removeAttribute('title'), or the
    // property set empty; the tip ends and no title comes back
    const res = [];
    for (const how of ['removeAttribute', 'property']) {
      const k = draw('<span class="tp-key"><span class="pa-keyt tip-host" data-s="PROJ-12" data-l="PROJ-12: Export invoices as CSV" title="PROJ-12: Export invoices as CSV">PROJ-12</span></span>').querySelector('.pa-keyt');
      over(k);
      await rest();
      const before = popText();
      k.textContent = k.dataset.l;
      if (how === 'removeAttribute') k.removeAttribute('title'); else k.title = '';
      const during = [popText(), k.title];
      out(k);
      res.push([how, before, during, k.hasAttribute('title') ? k.getAttribute('title') : 'none']);
    }
    check('W133j a title the page takes off while its tip shows (fitHead un-cutting a key) ends the tip, and none comes back when the pointer leaves',
      res, ['removeAttribute', 'property'].map(h => [h, 'PROJ-12: Export invoices as CSV', ['', ''], 'none']));
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && window.CB && CB.tips && CB.shell && CB.shell.pop && pop() && typeof homeutil !== 'undefined', 20000, 'the app booted');
      fixture = document.createElement('div');
      fixture.className = 'tsx-fixture';
      fixture.style.cssText = 'position:fixed;left:40px;top:80px;z-index:4500;padding:8px;background:var(--g-26, #222);font-size:13px;display:flex;gap:8px;align-items:center';
      document.body.append(fixture);
      await samples();
      await names();
      await nearest();
      await written();
      await takenOff();
      await lifted();
      await quiet();
      await big();
      await scrolled();
      fixture.remove();
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
