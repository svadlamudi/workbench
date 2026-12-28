'use strict';
// bootcases.js: the browser test of the boot, run in boot.html (run.mjs). A reload of a page left on
// the Dashboard brings it back as soon as the profile is in, never before: its first view comes with
// the profile, its tabs are the profile's (the Queue with a dev env), and the PR inbox is read with
// GitHub on, no briefing going out on its own (D-30: the Overseer stays cut). In boothold.html (HOLD_API) it is the boot on a server that answers nothing (hung); in bootaway.html
// (BOOT_AWAY) a reload into a workspace (away). It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  // hung is boothold.html's case: a server that takes every call and answers none. The tree waits
  // (nothing, the skeleton at 300 ms, "Still loading…" at 3 s, Try again at 8 s) and never says "No
  // project"; the probe unanswered for 8 s puts the slow band in the status bar; released, the app
  // boots, the skeleton goes and the band with it.
  async function hung(t0) {
    const at = ms => sleep(Math.max(0, t0 + ms - performance.now()));
    const shown = el => !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0;
    // says counts the elements on screen whose own text holds words (a hidden pane's are not seen)
    const says = words => [...document.body.querySelectorAll('*')].filter(el => !el.closest('script, #out') && el.getClientRects().length > 0 && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.includes(words))).length;
    const tree = () => document.querySelector('#tree');
    const conn = () => document.querySelector('#sbConn');
    await at(150);
    check('a hung first load: nothing at first, so a fast answer never flashes', [tree().querySelectorAll('.pa-sk').length, tree().textContent], [0, '']);
    await at(400);
    check('a hung first load: the tree shows 6 skeleton rows at 300 ms and no "No project" shows', [tree().querySelectorAll('.pa-sk').length, says('No project'), tree().querySelectorAll('.pa-still').length], [6, 0, 0]);
    await at(3100);
    check('at 3 s one line under the skeleton says "Still loading…", no Try again yet', [tree().querySelectorAll('.pa-sk').length, [...tree().querySelectorAll('.pa-still')].map(e => e.textContent), tree().querySelectorAll('[data-pa="retry"]').length], [6, ['Still loading…'], 0]);
    await at(8400);
    const retry = tree().querySelector('.pa-still [data-pa="retry"]');
    check('at 8 s the line has Try again', [!!retry && retry.textContent, CB.boot.done, says('No project')], ['Try again', false, 0]);
    // the band's clock is the probe's: sent at the skeleton's stage, given up 8 s on (PROBE_TIMEOUT),
    // so it lands as late as a long task at boot holds that stage's timer
    await until(() => CB.reach.slow(), 1000);
    check('the probe unanswered for 8 s: the status bar says the server is slow', [shown(conn()), conn().textContent.startsWith('Workbench is slow to answer. Still waiting.'), CB.reach.slow(), CB.reach.down(), CB.boot.done],
      [true, true, true, false, false]);
    const asked = CALLS.filter(c => c === 'GET /api/profile').length;
    retry.click();
    await sleep(50);
    check('Try again asks for the profile again', CALLS.filter(c => c === 'GET /api/profile').length, asked + 1);
    RELEASE();
    const t1 = performance.now();
    await waitFor(() => CB.boot.done && !shown(conn()), 5000);
    check('released: the app boots, the skeleton and the band go within a second', [CB.boot.done, document.querySelectorAll('#tree .pa-sk, #tree .pa-still').length, shown(conn()), CB.reach.slow(), performance.now() - t1 < 1000],
      [true, 0, false, false, true]);
    check('the page threw no error', ERRORS, []);
  }

  // away is a reload into a workspace (bootaway.html): the PR inbox is read at boot with the Dashboard,
  // Home and Today hidden, so the workspace's first ask (its header's, ⌘J's) is the one Home leads
  // its row with, before Home is ever shown (r14fable-1).
  async function away() {
    const tabs = [];
    document.addEventListener('cb:tab', e => tabs.push(e.detail && e.detail.id));
    await waitFor(() => CB.boot.done && CALLS.some(c => c.startsWith('GET /api/inbox')) && CB.inventory.asks().some(a => a.workspace === AWAY && a.kind === 'merge'), 8000);
    const it = CB.inventory.all().find(x => x.path === AWAY) || {}, homeLead = CB.inventory.asks().filter(a => a.workspace === AWAY)[0] || {};
    check('a reload into a workspace reads the PR inbox at boot, the Dashboard hidden', [CB.boot.done, CB.dash.visible(), CB.ws.active().path, CALLS.some(c => c.startsWith('GET /api/inbox'))], [true, false, AWAY, true]);
    check('its first ask, the header\'s and ⌘J\'s, is the PR ask Home leads its row with, Home never shown', [(it.asks || [])[0] && it.asks[0].id, homeLead.id, tabs.includes('home'), CB.shell.tabs.current()], ['derived:merge:PROJ-900', 'derived:merge:PROJ-900', false, '']);
    check('the page threw no error', ERRORS, []);
  }

  const t0 = performance.now();
  addEventListener('DOMContentLoaded', async () => {
    if (window.HOLD_API || window.BOOT_AWAY) {
      try { await (window.HOLD_API ? hung(t0) : away()); } catch (err) { OUT.error = String((err && err.stack) || err); }
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
      return;
    }
    try {
      await waitFor(() => LOG.some(e => e.what === 'cb:ready') && CALLS.some(c => c.startsWith('GET /api/inbox')));
      const first = LOG.find(e => e.what === 'cb:dash-view');
      check('the Dashboard a reload brings back shows its first view with the profile in', first ? { view: first.view, profileLoaded: first.profileLoaded } : 'no view shown',
        { view: 'today', profileLoaded: true });
      const tabsBar = document.querySelector('#dash .bd-tabs');
      check('it boots on a top tab: Home selected in the Home area\'s tab row, the dashboard\'s own tabs hidden', [CB.shell.tabs.current(), [...document.querySelectorAll('#homeTabs .tab[aria-selected="true"]')].map(b => b.dataset.tab), !!tabsBar && getComputedStyle(tabsBar).display],
        ['home', ['home'], 'none']);
      check('its tabs are the profile\'s, the Queue among them', [...document.querySelectorAll('#dash .bd-tab')].map(e => e.dataset.view), ['today', 'board', 'queue']);
      check('the PR inbox is read at boot, and no briefing goes out on its own', [CALLS.some(c => c.startsWith('GET /api/inbox')), BRIEFS.length], [true, 0]);
      let told = 0;
      const off = CB.on('dashboard', () => told++), polled = DASH_ANSWERS.length;
      await waitFor(() => DASH_ANSWERS.length >= polled + 2, 15000);
      off();
      check('MO-perf-6: the polls after boot, with nothing changed, are 304s that tell no cb:dashboard', [DASH_ANSWERS.slice(polled, polled + 2), told], [[304, 304], 0]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
