'use strict';
// hiddenbtnscases.js: the browser test of "disable, don't hide" (w127b), run in hiddenbtns.html on
// overviewstub.js's four workspaces (ACME-12 shown, its agent waiting on you), setupstub.js's Setup
// and activitystub.js's records. Each control that a state used to take away is drawn in that state
// and found in its place: shown, disabled, its reason in its tooltip (or its status as its label);
// a click on it, and a click on a part of it that bubbles to the handler, does nothing and sends
// nothing (no request but a GET, nothing opened, nothing switched). The controls: the status bar's
// Copy link and the Changes pane's file arrows and Mark with no file open, the right strip's tools
// with nothing in them, the header's Pause with no agent working, the rail card's Open on the
// workspace on screen ("Showing") and Open beside with no live terminal, the ⌘K jump's foot keys of a
// workspace with nothing to run, the Alt+Tab switcher's Run it, the strip's "None parked" and its
// list of every tab while they all fit, the bell's "Can't stop" and ✕ on a job at work, a job line's
// "Can't stop", the Tree's ✕ of a space being made, Settings' Reset all with nothing overridden,
// Setup's Back on its first step, Skip on its last and "Installed" where a tool is there, the
// composer's Open its terminal with no session, a wait screen's Show terminal with no terminal yet
// and Resume with no conversation, and the Board's Stopped chip at 0 and the drawer's acts of a
// ticket at work (To Do's + under a search is boardcases'; the menus' off rows are their pages').
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async (name, fn) => { try { await fn(); } catch (err) { check(`${name}: no error`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = (s, root = document) => root.querySelector(s);
  const $all = (s, root = document) => [...root.querySelectorAll(s)];
  const settle = () => sleep(120);
  const words = el => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');

  // sends counts the requests that would change something: any but a GET
  let sends = 0;
  const inner = window.fetch;
  window.fetch = (url, opts = {}) => { if (String(opts.method || 'GET').toUpperCase() !== 'GET') sends++; return inner(url, opts); };

  // held is a control as the rule wants it seen: there, shown, off, why (its tooltip: a strip
  // button's data-tip, else its title) and its label
  function held(el) {
    if (!el) return { there: false };
    const shown = el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('.hidden');
    return { there: true, shown, off: !!el.disabled || el.getAttribute('aria-disabled') === 'true', why: el.getAttribute('data-why') || el.getAttribute('data-tip') || el.getAttribute('title') || '', label: words(el) };
  }
  const want = (why, label) => ({ there: true, shown: true, off: true, why, ...(label === undefined ? {} : { label }) });
  const pick = (h, label) => (label === undefined ? (({ label: _l, ...rest }) => rest)(h) : h);
  // state is what a click could change: requests sent, the place shown, the workspace, the strip's
  // pressed tool, a dialog, a menu, the bell's list, the jump, the switcher, the Setup step
  const state = () => JSON.stringify([sends, location.hash, CB.ws.current(), $all('#rstrip .vs-btn.active, #rstrip .vs-btn[aria-pressed="true"]').map(b => b.dataset.rtool), $all('.modal').length,
    !!(CB.menu && CB.menu.isOpen && CB.menu.isOpen()), !!(CB.bell && CB.bell.isOpen()), !!(CB.wsJump && CB.wsJump.isOpen()), CB.wsSwitch && CB.wsSwitch.view() && CB.wsSwitch.view().pick,
    $1('#setupWiz') ? $1('#setupWiz').dataset.step : '', $1('#dash') ? $1('#dash').classList.contains('hidden') : null, ACT.calls.length]);
  // quiet clicks a control, then a part of it (its icon or words) whose click bubbles to the handler,
  // mousedown too where a handler takes that, and answers whether anything changed
  async function quiet(el) {
    const before = state();
    el.click();
    const inside = el.firstElementChild || el;
    for (const type of ['mousedown', 'click']) inside.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }));
    await settle();
    return state() === before;
  }
  // sees checks a control held off; hover: one its row shows on hover alone, as it always did
  async function sees(label, el, why, label2, { hover = false } = {}) {
    const h = held(el);
    if (hover && h.there) h.shown = true;
    check(`${label}: in its place, off, "${why}"${label2 !== undefined ? `, labelled "${label2}"` : ''}${hover ? ' (shown on its row\'s hover)' : ''}`, pick(h, label2), want(why, label2));
    if (h.there) check(`${label}: a click on it, and on its icon or words, does nothing and sends nothing`, await quiet(el), true);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready');
      await settle();
      const P = OV.P;

      await part('status bar and editor', async () => {
        // the page opens no file: Copy link has none to link to, and no file has changes
        check('the page opens no file (the cases below are of that state)', !!activeFile(), false);
        updateLinkButton();
        await sees('Copy link with no file open', $1('#sbLink'), 'Open a file to copy a link to its lines');
        // compared with a base, no file changed: the change group shows (with no base it is not there at all, a capability)
        const serve = window.fetch;
        window.fetch = (url, opts) => /\/api\/changes$/.test(new URL(String(url), 'http://workbench.test').pathname)
          ? Promise.resolve(new Response(JSON.stringify({ base: 'main', files: [], deleted: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
          : serve(url, opts);
        await loadChanges();
        updateChangePos();
        CB.panes.show('changes', 'api');
        // the file's stepper shows in a medium pane (changespane.css folds it in the narrow, short and wide ones)
        const sizes = (0, eval)('want'); // app.js's asked widths (this file's own want is its expectations)
        const leftWas = sizes.left;
        sizes.left = 560;
        layoutSizes('left');
        await until(() => !$1('.cv-nav[data-nobase]') && $1('#chgFile').getClientRects().length > 0, 5000, 'the Changes pane\'s file stepper');
        await settle();
        const pos = held($1('#chgFilePos'));
        check('no file open: the Changes pane\'s file stepper keeps its place, its count "-"', [held($1('#chgFile')).shown, pos.label, pos.why], [true, '-', 'No file open']);
        await sees('Previous change in this file, no file open', $1('#chgFileUp'), 'No file open');
        await sees('Next change in this file, no file open', $1('#chgFileDown'), 'No file open');
        await sees('Mark reviewed, no file open', $1('#chgMark'), 'No file open');
        window.fetch = serve;
        await loadChanges();
        updateChangePos();
        sizes.left = leftWas;
        layoutSizes('left');
        CB.panes.show('project', 'api');
        await settle();
      });

      await part('right strip', async () => {
        const WHY = { prs: 'No pull requests in this workspace', plan: 'No plan for this ticket yet', artifacts: 'No QA captures or report yet', rounds: 'No review rounds yet', stacks: 'No stack for this ticket' };
        const off = Object.keys(WHY).filter(id => !rightOffered(id));
        check('ACME-12 has tools with nothing in them yet (the cases below are of something)', off.length > 0, true);
        for (const id of Object.keys(WHY)) {
          const b = $1(`#rstrip [data-rtool="${id}"]`);
          if (off.includes(id)) {
            const h = held(b);
            check(`the strip's ${id} with nothing in it: in its place, off, its tip ending in "${WHY[id]}"`, [h.there, h.shown, h.off, !!b && (b.getAttribute('data-tip') || '').endsWith('\n' + WHY[id])], [true, true, true, true]);
            if (h.there) check(`the strip's ${id}, off: a click on it and on its icon does nothing`, await quiet(b), true);
          } else check(`the strip's ${id}, with something in it: on`, [held(b).shown, held(b).off], [true, false]);
        }
      });

      await part('header Pause', async () => {
        await until(() => $1('#wshead .wh-name, #wshead .wh-key, #wshead .wh-title'), 5000, 'the header drawn');
        await sees('the header\'s Pause, its agent waiting on you', $1('#wshead [data-wh="pause"]'), 'Not running');
      });

      await part('rail card', async () => {
        // its chip carrying no action of its own, so the card offers Open (a chip that goes says Open itself)
        const afar = chiputil.afar;
        chiputil.afar = (c, it) => ({ ...afar(c, it), action: null });
        const box = document.createElement('div');
        try { box.innerHTML = CB.railPreview.html(CB.inventory.get(P.a12)); } finally { chiputil.afar = afar; }
        const open = $1('[data-rpv="open"]', box);
        check('the rail card of the workspace on screen: Open keeps its place, "Showing", off', open ? [open.disabled, open.textContent.trim(), open.title] : null, [true, 'Showing', 'It is the workspace on screen']);
        const why = CB.railPreview.besideOff ? CB.railPreview.besideOff(P.a14) : 'none';
        const box14 = document.createElement('div');
        box14.innerHTML = CB.railPreview.html(CB.inventory.get(P.a14));
        const beside = $1('[data-rpv="beside"]', box14);
        check('the rail card of ACME-14, no live agent terminal: Open beside, off with why (none where nothing can show beside)', why === null ? !beside : beside ? [beside.disabled, beside.title] : null, why === null ? true : [true, 'No live agent terminal to show beside']);
      });

      await part('⌘K jump', async () => {
        CB.wsJump.open();
        await until(() => $1('.wsj-foot [data-wsj="open"]'), 5000, 'the jump\'s foot');
        await settle();
        const foot = () => $1('.wsj-foot');
        // a workspace with nothing to run from here selected (its foot's ⌥↵ off, or not there before w127b)
        const input = $1('.modal.wsj .wsj-q'), base = p => String(p || '').split('/').pop(), act = () => $1('[data-wsj="act"]', foot());
        for (let i = 0; i < 6 && act() && !act().disabled; i++) { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true })); await settle(); }
        const at = base(CB.wsJump.selected());
        check('the jump selects a workspace with nothing to run from here (the cases below are of it)', ['ACME-14', 'nt-tidy-docs', 'web'].includes(at) || at, true);
        await sees(`the jump's Run it on ${at}`, act(), 'Nothing to run for it from here: open it');
        await sees(`the jump's → into ${at}'s preview`, $1('[data-wsj="drill"]', foot()), 'No changed files or PRs to step into');
        await sees(`the jump's Open beside on ${at}, no live agent terminal`, $1('[data-wsj="beside"]', foot()), 'No live agent terminal to show beside');
        CB.wsJump.close();
        await until(() => !CB.wsJump.isOpen(), 3000, 'the jump closed');
      });

      await part('Alt+Tab switcher', async () => {
        CB.wsSwitch.show(1);
        await until(() => !$1('#wsswitch').classList.contains('hidden'), 3000, 'the switcher drawn');
        // pick ACME-14, its agent not started: nothing for A to run there
        const names = $all('#wsswitch .sw-t .sw-kt').map(n => n.textContent), at = names.indexOf('ACME-14');
        document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit' + (at + 1), key: String(at + 1), bubbles: true, cancelable: true, altKey: true }));
        await until(() => ($1('#wsswitch .sw-t.on .sw-kt') || {}).textContent === 'ACME-14', 3000, 'ACME-14 picked');
        await settle();
        const run = $1('#wsswitch .sw-acts [data-sw="act"]');
        check('the switcher\'s caption keeps Run it for the picked workspace', !!run, true);
        if (run && run.getAttribute('aria-disabled') === 'true') {
          check('the switcher\'s Run it, nothing to run: says why', run.title, 'Nothing to run from here: open it');
          check('the switcher\'s Run it, off: a press does nothing', await quiet(run), true);
        }
        CB.wsSwitch.hide();
        await until(() => !CB.wsSwitch.view(), 3000, 'the switcher gone');
      });

      await part('workspace strip', async () => {
        const navWas = CB.ws.nav();
        CB.ws.setNav('tabs');
        await until(() => CB.ws.nav() === 'tabs' && $1('#app').classList.contains('nav-tabs'), 3000, 'the tabs\' strip');
        await settle();
        await sees('the strip\'s parked button with none parked', $1('#wsbar .ws-parked'), 'No parked workspaces', 'None parked');
        const more = $1('#wsbar .ws-more');
        const strip = $1('#wsbar .ws-tabs');
        if (strip.scrollWidth <= strip.clientWidth) await sees('the strip\'s list of every tab, all of them fitting', more, 'Every tab fits in the strip');
        else check('the strip\'s list of every tab: the four tabs fit at this width', 'overflowing', 'fitting');
        CB.ws.setNav(navWas);
        await settle();
      });

      await part('bell and job lines', async () => {
        ACT.add({ id: 'hb-run', key: 'ACME-12', text: 'Making its workspace', place: { view: 'workspace', ref: P.a12 }, can: {} });
        CB.bell.open();
        await until(() => $1('#bellPop .bl-row[data-id="hb-run"]'), 3000, 'the job\'s row');
        await settle();
        const row = $1('#bellPop .bl-row[data-id="hb-run"]');
        await sees('the bell\'s row of a job at a step that cannot stop: Stop', $1('.bl-act[data-a="stop"]', row), 'It can\'t be stopped now', 'Can\'t stop');
        await sees('the bell\'s row of a job at work: its ✕', $1('.bl-x', $1('#bellPop .bl-row[data-id="hb-run"]')), 'Still going: clear it once it ends');
        CB.bell.close();
        const line = document.createElement('div');
        document.body.appendChild(line);
        let ran = 0;
        const j = CB.load.job(line, { what: 'Making its workspace', cancel: { label: 'Can\'t stop', off: 'It can\'t be stopped now', run: () => ran++ } });
        await sees('a job line\'s Stop at a step that cannot stop', $1('.ld-cancel', line), 'It can\'t be stopped now', 'Can\'t stop');
        check('a job line\'s Can\'t stop ran nothing', ran, 0);
        j.end();
        line.remove();
      });

      await part('Tree: a space being made', async () => {
        if (CB.wsTree.folded()) CB.wsTree.toggle();
        await until(() => !CB.wsTree.folded(), 3000, 'the Tree unfolded');
        ACT.add({ id: 'hb-make', key: 'ACME-77', text: 'Making ACME-77\'s workspace', can: { stop: true }, job: { name: 'space.create' } });
        await until(() => $1('#wsnav .wn-making .wn-mrow[data-job="hb-make"]'), 3000, 'the row of the space being made');
        await sees('the Tree\'s row of a space being made: its ✕', $1('#wsnav .wn-mrow[data-job="hb-make"] .wn-close'), 'Still being made: forget it once it ends', undefined, { hover: true });
        ACT.reset();
        await settle();
      });

      await part('Settings', async () => {
        CB.settings.open();
        await until(() => $1('.set-page .set-row'), 5000, 'Settings drawn');
        await settle();
        const reset = $1('.set-page .set-link[data-reset-all]');
        if (reset) await sees('Settings\' Reset all with no workspace overriding', reset, 'No workspace overrides this');
        else check('Settings has a setting a workspace may override, its Reset all in its place', 'none', 'Reset all');
        const file = $1('.set-page .set-file');
        check('Settings\' file path: shown, on once known', [held(file).shown, file.disabled === !file.dataset.path], [true, true]);
        CB.settings.close();
        await settle();
      });

      await part('Setup', async () => {
        CB.setup.open(null);
        await until(() => $1('.sw-back') && $1('.sw-found'), 5000, 'Setup\'s first step');
        await settle();
        await sees('Setup\'s Back on its first step', $1('.sw-back'), 'This is the first step');
        const git = $1('.sw-found[data-id="git"] .sw-done');
        await sees('Setup\'s git row, git found: the fix\'s place', git, 'Nothing to do: it is installed', 'Installed');
        for (let i = 0; i < 8 && !$1('.sw-next').textContent.startsWith('Save'); i++) { $1('.sw-next').click(); await settle(); }
        await sees('Setup\'s Skip on its last step', $1('.sw-skip'), 'This is the last step');
        CB.setup.close();
        await until(() => !CB.setup.isOpen(), 3000, 'Setup closed');
      });

      await part('composer', async () => {
        CB.ws.open(P.a14);
        await until(() => S.pid === 'acme-14' && $1('#wshead:not(.hidden) .wh-key'), 10000, 'ACME-14 shows');
        CB.wsHeader.message(P.a14, 'Run QA again on the current code of ACME-14.');
        await until(() => $1('#wshead .crew-compose'), 5000, 'the composer');
        await settle();
        await sees('the composer\'s Open its terminal, no agent session in the workspace', $1('#wshead .crew-compose [data-cc="terminal"]'), 'No agent session in this workspace');
        const cancel = $1('#wshead .crew-compose [data-cc="cancel"]');
        if (cancel) cancel.click();
        await until(() => !$1('#wshead .crew-compose'), 5000, 'the composer closed');
        CB.ws.open(P.a12);
        await until(() => S.pid === 'acme-12', 10000, 'back at ACME-12');
        await settle();
      });

      await part('wait screen', async () => {
        // a ticket's workspace still to be made, its session as each case sets it on the board
        const path = OV.SPACES + '/ACME-30', serve = window.fetch;
        let sess = null;
        window.fetch = async (url, opts) => {
          const r = await serve(url, opts);
          if (new URL(String(url), 'http://workbench.test').pathname !== '/api/dashboard' || String((opts && opts.method) || 'GET').toUpperCase() !== 'GET') return r;
          const d = await r.json();
          d.tickets = [...(d.tickets || []), { key: 'ACME-30', title: 'Export the audit trail', type: 'Story', status: 'implementing', column: 'in-progress', lastActivity: new Date().toISOString(), repos: [] }];
          if (sess) d.sessions = [...(d.sessions || []), sess];
          return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };
        const btn = act => $1(`#wsWait .ws-wait-btns [data-act="${act}"]`);
        try {
          sess = { id: 's30', agent: 'claude', ticket: 'ACME-30', state: 'working', lastActive: new Date().toISOString() };
          await CB.dash.refresh();
          CB.ws.openTicket('ACME-30', path);
          await until(() => btn('close'), 8000, 'the wait screen of a workspace being made');
          await settle();
          await sees('the wait screen\'s Show terminal, its session with no terminal yet', btn('terminal'), 'No terminal yet');
          sess = { id: 's30', agent: 'claude', ticket: 'ACME-30', state: 'exited', tmux: { session: 'ACME-30-claude', ticket: 'ACME-30', role: 'ticket', dead: true, deadTime: Math.floor(Date.now() / 1000), exitStatus: 1 } };
          await CB.dash.refresh();
          await until(() => btn('restart'), 8000, 'the wait screen of a session that exited');
          await settle();
          await sees('the wait screen\'s Resume, a session that never started a conversation', btn('resume'), 'It never started a conversation: nothing to resume');
        } finally {
          CB.ws.close(path);
          window.fetch = serve;
          await CB.dash.refresh();
          if (CB.ws.current() !== P.a12) CB.ws.open(P.a12);
          await until(() => CB.ws.current() === P.a12 && !$1('#wsWait'), 5000, 'back at ACME-12');
          await settle();
        }
      });

      await part('Board', async () => {
        CB.dash.show();
        CB.dash.setView('board');
        await until(() => $1('#dash .bd-chip[data-state="working"]'), 5000, 'the Board\'s chips');
        await settle();
        await sees('the Board\'s Stopped chip, no card stopped', $1('#dash .bd-chip[data-state="stopped"]'), 'No card is stopped');
        // To Do's + while a search narrows the Board: boardcases (its fixture has To Do cards)
        CB.dash.details('ACME-12');
        await until(() => $1('.dd:not(.hidden) .dd-acts'), 5000, 'ACME-12\'s drawer');
        await settle();
        const acts = $1('.dd:not(.hidden) .dd-acts');
        await sees('ACME-12\'s drawer at work: Review', $1('[data-act="review"]', acts), 'Only once it awaits review');
        if (P_TOOL()) {
          await sees('ACME-12\'s drawer at work: Commit & open draft PRs…', $1('[data-act="submit"]', acts), 'Only once it awaits review');
          await sees('ACME-12\'s drawer at work: Clean up…', $1('[data-act="clean"]', acts), 'Only once it is done or merged');
        }
        const close = $1('.dd:not(.hidden) .dd-close');
        if (close) close.click();
        CB.dash.hide();
        await settle();
      });

      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
  function P_TOOL() { return wbprofile.feature('ticketTool'); }
})();
