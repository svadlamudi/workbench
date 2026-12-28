'use strict';
// bootpickcases.js: the browser test of a view picked while the boot waits on Monaco (bootpick.html,
// run.mjs). Each load of BOOT_PICKS waits for the boot to have the projects in and Monaco's main
// module held (the boot at `await CB.monaco`), picks its view (or nothing), releases Monaco and waits
// for cb:ready, then notes what shows: the top view ('' for a workspace), the workspace below it, and
// the projects cb:project switched to. Nothing picked, the first visit shows PROJ-1's workspace; a view picked stays
// shown, PROJ-1 loaded below it. The last load writes {cases: [{label, ok, got, want}]} into #out.
(() => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 15000) => { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; };
  const SEEN = 'bootpick.seen';
  const ready = () => LOG.some(l => l.what === 'cb:ready');
  addEventListener('DOMContentLoaded', async () => {
    const seen = JSON.parse(sessionStorage.getItem(SEEN) || '[]');
    const [name, pick] = BOOT_PICKS[BOOT_PICK_AT];
    let got;
    try {
      const waiting = await until(() => PROJECTS_IN && MONACO_HELD() > 0 && !CB.boot.done && !!document.querySelector('.rail-home') && !!CB.shell.tabs);
      let picked = '';
      if (waiting && pick === 'anvil') document.querySelector('.rail-home').click();
      else if (waiting && pick) CB.shell.tabs.show(pick, 'tab');
      if (waiting) picked = CB.shell.tabs.current();
      RELEASE_MONACO();
      const booted = await until(() => CB.boot.done && ready() && PROJECT_EVENTS.length > 0);
      const ws = CB.ws.active();
      got = { waiting, picked, booted, shown: CB.shell.tabs.current(), dash: !!CB.dash.visible(), below: ws ? ws.path : null,
        switched: PROJECT_EVENTS.map(e => e.pid), errors: ERRORS.length };
    } catch (err) { got = [String((err && err.stack) || err).split('\n')[0], ...ERRORS.map(e => String(e).split('\n').slice(0, 2).join(' '))]; }
    seen.push([name, got]);
    if (BOOT_PICK_AT + 1 < BOOT_PICKS.length) {
      sessionStorage.setItem(SEEN, JSON.stringify(seen));
      sessionStorage.setItem('bootpick.at', JSON.stringify(BOOT_PICK_AT + 1));
      location.reload();
      return;
    }
    sessionStorage.removeItem(SEEN);
    sessionStorage.removeItem('bootpick.at');
    const OUT = { cases: [] };
    const check = (label, g, w) => OUT.cases.push({ label, ok: JSON.stringify(g) === JSON.stringify(w), got: g, want: w });
    const want = (picked, shown) => ({ waiting: true, picked, booted: true, shown, dash: shown !== '', below: SPACE, switched: ['proj-1'], errors: 0 });
    const of = n => (seen.find(s => s[0] === n) || [n, 'not run'])[1];
    check('a first visit, nothing picked while the boot waits on Monaco: the boot shows PROJ-1\'s workspace', of('nothing picked'), want('', ''));
    check('Home picked on the anvil while the boot waits on Monaco: Home stays, PROJ-1 loaded below it', of('Home picked on the anvil'), want('home', 'home'));
    check('the Board picked while the boot waits on Monaco: the Board stays, PROJ-1 loaded below it', of('the Board picked'), want('board', 'board'));
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
