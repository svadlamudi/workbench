'use strict';
// stackscases.js: the browser test of a ticket's stack, run in stacks.html (run.mjs). The space's tab
// is the one tab of its stack, its chip naming the group shown; switching to a group (CB.ws.setStack,
// opening the group's path, Alt+Shift+], the chip's menu) switches the whole workspace to the
// group's project, CB.ws.active() naming the group and its space, cb:workspace telling each switch,
// while the right panel keeps the space's place; the group shown survives a reload, and a group that
// goes (split off) leaves the tab on the ticket's space. Then the Stacks pane on the shared anatomy:
// its head, the groups bar, the chain as rows, the group you are on the row open in place with
// "here", a click opening in place without switching, Enter on the open row switching, J / K, Esc,
// the right click's menu, its widths, and its loading, error and empty states. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const tabs = () => [...document.querySelectorAll('#wsbar .ws-tabs .ws-tab')].map(t => t.dataset.ws);
  const chip = () => { const c = document.querySelector(`#wsbar .ws-tab[data-ws="${STACK.SPACE}"] .ws-stack`); return c ? c.textContent : null; };
  const stored = () => JSON.parse(localStorage.getItem('cb.ws.open'));
  const key = (code, extra = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'BracketRight' ? '”' : '“', altKey: true, shiftKey: true, bubbles: true, cancelable: true, ...extra }));
  // SEEN is what each cb:workspace found once the app's own handlers ran: the project shown and
  // whether the toolbar's Pull in latest main showed
  const pullShown = () => !document.getElementById('tbPull').classList.contains('hidden');
  const SEEN = [];
  // LOADED is each project a switch went on to load to the end (cb:project-loaded)
  const LOADED = [];
  CB.on('project-loaded', d => LOADED.push(d.pid));
  document.addEventListener('cb:workspace', e => SEEN.push({ path: e.detail.path, pid: S.pid, pull: pullShown() }));
  const menuRows = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => m.textContent);
  const dots = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => { const d = m.querySelector('.ws-sdot'); return d ? [d.dataset.tone, m.title.split('\n').pop()] : null; }).filter(Boolean);
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, ROOT } = STACK, G2 = ROOT + '/G2', G10 = ROOT + '/G10', WEB = '/home/me/src/web';
      await until(() => READY && S.pid === 'acme-12' && chip() !== null);
      check('the space\'s tab is the one tab of its stack, its chip saying it shows the ticket\'s space', [tabs(), chip()], [[SPACE, '/home/me/src/web'], 'Stack▾']);
      check('CB.ws.stacks lists the groups in their natural order', CB.ws.stacks(SPACE).map(g => [g.id, g.pid, g.path]), [['G2', 'acme-12-stack-g2', G2], ['G10', 'acme-12-stack-g10', G10]]);
      check('CB.ws.stackOf tells a group\'s path and one in it, not the space', [CB.ws.stackOf(G10), CB.ws.stackOf(G10 + '/api/main.go'), CB.ws.stackOf(SPACE)],
        [{ key: 'ACME-12', parent: SPACE, group: 'G10' }, { key: 'ACME-12', parent: SPACE, group: 'G10' }, null]);
      await until(() => CB.ws.stacks(SPACE)[0].name === 'token-cache');
      check('GET /api/stacks named the groups', CB.ws.stacks().map(g => [g.id, g.name, g.branch]), [['G2', 'token-cache', 'me/ACME-12-token-cache'], ['G10', 'widget-sync', 'me/ACME-12-widget-sync']]);

      // the badge is read once the space's changes landed (perf-r21 item 3), so a moment after the button
      await until(() => pullShown() && document.querySelector('#tbPull .cv-pull-n').textContent !== '', 5000);
      check('the ticket\'s space offers Pull in latest main: the badge counts the commits behind, the button says which', [pullShown(), document.querySelector('#tbPull .cv-pull-n').textContent, /2 commits behind/.test(document.querySelector('#tbPull').getAttribute('aria-label') || document.querySelector('#tbPull').title)], [true, '2', true]);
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

      // a switch asked while another is still letting the project loaded go wins: from web, a group's
      // path (or the space's tab) opened and web again at once ends on web, the other never loaded
      for (const [label, to, shows] of [['a group\'s path', G2, G2], ['the space\'s tab, showing a group', SPACE, G10]]) {
        await CB.ws.open(WEB);
        await CB.ws.open(G10);
        await CB.ws.open(WEB);
        LOADED.length = 0;
        const on = CB.ws.open(to), mid = [S.pid, CB.ws.active().path];
        await Promise.all([on, CB.ws.open(WEB)]);
        await until(() => LOADED.length > 0, 5000, 'a switch loads');
        await sleep(300);
        check(`${label} opened, then web while the switch to it still lets web go, ends on web`, [mid, LOADED, S.pid, CB.ws.active().path], [['web', shows], ['web'], 'web', WEB]);
      }
      // and on the space, a group picked and the space's own again at once ends on the space
      await CB.ws.open(SPACE);
      await CB.ws.setStack('');
      LOADED.length = 0;
      const picked = CB.ws.setStack('G2'), between = [S.pid, CB.ws.active().path];
      await Promise.all([picked, CB.ws.setStack('')]);
      await until(() => LOADED.length > 0, 5000, 'a switch loads');
      await sleep(300);
      check('a group picked, then the space\'s own while the switch to it still lets the space go, ends on the space', [between, LOADED, S.pid, CB.ws.active().path], [['acme-12', G2], ['acme-12'], 'acme-12', SPACE]);
      // a switch that fails letting the project go is on its way nowhere after: the next one is a switch
      const dispose = CB.files.disposeProject;
      CB.files.disposeProject = async () => { throw new Error('a test\'s failed dispose'); };
      const failed = await switchProject('acme-12-stack-g2').then(() => 'switched', e => e.message);
      CB.files.disposeProject = dispose;
      await CB.ws.setStack('G2');
      check('a switch that failed letting the project go leaves the next switch to it one', [failed, S.pid, CB.ws.active().path], ['a test\'s failed dispose', 'acme-12-stack-g2', G2]);
      await CB.ws.open(G10);
      await openProjectMenu(document.getElementById('projBtn'), false);
      const projects = menuRows();
      check('the project menu leaves the groups out, the space checked while a group shows, and offers no Hide of the group',
        [projects.filter(t => /stack/.test(t)), projects.filter(t => /ACME-12/.test(t)), projects.some(t => /from list/.test(t))], [[], ['✓A1ACME-12'], false]);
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
        ['ACME-12 (ticket)~/ws/ACME-12', 'G2 token-cacheme/ACME-12-token-cache', '✓G10 widget-syncme/ACME-12-widget-sync', 'Show Stacks tab']);
      check('each group\'s dot says where it is at in the Stacks tab\'s words', dots(), [['open', 'In review'], ['dim', 'Local only']]);
      check('a group\'s id and name stand apart in its row (Z4-05)', [...document.querySelectorAll('#menu:not(.hidden) .mi .cb-mlabel')].map(l => l.textContent).filter(t => /^G\d/.test(t)), ['G2 token-cache', 'G10 widget-sync']);
      hideMenu();
      {
        // the Tree's chip hands the menu the box it stood in, since the Tree may draw again before
        // the menu shows: the menu opens under that box, never in the window's corner (Z4-05)
        const box = { left: 300, top: 200, right: 360, bottom: 220, width: 60, height: 20, x: 300, y: 200 };
        CB.ws.stackMenu(SPACE, box);
        await until(() => menuRows()[0] === 'ACME-12 (ticket)~/ws/ACME-12', 3000);
        const m = document.querySelector('#menu').getBoundingClientRect();
        check('the stack menu opened by a box opens under that box (Z4-05)', [Math.abs(m.top - 220) <= 8, Math.abs(m.left - 300) <= 40], [true, true]);
        hideMenu();
      }
      {
        // a stack menu shown while its stack is read again draws again once the answer comes: here the
        // answer, held back, says G2's PR is gone, so its dot turns to Local only in the menu still open
        const now0 = Date.now, gone = await (await fetch('/api/stacks?' + new URLSearchParams({ ws: SPACE }))).json();
        gone.groups = gone.groups.map(g => (g.id === 'G2' ? { ...g, prs: [] } : g));
        let answer;
        window.STACK_ANSWER = new Promise(r => { answer = r; });
        Date.now = () => now0() + 11000; // the stack read 11s ago: the menu reads it again (openStackMenu keeps 10s)
        try { chipEl().click(); } finally { Date.now = now0; }
        const before = dots();
        answer(gone);
        const redrawn = await until(() => JSON.stringify(dots()) === JSON.stringify([['dim', 'No PR'], ['dim', 'Local only']]), 3000);
        check('a stack menu open while its stack is read again draws again with the answer: G2\'s PR gone, its dot says No PR',
          [before, redrawn, menuRows().length], [[['open', 'In review'], ['dim', 'Local only']], true, 4]);
        // the stack as it was, read again the same way, for the cases after
        window.STACK_ANSWER = null;
        hideMenu();
        Date.now = () => now0() + 11000;
        try { chipEl().click(); } finally { Date.now = now0; }
        await until(() => JSON.stringify(dots()) === JSON.stringify([['open', 'In review'], ['dim', 'Local only']]), 3000);
        hideMenu();
      }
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

      // ---- the Stacks pane (D39, D42): the shared anatomy, the group you are on the picked row
      const pane = document.getElementById('rpStacks'), q = sel => pane.querySelector(sel), qa = sel => [...pane.querySelectorAll(sel)];
      const rowOf = id => q(`.pa-row[data-id="${id}"]`), crOf = id => rowOf(id).querySelector('.tp-cr');
      const opened = () => qa('.pa-row[data-open]').map(r => r.dataset.id);
      const press = (el, k, extra = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
      const fits = () => [pane, ...qa('.tp-head, .pa-tally, .tp-body, .tp-cr, .tp-crx, .pa-kv, .tp-btns')].every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= pane.getBoundingClientRect().right + 1);
      let first;
      window.STACK_ANSWER = new Promise(r => { first = r; });
      CB.rp.show('stacks');
      await until(() => q('.pa-sks'));
      check('a first read shows the skeleton rows, no spinner', [qa('.pa-sk').length, !!q('.ld-spin'), !!q('.tp-head')], [4, false, false]);
      window.STACK_ANSWER = null;
      first();
      await until(() => rowOf('G2') && CB.stacks.details().size > 0 && !q('.pa[data-busy]'));
      // NO_PRS is a stack as the demo world's PROJ-14 has one: GitHub off, no PR, each group named by its commit
      const NO_PRS = { key: 'ACME-12', parent: SPACE, parentProject: 'acme-12', root: ROOT, github: false, error: '', groups: [
        { id: 'G2', path: G2, project: 'acme-12-stack-g2', branch: 'me/ACME-12-token-cache', name: 'token-cache', keyHint: '', dirty: false, prs: [], on: '', onMerged: false,
          repos: [{ repo: 'api', subject: 'Cache the tokens of the upload service', dirty: false, ahead: 1, behind: 0, upstream: false }] },
        { id: 'G10', path: G10, project: 'acme-12-stack-g10', branch: 'me/ACME-12-widget-sync', name: 'widget-sync', keyHint: '', dirty: false, prs: [], on: 'G2', onMerged: false,
          repos: [{ repo: 'web', subject: 'Sync the widgets', dirty: false, ahead: 1, behind: 0, upstream: false }] },
      ] };
      const readNoPRs = async () => { window.STACK_ANSWER = NO_PRS; CB.stacks.refresh(); await until(() => rowOf('G10') && !q('.pa-tally') && !q('.pa[data-busy]')); dispatchEvent(new Event('resize')); await sleep(200); };
      const underHead = () => Math.round(q('.pa-list').getBoundingClientRect().top - q('.tp-head').getBoundingClientRect().bottom);
      if (WIDE) {
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await sleep(400);
        check(wide.label('Stacks'), wide.cut(pane), []);
        await readNoPRs();
        check('maximized, a stack with no PR: the empty groups bar takes no height, the list starts under the head', [q('.pa-vis').offsetHeight, underHead() <= 1], [0, true]);
        check(wide.label('Stacks, no PR'), wide.cut(pane), []);
        window.STACK_ANSWER = null;
        return;
      }
      check('the pane is the shared anatomy: one head with the key, the groups and the PRs open', [!!q('.tp.pa.sk'), q('.tp-head .tp-key').textContent, q('.tp-head .tp-chip').textContent, q('.tp-head .tp-status').textContent, q('.tp-head .tp-status').dataset.tone, /^(now|\d+[mhd] ago)$/.test(q('.tp-head .pa-age').textContent)],
        [true, 'ACME-12', '2 groups', '1 PR open', 'prog', true]);
      check('no refresh button, star, state pill or PR chip in the pane', qa('[data-act="refresh"], .sk-refresh, .sk-dirty, .sk-state, .sk-pr, .sk-card').length, 0);
      check('the groups bar: a part per state, its label line in words', [qa('.pa-tally .pa-stack i').map(i => i.className), q('.pa-tally .pa-lbl').textContent], [['run', 'open'], '1 CI running1 no PR']);
      check('the chain as rows: the ticket\'s space, then the groups', qa('.sk-chain .pa-row').map(r => [r.dataset.id, r.querySelector('.tp-tx').textContent, r.querySelector('.tp-ev').textContent]),
        [['@space', 'The ticket\'s space', 'main'], ['G2', 'Cache tokens', 'here · api#251 · CI running'], ['G10', 'widget-sync', '3 behind']]); // a3-38: the PR's title, not the slug; no PR is said by the bar, once
      { // W118a: a Folder, a path too long for its row, keeps its end (the part that names it) and gives up its
        // middle, the whole path in its title (wordclip.js, wclip-path): the space row's Folder line as
        // paneutil.kv draws it (clip 'path', as spaceRowHTML asks), in this pane, under its styles
        const LONG = '~/.local/state/workbench-redesign/qa/o-home/w117-n412d/workbench/spaces/nt-make-the-csv-export-page';
        const host = document.createElement('div');
        host.innerHTML = paneutil.kv('Folder', LONG, { mono: true, clip: 'path' });
        q('.tp-body').append(host);
        const v = host.querySelector('.v');
        await until(() => wordclip.settled(pane), 4000, 'the Folder fitted');
        const shown = v.textContent, r = document.createRange();
        r.selectNodeContents(v);
        const fits = r.getBoundingClientRect().right <= v.getBoundingClientRect().right + 0.5;
        check('W118a: a Folder too long for its row keeps its end and gives up its middle ("~/…/spaces/nt-make-the-csv-export-page"), whole in its title',
          [/^(~\/)?…\/(.+\/)?nt-make-the-csv-export-page$/.test(shown), shown.length < LONG.length, v.title, fits, v.dataset.wclip || ''], [true, true, LONG, true, 'path']);
        check('w133c: that Folder\'s whole path shows in the app popover', await tipRest(v), 'popover');
        v.textContent = '~/ws/ACME-12';
        await until(() => wordclip.settled(pane), 4000, 'the Folder put back');
        check('W118a: a Folder short enough is whole: no title of wordclip\'s, no mark', [v.textContent, v.hasAttribute('title'), v.dataset.wclip || ''], ['~/ws/ACME-12', false, '']);
        check('w133c: and it is no tip host then', v.classList.contains('tip-host'), false);
        host.remove();
      }
      if (!window.WIDE) await HEADFRAMES.run(check, pane, 'Stacks');
      // w118b: the demo's PROJ-14 at a 380 window, its pane 228px wide. A redraw of the same stack with
      // motion on patches the head's parts in place, putting each back as drawn (its fit's marks off,
      // no word changed): it is fitted again before it paints, every part of the head whole or gone
      if (!window.WIDE) {
        const was = pane.style.cssText;
        pane.style.cssText = `${was};flex:none;width:228px`;
        await until(() => q('.tp-head .tp-chip') && q('.tp-head .tp-chip').dataset.gone != null);
        CB.motion.reduced(false);
        try {
          const h0 = q('.tp-head');
          CB.rpTabs.stacks.show();
          await null;
          check('w118b: a 228px pane drawn again (its head patched in place) is fitted before it paints: the same head, its chip gone into its tooltip, every part of it whole or gone',
            [q('.tp-head') === h0, q('.tp-head .tp-chip').dataset.gone != null, q('.tp-head').title, HEADFRAMES.cut(pane, HEADFRAMES.HEAD)], [true, true, '2 groups', []]);
        } finally { CB.motion.reduced(null); pane.style.cssText = was; }
      }
      // pa-scale (D43): a case per tier, by the pane's own size
      const size = async (w, hgt) => { pane.style.cssText = `flex:none;width:${w}px${hgt ? `;height:${hgt}px;max-height:${hgt}px` : ''}`; dispatchEvent(new Event('resize')); await sleep(80); };
      const view = () => q('.pa-view'), detail = () => q('.pa-detail');
      const kvs = el => [...el.querySelectorAll('.pa-kv')].map(k => [k.querySelector('.k').textContent, k.querySelector('.v').textContent]);
      // the buttons on now: the rest stand off with why (w127d; hiddend-stacks.html checks those)
      const btns = el => [...el.querySelectorAll('.tp-btns .tp-btn:not(:disabled)')].map(b => b.textContent);
      const marked = () => qa('.pa-row.sel').map(r => r.dataset.id);
      const fitsAll = () => fits() && qa('.pa-view, .pa-detail, .pa-ctx, .pa-crumb').every(el => !el.offsetParent || el.getBoundingClientRect().right <= pane.getBoundingClientRect().right + 1);

      await size(380);
      check('narrow (380): the tier, the group you are on marked with "here", nothing pushed as the pane opens', [pane.dataset.tier, marked(), qa('.sk-here').map(r => r.dataset.id), !!view(), getComputedStyle(detail()).display], ['narrow', ['G2'], ['G2'], false, 'none']);
      check('narrow: the bar is one 6px line with its counts', [getComputedStyle(q('.pa-vis .pa-stack')).height, /1 CI running/.test(q('.pa-vis .pa-lbl').textContent)], ['6px', true]);
      {
        // as narrow as a 412 window leaves the pane: a row's title wraps and its word goes under it, lined
        // up with the title, neither cut off
        await size(260);
        const cut = el => el.scrollWidth > el.clientWidth + 1;
        const laid = r => { const tx = r.querySelector('.tp-tx'), ev = r.querySelector('.tp-ev'), a = tx.getBoundingClientRect(), b = ev.getBoundingClientRect();
          const words = document.createRange(); words.selectNodeContents(ev);
          return [r.dataset.id, cut(tx), cut(ev), b.top >= a.bottom - 1, Math.abs(words.getClientRects()[0].left - a.left) <= 1.5]; };
        check('260 wide: each row whole, its word under its title and lined up with it', qa('.sk-chain .pa-row').map(laid),
          [['@space', false, false, true, true], ['G2', false, false, true, true], ['G10', false, false, true, true]]);
        // K3 (aw2): the head is fitted as the pane narrows (pane.js fitHead): at 228, a phone's pane at
        // 380, "2 groups" gives way to the head's tooltip and every word left is whole
        const headCut = () => qa('.tp-head .pa-keyt, .tp-head .tp-key, .tp-head .tp-chip, .tp-head .tp-status').filter(e => e.getClientRects().length && cut(e)).map(e => e.textContent);
        const headShown = () => [...q('.tp-head').children].filter(e => e.getClientRects().length && !e.matches('.tp-sp, .pa-age')).map(e => e.textContent.trim());
        await size(228);
        await until(() => !headCut().length, 2000, false);
        check('K3: 228 wide, the head\'s words whole, "2 groups" in its tooltip', [headCut(), headShown(), q('.tp-head').title], [[], ['ACME-12', '1 PR open'], '2 groups']);
        await size(380);
        await until(() => q('.tp-head .tp-chip').getClientRects().length > 0, 2000, false);
        check('K3: 380 wide, the head whole again, "2 groups" back', [headCut(), headShown(), q('.tp-head').title], [[], ['ACME-12', '2 groups', '1 PR open'], '']);
      }
      const onGroup = id => until(() => S.pid === `acme-12-stack-${id.toLowerCase()}` && rowOf(id) && rowOf(id).classList.contains('sk-here'));
      // idle: the app's reads are in (the stub's INFLIGHT) and the pane is not marked busy: a switch reads
      // the stack again once STACK_FRESH has passed, so what a look finds must wait for that, not for a while
      const idle = () => until(() => INFLIGHT === 0 && !q('.pa[data-busy]'));
      // refreshAll gives a snap back every chance: the projects come in again, then the stack is read again
      // (as a refresh of the projects does once STACK_FRESH has passed); true once that read is in
      const stackReads = () => CALLS.filter(c => c.startsWith('GET /api/stacks?')).length;
      const refreshAll = async () => {
        const n = stackReads();
        CB.emit('projects', {});
        await loadProjects();
        CB.emit('projects', {});
        CB.stacks.refresh();
        return (await until(() => stackReads() > n)) && (await idle());
      };
      crOf('G10').click();
      await onGroup('G10');
      await idle();
      check('narrow: a click shows the group at once and pushes its detail under a back line', [view() && view().dataset.id, q('.pa-crumb .bk').textContent, q('.pa-crumb .pa-q').textContent, S.pid, kvs(view()).map(k => k[1]), btns(view()), getComputedStyle(q('.tp-head')).display],
        ['G10', 'Groups', '2 of 2', 'acme-12-stack-g10', ['me/ACME-12-widget-sync', 'G2 · token-cache', 'web · 3 behind · not pushed'], ['Split off…'], 'none']);
      check('narrow: the pushed detail has the focus, nothing past the edge', [view().contains(document.activeElement), fitsAll()], [true, true]);
      // a3-39: the detail stays through the refreshes of the projects (they come every few seconds)
      const reread = await refreshAll();
      check('the detail does not snap back as the projects refresh and the stack is read again', [reread, view() && view().dataset.id, view() ? btns(view()) : null], [true, 'G10', ['Split off…']]);
      view().querySelector('[data-pa="split"]').click();
      await until(() => document.querySelector('.modal.sk-split .ok'));
      const sp = document.querySelector('.modal.sk-split');
      check('Split off… is reachable there: its dialog, the group named, one case', [sp.querySelector('h2').textContent, sp.querySelector('.ok').textContent, [...sp.querySelectorAll('.dn-mode [data-mode]')].filter(b => !b.classList.contains('hidden')).map(b => b.textContent), /go\.work|ledger|\/home\//.test(sp.querySelector('.sk-plan').textContent)],
        ['Split off G10', 'Split off', wbprofile.feature('jira') ? ['Existing ticket', 'New Jira issue', 'No ticket'] : ['Existing ticket', 'No ticket'], false]);
      {
        // the plan's line keeps a hint's gap under the fields over it, in each case
        const gaps = [];
        for (const b of [...sp.querySelectorAll('.dn-mode [data-mode]')].filter(x => !x.classList.contains('hidden'))) {
          b.click();
          await sleep(30);
          const plan = sp.querySelector('.sk-plan'), above = [...sp.querySelectorAll('.dn-row, .sk-hits, .sk-find')].filter(e => e.getClientRects().length).pop();
          gaps.push([b.textContent, !plan.getClientRects().length || (plan.getBoundingClientRect().top - above.getBoundingClientRect().bottom >= 4 && plan.getBoundingClientRect().top - above.getBoundingClientRect().bottom <= 10)]);
        }
        check('the plan\'s line has a gap under the fields', gaps.map(g => g[1]), gaps.map(() => true));
      }
      sp.querySelector('.cancel').click();
      await sleep(30);
      {
        // bg-work 3.1: a split refused stays in its form; one that checks out is a job, the dialog its view;
        // the job is a record of the page's activity server (notifyfake.js), which it ends as the server would
        const said = [];
        let refuse = true, answer = null;
        EXTRA_ROUTES['POST /api/stacks/split'] = async (_, opts) => {
          const body = JSON.parse(opts.body);
          await new Promise(r => { answer = r; }); // each answers once let go, as a server takes its time
          if (refuse) { refuse = false; return [409, { error: 'G10 is in use', busy: true, terminals: ['cb-sh-4'] }]; }
          const job = { id: 'split-1', kind: 'job', state: 'running', key: body.key, text: `Splitting G10 off to ${body.key}`, place: { view: 'stack', ref: G10 },
            at: Date.now(), changed: Date.now(), until: 0, seen: false, can: { undo: false, stop: false, retry: false }, job: { name: 'stack.split', usually: 30000 } };
          FAKE.records.unshift(job);
          FAKE.changed();
          return [202, { job, joined: false }];
        };
        const toastWas = window.toast;
        window.toast = (text, ...rest) => { said.push(text); return toastWas(text, ...rest); };
        view().querySelector('[data-pa="split"]').click();
        await until(() => document.querySelector('.modal.sk-split .ok'));
        const m = document.querySelector('.modal.sk-split'), btns = () => [...m.querySelectorAll('.row-btns .btn')].map(b => b.textContent);
        m.querySelector('.dn-mode [data-mode="nt"]').click();
        // the dialog keeps its top from the form, through its Checking… line while the server answers, a
        // refusal, to the job's view and on to its end (keepTop): it does not move as its height changes
        CB.motion.reduced(false);
        // settle reads its top along each ease running (a quarter at a time), then once they finished
        const top = () => Math.round(m.getBoundingClientRect().top), along = [];
        const settle = async () => {
          await sleep(30);
          const eases = document.getAnimations();
          for (const f of [0, 0.25, 0.5, 0.75]) { for (const a of eases) a.currentTime = a.effect.getComputedTiming().endTime * f; along.push(top()); }
          eases.forEach(a => a.finish());
          await sleep(30);
          return top();
        };
        const tops = [await settle()];
        const press = async () => { answer = null; m.querySelector('.ok').click(); await until(() => answer && !m.querySelector('.as-status').classList.contains('hidden')); tops.push(await settle()); answer(); };
        await press();
        await until(() => m.querySelector('.err').textContent);
        tops.push(await settle());
        check('a split refused (in use) stays in its form: why, and the button ends them', [m.querySelector('.err').textContent, btns(), !!m.querySelector('.dn-mode')],
          ['Still in use: terminal cb-sh-4. End them and split?', ['Cancel', 'End them and split'], true]);
        await press();
        await until(() => m.querySelector('.jb-line'));
        tops.push(await settle());
        const key = BODIES.filter(b => b.key === 'POST /api/stacks/split').pop().body.key;
        check('pressed again, it is a job: the dialog its view, its line, Run in background alone, nothing moved yet',
          [BODIES.filter(b => b.key === 'POST /api/stacks/split').map(b => b.body.force), m.querySelector('h2').textContent, m.querySelector('.jb-line').textContent.startsWith(`Splitting G10 off to ${key}`), btns(), !!m.querySelector('.dn-mode'), S.pid],
          [[false, true], `Split off G10 · ${key}`, true, ['Run in background'], false, 'acme-12-stack-g10']);
        const reads = CALLS.filter(c => c === 'GET /api/projects').length;
        // bellfix: it went through with a caveat (a PR not looked up), which the server puts on the
        // record as its also (stacksplitjob.go splitCaveat): the page posts no failure of its own
        const caveat = 'But a PR could not be looked up. api: its PR was not looked up: no remote.';
        Object.assign(FAKE.find('split-1'), { state: 'done', text: `Split G10 off to ${key}`, also: caveat, ended: Date.now(), changed: Date.now(), go: { label: 'Open workspace', view: 'workspace', args: { path: `${STACK.SPACES}/${key}` } },
          job: { name: 'stack.split', usually: 30000, result: { key, path: `${STACK.SPACES}/${key}`, project: key.toLowerCase(), moved: ['api'], notes: ['ended the terminals cb-sh-4', 'api: its PR was not looked up: no remote'] } } });
        FAKE.changed();
        await CB.activity.refresh();
        await until(() => m.dataset.state === 'done' && S.pid === 'acme-12');
        await idle();
        tops.push(await settle());
        CB.motion.reduced(null);
        check('the Split dialog stays where it stood: form, checking, refused, checking, running, ended', tops.map(t => t - tops[0]), [0, 0, 0, 0, 0, 0]);
        check('nor moves while it eases between them', along.map(t => t - tops[0]), along.map(() => 0));
        check('it ends in the dialog, Open workspace and Done; the projects are read again and the tab leaves the group, nothing opened, no toast',
          [m.querySelector('.jb-end .jb-t').textContent, btns(), CALLS.filter(c => c === 'GET /api/projects').length > reads, S.pid, said], [`Split G10 off to ${key}`, ['Open workspace', 'Done'], true, 'acme-12', []]);
        m.querySelector('.row-btns .primary').click();
        check('Done closes it', document.contains(m), false);
        {
          const ink = v => { const e = document.createElement('span'); e.style.color = `var(${v})`; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; };
          CB.bell.open();
          await until(() => !!document.querySelector('#bellPop .bl-row[data-id="split-1"]'));
          const row = document.querySelector('#bellPop .bl-row[data-id="split-1"]'), why = row.querySelector('.bl-why');
          check('bellfix: a split that went through with a caveat is one done row, its key, its caveat in neutral words; no failure of its own',
            [FAKE.records.filter(r => r.kind === 'fail').map(r => r.text), row.dataset.state, row.classList.contains('bl-fail'), row.querySelector('.bl-k').textContent, why && why.textContent,
              why && getComputedStyle(why).color === ink('--text-dim') ? 'dim' : why && getComputedStyle(why).color],
            [[], 'done', false, key, caveat, 'dim']);
          CB.bell.close();
        }
        delete EXTRA_ROUTES['POST /api/stacks/split'];
        window.toast = toastWas;
        await CB.ws.setStack('G10');
        crOf('G10').click();
        await onGroup('G10');
        await idle();
      }
      (view().contains(document.activeElement) ? document.activeElement : view()).focus();
      press(view(), 'Escape');
      check('Esc goes back to the list, the focus on the group\'s row', [!!view(), document.activeElement === crOf('G10')], [false, true]);
      const reread2 = await refreshAll();
      check('and the list stays the list through the same refresh', [reread2, !!view()], [true, false]);
      crOf('G2').focus();
      press(crOf('G2'), 'j');
      check('J moves to the next row', document.activeElement === crOf('G10'), true);
      press(crOf('G10'), 'k');
      press(document.activeElement, 'k');
      check('K moves back, to the ticket\'s space', document.activeElement === crOf('@space'), true);
      press(document.activeElement, 'j');
      press(document.activeElement, 'Enter');
      await onGroup('G2');
      await idle();
      check('Enter shows the group and pushes its detail: branch, base, local state in words, PR, size, then its checks', [view() && view().dataset.id, kvs(view()).slice(0, 5), btns(view()), /Checks/.test(view().textContent)],
        ['G2', [['Branch', 'me/ACME-12-token-cache'], ['Based on', 'main'], ['Local', 'api · not committed · 1 ahead'], ['PR', 'api#251 · Draft · review required · CI running'], ['Size', '+41 −2']], ['Open PRs', 'Split off…'], true]);
      q('.pa-crumb [data-pa="back"]').click();
      check('the back line goes back', [!!view(), S.pid], [false, 'acme-12-stack-g2']);
      crOf('G10').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 }));
      const ctxRows = () => [...document.querySelectorAll('.cb-mi:not(.disabled) .cb-mlabel')].map(m => m.textContent);
      check('a right click is the row\'s actions', ctxRows(), ['Show', 'Copy branch', 'Split off…']);
      CB.menu.close();
      crOf('G2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 }));
      check('the same for the group you are on: no Show', ctxRows(), ['Open PRs', 'Copy branch', 'Split off…']);
      CB.menu.close();

      await size(520, 600); // 420 high or more: under that, 480 wide is short already (paneutil.tierOf)
      crOf('G10').click();
      await onGroup('G10');
      await idle();
      check('medium (520): the tier, the detail still pushed, nothing past the edge', [pane.dataset.tier, view() && view().dataset.id, fitsAll()], ['medium', 'G10', true]);
      press(view(), 'Escape');

      await size(962, 247);
      const right = el => el.getBoundingClientRect().right, left = el => el.getBoundingClientRect().left;
      check('short (962 by 247): the tier, the detail a column beside the rail, the picked row marked, no back line', [pane.dataset.tier, !!view(), detail().dataset.id, marked(), left(detail()) >= right(q('.pa-list')) - 1, kvs(detail())[0], fitsAll()],
        ['short', false, 'G10', ['G10'], true, ['Branch', 'me/ACME-12-widget-sync'], true]);
      crOf('G2').click();
      await onGroup('G2');
      await idle();
      check('short: a click shows the group and the column follows', [detail().dataset.id, marked(), S.pid, btns(detail())], ['G2', ['G2'], 'acme-12-stack-g2', ['Open PRs', 'Split off…']]);
      crOf('G2').focus();
      press(crOf('G2'), 'j');
      check('short: J moves in the list and the detail follows without switching: Show is its way in', [document.activeElement === crOf('G10'), detail().dataset.id, S.pid, btns(detail())], [true, 'G10', 'acme-12-stack-g2', ['Show↵', 'Split off…']]);
      press(crOf('G10'), 'k');
      check('short: K moves in the list and the detail follows', [document.activeElement === crOf('G2'), detail().dataset.id], [true, 'G2']);
      detail().focus();
      press(detail(), 'Escape');
      check('short: Esc in the detail returns to the list', document.activeElement === crOf('G2'), true);

      await size(1200, 800);
      check('wide (1200 by 800): the tier, 14px bars, the list, the detail and its checks in columns', [pane.dataset.tier, getComputedStyle(q('.pa-vis .pa-stack')).height, detail().dataset.id, left(detail()) >= right(q('.pa-list')) - 1, /Checks/.test(q('.pa-ctx').textContent), left(q('.pa-ctx')) >= right(detail()) - 1, fitsAll()],
        ['wide', '14px', 'G2', true, true, true, true]);
      crOf('G2').focus();
      press(crOf('G2'), 'j');
      detail().querySelector('[data-pa="switch"]').click();
      await onGroup('G10');
      check('Show in a group\'s detail shows its group', [S.pid, marked(), qa('.sk-here').map(r => r.dataset.id), rowOf('G10').querySelector('.tp-ev').textContent], ['acme-12-stack-g10', ['G10'], ['G10'], 'here · 3 behind']);
      pane.style.cssText = '';
      dispatchEvent(new Event('resize'));
      await sleep(80);

      crOf('G2').click();
      await onGroup('G2');
      check('a click on another group shows it; the picked row follows', [S.pid, marked()], ['acme-12-stack-g2', ['G2']]);

      window.STACK_ANSWER = [500, { error: 'the disk is busy' }];
      CB.stacks.refresh();
      await until(() => q('.pa-err'));
      check('a read that failed: the error with Try again over what was read, grey with its age', [q('.pa-err b').textContent, q('.pa-err .why').textContent, q('.pa-err .tp-btn').textContent, qa('.sk-chain .pa-row').length, q('.pa-age').classList.contains('stale')],
        ['Cannot read the stack', 'the disk is busy', 'Try again', 3, true]);
      let let_go;
      window.STACK_ANSWER = new Promise(r => { let_go = r; });
      q('.pa-err [data-pa="refresh"]').click();
      await until(() => q('.pa[data-busy]'));
      check('reading again keeps the rows under the hairline', [qa('.sk-chain .pa-row').length, !!q('.pa-sks')], [3, false]);
      window.STACK_ANSWER = null;
      let_go([500, { error: 'the disk is busy' }]);
      await until(() => !q('.pa[data-busy]'));
      CB.stacks.refresh();
      await until(() => !q('.pa-err') && !q('.pa[data-busy]') && rowOf('G2'));
      check('Try again read it', [qa('.sk-chain .pa-row').length, q('.pa-age').classList.contains('stale')], [3, false]);
      check('the head\'s age is in the shared words (paneutil.when), the whole moment its tooltip', [/^(now|\d+m ago)$/.test(q('.pa-age').textContent.trim()), !/just now/.test(q('.tp-head').textContent)], [true, true]);
      await readNoPRs();
      await size(1200, 800);
      check('wide (1200 by 800), a stack with no PR: no groups bar, its empty band takes no height, the list starts under the head', [pane.dataset.tier, q('.pa-vis').offsetHeight, underHead() <= 1], ['wide', 0, true]);
      await size(480, 247);
      const ev = rowOf('G2').querySelector('.tp-ev'), note = q('.pa-note');
      check('short (480 by 247, docked bottom), no PR: "here" is whole, the title gives way, GitHub\'s note wraps whole, the row\'s tip names the group', [pane.dataset.tier, ev.textContent, ev.scrollWidth <= ev.clientWidth,
        note.textContent, note.querySelector('.t').scrollWidth <= note.querySelector('.t').clientWidth, rowOf('G2').querySelector('.tp-cr').title.split('\n')[0], fitsAll()],
      ['short', 'here', true, 'GitHub is off: PRs are not read', true, 'Cache the tokens of the upload service', true]);
      pane.style.cssText = '';
      window.STACK_ANSWER = null;
      CB.stacks.refresh();
      await until(() => q('.pa-tally') && !q('.pa[data-busy]'));
      { // MO-flows-8, pushed (narrow, medium): the detail drawn again keeps its view, the facts that changed fade in
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration) : null);
        await size(360, 600);
        crOf('G2').click();
        await until(() => view() && view().dataset.id === 'G2');
        for (const x of document.getAnimations()) x.finish();
        view().focus();
        const v0 = view(), facts0 = [...q('.sk-pushed').children];
        CB.motion.reduced(false);
        try {
          CB.stacks.details().set('https://github.com/acme/api/pull/251', { at: Date.now(), row: { state: 'OPEN', checks: 'running', reviewDecision: '' }, error: '' });
          CB.rpTabs.stacks.show();
          const facts1 = [...q('.sk-pushed').children], changed = facts1.filter((c, i) => c !== facts0[i]);
          check('MO-flows-8: the pushed detail drawn again for its group: the same view keeps the keyboard, only the facts that changed are new and fade in (--motion-fast)',
            [view() === v0, document.activeElement === v0, changed.length > 0 && changed.length < facts1.length, changed.every(c => durs(c).includes(120))], [true, true, true, true]);
        } finally { CB.motion.reduced(null); }
        for (const x of document.getAnimations()) x.finish();
        CB.stacks.details().clear();
        press(view(), 'Escape');
        pane.style.cssText = '';
        dispatchEvent(new Event('resize'));
        CB.stacks.refresh();
        await until(() => q('.pa-tally') && !q('.pa[data-busy]') && !view());
      }
      { // MO-flows-8 (b8deep r21): the stack drawn again moves in place. Motion on for this look; each
        // change is caught the moment it is drawn, then finished.
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
        const endAll = () => { for (const x of document.getAnimations()) x.finish(); };
        const drawn = test => new Promise(resolve => {
          const mo = new MutationObserver(() => { const v = test(); if (v) { mo.disconnect(); resolve(v); } });
          mo.observe(pane, { childList: true, subtree: true, attributes: true, characterData: true });
          setTimeout(() => { mo.disconnect(); resolve(null); }, 8000);
        });
        await size(1200, 800);
        await until(() => pane.dataset.tier === 'wide' && detail() && detail().dataset.id);
        endAll();
        CB.motion.reduced(false);
        try {
          // a group's PR state: its glyph cross-fades, the row is the same element
          const g2 = rowOf('G2'), glyph0 = g2.querySelector('.pa-g'), st0 = glyph0.dataset.st;
          const url = 'https://github.com/acme/api/pull/251';
          const glyphed = drawn(() => { const g = rowOf('G2') && rowOf('G2').querySelector('.tp-cr > .pa-g:not(.mo-copy)'); return g && g.dataset.st !== st0 && [rowOf('G2') === g2, durs(g), [...rowOf('G2').querySelectorAll('.mo-copy')].map(c => [c.getAttribute('aria-hidden'), durs(c)])]; });
          CB.stacks.details().set(url, { at: Date.now(), row: { state: 'OPEN', checks: st0 === 'fail' ? 'green' : 'red', reviewDecision: '' }, error: '' });
          CB.rpTabs.stacks.show();
          check('MO-flows-8: a group\'s PR state changing: the row stays the same element, its glyph cross-fades (a still copy out, the new one in, --motion-fast)',
            await glyphed, [true, [120], [['true', [120]]]]);
          endAll();
          await until(() => !q('.pa[data-busy]'));
          endAll();
          // another group picked: the detail is the same column, the group's facts fade in
          const det = detail(), from = det.dataset.id, other = from === 'G10' ? 'G2' : 'G10';
          const picked = drawn(() => detail().dataset.id === other && [detail() === det, [...det.children].map(c => durs(c)).every(d => d.includes(120))]);
          crOf(from).focus();
          press(crOf(from), from === 'G10' ? 'k' : 'j');
          check('MO-flows-8: another group picked: the detail is the same column, its facts fade in (--motion-fast)', await picked, [true, true]);
          endAll();
          // a read that failed: its error comes in over the rail by its height, the rows sliding down; the read that
          // answers takes it away by its height, as a ghost no one can click
          const g2row = rowOf('G2'), errIn = drawn(() => { const e = q('.pa-list > .pa-err:not(.mo-ghost)'); return e && [durs(e), rowOf('G2') === g2row]; });
          window.STACK_ANSWER = [500, { error: 'the disk is busy' }];
          CB.stacks.refresh();
          check('MO-flows-8: a read\'s error comes in over the rail by its height (--motion-size) and fades in (--motion-fast); the rows stay the same', await errIn, [[120, 170], true]);
          endAll();
          await until(() => !q('.pa[data-busy]'));
          endAll();
          const errOut = drawn(() => { const e = q('.pa-list > .pa-err.mo-ghost'); return e && [e.inert, durs(e)]; });
          window.STACK_ANSWER = null;
          CB.stacks.refresh();
          check('MO-flows-8: the read that answers takes the error away by its height, a ghost no one can click', await errOut, [true, [120, 170]]);
          endAll();
          await until(() => !q('.pa[data-busy]') && !q('.pa-err'));
          endAll();
          // a group split off: its row leaves as a ghost no one can click, the one that stays is the same element
          const shownG = CB.stacks.group(), goes = shownG === 'G2' ? 'G10' : 'G2', stays = goes === 'G2' ? 'G10' : 'G2';
          const all = await (await fetch('/api/stacks?ws=' + encodeURIComponent(STACK.SPACE))).json(), kept = rowOf(stays);
          window.STACK_ANSWER = { ...all, groups: all.groups.filter(g => g.id !== goes) };
          const chip0 = q('.tp-head .tp-chip');
          const split = drawn(() => { const gh = q(`.pa-row.mo-ghost[data-id="${goes}"]`); return gh && [gh.inert, durs(gh), rowOf(stays) === kept, q('.tp-head .tp-chip') === chip0, chip0.textContent, durs(chip0)]; });
          CB.stacks.refresh();
          check('MO-flows-8: a group split off: its row leaves as a ghost no one can click (--motion-fast), the others stay the same rows; the head\'s groups chip is the same, its words fading as it eases to its width',
            await split, [true, [120], true, true, '1 group', [100, 170]]);
          endAll();
          await until(() => !q('.pa[data-busy]'));
          endAll();
        } finally { CB.motion.reduced(null); }
        window.STACK_ANSWER = null;
        pane.style.cssText = '';
        dispatchEvent(new Event('resize'));
        CB.stacks.refresh();
        await until(() => rowOf('G10') && q('.pa-tally') && !q('.pa[data-busy]'));
      }
      {
        // ---- the build check (stackcheck.go): after Create the tab follows the check's job, its strip
        // the one line Break Up's suggestion has, each group's row and detail its result. CHECK is the
        // stand-in job: its events replay to each reader and then come as a case pushes them, the
        // stream held open meanwhile, as GET /api/stacks/check/events does
        const enc = new TextEncoder(), CHECK = { job: '', events: [], readers: new Set() };
        const frameOf = (ev, n) => enc.encode(`id: ${n}\ndata: ${JSON.stringify(ev)}\n\n`);
        const push = (type, data) => { CHECK.events.push({ type, data }); for (const c of CHECK.readers) c.enqueue(frameOf({ type, data }, CHECK.events.length)); };
        const newJob = job => { CHECK.job = job; CHECK.events = []; for (const c of CHECK.readers) { try { c.close(); } catch { /* closed */ } } CHECK.readers.clear(); };
        EXTRA_ROUTES['GET /api/stacks/check/events'] = (q, opts) => {
          if (q.get('job') !== CHECK.job) return [404, { error: 'unknown job' }];
          let ctl;
          const body = new ReadableStream({ start(c) { ctl = c; CHECK.events.forEach((ev, i) => c.enqueue(frameOf(ev, i + 1))); CHECK.readers.add(c); }, cancel() { CHECK.readers.delete(ctl); } });
          if (opts.signal) opts.signal.addEventListener('abort', () => { CHECK.readers.delete(ctl); try { ctl.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ } });
          return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
        };
        let nextJob = '';
        EXTRA_ROUTES['POST /api/stacks/check'] = () => { newJob(nextJob); return [202, { job: nextJob }]; };
        EXTRA_ROUTES['POST /api/stacks/check/cancel'] = () => ({ ok: true });
        const OPENED = [], openWas = window.open;
        window.open = url => { OPENED.push(String(url)); return null; };

        const GO = 'go build -o /dev/null ./... && go vet ./...';
        const res = (repo, state, extra = {}) => ({ repo, state, cmd: GO, code: state === 'fail' ? 1 : 0, ms: 9000, head: 'abc1234', ...extra });
        const TAIL = 'api/cache.go:14:2: undefined: tokenStore\napi/cache.go:31:9: undefined: tokenStore';
        // the stack as the check finds it: G2 (api), and G10 stacked on it in api, and web
        const CHECKED = (checks = {}, extra = {}) => ({ ...NO_PRS, ...extra, groups: [
          { ...NO_PRS.groups[0], repos: [{ ...NO_PRS.groups[0].repos[0], head: 'abc1234' }], check: checks.G2 },
          { ...NO_PRS.groups[1], repos: [{ repo: 'api', subject: 'Sync the widgets', head: 'abc1234', ahead: 1, behind: 0, upstream: false, localBase: 'me/ACME-12-token-cache' }, { ...NO_PRS.groups[1].repos[0], head: 'abc1234' }], check: checks.G10 },
        ] });
        const kept = (repos, extra = {}) => ({ state: '', at: new Date().toISOString(), stale: false, repos, ...extra });
        const strip = () => q('.sk-check'), stripLine = () => (strip() ? strip().querySelector('.bk-prog-now').textContent : null);
        // a row's words, their tone and whether its glyph is the failing one
        const evOf = id => { const ev = rowOf(id).querySelector('.tp-ev'); return [ev ? ev.textContent : '', ev ? ev.dataset.st || '' : '', rowOf(id).querySelector('.pa-g').dataset.st === 'fail']; };
        const reads = () => CALLS.filter(c => c.startsWith('GET /api/stacks?')).length;
        const posted = key => BODIES.filter(b => b.key === key).map(b => b.body);

        await size(1200, 800);
        window.STACK_ANSWER = CHECKED();
        CB.stacks.refresh();
        await until(() => rowOf('G2') && !q('.pa-tally'));
        crOf('G2').click();
        await onGroup('G2');
        await idle();
        newJob('chk1');
        window.STACK_ANSWER = CHECKED({}, { checkJob: 'chk1' });
        CB.stacks.refresh();
        await until(() => strip() && rowOf('G10') && CALLS.includes('GET /api/stacks/check/events?job=chk1'));
        check('a stack whose check runs: the strip is Break Up\'s, its WAIT, the line saying what runs, a Stop',
          [stripLine(), strip().dataset.state, !!strip().querySelector('.bk-prog-icon .ld-spin'), !!strip().querySelector('[data-pa="check-stop"]'), strip().parentElement === q('.pa-list.tp-body') && strip() === q('.pa-list.tp-body').firstElementChild],
          ['Checking that each group builds', 'running', true, true, true]);
        push('plan', { mode: 'stacked', units: [{ group: 'G2', repo: 'api', cmd: GO }, { group: 'G10', repo: 'api', cmd: GO }, { group: 'G10', repo: 'web', cmd: 'npm run typecheck' }] });
        await until(() => evOf('G10')[0] === 'waiting');
        push('step', { group: 'G2', repo: 'api', state: 'run', cmd: GO });
        await until(() => /G2 api/.test(stripLine()));
        check('a step that starts: the strip names the group and repo, its row says what builds with its clock, quietly',
          [stripLine(), evOf('G2').slice(1), /^here · building api · 0:0\d$/.test(evOf('G2')[0])],
          ['Checking that each group builds · G2 api', ['', false], true]);
        await size(260);
        if (view()) { q('.pa-crumb .bk').click(); await until(() => !view() && strip() && strip().clientWidth); }
        const now = strip().querySelector('.bk-prog-now');
        check('260 wide: the strip\'s line wraps rather than cut off', [now.scrollWidth <= now.clientWidth + 1, now.getClientRects().length > 1 || now.offsetHeight > 20], [true, true]);
        await size(1200, 800);
        push('step', res('api', 'fail', { group: 'G2', tail: TAIL, output: true }));
        push('step', { group: 'G10', repo: 'api', state: 'run', cmd: GO });
        push('step', { group: 'G10', ...res('api', 'pass') });
        push('step', { group: 'G10', ...res('web', 'run', { cmd: 'npm run typecheck' }) });
        await until(() => /G10 web/.test(stripLine()));
        check('a group that does not build says so in the failing tone, the strip goes on', [evOf('G2'), stripLine()], [['here · does not build · api', 'fail', true], 'Checking that each group builds · G10 web']);
        strip().querySelector('[data-pa="check-fold"]').click();
        await until(() => !strip().querySelector('.bk-prog-body').hidden);
        check('the strip opens to a step per group and repo', [...strip().querySelectorAll('.bk-step')].map(s => [s.dataset.st, s.textContent]),
          [['failed', 'G2 api · does not build'], ['done', 'G10 api · builds'], ['now', 'G10 web · building']]);
        strip().querySelector('[data-pa="check-fold"]').click();
        await until(() => strip().querySelector('.bk-prog-body').hidden);

        const n0 = reads();
        window.STACK_ANSWER = CHECKED({ G2: kept([res('api', 'fail', { tail: TAIL, output: true })], { state: 'fail' }), G10: kept([res('api', 'pass'), res('web', 'pass', { cmd: 'npm run typecheck', ms: 4000 })], { state: 'pass' }) });
        push('step', { group: 'G10', ...res('web', 'pass', { cmd: 'npm run typecheck', ms: 4000 }) });
        push('done', { groups: 2, failing: 1, ms: 108000, stopped: false });
        await until(() => reads() > n0 && strip() && strip().dataset.state === 'failed');
        await idle();
        check('done: the stack is read again, the strip says how many groups do not build and how long it took, no Stop',
          [stripLine(), !!strip().querySelector('[data-pa="check-stop"]:not(:disabled)'), !!strip().querySelector('.ld-spin')], ['1 of 2 groups does not build · 1m 48s', false, false]);
        check('a group that builds says "builds" with a grey tick and no colour', [evOf('G10'), !!rowOf('G10').querySelector('.tp-ev .pa-ic.sk-builds'), /\bworks?\b/.test(pane.textContent)], [['builds', '', false], true, false]);

        crOf('G2').click();
        await onGroup('G2');
        await idle();
        const failBtns = () => [...detail().querySelectorAll('.sk-check-btns .tp-btn')];
        check('a failed group\'s detail: its result, the error lines, the hint, and Move a change (coming) / Open output / Re-run',
          [kvs(detail()).filter(k => k[0] === 'Build'), detail().querySelector('.sk-check-out').textContent, detail().querySelector('.sk-check-hint').textContent, failBtns().map(b => [b.textContent, b.disabled]), /Coming/.test(failBtns()[0].title)],
          [[['Build', 'api does not build · go build · exit 1 · 9s']], TAIL, 'G10 builds, so G2 probably needs something G10 adds.', [['Move a change…', true], ['Open output', false], ['Re-run', false]], true]);
        detail().querySelector('[data-pa="check-out"]').click();
        check('Open output opens that group\'s whole output', OPENED, ['/api/stacks/check/output?' + new URLSearchParams({ root: ROOT, group: 'G2', repo: 'api' })]);

        // Re-run checks the group again; Stop posts the cancel and the rows settle as the steps say
        nextJob = 'chk2';
        window.STACK_ANSWER = CHECKED({ G10: kept([res('api', 'pass'), res('web', 'pass', { cmd: 'npm run typecheck', ms: 4000 })], { state: 'pass' }) });
        detail().querySelector('[data-pa="check-rerun"]').click();
        await until(() => CALLS.includes('GET /api/stacks/check/events?job=chk2') && strip() && strip().dataset.state === 'running');
        check('Re-run posts that group of the stack and follows its check', posted('POST /api/stacks/check'), [{ root: ROOT, groups: ['G2'] }]);
        push('plan', { mode: 'stacked', units: [{ group: 'G2', repo: 'api', cmd: GO }] });
        push('step', { group: 'G2', repo: 'api', state: 'run', cmd: GO });
        await until(() => stripLine() === 'Checking that each group builds · G2 api');
        strip().querySelector('[data-pa="check-stop"]').click();
        await until(() => posted('POST /api/stacks/check/cancel').length === 1);
        check('Stop posts the cancel of the check running', posted('POST /api/stacks/check/cancel'), [{ job: 'chk2' }]);
        const n1 = reads();
        window.STACK_ANSWER = CHECKED({ G2: kept([res('api', 'stopped', { ms: 2000 })], { state: 'stopped' }), G10: kept([res('api', 'pass'), res('web', 'pass', { cmd: 'npm run typecheck', ms: 4000 })], { state: 'pass' }) });
        push('step', { group: 'G2', ...res('api', 'stopped', { ms: 2000 }) });
        push('done', { groups: 1, failing: 0, ms: 2000, stopped: true });
        await until(() => reads() > n1 && strip() && strip().dataset.state !== 'running');
        await idle();
        check('stopped, the rows settle: the strip says so, the group "stopped" in no colour', [stripLine(), evOf('G2'), evOf('G10')[0]], ['Stopped: 1 group builds, 1 stopped · 2s', ['here · stopped', '', false], 'builds']);

        // a run with every group building says so, neutral
        nextJob = 'chk3';
        detail().querySelector('[data-pa="check-rerun"]').click();
        await until(() => CALLS.includes('GET /api/stacks/check/events?job=chk3'));
        const n2 = reads();
        window.STACK_ANSWER = CHECKED({ G2: kept([res('api', 'pass')], { state: 'pass' }), G10: kept([res('api', 'pass'), res('web', 'pass', { cmd: 'npm run typecheck', ms: 4000 })], { state: 'pass' }) });
        push('plan', { mode: 'stacked', units: [{ group: 'G2', repo: 'api', cmd: GO }] });
        push('step', { group: 'G2', ...res('api', 'pass') });
        push('done', { groups: 1, failing: 0, ms: 108000, stopped: false });
        await until(() => reads() > n2 && strip() && strip().dataset.state === 'done');
        await idle();
        check('all building: "All 2 groups build" and how long, a tick, no colour; the detail\'s check buttons stand off, Re-run reading "Builds"', [stripLine(), !!strip().querySelector('.bk-prog-icon svg'), evOf('G2'), failBtns().map(b => [b.textContent, b.disabled])],
          ['All 2 groups build · 1m 48s', true, ['here · builds', '', false], [['Move a change…', true], ['Open output', true], ['Builds', true]]]);

        // a commit since the check: its result is stale, with Re-run beside it
        window.STACK_ANSWER = CHECKED({ G2: kept([res('api', 'fail', { tail: TAIL, output: true })], { state: 'fail', stale: true }), G10: kept([res('api', 'pass')], { state: 'pass' }) });
        CB.stacks.refresh();
        await until(() => evOf('G2')[0] === 'here · checked before the last commit');
        await idle();
        check('a result checked before the last commit says so, in no colour, with Re-run and no hint; the strip counts it',
          [evOf('G2'), kvs(detail()).find(k => k[0] === 'Build'), failBtns().filter(b => !b.disabled).map(b => b.textContent), !!detail().querySelector('.sk-check-hint'), stripLine()],
          [['here · checked before the last commit', '', false], ['Build', 'checked before the last commit'], ['Open output', 'Re-run'], false, '1 group builds, 1 checked before the last commit']);

        // a group that did not build, then waits on a check, loses the failing tone: with motion on the
        // row is patched in place (MO-flows-8), the same element taking the new one's words. Medium,
        // the list shown (no group's detail pushed over it), the check asked from the row's menu
        CB.motion.reduced(false);
        try {
          await size(520, 600);
          window.STACK_ANSWER = CHECKED({ G2: kept([res('api', 'fail', { tail: TAIL, output: true })], { state: 'fail' }), G10: kept([res('api', 'pass')], { state: 'pass' }) });
          CB.stacks.refresh();
          await until(() => evOf('G2')[1] === 'fail');
          if (view()) { press(view(), 'Escape'); await until(() => !view()); }
          await idle();
          const row0 = rowOf('G2');
          nextJob = 'chk4';
          crOf('G2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 }));
          const again = [...document.querySelectorAll('.cb-mi')].find(m => m.querySelector('.cb-mlabel') && m.querySelector('.cb-mlabel').textContent === 'Check it builds again');
          check('a group with a result offers "Check it builds again" in its menu', !!again, true);
          again.click();
          await until(() => CALLS.includes('GET /api/stacks/check/events?job=chk4'));
          push('plan', { mode: 'stacked', units: [{ group: 'G2', repo: 'api', cmd: GO }] });
          await until(() => evOf('G2')[0] === 'here · waiting');
          check('a group that did not build and now waits on its check: the same row, the failing tone gone', [rowOf('G2') === row0, evOf('G2')], [true, ['here · waiting', '', false]]);
          const n3 = reads();
          window.STACK_ANSWER = CHECKED({ G2: kept([res('api', 'pass')], { state: 'pass' }), G10: kept([res('api', 'pass')], { state: 'pass' }) });
          push('step', { group: 'G2', ...res('api', 'pass') });
          push('done', { groups: 1, failing: 0, ms: 9000, stopped: false });
          await until(() => reads() > n3 && evOf('G2')[0] === 'here · builds');
          await idle();
          check('and once it builds, no failing tone', evOf('G2'), ['here · builds', '', false]);
        } finally { CB.motion.reduced(null); }

        window.open = openWas;
        delete EXTRA_ROUTES['GET /api/stacks/check/events'];
        delete EXTRA_ROUTES['POST /api/stacks/check'];
        delete EXTRA_ROUTES['POST /api/stacks/check/cancel'];
        newJob('');
        window.STACK_ANSWER = null;
        pane.style.cssText = '';
        dispatchEvent(new Event('resize'));
        CB.stacks.refresh();
        await until(() => rowOf('G10') && q('.pa-tally') && !q('.pa[data-busy]'));
      }
      CB.rp.show('walkthrough');

      // a group picked goes (split off) while the switch to it still lets the space go: the projects
      // read again takes the tab back to the space's own, and the gone group's project never loads
      const shownBefore = CB.ws.active().stack ? CB.ws.active().stack.group : '';
      await CB.ws.setStack('');
      const letsGo = CB.files.disposeProject;
      let letGo;
      const held = new Promise(r => { letGo = r; });
      CB.files.disposeProject = async pid => { await held; return letsGo(pid); };
      LOADED.length = 0;
      const goingTo = CB.ws.setStack('G2');
      const goneAt = PROJECTS.findIndex(p => p.path === G2), gone = PROJECTS.splice(goneAt, 1)[0];
      await loadProjects();
      CB.files.disposeProject = letsGo;
      letGo();
      await goingTo;
      await until(() => LOADED.length > 0, 5000, 'a switch loads');
      await sleep(300);
      check('a group picked that goes while the switch to it still lets the space go leaves the tab on the space, its project never loaded',
        [LOADED, S.pid, CB.ws.active().path], [['acme-12'], 'acme-12', SPACE]);
      PROJECTS.splice(goneAt, 0, gone);
      await loadProjects();
      await CB.ws.setStack(shownBefore);

      {
        // a switch back to the space while letting it go still waits on its question about unsaved edits
        // (a projects reload or a job's Open can ask for it behind that dialog) waits for the answer: the
        // files the answer disposes are never the ones shown again
        await CB.ws.setStack('');
        await until(() => S.pid === 'acme-12', 5000, 'the space shows');
        const letsGoNow = CB.files.disposeProject, resetWas = CB.groups.reset, seen = [];
        let answer;
        const asked = new Promise(r => { answer = r; });
        CB.files.disposeProject = async pid => { await asked; const kept = await letsGoNow(pid); seen.push('disposed ' + pid); return kept; };
        CB.groups.reset = (...a) => { seen.push('reset'); return resetWas.apply(CB.groups, a); };
        try {
          const away = CB.ws.setStack('G2');
          await sleep(30);
          const back = CB.ws.setStack('');
          await sleep(150);
          const whileAsked = [...seen];
          answer();
          await away;
          await back;
          await until(() => S.pid === 'acme-12' && seen.includes('reset'), 5000, 'the space shows again');
          await sleep(200);
          check('a switch back while the space is let go waits for its answer, then shows it again', [whileAsked, seen, S.pid, CB.ws.active().path], [[], ['disposed acme-12', 'reset'], 'acme-12', SPACE]);
          // and a switch asked while it waits wins: the one back stops at the answer, nothing reset twice
          let again;
          const askedAgain = new Promise(r => { again = r; });
          CB.files.disposeProject = async pid => { await askedAgain; const kept = await letsGoNow(pid); seen.push('disposed ' + pid); return kept; };
          seen.length = 0;
          const away2 = CB.ws.setStack('G2');
          await sleep(30);
          const back2 = CB.ws.setStack('');
          await sleep(30);
          const onward = CB.ws.setStack('G10');
          await sleep(100);
          again();
          await Promise.all([away2, back2, onward]);
          await until(() => S.pid === 'acme-12-stack-g10', 5000, 'G10 shows');
          await sleep(200);
          check('a switch asked while the one back waits wins, nothing reset twice', [seen.filter(x => x === 'reset').length, S.pid, CB.ws.active().path], [1, 'acme-12-stack-g10', G10]);
        } finally {
          CB.files.disposeProject = letsGoNow;
          CB.groups.reset = resetWas;
          answer();
        }
        await CB.ws.setStack(shownBefore);
      }

      PROJECTS.splice(PROJECTS.findIndex(p => p.path === G2), 1);
      await loadProjects();
      await until(() => S.pid === 'acme-12');
      check('a group that went (split off) leaves the tab on the ticket\'s space', [S.pid, CB.ws.active(), stored()], ['acme-12', { path: SPACE, pid: 'acme-12', key: 'ACME-12' }, [{ path: SPACE }, { path: '/home/me/src/web' }]]);
      check('a group that is no stack\'s any more is no switch', [CB.ws.stacks().map(g => g.id), await CB.ws.setStack('G2'), S.pid], [['G10'], undefined, 'acme-12']);

      CB.ws.close(G10);
      frame();
      check('closing a group\'s path closes its space\'s tab', tabs(), ['/home/me/src/web']);
      CB.rpTabs.stacks.show();
      const rp = document.getElementById('rpStacks');
      check('a workspace with no stack teaches Break up changes', [rp.querySelector('.pa-empty .eh').textContent, rp.querySelectorAll('.pa-empty .tr').length, /too big to review/.test(rp.querySelector('.pa-empty .tnote').textContent)], ['One piece so far', 3, true]);
      {
        // Break up changes is offered where it takes the workspace, and no longer once the ticket has PRs
        const was = { breakup: CB.breakup, inv: CB.inventory, dash: CB.dash };
        let repos = [{ name: 'web' }];
        // Break Up's own rule decides (breakup.js whyNot: the ticket's PRs), with the spaces folder unknown
        const profileWas = wbprofile.get;
        wbprofile.get = () => ({ ...profileWas(), dirs: { ...(profileWas().dirs || {}), spaces: '' } });
        const at = CB.ws.active().path;
        CB.inventory = { ...was.inv, get: p => (p === at ? { ...(was.inv.get(p) || {}), key: 'ACME-9' } : was.inv.get(p)) };
        CB.dash = { ...was.dash, data: () => ({ tickets: [{ key: 'ACME-9', repos }] }) };
        const offers = async () => { await until(() => { CB.rpTabs.stacks.hide(); rp.innerHTML = ''; CB.rpTabs.stacks.show(); return !!rp.querySelector('.pa-empty'); }); return !!rp.querySelector('.pa-empty [data-pa="breakup"]'); };
        const before = await offers();
        repos = [{ name: 'web', pr: { number: 7 } }];
        check('Break up changes is offered while the ticket has no PR, and not once one exists', [before, await offers(), rp.querySelector('.pa-empty .eh').textContent, /Break up/.test(rp.querySelector('.pa-empty').textContent), rp.querySelectorAll('.pa-empty .tr').length], [true, false, 'One piece, in review', false, 2]);
        check('with a PR, Break Up itself says why it does not take the workspace (the palette and the pane read the one rule)', [CB.breakup.whyNot(), CB.breakup.offered()], ['ACME-9 already has PRs: a change is broken up before its first PR', false]);
        repos = [{ name: 'web', pr: { number: 7, state: 'MERGED' } }];
        check('a ticket whose PRs are merged says so and offers nothing', [await offers(), rp.querySelector('.pa-empty .eh').textContent], [false, 'One piece, merged']);
        CB.breakup = was.breakup; CB.inventory = was.inv; CB.dash = was.dash; wbprofile.get = profileWas;
      }
      CB.rpTabs.stacks.hide();
      {
        // the project menu's Remove from list (CONTRACT section 9): a hold as settings' Remove is, with
        // no question; the project leaves the menu's list at once and its tabs and editor groups are let
        // go only once the hold is done, so Undo puts back everything
        await until(() => S.pid === 'web');
        const holdWas = notifyutil.LIFE.hold, forgetWas = CB.groups.forget, forgot = [];
        CB.groups.forget = pid => { forgot.push(pid); return forgetWas(pid); };
        EXTRA_ROUTES['DELETE /api/projects'] = q => { PROJECTS.splice(PROJECTS.findIndex(p => p.id === q.get('project')), 1); return { ok: true }; };
        const deletes = () => CALLS.filter(c => c.startsWith('DELETE /api/projects'));
        const removeRow = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].find(m => /from list/.test(m.textContent));
        const listed = async () => { await openProjectMenu(document.getElementById('projBtn'), false); const rows = menuRows().filter(t => /^[^+⟳]*web$/.test(t.replace(/^✓/, ''))); hideMenu(); return rows.length; };
        const pillOf = text => [...document.querySelectorAll('#toast > .nb:not(.mo-ghost)')].find(t => t.textContent.includes(text));
        notifyutil.LIFE.hold = 60000;
        await openProjectMenu(document.getElementById('projBtn'), false);
        check('the menu offers Remove “web” from list', removeRow() && removeRow().textContent, 'Remove “web” from list');
        removeRow().click();
        await until(() => !!pillOf('Removing the project “web”'), 3000);
        check('Remove asks nothing: a hold with Undo, nothing sent, the tabs and groups kept, the project off the menu\'s list at once',
          [!!document.querySelector('.modal:not(.hidden)'), !!pillOf('Removing the project “web”').querySelector('.nb-undo'), deletes(), forgot, await listed(), S.pid], [false, true, [], [], 0, 'web']);
        pillOf('Removing the project “web”').querySelector('.nb-undo').click();
        await until(() => !pillOf('Removing the project “web”') || !pillOf('Removing the project “web”').querySelector('.nb-undo'), 3000);
        check('its Undo sends nothing, forgets nothing, and puts the project back on the list', [deletes(), forgot, await listed(), S.pid], [[], [], 1, 'web']);
        notifyutil.LIFE.hold = 50;
        await openProjectMenu(document.getElementById('projBtn'), false);
        const pressed = performance.now();
        removeRow().click();
        await until(() => deletes().length === 1 && S.pid === 'acme-12', 5000);
        check('the hold goes out on the page\'s hold time (50 ms here), not the server\'s 5 s', performance.now() - pressed < 4000, true);
        check('let go, the hold sends the one request, then lets go of its tabs and groups and opens the next project',
          [deletes(), forgot, PROJECTS.some(p => p.id === 'web'), S.pid], [['DELETE /api/projects?project=web'], ['web'], false, 'acme-12']);
        notifyutil.LIFE.hold = holdWas;
        CB.groups.forget = forgetWas;
        delete EXTRA_ROUTES['DELETE /api/projects'];
      }
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
