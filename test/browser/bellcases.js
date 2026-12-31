'use strict';
// bellcases.js: the browser test of the bell and its list (bell.js, design/bell2 option A, the
// triage; contract section 6), run in bell.html on overviewstub.js's four workspaces and
// activitystub.js's records. The bell's marks and label; the list's place, its head's counts (each a
// way to its section, no workspace switch), its sections in the order you act in (Failed, Ready for
// you, Running, Ran without you, Already seen folded, what goes out in the foot), a failure's card
// (the ticket's key whole and its title on two lines at most, what did not happen, its pips, why, a
// button that says what it runs again, its Open), a failure staying in Failed seen or not, routine
// ends of one job name folded into one line of ticket chips, their ✕ and Clear these a hold with
// Undo; the keys; Clear all as a hold; opening and closing changing nothing; a record seen by acting
// on it, by being where it ends, and by arriving at its place by every route (the rail, the Tree,
// the Board, ⌥Tab, the palette, back from Home); the pointer pausing a hold, and the hold counting on
// once the list closes or the row goes; the clears off, saying why, without CB.notify.hold; reduced
// motion; 40 rows; red only for what failed and never orange; long words cut where a word ends
// (W117 K5, wordcut.js) and nothing past the list's edge. In 412 and 380 frames: the sheet, its
// counts on a line of their own, a row's action under its words, nothing cut or past its edge.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const box = el => el.getBoundingClientRect();

  const bell = () => $all('[data-bell]').find(b => b.getClientRects().length && !b.closest('.hidden')) || null;
  const pop = () => $1('#bellPop');
  const isOpen = () => !!pop() && !pop().hidden;
  const mouse = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  const press = (key, extra = {}, target = document.activeElement || document.body) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  const altN = () => press('n', { code: 'KeyN', altKey: true });
  // bySec is the list as drawn, by section: what goes out (the foot), each section, Already seen
  const bySec = () => {
    const out = {}, held = $all('#bellPop .bl-holds .bl-row:not(.mo-ghost)').map(r => r.dataset.id);
    if (held.length) out['Going out'] = held;
    for (const s of $all('#bellPop .bl-sec')) out[s.getAttribute('aria-label')] = [...s.querySelectorAll('.bl-row:not(.mo-ghost)')].map(r => r.dataset.id);
    const seen = $all('#bellPop #blSeen .bl-row:not(.mo-ghost)').map(r => r.dataset.id);
    if (seen.length) out['Already seen'] = seen;
    return out;
  };
  const secs = () => Object.keys(bySec());
  const ids = () => $all('#bellPop .bl-row:not(.mo-ghost)').map(r => r.dataset.id);
  // reach is every record a row of the list holds, a folded line's each
  const reach = () => $all('#bellPop .bl-row:not(.mo-ghost)').flatMap(r => (r.dataset.ids ? r.dataset.ids.split(' ') : [r.dataset.id]));
  const fid = el => (el && el.dataset ? el.dataset.id || (el.matches('.bl-more') ? 'more' : null) : null);
  const navIds = () => $all('#bellPop .bl-row, #bellPop .bl-more').filter(el => !el.closest('[inert]')).map(fid);
  const row = id => $1(`#bellPop .bl-row[data-id="${id}"]:not(.mo-ghost)`);
  const fold = name => $1(`#bellPop .bl-row.bl-fold[data-id="fold:${name}"]:not(.mo-ghost)`);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const tally = () => $all('#bellPop .bl-tl').map(b => [b.dataset.to, b.querySelector('b').textContent, b.disabled]);
  const bellState = () => { const b = bell(); return [b.getAttribute('aria-label'), ['data-on', 'data-running', 'data-unread', 'data-failed'].filter(a => b.hasAttribute(a)), b.querySelector('.bell-n').textContent]; };
  const writes = () => ACT.writes().map(c => c[0]);
  const holdCalls = () => ACT.calls.filter(c => c[0] === 'hold').map(c => c[1]);
  const style = (el, p) => getComputedStyle(el)[p];
  const ORANGE = 'rgb(255, 152, 0)', RED = 'rgb(239, 83, 80)';
  const paint = v => { const p = document.createElement('i'); p.style.color = v; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  const grey = c => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c); return !!m && m[1] === m[2] && m[2] === m[3]; };
  const settle = () => sleep(220);
  async function openBy(how) {
    if (how === 'key') altN(); else mouse(bell());
    await until(() => isOpen(), 3000, 'the list opens');
    // measured where it lands: its slide in (held by the test's frames) finished
    for (const a of pop().getAnimations()) a.finish();
    await settle();
  }
  async function shut() {
    if (isOpen()) CB.bell.close();
    await until(() => !isOpen(), 3000, 'the list closes');
  }
  // past lists what is drawn past the list's edges: every element shown that is not inside a folded
  // part (Already seen while shut)
  const past = () => { const p = box(pop()); return $all('#bellPop *').filter(e => e.getClientRects().length && !e.closest('[inert]') && box(e).width > 0)
    .filter(e => { const r = box(e); return r.right > p.right + 0.5 || r.left < p.left - 0.5; }).map(e => `${e.className || e.tagName}: ${words(e).slice(0, 30)}`); };
  // reds lists what paints red (--fail, --fail-text) outside a failure's card and the head's count of
  // failures while there is one
  const reds = () => { const red = [RED, paint('var(--fail-text)')]; return [pop(), ...pop().querySelectorAll('*')].filter(el => !el.closest('[inert]'))
    .filter(el => [style(el, 'color'), style(el, 'backgroundColor'), style(el, 'borderTopColor')].some(c => red.includes(c)))
    .filter(el => !el.closest('.bl-card') && !el.matches('.bl-tl[data-to="failed"][data-on] .bl-tl-mark')).map(el => el.className || el.tagName); };
  const orange = () => [pop(), ...pop().querySelectorAll('*')].some(el => [style(el, 'color'), style(el, 'backgroundColor'), style(el, 'borderTopColor')].includes(ORANGE));
  // lines is how many lines an element's text takes, and whether its box hides more
  const lines = el => { const cs = getComputedStyle(el), lh = parseFloat(cs.lineHeight), n = (el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / lh; return [el.scrollHeight > el.clientHeight + 1, Math.abs(n - Math.round(n)) < 0.05 ? Math.round(n) : +n.toFixed(2)]; };

  const MIN = 60e3;
  const at = (path, key) => ({ place: { view: 'workspace', ref: path }, key });
  const LONG_TITLE = 'Rotate the signing keys of every service that still signs with the old key, record which were rotated where the audit can read them, and tell each team that owns one of those services which of its keys changed and when the old one stops working';
  // W117 K5: rows whose words run past the row (the audit's own), and what the list cut inside a word
  // (WORDCUT.mid), beside how many rows it cut, so the check is never of nothing
  const MORE = ', and left a note in the ticket saying what it did, what it left for you to look at, and where each of those is in the code';
  const LONG = ['Brought the main branch up to date with origin, and kept every change that was not pushed yet in a stash of its own' + MORE, 'Made the main workspace for the payments export with a worktree per repo and the conversation moved into it' + MORE, 'Checked 1 group: 1 did not build, its compile errors in the payments package and the export command' + MORE, 'Wrote its walkthrough of the changes, fourteen steps across the api, the worker and the web client' + MORE];
  const longRows = where => LONG.forEach((also, i) => ACT.add({ id: 'k5-' + i, state: 'done', text: 'Wrote its walkthrough', also, job: { name: 'walkthrough' }, ended: Date.now() - i * 60e3, ...where, ...(i === 3 ? { key: 'nt-make-the-csv-export-page' } : {}) }));
  const cutWords = () => [WORDCUT.mid(pop()), $all('#bellPop .wclip[data-wclip="cut"], #bellPop .wclip[data-wclip="clamp"]').length > 0];
  const goWs = where => ({ label: 'Open workspace', view: 'workspace', args: { path: where.place.ref } });
  const job = (id, where, extra = {}) => ACT.add({ id, text: 'Making its workspace', can: { stop: true }, go: goWs(where), ...where, ...extra });
  const ended = (id, where, extra = {}) => ACT.add({ id, state: 'done', text: 'Made its workspace: 3 worktrees', ended: Date.now(), go: goWs(where), ...where, ...extra });
  const ready = (id, where, extra = {}) => ended(id, where, { text: 'Wrote its walkthrough', job: { name: 'walkthrough' }, go: { label: 'Open walkthrough', view: 'workspace', args: { path: where.place.ref } }, ...extra });
  const started = (id, where, extra = {}) => ended(id, where, { text: 'Started its review', auto: true, job: { name: 'review.add' }, go: { label: 'Show on Board', view: 'board' }, ...extra });
  const failed = (id, where, extra = {}) => ACT.add({ id, state: 'failed', text: 'Not cleaned', also: 'a terminal is at work in it', ended: Date.now(), can: { retry: true }, ...where, ...extra });
  const posted = n => [...Array.from({ length: n }, (_, i) => ({ key: 'api#' + (i + 1), state: 'done', text: 'Posted' })), { key: 'api#' + (n + 1), state: 'failed', text: 'Refused' }];
  const holdRound = n => CB.notify.hold({ key: 'ACME-12', text: `Sending round ${n} to the agent`, commit: { method: 'POST', url: '/api/reviews/submit', body: {} } });

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => !!bell(), 5000, 'a bell is shown');
      CB.motion.reduced(false);
      const A12 = at(P.a12, 'ACME-12'), A14 = at(P.a14, 'ACME-14'), NT = at(P.nt, 'nt-tidy-docs'), WEB = at(P.web, ''), AWAY = at(OV.SPACES + '/ACME-99', 'ACME-99');

      if (window.NARROW) await narrow({ A12, A14, NT, AWAY });
      else await wide(P, { A12, A14, NT, WEB, AWAY });
      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });

  // ---- T-18 (w134a): the list never scrolls sideways. Every kind of row, with long sentences and
  // long unbroken words (a URL, a branch), a review add whose cards have no key (their chips named by
  // a PR's title, or its URL): nothing is drawn past the list's edges, the list is no wider than its
  // room, a chip's name is one line cut where a word ends (whole in its tooltip), and a chip in focus
  // or a scroll asked for moves the list nothing sideways. Should anything still be wider (a row
  // made too wide here on purpose), it is clipped at its section's edge, the list still not scrolled
  const SENT = 'Could not start the review because the pull request was closed and reopened while its space was being made, so start it again from the board once it settles';
  const URL_ = 'https://git.example.com/acme/payments-service-with-a-long-name/pull/12345/files#diff-0123456789abcdef0123456789abcdef0123456789abcdef';
  const BRANCH = 'feature/PROJ-1234-make-the-csv-export-page-handle-every-locale-and-timezone-correctly-and-quickly';
  const PR_TITLE = 'Make the export page handle every locale and time zone the finance team works in, and say which ones it cannot handle yet in its own words';
  async function neverSideways(tag, { A12, A14 }) {
    ACT.reset();
    const board = { label: 'Show on Board', view: 'board' };
    const parts = [PR_TITLE, 'git.example.com/acme/payments-service-with-a-long-name/pull/12345/files/src/export/locale_and_time_zone_table.go#L120-L188', '9f3c2a7e5b1d4c8a0e6f2b9d7c3a5e1f8b4d6c2a0e9f7b5d3c1a8e6f4b2d0c9a7e5', 'ACME-12', 'ACME-14', 'ACME-15'].map(key => ({ key, text: '', state: 'started' }));
    failed('w-f', A14, { text: SENT, also: URL_, go: board });
    ready('w-r', A12, { text: SENT, also: BRANCH });
    job('w-j', A12, { text: URL_, job: { name: 'walkthrough', step: BRANCH, n: 2, of: 6 }, also: SENT });
    started('w-a', A12, { text: 'Started 5 reviews', job: { name: 'review.add', parts } });
    ACT.add({ id: 'w-n', state: 'done', key: '', place: null, text: URL_, also: SENT, ended: Date.now() - 2 * MIN });
    for (let i = 0; i < 3; i++) ready('w-s' + i, i % 2 ? A12 : A14, { ended: Date.now() - (i + 5) * MIN, seen: true, text: i ? SENT : BRANCH, also: i === 2 ? URL_ : SENT });
    await openBy('click');
    mouse($1('#bellPop .bl-more'));
    await until(() => !$1('#bellPop #blSeen').hasAttribute('inert'), 3000, 'Already seen opens');
    for (const a of pop().getAnimations({ subtree: true })) a.finish();
    await until(() => wordclip.settled(pop()), 3000, 'the rows fitted');
    await settle();
    const b = $1('#bellPop .bl-body'), chips = $all('#bellPop .bl-chip'), long = chips.find(c => c.title.startsWith(PR_TITLE));
    check(`T-18${tag}: every kind of row is there, the review add's chips with them`,
      [secs(), ['w-f', 'w-r', 'w-j', 'w-n', 'w-s0', 'w-s1', 'w-s2'].every(id => !!row(id)), chips.length], [['Failed', 'Ready for you', 'Running', 'Ran without you', 'Already seen'], true, 6]);
    check(`T-18${tag}: nothing is drawn past the list's edges, the list is no wider than its room, no cut inside a word`,
      [past(), b.scrollWidth <= b.clientWidth, WORDCUT.mid(pop())], [[], true, []]);
    const ck = long && long.querySelector('.bl-ck'), lane = box($1('#bellPop .bl-chips'));
    const url = chips.find(c => c.title.startsWith('git.example.com')), uk = url && url.querySelector('.bl-ck');
    const last = c => { const ke = c.querySelector('.bl-ck'), te = c.querySelector('small'); if (!ke || !te) return false; const k = box(ke), t = box(te); return Math.abs(t.bottom - k.bottom) <= 3 && t.top > k.top + 8; };
    check(`T-18${tag}: a chip named by a long title (and one by a URL) wraps to two lines, then is cut (where a word or a token ends), inside its row, its time on its last line, its name whole in its tooltip`,
      [!!ck && lines(ck), !!uk && lines(uk)[1] <= 2, !!long && box(long).right <= lane.right + 0.5, !!ck && box(ck).bottom <= box(long).bottom + 0.5 && box(ck).top >= box(long).top - 0.5, !!long && last(long), !!long && long.title.split('\n')[0] === PR_TITLE], [[true, 2], true, true, true, true, true]);
    // where each line of a chip's name starts: at the name's left, as a row's words do (a button's own
    // text-align is centre)
    const starts = el => { const r = document.createRange(), out = []; let top = null; for (const n of [...el.childNodes].filter(x => x.nodeType === 3)) for (let i = 0; i < n.data.length; i++) { r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); if (b.bottom > box(el).bottom + 1) continue; if (top === null || b.top > top + 4) { top = b.top; out.push(Math.round(b.left - box(el).left)); } } return out; };
    check(`T-18${tag}: each line of a two-line chip name starts at its left`, [ck ? starts(ck) : null, uk ? starts(uk) : null], [[0, 0], [0, 0]]);
    const urlCut = ((uk && WORDCUT.shown(uk)) || '').replace(/\u2026$/, ''), URLNAME = url.title.split('\n')[0].split(' ')[0];
    check(`T-18${tag}: the URL's chip is cut where a token of it ends (after . / - + _ : @, or before one)`,
      [urlCut.length > 0 && urlCut.length < URLNAME.length, /[./\-+_:@]$/.test(urlCut) || /^[./\-+_:@]/.test(URLNAME.slice(urlCut.length))], [true, true]);
    check(`T-18${tag}: a key's chip is one line, 22px, and the chips wrap`,
      [[...new Set(chips.filter(c => /^ACME-\d+ /.test(c.title + ' ')).map(c => Math.round(box(c).height)))], new Set(chips.map(c => Math.round(box(c).top))).size > 1], [[22], true]);
    const hash = chips.find(c => c.title.startsWith('9f3c2a7e'));
    check(`T-18${tag}: a chip named by one token too long for its row (a hash) is no wider than its row`, !!hash && box(hash).right <= lane.right + 0.5, true);
    chips[chips.length - 1].focus();
    b.scrollLeft = 400;
    await settle();
    check(`T-18${tag}: a chip in focus, or a scroll asked for, moves the list nothing sideways`, b.scrollLeft, 0);
    const wide = document.createElement('div');
    wide.style.cssText = 'width:2000px;height:4px';
    $1('#bellPop .bl-sec[data-sec="ready"] [role="list"]').append(wide);
    b.scrollLeft = 400;
    const over = [b.scrollWidth <= b.clientWidth, b.scrollLeft];
    wide.remove();
    check(`T-18${tag}: should a row still be wider, it is clipped at its section's edge, the list not scrolled sideways`, over, [true, 0]);
    mouse($1('#bellPop .bl-more'));
    await shut();
  }

  // narrow runs the cases of a 412 or 380 window: the sheet
  async function narrow({ A12, A14, NT, AWAY }) {
    await part(async () => {
      job('n-run', A14, { job: { step: 'a worktree per repo', n: 1, of: 3 } });
      ended('n-done', A14);
      ready('n-ready', A12);
      failed('n-fail', A14, { text: 'Not all posted: 2 of 3', job: { name: 'review.post', parts: posted(2) }, go: { label: 'Open review space', view: 'workspace', args: { path: A14.place.ref } } });
      started('n-add1', A12, { ended: Date.now() - MIN });
      started('n-add2', NT, { ended: Date.now() - 2 * MIN });
      holdRound(2);
      longRows(AWAY);
      await openBy('key');
      await until(() => wordclip.settled(pop()) && cutWords()[1], 3000, 'the long rows fitted');
      check(`W117 K5: in a ${NARROW}px window the rows' words are cut where a word ends, never inside one`, cutWords(), [[], true]);
      const p = box(pop()), bar = box($1('#statusbar'));
      check(`in a ${NARROW}px window the list is a sheet across the window's foot, 8px in, its foot 8px over the status bar`,
        [pop().classList.contains('bl-sheet'), Math.round(p.left), Math.round(innerWidth - p.right), Math.round(bar.top - p.bottom)], [true, 8, 8, 8]);
      check(`in a ${NARROW}px window nothing in the sheet is cut off, and nothing is drawn past its edges`, [NARROWGUARD.cut(pop()), past()], [[], []]);
      check(`in a ${NARROW}px window the sheet keeps every section, in the order you act in, what goes out in its foot`, secs(), ['Going out', 'Failed', 'Ready for you', 'Running', 'Ran without you']);
      const name = box($1('#bellPop .bl-name')), tl = $all('#bellPop .bl-tl').map(box);
      check(`in a ${NARROW}px window the counts sit on a line of their own under the name, each whole`,
        [tl.every(b => b.top >= name.bottom - 1), $all('#bellPop .bl-tl').map(b => b.scrollWidth <= b.clientWidth + 1)], [true, [true, true, true]]);
      const under = id => { const r = row(id), t = box(r.querySelector('.bl-t')), a = box(r.querySelector('.bl-acts')); return [Math.round(a.left - t.left), a.top >= t.bottom - 1]; };
      check(`in a ${NARROW}px window a row's action sits under its words, where they start`, [under('n-ready'), under('n-run'), under('n-fail')], [[0, true], [0, true], [0, true]]);
      const k = row('n-fail').querySelector('.bl-k');
      check(`in a ${NARROW}px window a card's key is whole`, [k.textContent, k.scrollWidth <= k.clientWidth + 1], ['ACME-14', true]);
      for (const r of CB.activity.all().filter(x => x.state === 'held')) CB.activity.undo(r.id);
      await shut();
    });
    await part(() => neverSideways(` (${NARROW}px)`, { A12, A14 }));
  }

  // wide runs the cases of a full window
  async function wide(P, { A12, A14, NT, WEB, AWAY }) {
    {

      // ---- B-01..06: the bell's marks
      await part(async () => {
        const b = bell(), foot = b.closest('.rail-foot');
        const order = foot ? [...foot.querySelectorAll('button')].filter(x => x.getClientRects().length).map(x => (x.hasAttribute('data-bell') ? 'bell' : x.classList.contains('rail-gear') ? 'settings' : 'other')) : [];
        check('B-01: one bell shows, at the rail\'s foot, right above Settings', [$all('[data-bell]').filter(x => x.getClientRects().length).length, order.indexOf('settings') - order.indexOf('bell')], [1, 1]);
        check('B-01: the bell says what it is and opens a dialog by ⌥N', ['aria-haspopup', 'aria-controls', 'aria-keyshortcuts', 'aria-expanded'].map(a => b.getAttribute(a)), ['dialog', 'bellPop', 'Alt+N', 'false']);
        check('B-01: quiet: nothing said to need you, no ring (no spinner in it at all), no number, no square', [bellState(), !!b.querySelector('.ld-spin'), style(b.querySelector('.bell-n'), 'scale'), style(b.querySelector('.bell-fail-mark'), 'scale')],
          [['Notifications, nothing needs you', [], ''], false, '0', '0']);

        job('j-q', A14, { state: 'queued' });
        job('j-w', A14, { state: 'waiting', job: { step: 'CI before the merge' } });
        await settle();
        check('B-03: a job queued or waiting turns no ring', [bellState(), !!bell().querySelector('.ld-spin')], [['Notifications, nothing needs you', [], ''], false]);
        job('j-run', A14);
        await until(() => bell().querySelector('.bell-ring:not(.mo-ghost)'), 3000, 'the ring shows');
        check('B-02: a job running turns the ring, and the bell says so', [bellState(), grey(style(bell().querySelector('.bell-ring'), 'color'))], [['Notifications: 1 running', ['data-on', 'data-running'], ''], true]);
        const spinning = await BUSYGUARD.check(bell().parentElement);
        check('B-02: with its ring the bell says it spins (data-spins), its ring in ink: the busy guard lets it rest so',
          [bell().hasAttribute('data-spins'), spinning.buttons.includes(bell().getAttribute('aria-label')) || spinning.buttons.length > 0, spinning.out], [true, true, []]);
        const was = bell();
        CB.rail.fit(0);
        const again = await BUSYGUARD.check(bell().parentElement);
        check('B-02: the rail drawn anew while the job runs: the new bell has its ring and says it spins',
          [!was.isConnected, bell().hasAttribute('data-spins'), !!bell().querySelector('.bell-ring.ld-spin'), again.out], [true, true, true, []]);
        ACT.end('j-run', 'done', { text: 'Made its workspace: 3 worktrees' });
        await until(() => !bell().hasAttribute('data-running'), 3000, 'the job ends');
        check('B-02: the ring going, the bell no longer says it spins, and what fades out is no spinner',
          [bell().hasAttribute('data-spins'), bell().querySelectorAll('.ld-spin').length], [false, 0]);
        await until(() => !bell().querySelector('.bell-ring'), 3000, 'the ring goes');
        const rested = await BUSYGUARD.check(bell().parentElement);
        check('B-02: once it has gone, the busy guard finds the bell at rest with no spinner', rested.out, []);
        check('B-04: an end that ran without you (a workspace made), unseen, counts nothing: the number is of what needs you',
          [bellState(), ACT.find('j-run').seen], [['Notifications, nothing needs you', [], ''], false]);
        ready('j-ready', A14);
        await until(() => style(bell().querySelector('.bell-n'), 'scale') === '1', 3000, 'the number shows');
        const n = bell().querySelector('.bell-n');
        check('B-04: an end ready for you counts, in a neutral number', [bellState(), grey(style(n, 'backgroundColor')), grey(style(n, 'color'))], [['Notifications: 1 needs you', ['data-on', 'data-unread'], '1'], true, true]);
        failed('f-1', A14);
        await until(() => style(bell().querySelector('.bell-fail-mark'), 'scale') === '1', 3000, 'the square shows');
        check('B-05: a failure shows the red square and counts', [bellState(), style(bell().querySelector('.bell-fail-mark'), 'backgroundColor')], [['Notifications: 2 need you, 1 failed', ['data-on', 'data-unread', 'data-failed'], '2'], RED]);
        CB.activity.seen(['f-1', 'j-ready']);
        await settle();
        check('B-06: a failure seen keeps its square and its count: only a retry or a clear takes them away; what was ready, seen, counts no more', bellState(), ['Notifications: 1 needs you, 1 failed', ['data-on', 'data-unread', 'data-failed'], '1']);
        const paints = [bell(), ...bell().querySelectorAll('*')].flatMap(el => [style(el, 'color'), style(el, 'backgroundColor'), style(el, 'borderTopColor')]);
        check('B-05: never orange, anywhere in the bell', paints.includes(ORANGE), false);
      });

      // ---- B-07: opening and closing change nothing
      await part(async () => {
        const before = [bellState()[2], JSON.stringify(CB.activity.all().map(r => [r.id, r.seen]))], wrote = writes().length;
        // the rail draws its foot again whenever its words change (opening flips the bell's
        // aria-expanded), putting a new bell in the old one's place: each step reads bell() afresh
        bell().focus();
        await openBy('click');
        check('B-07: a click opens the list and leaves the focus on the bell', [isOpen(), document.activeElement === bell(), bell().getAttribute('aria-expanded'), / open$/.test(bell().getAttribute('aria-label'))], [true, true, 'true', true]);
        mouse(bell());
        await until(() => !isOpen(), 3000, 'a second click closes');
        await openBy('key');
        press('Escape');
        await until(() => !isOpen(), 3000, 'Esc closes');
        await openBy('click');
        press('Escape', {}, bell());
        await until(() => !isOpen(), 3000, 'Esc on the bell closes');
        // forced timing: the rail redrawn between the click and Esc (as a poll or a resize does)
        await openBy('click');
        const was = bell();
        CB.rail.fit(0);
        const redrawn = !was.isConnected;
        press('Escape', {}, document.activeElement || document.body);
        await until(() => !isOpen(), 3000, 'Esc after the rail redrew closes');
        check('B-07: the rail redrawn while the list is open (a new bell in the old one\'s place), Esc still closes it',
          [redrawn, isOpen(), bell().getAttribute('aria-expanded')], [true, false, 'false']);
        await openBy('click');
        $1('#statusbar').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        await until(() => !isOpen(), 3000, 'a press outside closes');
        await settle();
        check('B-07: opening and closing it five ways marks nothing seen and clears nothing: the number stays',
          [bellState()[2], JSON.stringify(CB.activity.all().map(r => [r.id, r.seen])), writes().slice(wrote)], [before[0], before[1], []]);
      });

      // ---- T-01..05: the triage: its place, its head, its sections in the order you act in, a
      // failure's card, a row, a folded line, what goes out in the foot
      await part(async () => {
        ACT.reset();
        await settle();
        ended('e-old', A14, { seen: true, ended: Date.now() - 50 * MIN, text: 'Made its workspace' });
        failed('e-fail', A14, { seen: true, ended: Date.now() - 80 * MIN, text: 'Not all posted: 5 of 6', also: 'GitHub refused the last one: the line it was on changed after you wrote it (422).',
          job: { name: 'review.post', parts: posted(5) }, go: { label: 'Open review space', view: 'workspace', args: { path: P.a14 } } });
        ended('e-new', A14, { ended: Date.now() - 2 * MIN, text: 'Suggested 4 groups', go: null, job: { name: 'breakup.propose' } });
        ended('e-here', A12, { seen: true, ended: Date.now() - 30 * MIN });
        ready('e-newer', A14, { ended: Date.now() - MIN, also: 'Not moved: it runs outside Workbench\'s terminals, so run /cd in it yourself. Its conversation stays where it was until then, and the directory it leaves keeps its uncommitted changes as they are.' });
        started('e-add1', A12, { ended: Date.now() - 3 * MIN });
        ended('e-push', A12, { ended: Date.now() - 4 * MIN, text: 'Pushed api, web: CI runs again', job: { name: 'tickets.push' } });
        started('e-add2', A14, { ended: Date.now() - 5 * MIN });
        job('r-1', A14, { job: { step: 'a worktree per repo', n: 1, of: 3 } });
        holdRound(2);
        await openBy('click');
        const p = box(pop()), rail = box($1('#wsnav')), bar = box($1('#statusbar'));
        check('T-01: the list sits 6px from the navigation, 600px wide, its foot 8px over the status bar, 760px tall at most',
          [Math.round(p.left - rail.right), Math.round(p.width), Math.round(bar.top - p.bottom), p.height <= 760, pop().getAttribute('role'), pop().getAttribute('aria-label')], [6, 600, 8, true, 'dialog', 'Notifications']);
        check('T-01: its head is its name, the counts that sum it up and Clear all: no switch between all and a workspace (owner, 2026-12-30)',
          [$all('#bellPop .bl-head button').map(words), $all('#bellPop [role="radiogroup"], #bellPop [role="radio"]').length], [['1 failed', '2 ready for you', '1 running', 'Clear all'], 0]);
        check('T-01: the sections in the order you act in, each a labelled group; Already seen folded under them; what goes out in the foot',
          [bySec(), $all('#bellPop .bl-sec').map(s => s.getAttribute('role')), words($1('#bellPop .bl-more')), $1('#bellPop .bl-more').getAttribute('aria-expanded'), $1('#blSeen').hasAttribute('inert'), !!row('a1') && !!row('a1').closest('.bl-foot')],
          [{ 'Going out': ['a1'], Failed: ['e-fail'], 'Ready for you': ['e-newer', 'e-new'], Running: ['r-1'], 'Ran without you': ['fold:review.add', 'e-push'], 'Already seen': ['e-here', 'e-old'] }, ['group', 'group', 'group', 'group'], 'Already seen 2', 'false', true, true]);
        check('T-01: a section says what it is: Failed stays until it works or you clear it; Ran without you has nothing to do, and Clear these',
          $all('#bellPop .bl-sec-h').map(h => [...h.children].map(words).join(' | ')), ['Failed 1 stays here until it works or you clear it', 'Ready for you 2', 'Running 1', 'Ran without you 3 nothing to do | Clear these']);

        // a failure, seen an hour ago, is a card in Failed
        const c = row('e-fail');
        check('T-02: a failure is a card: the key and the ticket\'s whole title, what did not happen and its pips, why, a button that says what it runs again, its Open',
          [c.classList.contains('bl-card'), words(c.querySelector('.bl-k')), words(c.querySelector('.bl-tt')), c.querySelector('.bl-t').firstChild.textContent, [...c.querySelectorAll('.bl-pips > i')].map(i => i.className), c.querySelector('.bl-pips').getAttribute('aria-label'),
            words(c.querySelector('.bl-why')), [...c.querySelectorAll('.bl-acts button')].map(b => [words(b), b.dataset.a, b.disabled])],
          [true, 'ACME-14', 'Rotate the signing keys', 'Not all posted: 5 of 6', ['ok', 'ok', 'ok', 'ok', 'ok', 'bad'], '5 of 6', 'GitHub refused the last one: the line it was on changed after you wrote it (422).',
            [['Retry the 1 left', 'retry', false], ['Open review space', 'open', false]]]);
        check('T-02: a card reads as one sentence, its ticket first', [c.getAttribute('role'), c.getAttribute('aria-label')], ['listitem', 'ACME-14: Not all posted: 5 of 6: GitHub refused the last one: the line it was on changed after you wrote it (422)., failed']);
        const whyOf = id => getComputedStyle(row(id).querySelector('.bl-why')).color;
        check('polish1 C2: a failure\'s reason is in red words; the caveat of a job done is in the neutral of the row\'s small words',
          [whyOf('e-fail') === paint('var(--fail-text)'), whyOf('e-newer') === paint('var(--text-dim)')], [true, true]);
        check('bellfix: a caveat longer than two lines shows two whole lines, no sliver of a third', lines(row('e-newer').querySelector('.bl-why')), [true, 2]);
        check('T-03: red only for what failed (its card, the count of failures), never orange',
          [reds(), orange(), style($1('#bellPop .bl-tl[data-to="failed"] .bl-tl-mark'), 'backgroundColor')], [[], false, RED]);
        check('T-03: nothing is drawn past the list\'s edges', past(), []);

        // a row: ready for you, running, ran without you
        const r = row('e-newer');
        check('T-04: a row ready for you: its icon, the key and title, what happened, why, its Open a button',
          [!!r.querySelector('.bl-kind svg'), words(r.querySelector('.bl-who')), words(r.querySelector('.bl-t')), [...r.querySelectorAll('.bl-acts button')].map(b => [words(b), b.classList.contains('bl-out')])],
          [true, 'ACME-14 Rotate the signing keys', 'Wrote its walkthrough', [['Open walkthrough', true]]]);
        check('T-04: one with nowhere to go has no action', words(row('e-new').querySelector('.bl-acts')), '');
        const run = row('r-1');
        check('T-04: a running row: its spinner, what it does, its step and count, its progress, Stop',
          [!!run.querySelector('.bl-kind .ld-spin'), words(run.querySelector('.bl-t')), ['aria-valuenow', 'aria-valuemax'].map(a => run.querySelector('.bl-meter').getAttribute(a)), Math.round(parseFloat(run.querySelector('.bl-meter > i').style.width)), words(run.querySelector('.bl-acts'))],
          [true, 'Making its workspace · a worktree per repo · 1 of 3', ['1', '3'], 33, 'Stop']);
        check('T-04: what ran without you, alone, goes to its place by a link', [...row('e-push').querySelectorAll('.bl-acts button')].map(b => [words(b), b.classList.contains('bl-lnk')]), [['Open workspace', true]]);
        const f = fold('review.add');
        check('T-05: the reviews Workbench started fold into one line: what they did, a chip a ticket, the place they share, a ✕ for them all',
          [f.dataset.ids, words(f.querySelector('.bl-t')), $all('#bellPop .bl-fold .bl-chip').map(ch => ch.firstChild.textContent.trim()), words(f.querySelector('.bl-acts')), f.querySelector('.bl-x').getAttribute('aria-label'), f.getAttribute('aria-label')],
          ['e-add1 e-add2', 'Started 2 reviews · by itself', ['ACME-12', 'ACME-14'], 'Show on Board', 'Clear these 2', 'Started 2 reviews: ACME-12, ACME-14, done by Workbench itself']);
        const held = row('a1');
        check('T-05: what goes out counts in the foot with Undo (its countdown ring), the keys\' hint giving it the room',
          [words(held.querySelector('.bl-acts')), !!held.querySelector('.bl-cd svg'), /^[45]$/.test(held.querySelector('.bl-cd > span').textContent), style($1('#bellPop .bl-hint'), 'display')], ['Undo', true, true, 'none']);
        check('B-10: every ended row has a ✕ that says what it does; one that runs keeps its ✕ off, saying why (w127b)',
          [$all('#bellPop .bl-row').filter(x => x.querySelector('.bl-x[data-a="clear"]:not(:disabled)')).map(x => x.dataset.id), row('e-old').querySelector('.bl-x').getAttribute('aria-label'),
            $all('#bellPop .bl-row').filter(x => x.querySelector('.bl-x:disabled')).map(x => [x.dataset.id, x.querySelector('.bl-x').title])],
          [['e-fail', 'e-newer', 'e-new', 'e-push', 'e-here', 'e-old'], 'Clear this notification', [['r-1', 'Still going: clear it once it ends']]]);
        const x = row('e-push').querySelector('.bl-x'), wt = row('e-push').querySelector('.bl-wt');
        const quiet = [style(x, 'opacity'), style(wt, 'visibility')];
        row('e-push').focus();
        await settle();
        check('B-11: the ✕ takes the time\'s place as its row has the focus', [quiet, [style(x, 'opacity'), style(wt, 'visibility')], Math.abs(box(x).right - box(row('e-push').querySelector('.bl-w')).right) < 5],
          [['0', 'visible'], ['1', 'hidden'], true]);
        const clock = () => words(row('r-1').querySelector('.bl-w')), was = clock();
        await until(() => clock() !== was, 5000, 'the running row\'s clock moves on');
        const rx = row('r-1').querySelector('.bl-x');
        check('B-10: the clock moving on a running row keeps its ✕ beside it, off, saying why', [was.endsWith('✕'), clock().endsWith('✕'), !!rx && rx.disabled, rx && rx.title], [true, true, true, 'Still going: clear it once it ends']);
        const quietX = style(rx, 'opacity');
        row('r-1').focus();
        await settle();
        check('B-10: that ✕, off, is out of the clock\'s way until its row has the focus, then dimmed in the time\'s place', [quietX, style(rx, 'opacity'), style(row('r-1').querySelector('.bl-wt'), 'visibility')], ['0', '0.4', 'hidden']);
        await shut();
      });

      // ---- T-06: the key is never cut, the title on two lines at most, cut where a word ends
      await part(async () => {
        const t = CB.ws.dashData().tickets.find(x => x.key === 'ACME-14'), was = t.title;
        t.title = LONG_TITLE;
        try {
          await openBy('click');
          await until(() => wordclip.settled(pop()), 3000, 'the titles fitted');
          const who = row('e-fail').querySelector('.bl-who'), k = who.querySelector('.bl-k'), wb = box(who), kb = box(k);
          check('T-06: a long title: the key whole on the first line, the title on two lines in all, cut where a word ends, the whole of it in the row\'s title',
            [k.textContent, kb.top - wb.top <= 2, kb.right <= wb.right + 0.5, ['cut', 'clamp'].includes(who.dataset.wclip), lines(who), WORDCUT.mid(pop()), row('e-fail').title.includes(LONG_TITLE)], ['ACME-14', true, true, true, [true, 2], [], true]);
        } finally { t.title = was; }
        await shut();
      });

      // ---- T-07: the counts are ways to their sections; one with none is off, saying so
      await part(async () => {
        await openBy('click');
        mouse($1('#bellPop .bl-tl[data-to="running"]'));
        await settle();
        check('T-07: a count takes the keyboard to its section\'s first row', document.activeElement.dataset.id, 'r-1');
        mouse($1('#bellPop .bl-tl[data-to="failed"]'));
        await settle();
        check('T-07: …the failures\' too', document.activeElement.dataset.id, 'e-fail');
        await shut();
        const keep = CB.activity.all();
        ACT.reset();
        ended('z-1', A14);
        await openBy('click');
        mouse($1('#bellPop .bl-tl[data-to="failed"]'));
        await settle();
        check('T-07: a count of none is off, its tooltip saying so; a click does nothing',
          [tally(), $all('#bellPop .bl-tl').map(b => b.title), !!document.activeElement.closest('.bl-row')], [[['failed', '0', true], ['ready', '0', true], ['running', '0', true]], ['Nothing failed', 'Nothing is ready for you', 'Nothing is running'], false]);
        check('T-07: the counts are neutral but the failures\' square while there is one: with none it is grey', grey(style($1('#bellPop .bl-tl[data-to="failed"] .bl-tl-mark'), 'backgroundColor')), true);
        await shut();
        ACT.reset();
        for (const r of keep.reverse()) if (r.kind !== 'hold') ACT.add(r);
        await settle();
      });

      // ---- T-08: Already seen is folded: its rows are out of the arrows' way until it opens
      await part(async () => {
        await openBy('key');
        const n = navIds();
        check('T-08: folded, Already seen is a switch the arrows reach; its rows are not', [n.includes('more'), n.includes('e-here'), $1('#blSeen').hasAttribute('inert'), Math.round(box($1('#blSeen')).height)], [true, false, true, 0]);
        mouse($1('#bellPop .bl-more'));
        await settle();
        const m = navIds().indexOf('more');
        check('T-08: opened, it says so and its rows join the arrows\' way, newest first', [$1('#bellPop .bl-more').getAttribute('aria-expanded'), $1('#blSeen').hasAttribute('inert'), navIds().slice(m + 1, m + 3)], ['true', false, ['e-here', 'e-old']]);
        await shut();
        await openBy('click');
        check('T-08: it stays open from one opening of the list to the next', $1('#bellPop .bl-more').getAttribute('aria-expanded'), 'true');
        mouse($1('#bellPop .bl-more'));
        await settle();
        check('T-08: and folds again', [$1('#bellPop .bl-more').getAttribute('aria-expanded'), $1('#blSeen').hasAttribute('inert')], ['false', true]);
        await shut();
      });

      // ---- B-13..17: the keys
      await part(async () => {
        const home = $1('#wsnav .rail .av[data-path]');
        home.focus();
        await openBy('key');
        const list = navIds();
        check('B-13: ⌥N opens the list with the focus on its first row: the failure', [document.activeElement.dataset.id, list[0]], ['e-fail', 'e-fail']);
        press('ArrowDown');
        const second = fid(document.activeElement);
        press('End');
        const last = fid(document.activeElement);
        press('Home');
        const first = fid(document.activeElement);
        press('ArrowUp');
        check('B-13: ↓, End, Home and ↑ (stopping at the top) move along the rows, Already seen\'s switch last while it is folded', [second, last, first, fid(document.activeElement)], [list[1], 'more', list[0], list[0]]);
        row('r-1').focus();
        press('Delete');
        await settle();
        check('B-15: Delete on a row that runs clears nothing', [ids().includes('r-1'), writes().filter(w => w === 'forget').length], [true, 0]);
        const i = navIds().indexOf('e-newer');
        row('e-newer').focus();
        press('Delete');
        await until(() => !row('e-newer'), 3000, 'Delete clears the row');
        await settle();
        check('B-15: Delete clears the focused ended row at once, the focus on the row that took its place', [ACT.calls.filter(c => c[0] === 'forget').map(c => c[1]), document.activeElement.dataset.id], [[['e-newer']], navIds()[i]]);
        mouse(row('e-push').querySelector('.bl-x'));
        await until(() => !row('e-push'), 3000, '✕ clears the row');
        check('B-16: ✕ clears its row at once, no question', ACT.calls.filter(c => c[0] === 'forget').map(c => c[1]), [['e-newer'], ['e-push']]);
        press('Escape');
        await until(() => !isOpen(), 3000, 'Esc closes');
        check('B-17: Esc closes the list and the focus goes back where it was (its avatar, drawn anew or not)', [document.activeElement.matches('.av[data-path]'), document.activeElement.dataset.path], [true, home.dataset.path]);
        // forced: the rail drawn anew while the list is open, the avatar the keyboard came from replaced
        const from = $1('#wsnav .rail .av[data-path]');
        from.focus();
        await openBy('key');
        CB.rail.fit(0);
        await settle();
        CB.rail.fit(null);
        await settle();
        press('Escape');
        await until(() => !isOpen(), 3000, 'Esc closes');
        check('B-17, forced: the rail drawn anew while the list is open, Esc puts the focus on the avatar drawn in its place, not the bell', [from.isConnected, document.activeElement.matches('.av[data-path]'), document.activeElement.dataset.path], [false, true, from.dataset.path]);
        ended('e-go', WEB, { ended: Date.now() });
        await openBy('key');
        row('e-go').focus();
        press('Enter');
        await until(() => !isOpen() && S.pid === 'web', 5000, 'Enter opens where it went');
        check('B-14: Enter on a done row opens where it went: it is seen and the list closes', [ACT.find('e-go').seen, ACT.calls.filter(c => c[0] === 'open').map(c => c[1])], [true, ['e-go']]);
        CB.ws.open(P.a12);
        await until(() => S.pid === 'acme-12', 5000);
      });

      // ---- B-18..22: what a row does
      await part(async () => {
        holdRound(2);
        await openBy('click');
        mouse(row('r-1').querySelector('[data-a="stop"]'));
        await until(() => ACT.find('r-1').state === 'stopped', 3000, 'Stop stops');
        await until(() => (bySec()['Already seen'] || []).includes('r-1'), 3000, 'the stopped job lands in Already seen');
        check('B-19: Stop stops the job; it ends seen (the server\'s), in Already seen, not counted', [ACT.calls.filter(c => c[0] === 'stop').map(c => c[1]), ACT.find('r-1').seen, (bySec()['Ran without you'] || []).includes('r-1')], [['r-1'], true, false]);
        mouse(row('e-fail').querySelector('[data-a="retry"]'));
        await until(() => (bySec().Running || []).includes('e-fail'), 3000, 'Retry runs it again');
        check('B-18: Retry runs it again: it moves from Failed to Running and the square goes', [ACT.calls.filter(c => c[0] === 'retry').map(c => c[1]), bell().hasAttribute('data-failed'), secs().includes('Failed')], [['e-fail'], false, false]);
        await until(() => $1('#bellPop .bl-row[data-state="held"]'), 3000, 'the hold counts in the foot');
        const held = $1('#bellPop .bl-row[data-state="held"]').dataset.id;
        mouse(row(held).querySelector('[data-a="undo"]'));
        await until(() => !row(held), 3000, 'Undo takes the hold back');
        check('B-20: Undo takes the hold back and its row leaves the foot, the keys\' hint back in its place', [ACT.calls.filter(c => c[0] === 'undo').map(c => c[1]), secs().includes('Going out'), style($1('#bellPop .bl-hint'), 'display')], [[held], false, 'flex']);
        mouse(row('e-new'));
        await until(() => (bySec()['Already seen'] || []).includes('e-new'), 3000, 'a click moves it to Already seen');
        check('B-22: a click on a row with nowhere to go marks it seen: it moves to Already seen, the list stays', [ACT.find('e-new').seen, isOpen(), (bySec()['Ready for you'] || []).includes('e-new')], [true, true, false]);
        job('r-away', AWAY, { text: 'Writing its walkthrough', job: { name: 'walkthrough' } });
        await until(() => row('r-away'), 3000);
        const unread = +bellState()[2];
        ACT.end('r-away', 'done', { text: 'Wrote its walkthrough' });
        await until(() => (bySec()['Ready for you'] || []).includes('r-away'), 3000, 'an end lands in Ready for you');
        await settle();
        check('B-40: an end ready for you while the list is open moves its row on and counts it: the open list marks nothing seen',
          [(bySec().Running || []).includes('r-away'), +bellState()[2] - unread, ACT.find('r-away').seen], [false, 1, false]);
        mouse(row('e-fail'));
        await until(() => !isOpen(), 3000, 'a click on a running job closes the list');
        check('B-21: a click on a running job brings its dialog back (CB.activity.open) and closes the list', ACT.calls.filter(c => c[0] === 'open').map(c => c[1]).slice(-1), ['e-fail']);
      });

      // ---- T-09: a failure stays in Failed, seen or not, until it works or is cleared; one that
      // cannot run again keeps its button, off, saying why
      await part(async () => {
        ACT.reset();
        failed('g-1', A14, { kind: 'fail', text: 'Not cleaned: a terminal is at work in ACME-14', also: '', can: {}, go: goWs(A14) });
        ready('g-ready', A12, { seen: true, ended: Date.now() - MIN });
        await openBy('click');
        check('T-09: an unseen failure is in Failed', bySec(), { Failed: ['g-1'], 'Already seen': ['g-ready'] });
        CB.activity.seen(['g-1']);
        await settle();
        check('T-09: seen, it stays in Failed', [bySec(), ACT.find('g-1').seen], [{ Failed: ['g-1'], 'Already seen': ['g-ready'] }, true]);
        const b = row('g-1').querySelector('[data-a="retry"]');
        check('T-09: one that cannot run again from here keeps the button that says what it would run, off, saying why; its Open is there',
          [words(b), b.disabled, b.title, words(row('g-1').querySelector('[data-a="open"]'))], ['Try again', true, 'It can\'t run again from here: Open workspace to look at it', 'Open workspace']);
        mouse(b);
        await settle();
        check('T-09: …and its click does nothing', [ACT.calls.filter(c => c[0] === 'retry').length, isOpen()], [0, true]);
        mouse(row('g-1').querySelector('.bl-x'));
        await until(() => !row('g-1'), 3000, 'its ✕ clears it');
        check('T-09: its ✕ clears it, and the square goes', [ACT.calls.filter(c => c[0] === 'forget').map(c => c[1]), bell().hasAttribute('data-failed')], [[['g-1']], false]);
        await shut();
      });

      // ---- T-10: ran without you, folded: a chip goes to its ticket, the line's click marks them seen
      await part(async () => {
        ACT.reset();
        started('h-1', A12, { ended: Date.now() - MIN });
        started('h-2', A14, { ended: Date.now() - 2 * MIN });
        started('h-3', NT, { ended: Date.now() - 3 * MIN, go: goWs(NT) });
        await openBy('click');
        const f = fold('review.add');
        check('T-10: three reviews started fold into one line, a chip a ticket; their places differ, so no shared link',
          [words(f.querySelector('.bl-t')), $all('#bellPop .bl-chip').map(c => c.firstChild.textContent.trim()), words(f.querySelector('.bl-acts')), $all('#bellPop .bl-chip').map(c => c.title.split('\n')[0])],
          ['Started 3 reviews · by itself', ['ACME-12', 'ACME-14', 'nt-tidy-docs'], '', ['ACME-12 Retry the export uploads', 'ACME-14 Rotate the signing keys', 'nt-tidy-docs Tidy the onboarding docs']]);
        mouse($all('#bellPop .bl-chip')[2]);
        await until(() => !isOpen() && S.pid === 'nt-tidy-docs', 5000, 'a chip goes to its ticket');
        check('T-10: a chip opens where its record goes, marks it seen and closes the list', [ACT.calls.filter(c => c[0] === 'open').map(c => c[1]), ACT.find('h-3').seen, ACT.find('h-2').seen], [['h-3'], true, false]);
        CB.ws.open(P.a12);
        await until(() => S.pid === 'acme-12', 5000);
        // arriving at ACME-12 marked h-1 seen (B-27's rule); one more unseen review keeps a fold
        started('h-4', AWAY, { ended: Date.now() - 4 * MIN });
        await openBy('click');
        check('T-10: two left unseen still fold', [words(fold('review.add').querySelector('.bl-t')), fold('review.add').dataset.ids], ['Started 2 reviews · by itself', 'h-2 h-4']);
        mouse(fold('review.add').querySelector('.bl-t'));
        await until(() => !fold('review.add'), 3000, 'the line\'s click marks them seen');
        check('T-10: a click on the line marks them all seen: they go to Already seen, the list stays', [ACT.find('h-2').seen, ACT.find('h-4').seen, isOpen(), (bySec()['Already seen'] || []).slice().sort()], [true, true, true, ['h-1', 'h-2', 'h-3', 'h-4']]);
        await shut();
      });

      // ---- T-11: a folded line's ✕, Delete on it and Clear these are each one hold with Undo
      await part(async () => {
        ACT.reset();
        started('i-1', A12, { ended: Date.now() - MIN });
        started('i-2', A14, { ended: Date.now() - 2 * MIN });
        started('i-3', NT, { ended: Date.now() - 3 * MIN });
        ended('i-push', A12, { ended: Date.now() - 4 * MIN, text: 'Pushed api: CI runs again', job: { name: 'tickets.push' } });
        ready('i-walk', A14, { ended: Date.now() - 5 * MIN });
        await openBy('click');
        ACT.latency = 400;
        mouse(fold('review.add').querySelector('.bl-x'));
        const at0 = bySec();
        await until(() => bySec()['Going out'], 3000, 'the clear counts in the foot');
        ACT.latency = 0;
        let h = holdCalls().slice(-1)[0];
        check('T-11: a folded line\'s ✕ takes its rows off at once, as a 5 s hold in the foot with Undo, not kept once done, forgetting them at 0',
          [at0['Ran without you'], row(bySec()['Going out'][0]).querySelector('.bl-t').firstChild.textContent.trim(), h.hides.slice().sort(), h.keep, h.commit.url, h.commit.body.ids.slice().sort()],
          [['i-push'], 'Clearing 3 that ran without you', ['i-1', 'i-2', 'i-3'], false, '/api/activity/forget', ['i-1', 'i-2', 'i-3']]);
        mouse(row(bySec()['Going out'][0]).querySelector('[data-a="undo"]'));
        await until(() => fold('review.add'), 3000, 'Undo brings them back');
        check('T-11: Undo brings the line back, nothing forgotten', [bySec()['Ran without you'], writes().filter(w => w === 'forget').length], [['fold:review.add', 'i-push'], 0]);
        fold('review.add').focus();
        press('Delete');
        await until(() => holdCalls().length === 2, 3000, 'Delete on the line holds');
        check('T-11: Delete on a folded line is its ✕', holdCalls()[1].hides.slice().sort(), ['i-1', 'i-2', 'i-3']);
        await until(() => bySec()['Going out'], 3000, 'the clear counts');
        CB.activity.undo(bySec()['Going out'][0]);
        await until(() => fold('review.add'), 3000, 'Undo brings them back');
        mouse($1('#bellPop .bl-these'));
        await until(() => holdCalls().length === 3, 3000, 'Clear these holds');
        h = holdCalls()[2];
        check('T-11: Clear these clears all that ran without you as one hold; what is ready for you stays',
          [h.text, h.hides.slice().sort(), bySec()['Ready for you'], secs().includes('Ran without you')], ['Clearing 4 that ran without you', ['i-1', 'i-2', 'i-3', 'i-push'], ['i-walk'], false]);
        await until(() => !secs().includes('Going out') && CB.activity.all().length === 1, 9000, 'Clear these goes out at 0');
        check('T-11: at 0 they are gone for good, and the clear leaves no row of its own', [secs(), CB.activity.all().map(r => r.id)], [['Ready for you'], ['i-walk']]);
        await shut();
      });

      // ---- T-12 (w133g 1): Enter on a failure's card runs its first button, Retry where it can run
      // again, else its Open; a click on the card only opens it, never retries (Retry writes)
      await part(async () => {
        const board = { label: 'Show on Board', view: 'board' };
        const setup = () => {
          ACT.reset();
          failed('k-post', A14, { text: 'Not all posted: 5 of 6', job: { name: 'review.post', parts: posted(5) }, go: board });
          ACT.add({ id: 'k-hold', kind: 'hold', state: 'failed', text: 'Not sent', also: 'the server answered 502', ended: Date.now() - MIN, can: {}, go: board, ...A12 });
        };
        const calls = () => ACT.calls.filter(c => c[0] === 'retry' || c[0] === 'open').map(c => c[0] + ' ' + c[1]);
        setup();
        await openBy('click');
        check('T-12: both are cards in Failed', [bySec().Failed, ['k-post', 'k-hold'].map(id => row(id).classList.contains('bl-card'))], [['k-post', 'k-hold'], [true, true]]);
        row('k-post').focus();
        press('Enter');
        await settle();
        check('T-12: Enter on a card that can run again runs it again (its Retry), and nothing opens', calls(), ['retry k-post']);
        setup();
        await settle();
        row('k-hold').focus();
        press('Enter');
        await until(() => !isOpen(), 3000, 'Enter on a card with no Retry opens it');
        check('T-12: Enter on a card that cannot run again opens it (its Open), and nothing runs again', calls(), ['open k-hold']);
        setup();
        await openBy('click');
        mouse(row('k-post').querySelector('.bl-t'));
        await until(() => !isOpen(), 3000, 'a click on a card opens it');
        check('T-12: a click on a card that can run again only opens it: Retry takes its own button or Enter', calls(), ['open k-post']);
        setup();
        await openBy('click');
        mouse(row('k-hold').querySelector('.bl-why'));
        await until(() => !isOpen(), 3000, 'a click on a failed hold\'s card goes');
        check('T-12: a click on a failed hold\'s card goes where it goes (not only marked seen)', calls(), ['open k-hold']);
        await shut();
      });

      // ---- T-17 (w133m): a Retry the server refuses says so where it was pressed: refused as one that
      // cannot run again (409), its card's Retry is off, "Can't run again", the server's words on the
      // card and in its tip, and Enter on it opens; a refusal with no answer says so and leaves Retry
      // on; a stopped row's Retry the same; the record changing gives Retry back
      await part(async () => {
        ACT.reset();
        const board = { label: 'Show on Board', view: 'board' }, NO = 'this job cannot run again: start it anew';
        failed('q-no', A14, { kind: 'job', text: 'Not all posted: 5 of 6', job: { name: 'review.post', parts: posted(5) }, go: board });
        failed('q-down', A12, { ended: Date.now() - MIN, go: board });
        ACT.add({ id: 'q-stop', kind: 'job', state: 'stopped', text: 'Stopped: Making its workspace', ended: Date.now() - 3 * MIN, seen: true, can: { retry: true }, job: { name: 'space.create' }, ...A12 });
        ACT.refuse('q-no', { status: 409, error: NO });
        ACT.refuse('q-down', { status: 0, error: '' });
        ACT.refuse('q-stop', { status: 409, error: NO });
        await openBy('click');
        const btn = id => row(id).querySelector('[data-a="retry"]');
        const said = id => { const b = btn(id), w = row(id).querySelector('.bl-why'); return [words(b), b.disabled, b.title || '', w ? words(w) : null]; };
        const before = said('q-no');
        mouse(btn('q-no'));
        await until(() => btn('q-no').disabled, 3000, 'the refused Retry goes off');
        check('T-17: a Retry refused as one that cannot run again: off, "Can\'t run again", the server\'s words on the card and in its tip; the card stays in Failed',
          [before, said('q-no'), bySec().Failed.includes('q-no')],
          [['Retry the 1 left', false, '', 'a terminal is at work in it'], ["Can't run again", true, 'This job cannot run again: start it anew', 'This job cannot run again: start it anew'], true]);
        ACT.change('q-no', { changed: Date.now() + 5, seen: true });
        await settle();
        check('T-17: a later read that only moves its changed (its seen, marked as Retry was pressed, arriving after the answer) keeps it off', said('q-no')[1], true);
        await until(() => words($1('#bellSaid')).includes('Not run again'), 3000, 'the refusal is said');
        check('T-17: and said in the list\'s live region', words($1('#bellSaid')), 'ACME-14: Not run again. This job cannot run again: start it anew');
        row('q-no').focus();
        press('Enter');
        await until(() => !isOpen(), 3000, 'Enter on the refused card opens it');
        check('T-17: Enter on the refused card opens it, and asks no second retry', ACT.calls.filter(c => c[0] === 'retry' || c[0] === 'open').map(c => c.join(' ')), ['retry q-no', 'open q-no']);
        await openBy('click');
        mouse(btn('q-down'));
        await until(() => !!row('q-down').querySelector('.bl-why') && words(row('q-down').querySelector('.bl-why')) === "Workbench didn't answer", 3000, 'no answer is said');
        check('T-17: a Retry with no answer says so on its card and leaves Retry on to try again', said('q-down'), ['Make it again', false, '', "Workbench didn't answer"]);
        mouse(btn('q-stop'));
        await until(() => btn('q-stop').disabled, 3000, 'the stopped row\'s refused Retry goes off');
        check('T-17: a stopped row\'s Retry refused the same: off, "Can\'t run again", the words on the row and in its tip', said('q-stop'), ["Can't run again", true, 'This job cannot run again: start it anew', 'This job cannot run again: start it anew']);
        ACT.end('q-no', 'failed', { also: 'the line it was on changed' });
        await until(() => !btn('q-no').disabled, 3000, 'Retry comes back once the record changes');
        check('T-17: the record changing gives Retry back, with its own words', said('q-no'), ['Retry the 1 left', false, '', 'the line it was on changed']);
        await shut();
      });

      await part(() => neverSideways('', { A12, A14 }));

      // ---- T-17 (w133m), the other way: a Retry the server takes is as it was: the job runs, in
      // Running, one retry asked, no words of a refusal anywhere, its count off the bell (this holds on
      // the base too: nothing changed there)
      await part(async () => {
        ACT.reset();
        failed('q-ok', A12, { kind: 'job', text: 'Not written', job: { name: 'walkthrough' }, go: { label: 'Show on Board', view: 'board' } });
        await openBy('click');
        const was = bellState()[2];
        mouse(row('q-ok').querySelector('[data-a="retry"]'));
        await until(() => (bySec().Running || []).includes('q-ok'), 3000, 'the taken Retry runs');
        await settle();
        check('T-17: a Retry taken runs the job (in Running), asks once, says nothing of a refusal, and its count leaves the bell',
          [was, bySec().Failed || [], ACT.calls.filter(c => c[0] === 'retry').map(c => c[1]), /can't run again|not run again|didn't answer/i.test(pop().textContent + ($1('#bellSaid') || {}).textContent), bellState()[2]],
          ['1', [], ['q-ok'], false, '']);
        await shut();
      });

      // ---- T-13 (w133g 2): a failure that can neither run again nor go anywhere (a note such as "Could
      // not copy…") is no card: a plain row ready for you, in its time's place, with nothing to press,
      // that goes to Already seen once seen
      await part(async () => {
        ACT.reset();
        ACT.add({ id: 'n-copy', kind: 'fail', state: 'failed', key: '', text: 'Could not copy the link', also: 'the clipboard is not open to this page', ended: Date.now() - MIN, can: {} });
        ready('n-walk', A14, { ended: Date.now() - 2 * MIN });
        ready('n-new', A12, { ended: Date.now() });
        await openBy('click');
        const r = row('n-copy');
        check('T-13: a note with no Retry and nowhere to go is a plain row ready for you, in its time\'s place, with no button (no "Try again" off), no red square on the bell, counted',
          [bySec(), r.classList.contains('bl-card'), r.querySelectorAll('.bl-acts button, .bl-pri').length, words(r.querySelector('.bl-t')), bellState()],
          [{ 'Ready for you': ['n-new', 'n-copy', 'n-walk'] }, false, 0, 'Could not copy the link', ['Notifications: 3 need you, open', ['data-on', 'data-unread'], '3']]);
        check('T-13: no red on it', reds(), []);
        mouse(r);
        await until(() => (bySec()['Already seen'] || []).includes('n-copy'), 3000, 'seen, it goes to Already seen');
        check('T-13: a click marks it seen: it goes to Already seen and counts no more', [bySec()['Ready for you'], ACT.find('n-copy').seen, bellState()[2]], [['n-new', 'n-walk'], true, '2']);
        await shut();
      });

      // ---- T-15 (w133h): the list opens at its top, where the failures stay, however far down it was
      // when it shut: a failure and a running row together, scrolled to the running row and shut, open
      // again with both failure cards in view and the first one focused
      await part(async () => {
        ACT.reset();
        failed('s-f1', A14);
        failed('s-f2', A12, { ended: Date.now() - MIN });
        job('s-run', A12, { job: { name: 'walkthrough', step: 'step 2', n: 2, of: 6 } });
        for (let i = 0; i < 10; i++) ready('s-r' + i, i % 2 ? A12 : A14, { ended: Date.now() - (i + 2) * MIN });
        await openBy('click');
        const b = () => $1('#bellPop .bl-body');
        const inView = () => { const v = box(b()); return $all('#bellPop .bl-card:not(.mo-ghost)').filter(c => { const r = box(c); return r.top >= v.top - 0.5 && r.bottom <= v.bottom + 0.5; }).map(c => c.dataset.id); };
        row('s-run').scrollIntoView({ block: 'end' });
        await settle();
        check('T-15: scrolled to the running row, the failure cards are out of view above it', [b().scrollTop > 0, inView()], [true, []]);
        await shut();
        await openBy('key');
        check('T-15: opened again, the list is at its top: both failure cards in view, the first focused', [b().scrollTop, inView(), fid(document.activeElement)], [0, ['s-f1', 's-f2'], 's-f1']);
        await shut();
      });

      // ---- T-14 (w133g 3): an add of several PRs folds a chip a card that started, its count of those,
      // not of records; a chip opens its add
      await part(async () => {
        ACT.reset();
        const parts = [['ACME-12', 'started'], ['ACME-14', 'started'], ['nt-tidy-docs', 'started'], ['ACME-99', 'started'], ['ACME-98', 'yours']].map(([key, state]) => ({ key, text: '', state }));
        started('p-many', A12, { text: 'Started 4 reviews', job: { name: 'review.add', parts } });
        await openBy('click');
        const f = fold('review.add');
        check('T-14: one add of four started cards is one line, "Started 4 reviews", a chip each, the whole title of each in its tooltip',
          [!!f && f.dataset.ids, f && words(f.querySelector('.bl-t')), $all('#bellPop .bl-chip').map(c => c.firstChild.textContent.trim()), $all('#bellPop .bl-chip').map(c => c.title.split('\n')[0])[1], f && f.getAttribute('aria-label')],
          ['p-many', 'Started 4 reviews · by itself', ['ACME-12', 'ACME-14', 'nt-tidy-docs', 'ACME-99'], 'ACME-14 Rotate the signing keys', 'Started 4 reviews: ACME-12, ACME-14, nt-tidy-docs, ACME-99, done by Workbench itself']);
        started('p-one', A14, { ended: Date.now() - MIN });
        await settle();
        check('T-14: with an add of one more (no parts: its key), five', [words(fold('review.add').querySelector('.bl-t')), fold('review.add').dataset.ids], ['Started 5 reviews · by itself', 'p-many p-one']);
        mouse($all('#bellPop .bl-chip')[3]);
        await until(() => !isOpen(), 3000, 'a chip opens its add');
        check('T-14: a chip opens the add it came from', ACT.calls.filter(c => c[0] === 'open').map(c => c[1]), ['p-many']);
      });

      // ---- B-41: a click on a done row opens where it went
      await part(async () => {
        ended('o-web', WEB);
        await openBy('click');
        mouse(row('o-web').querySelector('.bl-t'));
        await until(() => !isOpen() && S.pid === 'web', 5000, 'a click on a done row opens where it went');
        check('B-41: a click on a done row with somewhere to go: it is seen, the list closes, and you are there', [ACT.find('o-web').seen, ACT.calls.filter(c => c[0] === 'open').map(c => c[1]).slice(-1)], [true, ['o-web']]);
        CB.ws.open(OV.P.a12);
        await until(() => S.pid === 'acme-12', 5000);
      });

      // ---- B-23..25: Clear all, a hold like any other
      await part(async () => {
        ACT.reset();
        ended('c-1', A14);
        ended('c-2', A12, { seen: true, ended: Date.now() - MIN });
        failed('c-3', A14);
        ready('c-4', AWAY);
        job('c-run', A14);
        await openBy('click');
        // a server's round trip makes the hold: the rows leave before it comes back
        ACT.latency = 400;
        mouse($1('#bellPop .bl-clear'));
        const at0 = bySec();
        check('B-23: Clear all takes every row that ended off at once, failures too; Running stays', at0, { Running: ['c-run'] });
        await until(() => bySec()['Going out'], 3000, 'Clear all counts in the foot');
        ACT.latency = 0;
        const hold = holdCalls()[0], held = bySec()['Going out'][0];
        check('B-23: …as a 5 s hold in the foot with Undo, hiding what it clears, not kept once done, forgetting them at 0',
          [row(held).querySelector('.bl-t').firstChild.textContent.trim(), words(row(held).querySelector('.bl-acts')), hold.hides.slice().sort(), hold.keep, hold.commit.url, hold.commit.body.ids.slice().sort()],
          ['Clearing 4 notifications', 'Undo', ['c-1', 'c-2', 'c-3', 'c-4'], false, '/api/activity/forget', ['c-1', 'c-2', 'c-3', 'c-4']]);
        check('B-23: while it counts the bell counts nothing cleared', bellState()[1], ['data-on', 'data-running']);
        mouse(row(held).querySelector('[data-a="undo"]'));
        await until(() => bySec().Failed && bySec()['Already seen'], 3000, 'Undo brings them back');
        check('B-24: Undo brings every row back, nothing forgotten', [bySec(), writes().filter(w => w === 'forget').length], [{ Failed: ['c-3'], 'Ready for you': ['c-4'], Running: ['c-run'], 'Ran without you': ['c-1'], 'Already seen': ['c-2'] }, 0]);
        mouse($1('#bellPop .bl-clear'));
        await until(() => !secs().includes('Going out') && CB.activity.all().length === 1, 9000, 'Clear all goes out at 0');
        check('B-25: at 0 they are gone for good, and the clear leaves no row of its own', [secs(), bellState()[1], $1('#bellPop .bl-clear').disabled, $1('#bellPop .bl-clear').title], [['Running'], ['data-on', 'data-running'], true, 'Nothing has ended to clear']);
        await shut();
      });

      // ---- B-43: a hold the pointer paused counts on once the list closes or its row goes
      await part(async () => {
        ACT.reset();
        const pauses = id => ACT.calls.filter(c => c[0] === 'pause' && c[1] === id).map(c => c[2]);
        const rest = async () => {
          await openBy('click');
          await until(() => $1('#bellPop .bl-row[data-state="held"]'), 3000, 'a hold counts in the foot');
          const id = $1('#bellPop .bl-row[data-state="held"]').dataset.id;
          row(id).dispatchEvent(new MouseEvent('mouseenter'));
          return id;
        };
        holdRound(5);
        const a = await rest();
        press('Escape', {}, pop());
        await until(() => !isOpen(), 3000, 'Esc closes the list');
        check('B-43: Esc with the pointer still on a paused row (no mouseleave) lets its hold count on', [pauses(a), CB.activity.all().find(r => r.id === a).hold.paused], [[true, false], false]);
        CB.activity.undo(a);
        holdRound(6);
        const b = await rest();
        CB.activity.undo(b);
        await until(() => !row(b), 3000, 'the undone hold leaves the list');
        check('B-43: a paused row that goes is let go: its pause ends with it', pauses(b), [true, false]);
        await shut();
        check('B-43: closing after that asks nothing more', pauses(b), [true, false]);
      });

      // ---- B-44: without CB.notify.hold the clears stay in sight, off, saying why
      await part(async () => {
        ACT.reset();
        started('h-1', A14);
        started('h-2', A12);
        const was = CB.notify.hold;
        CB.notify.hold = undefined;
        try {
          await openBy('click');
          const c = $1('#bellPop .bl-clear'), these = $1('#bellPop .bl-these'), x = fold('review.add').querySelector('.bl-x'), before = reach();
          mouse(c);
          mouse(these);
          mouse(x);
          fold('review.add').focus();
          press('Delete');
          await settle();
          check('B-44: without CB.notify.hold Clear all, Clear these and a folded line\'s ✕ stay in sight, off, their tooltips saying why; a click or Delete clears nothing',
            [[c, these, x].map(b => [b.getClientRects().length > 0, b.disabled]), /off here: it clears with 5 seconds to undo/.test(c.title), /Off here: these clear with 5 seconds to undo/.test(these.title), x.title === these.title, before.slice().sort(), reach().slice().sort(), writes()],
            [[[true, true], [true, true], [true, true]], true, true, true, ['h-1', 'h-2'], ['h-1', 'h-2'], []]);
        } finally { CB.notify.hold = was; }
        CB.bell.draw();
        check('B-44: with it, they are on', [$1('#bellPop .bl-clear').disabled, $1('#bellPop .bl-these').disabled, fold('review.add').querySelector('.bl-x').disabled], [false, false, false]);
        await shut();
      });

      // ---- B-45: the pill stack's "N more" opens the list, where every unseen end can be reached
      await part(async () => {
        ACT.reset();
        for (let i = 1; i <= 5; i++) ended('m-' + i, A14);
        await until(() => $1('.nb-more'), 5000, 'the pill stack says N more');
        const more = $1('.nb-more');
        check('B-45: five unseen ends elsewhere: the pill stack offers "N more"', /^\d+ more$/.test(more.textContent) && +more.textContent.split(' ')[0] >= 2, true);
        more.click();
        await settle();
        check('B-45: "N more" opens the list, every one of the five reached there (a folded line holds them)', [isOpen(), ['m-1', 'm-2', 'm-3', 'm-4', 'm-5'].every(id => reach().includes(id)), words(fold('space.create').querySelector('.bl-t'))], [true, true, 'Made 5 workspaces']);
        await shut();
      });

      // ---- B-26..33: seen by being there, or arriving there by any route
      await part(async () => {
        ACT.reset();
        ready('v-away', AWAY);
        ended('w-here', A12, { kind: 'result', text: 'Suggested 4 groups', go: null });
        await settle();
        check('B-26: an end where you are (in a visible tab) is seen as it ends: the number counts only the end elsewhere', [ACT.find('w-here').seen, bellState()[2]], [true, '1']);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        ended('w-hidden', A12);
        await settle();
        delete document.visibilityState;
        check('B-26: one that ends while the tab is hidden is not', ACT.find('w-hidden').seen, false);
        CB.activity.seen(['w-hidden']);
        // B-46 (CONTRACT 5: born unseen and counted, every fail and every auto record; a failure
        // counts until you act on it; a job is watched only while its dialog is open): a fail note, an
        // auto result, a job that ends failed and a job that ends done with no dialog open, each about
        // the workspace shown in a visible tab, stay unseen and count
        ACT.add({ id: 'f-here', kind: 'fail', state: 'failed', text: 'Not cleaned: a terminal is at work in ACME-12', ended: Date.now(), ...A12 });
        ACT.add({ id: 'a-here', kind: 'result', state: 'done', auto: true, text: 'The watcher cleaned up ACME-12', ended: Date.now(), ...A12 });
        job('j-fail', A12);
        job('j-ok', A12, { text: 'Writing its walkthrough', job: { name: 'walkthrough' } });
        await settle();
        ACT.end('j-fail', 'failed', { text: 'Not made: the ticket CLI failed', can: { retry: true } });
        ACT.end('j-ok', 'done', { text: 'Wrote its walkthrough' });
        await settle();
        check('B-46: a fail note, an auto result, a job that failed and a job done with its dialog closed, where you are, stay unseen; those that need you count on the bell (not the auto result, which ran without you)',
          [ACT.find('f-here').seen, ACT.find('a-here').seen, ACT.find('j-fail').seen, ACT.find('j-ok').seen, bellState()[2]], [false, false, false, false, '4']);
        CB.activity.seen(['f-here', 'a-here', 'j-fail', 'j-ok']);

        ended('v-rail', WEB);
        await settle();
        mouse($1(`#wsnav .rail .av[data-path="${CSS.escape(P.web)}"]`));
        await until(() => S.pid === 'web', 5000, 'the rail goes to web');
        await until(() => ACT.find('v-rail').seen, 3000, false);
        check('B-27: arriving by the rail marks what was new there seen', ACT.find('v-rail').seen, true);

        const target = CB.ws.recent()[1];
        if (target && target !== '#dashboard') {
          ended('v-tab', at(target, ''));
          await settle();
          document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', key: 'Tab', altKey: true, bubbles: true, cancelable: true }));
          document.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft', key: 'Alt', bubbles: true, cancelable: true }));
          await until(() => (CB.ws.active() || {}).path === target, 5000, '⌥Tab switches');
          await until(() => ACT.find('v-tab').seen, 3000, false);
          check('B-28: arriving by ⌥Tab marks what was new there seen', ACT.find('v-tab').seen, true);
        } else check('B-28: ⌥Tab has a workspace to go back to', target, 'a workspace');

        ended('v-pal', NT);
        await settle();
        CB.palette.open({ query: 'nt-tidy' });
        await until(() => $all('.pal-row').some(r => r.dataset.id === 'ws:' + P.nt), 5000, 'the palette offers nt-tidy-docs');
        mouse($all('.pal-row').find(r => r.dataset.id === 'ws:' + P.nt));
        await until(() => S.pid === 'nt-tidy-docs', 5000, 'the palette goes to nt-tidy-docs');
        await until(() => ACT.find('v-pal').seen, 3000, false);
        check('B-29: arriving by the palette marks what was new there seen', ACT.find('v-pal').seen, true);

        ended('v-board', A14);
        await settle();
        CB.dash.show();
        CB.dash.setView('board');
        await until(() => $1('#dash .bcard[data-id="t:ACME-14"]'), 5000, 'the Board shows ACME-14');
        const card = $1('#dash .bcard[data-id="t:ACME-14"]');
        card.focus();
        press('Enter', {}, card);
        await until(() => S.pid === 'acme-14' && $1('#dash').classList.contains('hidden'), 5000, 'the Board opens ACME-14');
        await until(() => ACT.find('v-board').seen, 3000, false);
        check('B-30: arriving from the Board marks what was new there seen', ACT.find('v-board').seen, true);

        ended('v-tree', A12);
        await settle();
        mouse($1('#wsnav .rail [data-rail="unfold"]'));
        await until(() => $1(`#wsnav .wn-row[data-path="${CSS.escape(P.a12)}"]`), 5000, 'the Tree shows');
        check('B-31: the Tree has a bell beside its Settings', !!bell() && !!bell().closest('.wn-head, .wn-foot') && bell().nextElementSibling.dataset.act === 'settings', true);
        mouse($1(`#wsnav .wn-row[data-path="${CSS.escape(P.a12)}"]`));
        await until(() => S.pid === 'acme-12', 5000, 'the Tree goes to ACME-12');
        await until(() => ACT.find('v-tree').seen, 3000, false);
        check('B-31: arriving by the Tree marks what was new there seen (by its key)', [ACT.find('v-tree').seen, ACT.calls.filter(c => c[0] === 'seen').slice(-1)[0][1]], [true, { key: 'ACME-12' }]);
        mouse($1('#wsnav .wn-head [data-act="fold"]'));
        await until(() => $1('#wsnav .rail'), 5000, 'the rail is back');

        CB.dash.show();
        await until(() => !$1('#dash').classList.contains('hidden'), 3000);
        ended('v-home', A12);
        await settle();
        check('B-32: an end about the workspace under Home was not watched: it stays unseen', ACT.find('v-home').seen, false);
        CB.dash.hide();
        await until(() => ACT.find('v-home').seen, 3000, false);
        check('B-32: leaving Home for its workspace marks it seen', ACT.find('v-home').seen, true);
        check('B-33: a record about none of the places it went to stays unseen', CB.activity.all().filter(r => !r.seen).map(r => r.id), ['v-away']);
      });

      // ---- B-34..35: what the list says, and tells
      await part(async () => {
        ACT.reset();
        ready('s-1', AWAY);
        ready('s-2', AWAY);
        const told = [];
        const hear = e => told.push(e.detail.open);
        document.addEventListener('cb:bell', hear);
        await openBy('click');
        await until(() => $1('#bellSaid').textContent, 2000, 'the list is announced');
        check('B-34: opening says how many need you, politely', [$1('#bellSaid').textContent, $1('#bellSaid').getAttribute('aria-live')], ['Notifications, 2 need you', 'polite']);
        await shut();
        document.removeEventListener('cb:bell', hear);
        check('B-35: opening and closing tell the alerts to step aside and come back (cb:bell)', told, [true, false]);
      });

      // ---- B-36: the pointer pauses a hold
      await part(async () => {
        holdRound(3);
        await openBy('click');
        await until(() => $1('#bellPop .bl-row[data-state="held"]'), 3000);
        const id = $1('#bellPop .bl-row[data-state="held"]').dataset.id;
        const sec = () => $1(`#bellPop .bl-row[data-id="${id}"] .bl-cd > span`).textContent;
        row(id).dispatchEvent(new MouseEvent('mouseenter'));
        await sleep(300);
        const was = sec();
        await sleep(1300);
        check('B-36: the pointer resting on a counting row pauses it: its second stands, it says paused', [ACT.calls.filter(c => c[0] === 'pause').map(c => c[2]), sec(), /paused/.test(row(id).textContent)], [[true], was, true]);
        row(id).dispatchEvent(new MouseEvent('mouseleave'));
        await until(() => sec() !== was, 3000, 'it counts again');
        check('B-36: leaving lets it count on', ACT.calls.filter(c => c[0] === 'pause').map(c => c[2]), [true, false]);
        CB.activity.undo(id);
        await shut();
      });

      // ---- B-37: motion, and reduced motion
      await part(async () => {
        ACT.reset();
        ready('s-1', AWAY);
        ended('s-2', AWAY, { ended: Date.now() - MIN });
        mouse(bell());
        const came = pop().getAnimations().map(a => a.effect.getKeyframes()[0].translate);
        for (const a of pop().getAnimations()) a.finish();
        await settle();
        CB.activity.seen(['s-1']);
        await sleep(30);
        const slid = $all('#bellPop .bl-row').flatMap(x => x.getAnimations()).length;
        CB.bell.close();
        const ghost = $1('.bell-pop.mo-ghost');
        check('B-37: the list comes in from 6px toward the rail and leaves the same way, a copy with no ids of its own; a row changing place slides there',
          [came, !!ghost && ghost.getAnimations().map(a => a.effect.getKeyframes().slice(-1)[0].translate), slid > 0, !!ghost && ghost.querySelectorAll('[id]').length], [['-6px'], ['-6px'], true, 0]);
        await until(() => !$1('.bell-pop.mo-ghost'), 3000, 'the leaving copy goes');
        ACT.reset();
        ready('s-1', AWAY);
        ended('s-2', AWAY, { ended: Date.now() - MIN });
        CB.motion.reduced(true);
        holdRound(4);
        await sleep(50);
        mouse(bell());
        const cameAt = pop().getAnimations().length;
        await until(() => isOpen(), 3000, 'the list opens');
        await settle();
        const cd = $1('#bellPop .bl-row[data-state="held"] .bl-cd');
        check('B-37: under reduced motion a countdown is its number alone', [!!cd.querySelector('svg'), /^[45] s$/.test(cd.textContent)], [false, true]);
        const id = $1('#bellPop .bl-row[data-state="held"]').dataset.id;
        CB.activity.seen(['s-1']);
        await sleep(30);
        check('B-37: …and a row changes section at once, nothing sliding', [bySec()['Already seen'], $all('#bellPop .bl-row').flatMap(x => x.getAnimations()).length], [['s-1'], 0]);
        check('B-37: …and Already seen opens and shuts at once (the system asks for reduced motion)', [matchMedia('(prefers-reduced-motion: reduce)').matches, style($1('#blSeen'), 'transitionDuration')], [true, '0s']);
        job('s-run', AWAY);
        await until(() => !!bell().querySelector('.bell-ring'), 3000, 'a running job puts the ring on the bell');
        const rg = bell().querySelector('.bell-ring');
        check('B-37: …and the ring stands still: no spin, a half ring, come with no animation',
          [style(rg, 'animationName'), style(rg, 'borderRightColor') === style(rg, 'color'), style(rg, 'borderTopColor') === style(rg, 'color'), style(rg, 'borderBottomColor') === style(rg, 'color'), rg.getAnimations().length],
          ['none', true, true, false, 0]);
        CB.activity.undo(id);
        CB.bell.close();
        check('B-37: …and the list comes and goes at once', [cameAt, !!$1('.bell-pop.mo-ghost')], [0, false]);
        CB.motion.reduced(false);
      });

      // ---- B-38: 40 rows scroll inside, their section names staying on top
      await part(async () => {
        ACT.reset();
        for (let i = 0; i < 20; i++) ready('m-n' + i, AWAY, { ended: Date.now() - i * MIN });
        for (let i = 0; i < 20; i++) ready('m-e' + i, AWAY, { seen: true, ended: Date.now() - (30 + i) * MIN });
        await openBy('click');
        const body = $1('#bellPop .bl-body');
        const room = innerHeight - box($1('#statusbar')).top + 8;
        check('B-38: 40 rows: the list stops at 760px, or 32px under the window\'s top, and scrolls inside', [Math.round(box(pop()).height) === Math.min(760, innerHeight - room - 32), body.scrollHeight > body.clientHeight + 100, words($1('#bellPop .bl-sec[data-sec="ready"] .bl-sec-h'))], [true, true, 'Ready for you 20']);
        body.scrollTop += box(row('m-n10')).top - box(body).top - 80;
        await settle();
        const head = $1('#bellPop .bl-sec[data-sec="ready"] .bl-sec-h');
        check('B-38: the section scrolled through keeps its name at the top', Math.round(box(head).top - box(body).top), 0);
        await shut();
      });

      // ---- W117 K5: a row's words are cut where a word ends, never inside one, its key never cut;
      // every word is still the row's (its title, a reader)
      await part(async () => {
        ACT.reset();
        longRows(AWAY);
        await openBy('click');
        await until(() => wordclip.settled(pop()) && cutWords()[1], 3000, 'the long rows fitted');
        check('W117 K5: the rows\' words are cut where a word ends, never inside one', cutWords(), [[], true]);
        check('W117 K5: a cut row keeps every word, for its title and a reader', $all('#bellPop .bl-row[data-id^="k5-"] .bl-why').map(t => t.textContent).sort(), [...LONG].sort());
        const k = row('k5-3').querySelector('.bl-k');
        check('W117 K5: a long key is whole', [words(k), k.scrollWidth <= k.clientWidth + 1], ['nt-make-the-csv-export-page', true]);
        check('W117 K5: nothing is drawn past the list\'s edges', past(), []);
        await shut();
      });

      // ---- B-39: what is never listed
      await part(async () => {
        ACT.reset();
        ACT.add({ id: 'x-undone', kind: 'hold', state: 'undone', key: 'ACME-14', text: 'Sending round 2' });
        ended('x-ask', A14, { ask: 'q-1' });
        ACT.add({ id: 'x-into', kind: 'hold', state: 'done', key: 'ACME-14', text: 'Started', hold: { into: 'j-9' }, ended: Date.now() });
        ACT.add({ id: 'x-keep', kind: 'hold', state: 'done', key: '', text: 'Cleared 2 notifications', hold: { keep: false }, ended: Date.now() });
        ended('x-hidden', A14);
        ACT.add({ id: 'x-clear', kind: 'hold', state: 'held', key: '', text: 'Clearing 1 notification', until: Date.now() + 60000, can: { undo: true }, hold: { hides: ['x-hidden'], keep: false } });
        ACT.add({ id: 'x-undo', kind: 'undo', state: 'done', key: 'ACME-14', text: 'Archived', until: Date.now() + 60000, can: { undo: true }, ended: Date.now(), seen: false });
        await openBy('click');
        check('B-39: never listed: an undone hold, an ask\'s record, a hold that became a job, a Clear all once done, what a Clear all hides', [bySec(), bellState()[2]], [{ 'Going out': ['x-clear'], 'Ran without you': ['x-undo'] }, '']);
        check('B-39: an undo still in its time offers Undo', words(row('x-undo').querySelector('.bl-acts')), 'Undo');
        await shut();
        ACT.reset();
      });
    }
  }
})();
