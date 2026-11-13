'use strict';
// stackscases.js: the browser test of a ticket's stack, run in stacks.html (run.mjs). The space's tab
// is the one tab of its stack, its chip naming the group shown; switching to a group (CB.ws.setStack,
// opening the group's path, Alt+Shift+], the chip's menu) switches the whole workspace to the
// group's project, CB.ws.active() naming the group and its space, cb:workspace telling each switch,
// while the right panel keeps the space's place; the group shown survives a reload, and a group that
// goes (split off) leaves the tab on the ticket's space. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const tabs = () => [...document.querySelectorAll('#wsbar .ws-tabs .ws-tab')].map(t => t.dataset.ws);
  const chip = () => { const c = document.querySelector(`#wsbar .ws-tab[data-ws="${STACK.SPACE}"] .ws-stack`); return c ? c.textContent : null; };
  const stored = () => JSON.parse(localStorage.getItem('cb.ws.open'));
  const key = (code, extra = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'BracketRight' ? '”' : '“', altKey: true, shiftKey: true, bubbles: true, cancelable: true, ...extra }));
  // SEEN is what each cb:workspace found once the app's own handlers ran: the project shown and
  // whether the toolbar's Pull in latest main showed
  const pullShown = () => !document.getElementById('tbPull').classList.contains('hidden');
  const SEEN = [];
  document.addEventListener('cb:workspace', e => SEEN.push({ path: e.detail.path, pid: S.pid, pull: pullShown() }));
  const menuRows = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => m.textContent);
  const dots = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => { const d = m.querySelector('.ws-sdot'); return d ? [d.dataset.tone, m.title.split('\n').pop()] : null; }).filter(Boolean);
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, ROOT } = STACK, G2 = ROOT + '/G2', G10 = ROOT + '/G10';
      await until(() => READY && S.pid === 'acme-12' && chip() !== null);
      check('the space\'s tab is the one tab of its stack, its chip saying it shows the ticket\'s space', [tabs(), chip()], [[SPACE, '/home/me/src/web'], 'Stack▾']);
      check('CB.ws.stacks lists the groups in their natural order', CB.ws.stacks(SPACE).map(g => [g.id, g.pid, g.path]), [['G2', 'acme-12-stack-g2', G2], ['G10', 'acme-12-stack-g10', G10]]);
      check('CB.ws.stackOf tells a group\'s path and one in it, not the space', [CB.ws.stackOf(G10), CB.ws.stackOf(G10 + '/api/main.go'), CB.ws.stackOf(SPACE)],
        [{ key: 'ACME-12', parent: SPACE, group: 'G10' }, { key: 'ACME-12', parent: SPACE, group: 'G10' }, null]);
      await until(() => CB.ws.stacks(SPACE)[0].name === 'token-cache');
      check('GET /api/stacks named the groups', CB.ws.stacks().map(g => [g.id, g.name, g.branch]), [['G2', 'token-cache', 'me/ACME-12-token-cache'], ['G10', 'widget-sync', 'me/ACME-12-widget-sync']]);

      await until(pullShown);
      check('the ticket\'s space offers Pull in latest main', [pullShown(), document.querySelector('#tbPull .cv-pull-n').textContent], [true, '2 behind']);
      WORKSPACES.length = 0;
      SEEN.length = 0;
      await CB.ws.setStack('G2');
      check('cb:workspace told the switch once the group\'s project was shown, Pull in latest main gone with the space', SEEN, [{ path: G2, pid: 'acme-12-stack-g2', pull: false }]);
      check('a group offers no Pull in latest main', pullShown(), false);
      check('setStack switches the whole workspace to the group\'s project', [S.pid, CB.ws.active()],
        ['acme-12-stack-g2', { path: G2, pid: 'acme-12-stack-g2', key: 'ACME-12', stack: { key: 'ACME-12', parent: SPACE, parentPid: 'acme-12', group: 'G2' } }]);
      check('cb:workspace told the switch', WORKSPACES.map(w => w.path), [G2]);
      check('the tab stays the space\'s, its chip naming the group', [tabs(), chip(), CB.ws.list()[0].stack], [[SPACE, '/home/me/src/web'], 'G2 token-cache▾', 'G2']);
      check('the group shown is kept for a reload', stored(), [{ path: SPACE, stack: 'G2' }, { path: '/home/me/src/web' }]);
      CB.rp.show('walkthrough');
      const places = Object.keys(JSON.parse(localStorage.getItem('cb.rp.places'))).filter(k => k.startsWith('ws:'));
      check('the right panel keeps the space\'s place', places, ['ws:' + SPACE]);

      await CB.ws.open(G10);
      check('opening a group\'s path shows it in the space\'s tab', [tabs(), S.pid, CB.ws.active().stack.group], [[SPACE, '/home/me/src/web'], 'acme-12-stack-g10', 'G10']);
      check('the panel stayed as the space left it', [CB.rp.visible(), CB.rp.active()], [true, 'walkthrough']);
      await CB.ws.setStack('G2');
      await CB.ws.open(G10 + '/api/');
      check('opening a path in a group (a repo of it) shows the group in the space\'s tab', [tabs(), S.pid], [[SPACE, '/home/me/src/web'], 'acme-12-stack-g10']);
      await openProjectMenu(document.getElementById('projBtn'), false);
      const projects = menuRows();
      check('the project menu leaves the groups out, the space checked while a group shows, and offers no Hide of the group',
        [projects.filter(t => /stack/.test(t)), projects.filter(t => /ACME-12/.test(t)), projects.some(t => /from List/.test(t))], [[], ['✓A1ACME-12'], false]);
      hideMenu();

      WORKSPACES.length = 0;
      key('BracketRight');
      await until(() => S.pid === 'acme-12');
      check('Alt+Shift+] goes on from the last group to the ticket\'s space', [S.pid, CB.ws.active(), chip()], ['acme-12', { path: SPACE, pid: 'acme-12', key: 'ACME-12' }, 'Stack▾']);
      key('BracketLeft');
      await until(() => S.pid === 'acme-12-stack-g10');
      check('Alt+Shift+[ goes back to the last group', [S.pid, WORKSPACES.map(w => w.path)], ['acme-12-stack-g10', [SPACE, G10]]);

      const chipEl = () => document.querySelector(`#wsbar .ws-tab[data-ws="${SPACE}"] .ws-stack`);
      chipEl().click();
      check('the chip\'s menu lists the ticket\'s space, then the groups, the one shown checked, then the Stacks tab', menuRows(),
        ['ACME-12 (ticket)~/ws/ACME-12', 'G2token-cacheme/ACME-12-token-cache', '✓G10widget-syncme/ACME-12-widget-sync', 'Show Stacks Tab']);
      check('each group\'s dot says where it is at in the Stacks tab\'s words', dots(), [['open', 'In review'], ['dim', 'Local only']]);
      hideMenu();
      CB.stacks.details().set('https://github.com/acme/api/pull/251', { at: Date.now(), row: { state: 'OPEN', checks: 'red', reviewDecision: '' }, error: '' });
      chipEl().click();
      check('with the PR details the Stacks tab read, as it says', dots(), [['bad', 'CI failing'], ['dim', 'Local only']]);
      CB.stacks.details().clear();
      hideMenu();
      const kept = CB.rpTabs.stacks;
      delete CB.rpTabs.stacks;
      chipEl().click();
      check('without the Stacks tab its menu offers none', menuRows().some(t => /Stacks Tab/.test(t)), false);
      CB.rpTabs.stacks = kept;
      hideMenu();
      chipEl().click();
      document.querySelectorAll('#menu .mi')[1].click();
      await until(() => S.pid === 'acme-12-stack-g2');
      check('a group picked in the menu shows', [S.pid, chip(), document.querySelector('#menu').classList.contains('hidden')], ['acme-12-stack-g2', 'G2 token-cache▾', true]);

      PROJECTS.splice(PROJECTS.findIndex(p => p.path === G2), 1);
      await loadProjects();
      await until(() => S.pid === 'acme-12');
      check('a group that went (split off) leaves the tab on the ticket\'s space', [S.pid, CB.ws.active(), stored()], ['acme-12', { path: SPACE, pid: 'acme-12', key: 'ACME-12' }, [{ path: SPACE }, { path: '/home/me/src/web' }]]);
      check('a group that is no stack\'s any more is no switch', [CB.ws.stacks().map(g => g.id), await CB.ws.setStack('G2'), S.pid], [['G10'], undefined, 'acme-12']);

      CB.ws.close(G10);
      check('closing a group\'s path closes its space\'s tab', tabs(), ['/home/me/src/web']);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
