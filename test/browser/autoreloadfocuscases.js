'use strict';
// autoreloadfocuscases.js: the browser test of where the focus goes after a page reloads itself for
// a deploy (autoreloadfocus.html). Each load leaves the focus somewhere, tells the page the next
// build and lets it reload once quiet; the next load says where the focus went. On every load the
// shell's terminal attaches late, and the cases take the focus to the Agent composer from code, as
// the boot's own focus calls do (an editor's, the composer's as its tab shows): before the place
// comes back and again just after. The focus left in that terminal comes back to it, the composer's grab kept
// off it; left in the Agent composer, it comes back there; on a workspace in the navigation, there;
// on something gone after the reload, nothing editable has it. Each load keeps its findings in
// sessionStorage; the last writes them all, {cases: [{label, ok, got, want}], error}, into #out.
(() => {
  const KEPT = 'arf.cases', DONE = 'arf.done';
  const cases = JSON.parse(sessionStorage.getItem(KEPT) || '[]');
  const check = (label, got, want) => { cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want }); sessionStorage.setItem(KEPT, JSON.stringify(cases)); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const { P } = window.OV;
  const U = autoreloadutil;
  const SHELL = 'acme-14-sh', ATTACH_MS = 1500;

  // TRAIL is what took the focus on this load, in order, named short
  const name = el => !el || el === document.body ? 'body' : el.closest('.xterm') ? 'terminal' : el.classList.contains('ag-input') ? 'agent composer'
    : el.dataset && el.dataset.path ? `[data-path=${el.dataset.path.split('/').pop()}]` : el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '');
  const TRAIL = [];
  addEventListener('focusin', e => TRAIL.push(name(e.target)), true);
  const focused = () => name(document.activeElement);
  // grab takes the focus to the Agent composer from code, as a boot's focus call does, and says
  // where it is a moment later
  const grab = async () => { $1('.ag-input').focus(); await sleep(50); return focused(); };

  // attach puts the stand-in of the shell's xterm in its terminal view, late after the first load
  async function attach(late) {
    await until(() => !!view(), 20000, 'the shell\'s terminal view is drawn');
    if (late) await sleep(ATTACH_MS);
    const host = document.createElement('div');
    host.className = 'xterm';
    host.innerHTML = '<textarea class="xterm-helper-textarea" aria-label="Terminal input"></textarea>';
    view().appendChild(host);
    return host.firstChild;
  }
  const view = () => [...document.querySelectorAll(`.term-host[data-path="${P.a14}"] .term-view`)].find(v => v.dataset.name === SHELL && v.getClientRects().length);
  const keys = () => { const v = view(); return v && v.querySelector('.xterm .xterm-helper-textarea'); };
  const navItem = () => [...document.querySelectorAll(`#wsnav [data-path="${P.a14}"]`)].find(e => e.getClientRects().length && e.tabIndex >= 0 && e.matches('[tabindex]'));

  // next tells the page the build after this one and waits for it to reload; still here, it fails
  async function next() {
    const id = 'b' + (AR_LOAD + 2);
    window.BUILD = id;
    sessionStorage.setItem('ar.build', JSON.stringify(id));
    sessionStorage.setItem('arf.left', focused());
    await fetch('/api/projects');
    await sleep(U.QUIET_MS + 6 * U.CHECK_MS);
    check(`load ${AR_LOAD}: quiet, it reloads for ${id}`, ['still loaded', CB.autoreload.blockers()], 'reloaded');
    finish();
  }
  const ready = () => until(() => READY && S.pid === 'acme-14', 20000, 'the app boots on ACME-14');
  // settled waits past the restore's guard, and says what has the focus then
  const settled = async () => { await sleep(U.SETTLE_MS + 1500); return focused(); };

  const LOADS = [
    async () => {
      await until(() => READY && S.pid === 'acme-12', 20000, 'the app boots on ACME-12');
      CB.ws.open(P.a14);
      await ready();
      CB.dock.move('agent', 'right');
      CB.panes.show('changes');
      CB.panes.show('agent');
      CB.panes.show('terminal');
      await until(() => !!$1('.ag-input') && $1('.ag-input').getClientRects().length > 0, 10000, 'the Agent tab shows');
      (await attach(false)).focus();
      await sleep(500);
      check('load 0: the focus is in the terminal', focused(), 'terminal');
      await next();
    },
    async () => {
      await ready();
      const before = await grab();
      await attach(true);
      await until(() => focused() === 'terminal', U.RESTORE_MS, 'the focus is back in the terminal');
      const after = await grab();
      check('load 1: left in the terminal, the focus comes back to it once it attaches; a grab for the Agent composer before and after is undone: [left, before it attached, just after, after the guard, grabbed]',
        [sessionStorage.getItem('arf.left'), before, after, await settled(), TRAIL.filter(t => t === 'agent composer').length], ['terminal', 'body', 'terminal', 'terminal', 2]);
      $1('.ag-input').focus();
      await next();
    },
    async () => {
      await ready();
      await attach(true);
      await until(() => focused() === 'agent composer', U.RESTORE_MS, 'the focus is back in the Agent composer');
      check('load 2: left in the Agent composer, the focus comes back there: [left, now, after the guard]', [sessionStorage.getItem('arf.left'), focused(), await settled()],
        ['agent composer', 'agent composer', 'agent composer']);
      await until(() => !!navItem(), 10000, 'ACME-14 shows in the navigation');
      navItem().focus();
      await next();
    },
    async () => {
      await ready();
      await attach(true);
      await until(() => focused() === '[data-path=ACME-14]', U.RESTORE_MS, 'the focus is back on ACME-14 in the navigation');
      check('load 3: left on a workspace in the navigation, the focus comes back to it: [left, now, after the guard]', [sessionStorage.getItem('arf.left'), focused(), await settled()],
        ['[data-path=ACME-14]', '[data-path=ACME-14]', '[data-path=ACME-14]']);
      const gone = document.createElement('button');
      gone.dataset.path = '/nowhere';
      gone.textContent = 'gone after the reload';
      document.body.appendChild(gone);
      gone.focus();
      await next();
    },
    async () => {
      await ready();
      await attach(true);
      const waiting = await grab();
      await sleep(U.RESTORE_MS + 1500);
      const a = document.activeElement;
      check('load 4: left on something gone after the reload, nothing editable has the focus, a grab for the Agent composer undone: [left, while it waits, at the end, editable]',
        [sessionStorage.getItem('arf.left'), waiting, focused(), !!(a && a !== document.body && a.closest('.monaco-editor, .xterm, input, textarea, [contenteditable]'))],
        ['[data-path=nowhere]', 'body', 'body', false]);
      CB.panes.show('terminal');
      keys().focus();
      check('the guard ended, the focus goes where the page sends it', focused(), 'terminal');
      check('no errors', ERRORS, []);
      finish();
    },
  ];

  function finish(error) {
    const OUT = { cases, error };
    OUT.passed = `${cases.filter(c => c.ok).length} of ${cases.length}`;
    const stale = window.CB && CB.autoreload && CB.autoreload.state().target;
    if (stale) sessionStorage.setItem(U.TRIED, stale);
    sessionStorage.setItem(DONE, JSON.stringify(OUT));
    $1('#out').textContent = JSON.stringify(OUT, null, 1);
  }
  function again() {
    const OUT = JSON.parse(sessionStorage.getItem(DONE));
    OUT.cases.push({ label: 'no load after the findings', ok: false, got: AR_LOAD, want: 'none' });
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT, null, 1);
  }

  addEventListener('DOMContentLoaded', () => (sessionStorage.getItem(DONE) ? Promise.resolve(again())
    : (LOADS[AR_LOAD] || (async () => check('no load past the last', AR_LOAD, LOADS.length - 1)))())
    .catch(err => finish(String((err && err.stack) || err))));
})();
