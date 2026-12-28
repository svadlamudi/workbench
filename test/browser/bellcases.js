'use strict';
// bellcases.js: the browser test of the bell and its list (bell.js, design/bell, contract section 6),
// run in bell.html on overviewstub.js's four workspaces and activitystub.js's records. The bell's
// marks and label; the list's place, sections, rows and actions; the keys; the filter; Clear all as a
// hold; opening and closing changing nothing; a record seen by acting on it, by being where it ends,
// and by arriving at its place by every route (the rail, the Tree, the Board, ⌥Tab, the palette, back
// from Home); the pointer pausing a hold, and the hold counting on once the list closes or the row
// goes; Clear all clearing what the filter shows, and off, saying why, without CB.notify.hold; reduced
// motion, the ring standing still; 40 rows; long words cut where a word ends (W117 K5, wordcut.js).
// In 412 and 380 frames: the sheet, its long words cut where a word ends too.
// The steps of the design page's own driver (design/bell/shots/driven) are here too, those of the
// list: ⌥N, Esc, Stop, an end with the list open, a row's click, Retry, ✕, Delete, Clear all and its
// Undo, Open, a running row's dialog, a hold in Pending and its Undo, 40 rows. Its toasts, hold bar
// and ⌘Z are CB.notify's.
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
  const secs = () => $all('#bellPop .bl-sec').map(s => s.getAttribute('aria-label'));
  const ids = () => $all('#bellPop .bl-row').map(r => r.dataset.id);
  const bySec = () => Object.fromEntries($all('#bellPop .bl-sec').map(s => [s.getAttribute('aria-label'), [...s.querySelectorAll('.bl-row')].map(r => r.dataset.id)]));
  const row = id => $1(`#bellPop .bl-row[data-id="${id}"]`);
  const bellState = () => { const b = bell(); return [b.getAttribute('aria-label'), ['data-on', 'data-running', 'data-unread', 'data-failed'].filter(a => b.hasAttribute(a)), b.querySelector('.bell-n').textContent]; };
  const writes = () => ACT.writes().map(c => c[0]);
  const style = (el, p) => getComputedStyle(el)[p];
  const ORANGE = 'rgb(255, 152, 0)', RED = 'rgb(239, 83, 80)';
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

  const MIN = 60e3;
  const at = (path, key) => ({ place: { view: 'workspace', ref: path }, key });
  // W117 K5: rows whose words run past the row (the audit's own), and what the list cut inside a word
  // (WORDCUT.mid), beside how many rows it cut, so the check is never of nothing
  const LONG = ['Brought the main branch up to date with origin', 'Made the main workspace for the payments export', 'Checked 1 group: 1 did not build', 'Wrote its walkthrough of the changes'];
  const longRows = where => LONG.forEach((text, i) => ACT.add({ id: 'k5-' + i, state: 'done', text, ended: Date.now() - i * 60e3, ...where, ...(i === 3 ? { key: 'nt-make-the-csv-export-page' } : {}) }));
  const cutWords = () => [WORDCUT.mid(pop()), $all('#bellPop .wclip[data-wclip="cut"]').length > 0];
  const job = (id, where, extra = {}) => ACT.add({ id, text: 'Making its workspace', can: { stop: true }, go: { label: 'Open workspace', view: 'workspace', args: { path: where.place.ref } }, ...where, ...extra });
  const ended = (id, where, extra = {}) => ACT.add({ id, state: 'done', text: 'Made its workspace: 3 worktrees', ended: Date.now(), go: { label: 'Open workspace', view: 'workspace', args: { path: where.place.ref } }, ...where, ...extra });
  const failed = (id, where, extra = {}) => ACT.add({ id, state: 'failed', text: 'Not cleaned', also: 'a terminal is at work in it', ended: Date.now(), can: { retry: true }, ...where, ...extra });
  const holdRound = n => CB.notify.hold({ key: 'ACME-12', text: `Sending round ${n} to the agent`, commit: { method: 'POST', url: '/api/reviews/submit', body: {} } });

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => !!bell(), 5000, 'a bell is shown');
      CB.motion.reduced(false);
      const A12 = at(P.a12, 'ACME-12'), A14 = at(P.a14, 'ACME-14'), NT = at(P.nt, 'nt-tidy-docs'), WEB = at(P.web, ''), AWAY = at(OV.SPACES + '/ACME-99', 'ACME-99');

      if (window.NARROW) {
        await part(async () => {
          job('n-run', A14);
          ended('n-done', A14);
          failed('n-fail', A14);
          holdRound(2);
          longRows(A14);
          await openBy('key');
          await until(() => wordclip.settled(pop()) && cutWords()[1], 3000, 'the long rows fitted');
          check(`W117 K5: in a ${NARROW}px window the rows' words are cut where a word ends, never inside one`, cutWords(), [[], true]);
          const p = box(pop()), bar = box($1('#statusbar'));
          check(`in a ${NARROW}px window the list is a sheet across the window's foot, 8px in, its foot 8px over the status bar`,
            [pop().classList.contains('bl-sheet'), Math.round(p.left), Math.round(innerWidth - p.right), Math.round(bar.top - p.bottom)], [true, 8, 8, 8]);
          check(`in a ${NARROW}px window nothing in the sheet is cut off`, NARROWGUARD.cut(pop()), []);
          check(`in a ${NARROW}px window the sheet keeps every section`, secs(), ['Pending', 'Running', 'New']);
          for (const r of CB.activity.all().filter(x => x.state === 'held')) CB.activity.undo(r.id);
          await shut();
        });
      } else await wide(P, { A12, A14, NT, WEB, AWAY });
      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });

  // wide runs the cases of a full window
  async function wide(P, { A12, A14, NT, WEB, AWAY }) {
    {

      // ---- B-01..06: the bell's marks
      await part(async () => {
        const b = bell(), foot = b.closest('.rail-foot');
        const order = foot ? [...foot.querySelectorAll('button')].filter(x => x.getClientRects().length).map(x => (x.hasAttribute('data-bell') ? 'bell' : x.classList.contains('rail-gear') ? 'settings' : 'other')) : [];
        check('B-01: one bell shows, at the rail\'s foot, right above Settings', [$all('[data-bell]').filter(x => x.getClientRects().length).length, order.indexOf('settings') - order.indexOf('bell')], [1, 1]);
        check('B-01: the bell says what it is and opens a dialog by ⌥N', ['aria-haspopup', 'aria-controls', 'aria-keyshortcuts', 'aria-expanded'].map(a => b.getAttribute(a)), ['dialog', 'bellPop', 'Alt+N', 'false']);
        check('B-01: quiet: nothing new said, no ring (no spinner in it at all), no number, no square', [bellState(), !!b.querySelector('.ld-spin'), style(b.querySelector('.bell-n'), 'scale'), style(b.querySelector('.bell-fail-mark'), 'scale')],
          [['Notifications, nothing new', [], ''], false, '0', '0']);

        job('j-q', A14, { state: 'queued' });
        job('j-w', A14, { state: 'waiting', job: { step: 'CI before the merge' } });
        await settle();
        check('B-03: a job queued or waiting turns no ring', [bellState(), !!bell().querySelector('.ld-spin')], [['Notifications, nothing new', [], ''], false]);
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
        await until(() => style(bell().querySelector('.bell-n'), 'scale') === '1', 3000, 'the number shows');
        await until(() => !bell().querySelector('.bell-ring'), 3000, 'the ring goes');
        const rested = await BUSYGUARD.check(bell().parentElement);
        check('B-02: once it has gone, the busy guard finds the bell at rest with no spinner', rested.out, []);
        const n = bell().querySelector('.bell-n');
        check('B-04: an end you did not watch counts, in a neutral number', [bellState(), grey(style(n, 'backgroundColor')), grey(style(n, 'color'))], [['Notifications: 1 unread', ['data-on', 'data-unread'], '1'], true, true]);
        failed('f-1', A14);
        await until(() => style(bell().querySelector('.bell-fail-mark'), 'scale') === '1', 3000, 'the square shows');
        check('B-05: a failure shows the red square', [bellState(), style(bell().querySelector('.bell-fail-mark'), 'backgroundColor')], [['Notifications: 2 unread, 1 failed', ['data-on', 'data-unread', 'data-failed'], '2'], RED]);
        CB.activity.seen(['f-1']);
        await settle();
        check('B-06: a failure seen keeps its square: only a retry or a clear takes it away', bellState(), ['Notifications: 1 unread, 1 failed', ['data-on', 'data-unread', 'data-failed'], '1']);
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

      // ---- B-08..11: the list's place, sections and rows
      await part(async () => {
        ACT.reset();
        await settle();
        ended('e-old', A14, { seen: true, ended: Date.now() - 50 * MIN, text: 'Made its workspace' });
        failed('e-fail', A14, { seen: true, ended: Date.now() - 80 * MIN });
        ended('e-new', A14, { ended: Date.now() - 2 * MIN, text: 'Suggested 4 groups', go: null });
        ended('e-here', A12, { seen: true, ended: Date.now() - 30 * MIN });
        ended('e-newer', A14, { ended: Date.now() - MIN, also: 'Not moved: it runs outside Workbench\'s terminals, so run /cd in it yourself. Its conversation stays where it was until then, and the directory it leaves keeps its uncommitted changes as they are.' });
        job('r-1', A14, { job: { step: 'a worktree per repo' } });
        holdRound(2);
        await openBy('click');
        const p = box(pop()), rail = box($1('#wsnav')), bar = box($1('#statusbar'));
        check('B-08: the list sits 6px from the navigation, 400px wide, its foot 8px over the status bar, 560px tall at most',
          [Math.round(p.left - rail.right), Math.round(p.width), Math.round(bar.top - p.bottom), p.height <= 560, pop().getAttribute('role'), pop().getAttribute('aria-label')], [6, 400, 8, true, 'dialog', 'Notifications']);
        const s = bySec();
        check('B-09: sections Pending, Running, New, Earlier, each a labelled group, its name not read twice',
          [secs(), $all('#bellPop .bl-sec').map(x => x.getAttribute('role')), $all('#bellPop .bl-sec-h').map(h => h.getAttribute('aria-hidden'))], [['Pending', 'Running', 'New', 'Earlier'], ['group', 'group', 'group', 'group'], ['true', 'true', 'true', 'true']]);
        check('B-09: New is newest first; Earlier puts its failure first, then newest first', [s.New, s.Earlier], [['e-newer', 'e-new'], ['e-fail', 'e-here', 'e-old']]);
        const r = row('e-fail');
        check('B-10: a row is mark · key · what · when · one action, a failure\'s reason under it',
          [[...r.children].map(c => c.className), r.querySelector('.bl-k').textContent, r.querySelector('.bl-t').textContent, r.querySelector('.bl-why').textContent, r.querySelector('.bl-acts').textContent],
          [['bl-mk', 'bl-k wclip', 'bl-t wclip', 'bl-w', 'bl-acts', 'bl-why'], 'ACME-14', 'Not cleaned', 'a terminal is at work in it', 'Retry']);
        // polish1 C2: red is a failure's: the caveat of one that ended well is a neutral note to read
        const paint = v => { const p = document.createElement('i'); p.style.color = v; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
        const whyOf = id => getComputedStyle(row(id).querySelector('.bl-why')).color;
        check('polish1 C2: a failure\'s reason is in red words; the caveat of a job done is in the neutral of the row\'s small words',
          [whyOf('e-fail') === paint('var(--fail-text)'), whyOf('e-newer') === paint('var(--text-dim)')], [true, true]);
        // bellfix: a clamped caveat shows whole lines only: no space under it inside its clamped box,
        // where the top of its third line would show
        const lines = el => { const cs = getComputedStyle(el), lh = parseFloat(cs.lineHeight), n = (el.clientHeight - parseFloat(cs.paddingTop)) / lh; return [el.scrollHeight > el.clientHeight + 1, Math.abs(n - Math.round(n)) < 0.05 ? Math.round(n) : +n.toFixed(2)]; };
        check('bellfix: a caveat longer than two lines shows two whole lines, no sliver of a third', lines(row('e-newer').querySelector('.bl-why')), [true, 2]);
        check('B-10: each row reads as one sentence, its ticket first', [r.getAttribute('role'), r.getAttribute('aria-label'), row('r-1').getAttribute('aria-label')],
          ['listitem', 'ACME-14: Not cleaned: a terminal is at work in it, failed', 'ACME-14: Making its workspace, a worktree per repo, running']);
        const held = $1('#bellPop .bl-row[data-state="held"]');
        check('B-10: one action per row: Undo while it counts (with its countdown ring), Stop while it runs, Open named for where it goes, Retry for a failure',
          [held.querySelector('.bl-acts').textContent, !!held.querySelector('.bl-cd svg'), /^[45]$/.test(held.querySelector('.bl-cd > span').textContent), row('r-1').querySelector('.bl-acts').textContent, !!row('r-1').querySelector('.ld-spin'), row('e-newer').querySelector('.bl-acts').textContent, row('e-new').querySelector('.bl-acts').textContent],
          ['Undo', true, true, 'Stop', true, 'Open workspace', '']);
        check('B-10: every ended row has a ✕ that says what it does; one that runs or counts keeps its ✕ off, saying why (w127b)',
          [$all('#bellPop .bl-row').filter(x => x.querySelector('.bl-x:not(:disabled)')).map(x => x.dataset.id), row('e-old').querySelector('.bl-x').getAttribute('aria-label'),
            $all('#bellPop .bl-row').filter(x => x.querySelector('.bl-x:disabled')).map(x => [x.dataset.id, x.querySelector('.bl-x').title])],
          [['e-newer', 'e-new', 'e-fail', 'e-here', 'e-old'], 'Clear this notification', [['a1', 'Still going: clear it once it ends'], ['r-1', 'Still going: clear it once it ends']]]);
        const x = row('e-old').querySelector('.bl-x'), wt = row('e-old').querySelector('.bl-wt');
        const quiet = [style(x, 'opacity'), style(wt, 'visibility')];
        row('e-old').focus();
        await settle();
        check('B-11: the ✕ takes the time\'s place as its row has the focus', [quiet, [style(x, 'opacity'), style(wt, 'visibility')], Math.abs(box(x).right - box(row('e-old').querySelector('.bl-w')).right) < 1],
          [['0', 'visible'], ['1', 'hidden'], true]);
        check('B-09: never orange in the list', [pop(), ...pop().querySelectorAll('*')].some(el => [style(el, 'color'), style(el, 'backgroundColor')].includes(ORANGE)), false);
        await shut();
      });

      // ---- B-12: the filter
      await part(async () => {
        await openBy('click');
        const radios = $all('#bellPop .bl-filter [role="radio"]');
        check('B-12: the filter is a radiogroup: All, and the workspace shown by name', [$1('#bellPop .bl-filter').getAttribute('role'), radios.map(b => [b.textContent, b.getAttribute('aria-checked')])],
          ['radiogroup', [['All', 'true'], ['ACME-12', 'false']]]);
        mouse(radios[1]);
        await settle();
        check('B-12: ACME-12 shows only what is about ACME-12', [ids().filter(id => !/^a\d+$/.test(id)), radios.map(b => b.getAttribute('aria-checked'))], [['e-here'], ['false', 'true']]);
        mouse(radios[0]);
        await settle();
        check('B-12: All shows everything again', ids().length, 7);
        await shut();
      });

      // ---- B-13..17: the keys
      await part(async () => {
        const home = $1('#wsnav .rail .av[data-path]');
        home.focus();
        await openBy('key');
        const list = ids();
        check('B-13: ⌥N opens the list with the focus on its first row', document.activeElement === row(list[0]), true);
        press('ArrowDown');
        const second = document.activeElement.dataset.id;
        press('End');
        const last = document.activeElement.dataset.id;
        press('Home');
        const first = document.activeElement.dataset.id;
        press('ArrowUp');
        check('B-13: ↓, End, Home and ↑ (stopping at the top) move along the rows', [second, last, first, document.activeElement.dataset.id], [list[1], list[list.length - 1], list[0], list[0]]);
        row('r-1').focus();
        press('Delete');
        await settle();
        check('B-15: Delete on a row that runs clears nothing', [ids().includes('r-1'), writes().filter(w => w === 'forget').length], [true, 0]);
        const i = ids().indexOf('e-newer');
        row('e-newer').focus();
        press('Delete');
        await until(() => !row('e-newer'), 3000, 'Delete clears the row');
        await settle();
        check('B-15: Delete clears the focused ended row at once, the focus on the row that took its place', [ACT.calls.filter(c => c[0] === 'forget').map(c => c[1]), document.activeElement.dataset.id], [[['e-newer']], ids()[i]]);
        mouse(row('e-old').querySelector('.bl-x'));
        await until(() => !row('e-old'), 3000, '✕ clears the row');
        check('B-16: ✕ clears its row at once, no question', ACT.calls.filter(c => c[0] === 'forget').map(c => c[1]), [['e-newer'], ['e-old']]);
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
        await openBy('click');
        mouse(row('r-1').querySelector('[data-a="stop"]'));
        await until(() => ACT.find('r-1').state === 'stopped', 3000, 'Stop stops');
        await until(() => bySec().Earlier && bySec().Earlier.includes('r-1'), 3000, 'the stopped job lands in Earlier');
        check('B-19: Stop stops the job; it ends seen (the server\'s), in Earlier, not counted', [ACT.calls.filter(c => c[0] === 'stop').map(c => c[1]), ACT.find('r-1').seen, (bySec().New || []).includes('r-1')], [['r-1'], true, false]);
        mouse(row('e-fail').querySelector('[data-a="retry"]'));
        await until(() => bySec().Running && bySec().Running.includes('e-fail'), 3000, 'Retry runs it again');
        check('B-18: Retry runs it again: it moves to Running and the square goes', [ACT.calls.filter(c => c[0] === 'retry').map(c => c[1]), bell().hasAttribute('data-failed')], [['e-fail'], false]);
        const held = $1('#bellPop .bl-row[data-state="held"]').dataset.id;
        mouse(row(held).querySelector('[data-a="undo"]'));
        await until(() => !row(held), 3000, 'Undo takes the hold back');
        check('B-20: Undo takes the hold back and its row leaves', [ACT.calls.filter(c => c[0] === 'undo').map(c => c[1]), secs().includes('Pending')], [[held], false]);
        mouse(row('e-new'));
        await until(() => bySec().Earlier && bySec().Earlier.includes('e-new'), 3000, 'a click moves it to Earlier');
        check('B-22: a click on a row with nowhere to go marks it seen: it moves to Earlier, the list stays', [ACT.find('e-new').seen, isOpen()], [true, true]);
        job('r-away', AWAY);
        await until(() => row('r-away'), 3000);
        const unread = +bellState()[2];
        ACT.end('r-away', 'done', { text: 'Made its workspace: 3 worktrees' });
        await until(() => (bySec().New || []).includes('r-away'), 3000, 'an end lands in New');
        await settle();
        check('B-40: an end while the list is open moves its row to New and counts it: the open list marks nothing seen',
          [(bySec().Running || []).includes('r-away'), +bellState()[2] - unread, ACT.find('r-away').seen], [false, 1, false]);
        mouse(row('e-fail'));
        await until(() => !isOpen(), 3000, 'a click on a running job closes the list');
        check('B-21: a click on a running job brings its dialog back (CB.activity.open) and closes the list', ACT.calls.filter(c => c[0] === 'open').map(c => c[1]).slice(-1), ['e-fail']);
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
        job('c-run', A14);
        await openBy('click');
        // a server's round trip makes the hold: the rows leave before it comes back
        ACT.latency = 400;
        mouse($1('#bellPop .bl-clear'));
        const at0 = bySec();
        check('B-23: Clear all takes New and Earlier (failures too) off at once; Running stays', [at0.New, at0.Earlier, at0.Running], [undefined, undefined, ['c-run']]);
        await until(() => bySec().Pending, 3000, 'Clear all counts in Pending');
        ACT.latency = 0;
        const hold = ACT.calls.find(c => c[0] === 'hold')[1], held = bySec().Pending[0];
        check('B-23: …as a 5 s hold in Pending with Undo, hiding what it clears, not kept once done, forgetting them at 0',
          [row(held).querySelector('.bl-t').firstChild.textContent.trim(), row(held).querySelector('.bl-acts').textContent, hold.hides.slice().sort(), hold.keep, hold.commit.url, hold.commit.body.ids.slice().sort()],
          ['Clearing 3 notifications', 'Undo', ['c-1', 'c-2', 'c-3'], false, '/api/activity/forget', ['c-1', 'c-2', 'c-3']]);
        check('B-23: while it counts the bell counts nothing cleared', bellState()[1], ['data-on', 'data-running']);
        mouse(row(held).querySelector('[data-a="undo"]'));
        await until(() => bySec().New && bySec().Earlier, 3000, 'Undo brings them back');
        check('B-24: Undo brings every row back, nothing forgotten', [bySec(), writes().filter(w => w === 'forget').length], [{ Running: ['c-run'], New: ['c-3', 'c-1'], Earlier: ['c-2'] }, 0]);
        mouse($1('#bellPop .bl-clear'));
        await until(() => !secs().includes('Pending') && CB.activity.all().length === 1, 9000, 'Clear all goes out at 0');
        check('B-25: at 0 they are gone for good, and the clear leaves no row of its own', [secs(), bellState()[1], $1('#bellPop .bl-clear').disabled], [['Running'], ['data-on', 'data-running'], true]);
        await shut();
      });

      // ---- B-42: Clear all clears what the filter shows
      await part(async () => {
        ACT.reset();
        ended('f-here', A12);
        ended('f-away', A14);
        ended('f-old', A12, { seen: true, ended: Date.now() - MIN });
        await openBy('click');
        const radios = $all('#bellPop .bl-filter [role="radio"]'), clear = () => $1('#bellPop .bl-clear');
        mouse(radios[1]);
        await settle();
        check('B-42: with ACME-12 picked, Clear all counts what it shows', [ids(), clear().disabled, clear().title.split('.')[0]], [['f-here', 'f-old'], false, 'Clears the 2 notifications shown in New and Earlier']);
        mouse(clear());
        await until(() => ACT.calls.some(c => c[0] === 'hold'), 3000, 'Clear all makes its hold');
        const hold = ACT.calls.find(c => c[0] === 'hold')[1];
        check('B-42: …and clears ACME-12\'s rows alone: another workspace\'s, not shown, stays',
          [hold.text, hold.hides.slice().sort(), hold.commit.body.ids.slice().sort(), !!CB.activity.all().find(r => r.id === 'f-away')], ['Clearing 2 notifications', ['f-here', 'f-old'], ['f-here', 'f-old'], true]);
        await until(() => CB.activity.all().some(r => r.state === 'held'), 3000, 'the clear counts');
        CB.activity.undo(CB.activity.all().find(r => r.state === 'held').id);
        await until(() => ids().length === 2, 3000, 'Undo brings ACME-12\'s rows back');
        ACT.reset();
        ended('g-away', A14);
        await settle();
        check('B-42: with ACME-12 picked and nothing of its own ended, Clear all is off; All turns it on', [clear().disabled, (mouse(radios[0]), clear().disabled)], [true, false]);
        await shut();
      });

      // ---- B-43: a hold the pointer paused counts on once the list closes or its row goes
      await part(async () => {
        ACT.reset();
        const pauses = id => ACT.calls.filter(c => c[0] === 'pause' && c[1] === id).map(c => c[2]);
        const rest = async () => {
          await openBy('click');
          await until(() => $1('#bellPop .bl-row[data-state="held"]'), 3000, 'a hold counts in Pending');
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

      // ---- B-44: without CB.notify.hold Clear all stays in sight, off, saying why
      await part(async () => {
        ACT.reset();
        ended('h-1', A14);
        const was = CB.notify.hold;
        CB.notify.hold = undefined;
        try {
          await openBy('click');
          const c = $1('#bellPop .bl-clear'), rows = ids();
          mouse(c);
          await settle();
          check('B-44: without CB.notify.hold Clear all stays in sight, off, its tooltip saying why; a click clears nothing',
            [c.getClientRects().length > 0, c.disabled, /off here: it clears with 5 seconds to undo/.test(c.title), rows, ids()], [true, true, true, ['h-1'], ['h-1']]);
        } finally { CB.notify.hold = was; }
        CB.bell.draw();
        check('B-44: with it, Clear all is there', [$1('#bellPop .bl-clear').hidden, $1('#bellPop .bl-clear').disabled], [false, false]);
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
        check('B-45: "N more" opens the list, every one of the five there in New', [isOpen(), ['m-1', 'm-2', 'm-3', 'm-4', 'm-5'].every(id => ids().includes(id))], [true, true]);
        await shut();
      });

      // ---- B-26..33: seen by being there, or arriving there by any route
      await part(async () => {
        ACT.reset();
        ended('v-away', AWAY);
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
        job('j-ok', A12);
        await settle();
        ACT.end('j-fail', 'failed', { text: 'Not made: the ticket CLI failed', can: { retry: true } });
        ACT.end('j-ok', 'done', { text: 'Made its workspace: 3 worktrees' });
        await settle();
        check('B-46: a fail note, an auto result, a job that failed and a job done with its dialog closed, where you are, stay unseen and count on the bell',
          [ACT.find('f-here').seen, ACT.find('a-here').seen, ACT.find('j-fail').seen, ACT.find('j-ok').seen, bellState()[2]], [false, false, false, false, '5']);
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
        check('B-32: an end about the workspace under Home was not watched: it stays New', ACT.find('v-home').seen, false);
        CB.dash.hide();
        await until(() => ACT.find('v-home').seen, 3000, false);
        check('B-32: leaving Home for its workspace marks it seen', ACT.find('v-home').seen, true);
        check('B-33: a record about none of the places it went to stays New', CB.activity.all().filter(r => !r.seen).map(r => r.id), ['v-away']);
      });

      // ---- B-34..35: what the list says, and tells
      await part(async () => {
        ACT.reset();
        ended('s-1', AWAY);
        ended('s-2', AWAY);
        const told = [];
        const hear = e => told.push(e.detail.open);
        document.addEventListener('cb:bell', hear);
        await openBy('click');
        await until(() => $1('#bellSaid').textContent, 2000, 'the list is announced');
        check('B-34: opening says how many are new, politely', [$1('#bellSaid').textContent, $1('#bellSaid').getAttribute('aria-live')], ['Notifications, 2 new', 'polite']);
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
        ended('s-1', AWAY);
        ended('s-2', AWAY);
        mouse(bell());
        const came = pop().getAnimations().map(a => a.effect.getKeyframes()[0].translate);
        for (const a of pop().getAnimations()) a.finish();
        await settle();
        CB.activity.seen(['s-1']);
        await sleep(30);
        const slid = $all('#bellPop .bl-row').flatMap(x => x.getAnimations()).length;
        CB.bell.close();
        const ghost = $1('.bell-pop.mo-ghost');
        check('B-37: the list comes in from 6px toward the rail and leaves the same way; a row changing section slides there',
          [came, !!ghost && ghost.getAnimations().map(a => a.effect.getKeyframes().slice(-1)[0].translate), slid > 0], [['-6px'], ['-6px'], true]);
        await until(() => !$1('.bell-pop.mo-ghost'), 3000, 'the leaving copy goes');
        ACT.reset();
        ended('s-1', AWAY);
        ended('s-2', AWAY);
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
        check('B-37: …and a row changes section at once, nothing sliding', [bySec().Earlier, $all('#bellPop .bl-row').flatMap(x => x.getAnimations()).length], [['s-1'], 0]);
        job('s-run', AWAY);
        await until(() => !!bell().querySelector('.bell-ring'), 3000, 'a running job puts the ring on the bell');
        const rg = bell().querySelector('.bell-ring');
        check('B-37: …and the ring stands still (the system asks for reduced motion): no spin, a half ring, come with no animation',
          [matchMedia('(prefers-reduced-motion: reduce)').matches, style(rg, 'animationName'), style(rg, 'borderRightColor') === style(rg, 'color'), style(rg, 'borderTopColor') === style(rg, 'color'), style(rg, 'borderBottomColor') === style(rg, 'color'), rg.getAnimations().length],
          [true, 'none', true, true, false, 0]);
        CB.activity.undo(id);
        CB.bell.close();
        check('B-37: …and the list comes and goes at once', [cameAt, !!$1('.bell-pop.mo-ghost')], [0, false]);
        CB.motion.reduced(false);
      });

      // ---- B-38: 40 rows scroll inside, their section names staying on top
      await part(async () => {
        ACT.reset();
        for (let i = 0; i < 20; i++) ended('m-n' + i, AWAY, { ended: Date.now() - i * MIN });
        for (let i = 0; i < 20; i++) ended('m-e' + i, AWAY, { seen: true, ended: Date.now() - (30 + i) * MIN });
        await openBy('click');
        const body = $1('#bellPop .bl-body');
        check('B-38: 40 rows: the list stops at 560px and scrolls inside', [Math.round(box(pop()).height) <= 560, body.scrollHeight > body.clientHeight + 100, $1('#bellPop .bl-sec[aria-label="New"] .bl-sec-h').textContent], [true, true, 'New 20']);
        body.scrollTop += box(row('m-e5')).top - box(body).top - 80;
        await settle();
        const head = $1('#bellPop .bl-sec[aria-label="Earlier"] .bl-sec-h');
        check('B-38: the section scrolled through keeps its name at the top', Math.round(box(head).top - box(body).top), 0);
        await shut();
      });

      // ---- W117 K5: a row's words are cut where a word ends, never inside one ("Made the main…", not
      // "Made the ma…"), its key too ("nt-make-…"); every word is still the row's (its title, a reader)
      await part(async () => {
        ACT.reset();
        longRows(AWAY);
        await openBy('click');
        await until(() => wordclip.settled(pop()) && cutWords()[1], 3000, 'the long rows fitted');
        check('W117 K5: the rows\' words and keys are cut where a word ends, never inside one', cutWords(), [[], true]);
        check('W117 K5: a cut row keeps every word, for its title and a reader', $all('#bellPop .bl-row[data-id^="k5-"] .bl-t').map(t => t.textContent).sort(), [...LONG].sort());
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
        ACT.add({ id: 'x-undo', kind: 'undo', state: 'done', key: 'ACME-14', text: 'Archived', until: Date.now() + 60000, can: { undo: true }, ended: Date.now(), seen: true });
        await openBy('click');
        check('B-39: never listed: an undone hold, an ask\'s record, a hold that became a job, a Clear all once done, what a Clear all hides', [ids(), bellState()[2]], [['x-clear', 'x-undo'], '']);
        check('B-39: an undo still in its time offers Undo', row('x-undo').querySelector('.bl-acts').textContent, 'Undo');
        await shut();
        ACT.reset();
      });
    }
  }
})();
