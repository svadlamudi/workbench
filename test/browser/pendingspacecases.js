'use strict';
// pendingspacecases.js: the browser test of a space being made (design/bg-work/SPEC.md 4: "the new
// space's rail entry appears with the spinner"; the owner's ruling of 2026-12-22 on a failure), run in
// pendingspace.html on activitystub.js's records: the rail's tile under New and the Tree's row above
// the workspaces, for a Create Workspace (space.create), an open (space.open) and a task start
// (task.start). While its job runs the spinner turns (the busy guard's rule: data-spins, in ink); a
// click brings its dialog back (CB.jobs.open); failed, it stays "Not made" with the failure mark and
// Retry; stopped, "Stopped" with no Retry; its ✕ forgets it; it goes once the inventory has the
// space's own row. In the 412 and 380 frames nothing in the rail is cut off. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const mouse = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const settle = () => sleep(120);
  const tile = id => $1(`#wsnav .rail-job[data-job="${id}"]`);
  const row = id => $1(`#wsnav .wn-making .wn-mrow[data-job="${id}"]`);
  const folded = () => CB.wsTree.folded();
  const setFolded = async on => { if (folded() !== on) CB.wsTree.toggle(); await until(() => folded() === on, 3000, on ? 'the rail' : 'the Tree'); await settle(); };
  // look is an entry as drawn: its words, whether its spinner turns (data-spins too), the failure mark
  const tileLook = t => t && [t.getAttribute('aria-label'), t.querySelector('.av-ini').textContent, !!t.querySelector('.ld-spin') && t.hasAttribute('data-spins'), !!t.querySelector('.av-badge.av-stop')];
  const rowLook = r => r && [r.querySelector('.wn-name').textContent, r.querySelector('.wn-step').textContent, !!r.querySelector('.ld-spin') && r.hasAttribute('data-spins'), !!r.querySelector('.st[data-st="fail"]'), !!r.querySelector('.wn-mretry'), (x => (!x ? false : x.disabled ? 'off' : true))(r.querySelector('.wn-close'))];
  // the ✕ of a space still being made keeps its place, off: 'off' (w127b)
  const guard = async root => (await BUSYGUARD.check(root)).out;

  const create = (id, k, extra = {}) => ACT.add({ id, key: k, text: `Making ${k}'s workspace`, can: { stop: true }, job: { name: 'space.create' }, ...extra });
  const open = (id, name, extra = {}) => ACT.add({ id, key: name, text: `Making ${name}`, job: { name: 'space.open' }, ...extra });
  const task = (id, title, extra = {}) => ACT.add({ id, text: `Making the task space for ${title}`, job: { name: 'task.start' }, ...extra });

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready');
      await until(() => folded(), 5000, 'the rail shown');
      const opened = [], realOpen = CB.jobs.open;
      CB.jobs.open = id => { opened.push(id); return true; };

      if (window.NARROW) {
        await part(async () => {
          ACT.reset();
          create('n1', 'KEY-7');
          open('n2', 'ask-docs', { state: 'failed', text: 'Not made: no such repo', ended: Date.now(), can: { retry: true } });
          await until(() => !!tile('n1') && !!tile('n2'), 3000, 'two tiles');
          check(`at ${NARROW}: the tiles of two spaces being made, nothing in the rail cut off, and the busy guard holds`, [NARROWGUARD.cut($1('#wsnav')), await guard($1('#wsnav .rail-jobs'))], [[], []]);
        });
      } else {
        await part(async () => {
          ACT.reset();
          await settle();
          create('c1', 'KEY-7');
          CB.draws.flush();
          check('the rail draws the tile in the flush after its record comes (cb:activity marks it)', !!tile('c1'), true);
          await until(() => !!tile('c1'), 3000, 'the create\'s tile');
          const t = tile('c1'), newTile = $1('#wsnav .rail-new');
          const inside = (a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return x.left >= y.left - 0.5 && x.right <= y.right + 0.5 && x.top >= y.top - 0.5 && x.bottom <= y.bottom + 0.5; };
          check('its spinner sits inside the tile, in its corner', inside(t.querySelector('.ld-spin'), t), true);
          check('a Create Workspace running: a tile under New, the ticket\'s number its label, its spinner turning (data-spins), no failure mark',
            [tileLook(t), !!newTile && newTile.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING ? 'after New' : 'elsewhere', t.dataset.tip], [['KEY-7: Being made', '7', true, false], 'after New', "KEY-7: Being made\nMaking KEY-7's workspace"]);
          check('the busy guard holds for the rail with a tile at work (data-spins, its spinner in ink)', await guard($1('#wsnav .rail-jobs')), []);
          mouse(tile('c1'));
          check('a click on the tile brings the job\'s dialog back (CB.jobs.open)', opened.splice(0), ['c1']);
          ACT.end('c1', 'failed', { text: 'Not made: the ticket CLI failed', can: { retry: true } });
          await until(() => tile('c1') && !!tile('c1').querySelector('.av-stop'), 3000, 'the failure mark');
          check('failed: the tile stays, "Not made", the failure mark, no spinner; the reason in its tooltip',
            [tileLook(tile('c1')), tile('c1').dataset.tip], [['KEY-7: Not made', '7', false, true], 'KEY-7: Not made\nNot made: the ticket CLI failed']);
          ACT.end('c1', 'stopped', { text: "Stopped: Making KEY-7's workspace", can: {} });
          await until(() => tile('c1') && !tile('c1').querySelector('.av-stop'), 3000, 'the stopped tile');
          check('stopped: the tile stays, "Stopped", no mark', tileLook(tile('c1')), ['KEY-7: Stopped', '7', false, false]);
        });

        // polish2 M4: a tile comes in and goes as the rail's avatars do (rail.js KEYED), not at once
        await part(async () => {
          ACT.reset();
          await settle();
          const M = CB.motion;
          const props = el => el.getAnimations().map(a => Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort().join(' '));
          const finish = () => document.getAnimations().forEach(a => { if (a.effect && a.effect.getTiming().iterations !== Infinity) a.finish(); });
          M.reduced(false);
          try {
            create('m1', 'KEY-8');
            CB.draws.flush();
            await until(() => !!tile('m1'), 3000, 'the tile');
            check('polish2 M4: a space being made\'s tile eases in (its opacity), as an avatar does', props(tile('m1')).some(k => k.includes('opacity')), true);
            finish();
            ACT.reset();
            CB.draws.flush();
            await until(() => !$1('#wsnav .rail-job:not(.mo-ghost)'), 3000, 'the tile gone');
            const ghost = $1('#wsnav .rail > .rail-job.mo-ghost[data-job="m1"]');
            check('polish2 M4: its tile, once the job is forgotten, leaves as a fading ghost in the rail, out of reach',
              [!!ghost, !!ghost && ghost.inert, !!ghost && props(ghost).some(k => k.includes('opacity'))], [true, true, true]);
          } finally { finish(); M.reduced(null); }
        });

        await part(async () => {
          ACT.reset();
          await setFolded(false);
          await settle();
          create('r1', 'KEY-7');
          CB.draws.flush();
          check('the Tree draws the row in the flush after its record comes (cb:activity marks it)', !!row('r1'), true);
          task('r2', 'Tidy up');
          await until(() => !!row('r1') && !!row('r2'), 3000, 'two rows');
          ACT.end('r2', 'stopped', { text: 'Stopped' });
          await until(() => row('r2') && !row('r2').querySelector('.ld-spin'), 3000, 'the task stopped');
          const rows = [...document.querySelectorAll('#wsnav .wn-making .wn-mrow')].map(r => r.dataset.job);
          check('the Tree: a row each above the workspaces, newest first; running: its spinner turning, "Being made", no Retry, its ✕ off',
            [rows, rowLook(row('r1')), $1('#wsnav .wn-making').compareDocumentPosition($1('#wsnav .wn-body')) & Node.DOCUMENT_POSITION_FOLLOWING ? 'above' : 'below'], [['r2', 'r1'], ['KEY-7', 'Being made', true, false, false, 'off'], 'above']);
          check('a stopped task start: its title, "Stopped", no Retry (its record offers none), its ✕', rowLook(row('r2')), ['Tidy up', 'Stopped', false, false, false, true]);
          check('the busy guard holds for the Tree with a row at work', await guard($1('#wsnav .wn-making')), []);
          mouse(row('r1'));
          await settle();
          row('r2').focus();
          key(row('r2'), 'Enter');
          check('a click on a row, or Enter on it, brings the job\'s dialog back', opened.splice(0), ['r1', 'r2']);
          ACT.end('r1', 'failed', { text: 'Not made: the ticket CLI failed', can: { retry: true } });
          await until(() => row('r1') && !!row('r1').querySelector('.wn-mretry'), 3000, 'Retry');
          check('failed: "Not made", the failure mark in the dot\'s place, Retry and its ✕; its reason in the tooltip',
            [rowLook(row('r1')), row('r1').title], [['KEY-7', 'Not made', false, true, true, true], 'Not made: the ticket CLI failed']);
          mouse(row('r1').querySelector('.wn-mretry'));
          await until(() => row('r1') && !!row('r1').querySelector('.ld-spin'), 3000, 'running again');
          check('Retry reruns it in place: the job retried, its row turning again, no dialog opened', [ACT.calls.filter(c => c[0] === 'retry'), rowLook(row('r1')), opened.splice(0)], [[['retry', 'r1']], ['KEY-7', 'Being made', true, false, false, 'off'], []]);
          mouse(row('r2').querySelector('.wn-close'));
          await until(() => !row('r2'), 3000, 'the stopped row gone');
          check('its ✕ forgets the record, and the row goes', [ACT.calls.filter(c => c[0] === 'forget'), !!row('r2'), opened.splice(0)], [[['forget', ['r2']]], false, []]);
          ACT.end('r1', 'failed', { text: 'Not made', can: { retry: true } });
          await until(() => row('r1') && !row('r1').querySelector('.ld-spin'), 3000, 'failed again');
          row('r1').focus();
          key(row('r1'), 'Delete');
          await until(() => !row('r1'), 3000, 'Delete forgets');
          check('Delete on an ended row forgets it too; with none left the rows\' box hides', [ACT.calls.filter(c => c[0] === 'forget').length, $1('#wsnav .wn-making').classList.contains('hidden')], [2, true]);
        });

        await part(async () => {
          ACT.reset();
          let items = [];
          CB.inventory.addSource('pend', () => ({ items, asks: [] }));
          open('o1', 'ask-docs');
          await until(() => !!row('o1'), 3000, 'the open\'s row');
          items = [{ path: OV.SPACES + '/ask-docs', kind: 'nt', key: 'ask-docs', name: 'ask-docs', title: 'Ask about the docs' }];
          CB.inventory.refresh();
          await until(() => !row('o1'), 3000, 'the row gone');
          check('the space\'s own row in the inventory: the entry goes, while its job still runs', [!!row('o1'), !!$1(`#wsnav .wn-body [data-path="${OV.SPACES}/ask-docs"]`)], [false, true]);
          open('o2', 'ask-docs', { text: 'Updating ask-docs' });
          await settle();
          check('an open that updates a space there already gives no entry: its own row is there', !!row('o2'), false);
          task('t1', 'Tidy up');
          await until(() => !!row('t1'), 3000, 'the task\'s row');
          items = [...items, { path: OV.SPACES + '/task-tidy-up', kind: 'nt', key: 'task-tidy-up', name: 'task-tidy-up', title: 'Tidy up' }];
          ACT.end('t1', 'done', { text: 'Made the task space task-tidy-up', go: { label: 'Open workspace', view: 'workspace', args: { path: OV.SPACES + '/task-tidy-up' } } });
          CB.inventory.refresh();
          await until(() => !row('t1'), 3000, 'the task\'s row gone');
          check('a task start done: its row goes once the inventory has the space at its Open\'s path', !!row('t1'), false);
          CB.inventory.addSource('pend', () => ({ items: [], asks: [] }));
          CB.inventory.refresh();
        });

        await part(async () => {
          // the job's real dialog: an open's, failed, brought back from its row
          ACT.reset();
          CB.jobs.open = realOpen;
          open('d1', 'ask-gone', { state: 'failed', text: 'Not made: no such repo', ended: Date.now(), can: { retry: true } });
          await until(() => !!row('d1'), 3000, 'the failed row');
          mouse(row('d1'));
          await until(() => !!$1('.modal'), 3000, 'its dialog');
          const m = $1('.modal');
          check('a click on a failed open\'s row brings its dialog back as it ended: its words, Try again', [m.textContent.includes('Not made: no such repo'), [...m.querySelectorAll('button')].some(b => b.textContent.trim().startsWith('Try again'))], [true, true]);
          key(m, 'Escape');
          await until(() => !$1('.modal'), 3000, 'the dialog closed');
          await setFolded(true);
        });
      }
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
