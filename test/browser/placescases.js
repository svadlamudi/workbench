'use strict';
// placescases.js: the browser test of where a server job's Open lands (design/bg-work/SPEC.md round 6,
// CB.jobs.pane), run in places.html (run.mjs). Each record of a source (internal/tickets/mergejob.go,
// stackcheckjob.go, internal/walkthrough/walkjob.go) opens, from another workspace, its workspace on
// the pane tab that draws its job: a merge run on the PRs tab's Merge, its run's line in the head; a
// build check on Stacks, its strip running; a walkthrough on the Walkthrough tab, following its
// generation, of the space or of a group of its stack. A kind's next step runs once the workspace's
// project is the one loaded. Landed, the tab's own line for the job takes the arrival cue
// (CB.motion.spot), kept through the tab drawing it anew; none under reduced motion. An ended one
// lands there too, cued, and is seen; one with no workspace goes nowhere. The run asks for reduced
// motion, so the cases turn the helper's own reading off. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const q = (sel, root = document) => root.querySelector(sel);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const WEB = '/home/me/src/web';
  const active = () => { const w = CB.ws.active(); return w ? (w.stack ? w.stack.parent : w.path) : ''; };
  const subTab = () => { const on = q('[data-pp-tab][aria-selected="true"]'); return on ? on.dataset.ppTab : null; };
  // where is the workspace shown, once its project is the one loaded, and the pane tab its slot shows
  const where = tab => { const slot = CB.rp.slots.slotOf(tab), w = CB.ws.active(); return [w && w.pid === S.pid ? active() : 'loading', CB.rp.slots.visible(slot) ? CB.rp.slots.active(slot) : null]; };
  // spotted is the line shown for sel, and whether it holds the arrival cue; unspot ends every cue,
  // as its time running out would (the run's clock draws no frames)
  const shownOf = sel => [...document.querySelectorAll(sel)].find(el => el.offsetHeight > 0) || null;
  const cued = el => !!el && el.getAnimations().some(a => a.id === 'mo-spot');
  const spotted = sel => cued(shownOf(sel));
  const unspot = () => { for (const a of document.getAnimations()) if (a.id === 'mo-spot') a.finish(); };
  // openCued opens a record with the helper's motion on, for its cue; cuedDone ends the cue and gives
  // the run its reduced motion back, so nothing else animates on a clock that does not move
  const openCued = id => { CB.motion.reduced(false); CB.activity.open(id); };
  const cuedDone = () => { unspot(); CB.motion.reduced(null); };
  const MERGE = '.pp-merge .ps-head', CHECK = '.sk-check .bk-prog-line', WALK = '#wtStatus .wt-run-head';
  const now = Date.now();
  const rec = (id, name, state, extra = {}) => ({ id, kind: 'job', state, key: 'ACME-12', text: 'x', at: now - 40000, changed: now, seen: false, can: {},
    job: { name }, go: { label: 'Open', view: 'workspace', args: { path: STACK.SPACE } }, ...extra });
  // leave shows path's workspace on its Ticket tab, then goes away from it: an Open has to turn
  // the slot to its own tab
  async function leave(path) {
    CB.ws.open(path);
    await until(() => CB.ws.active().path === path && where('ticket')[0] !== 'loading', 10000, 'the workspace left shows');
    CB.panes.show('ticket', 'api');
    await until(() => where('ticket')[1] === 'ticket', 10000, 'its Ticket tab');
    await away();
  }
  async function away() {
    await CB.direct.toWorkspace(WEB);
    await until(() => where('prs')[0] === WEB, 10000, 'web shows');
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12');
      PL.records = [
        rec('am1', 'merge.run', 'waiting', { place: { view: 'prs', ref: 'ACME-12' }, text: 'Merging 1 PR in order', job: { name: 'merge.run', step: 'api#251: CI running', n: 0, of: 1 }, go: { label: 'Open PRs', view: 'workspace', args: { path: STACK.SPACE } } }),
        rec('ac1', 'stack.check', 'running', { place: { view: 'stacks', ref: 'ACME-12' }, text: 'Checking that each group builds', auto: true, can: { stop: true }, job: { name: 'stack.check', step: 'Building api in G2', n: 0, of: 2 } }),
        rec('aw1', 'walkthrough', 'running', { place: { view: 'walkthrough', ref: STACK.SPACE }, text: 'Writing its walkthrough', can: { stop: true }, job: { name: 'walkthrough', usually: 90000 } }),
        rec('aw2', 'walkthrough', 'running', { place: { view: 'walkthrough', ref: STACK.ROOT + '/G2' }, text: 'Writing its walkthrough', can: { stop: true }, job: { name: 'walkthrough', usually: 90000 }, go: { label: 'Open walkthrough', view: 'workspace', args: { path: STACK.ROOT + '/G2' } } }),
        rec('am0', 'merge.run', 'done', { place: { view: 'prs', ref: 'ACME-12' }, text: 'Merged 1 PR', ended: now - 1000, job: { name: 'merge.run', n: 1, of: 1 } }),
        rec('ax1', 'merge.run', 'done', { key: 'ACME-9', text: 'Merged 2 PRs', ended: now - 1000, go: undefined, job: { name: 'merge.run', n: 2, of: 2 } }),
      ];
      const base = await (await fetch('/api/stacks?ws=' + encodeURIComponent(STACK.SPACE))).json();
      window.STACK_ANSWER = { ...base, checkJob: PL.check };
      PL.rev++;
      CB.activity.refresh();
      await until(() => CB.activity.all().length === PL.records.length, 10000, 'the list holds the records');

      // the PRs tab left on Pull requests: the merge's Open turns it to Merge
      CB.panes.show('prs', 'api');
      await until(() => where('prs')[1] === 'prs' && !!q('[data-pp-tab]'), 10000, 'ACME-12\'s PRs tab');
      CB.prs.ship('open');
      await until(() => subTab() === 'prs', 5000, 'Pull requests');
      await away();
      openCued('am1');
      await until(() => where('prs')[1] === 'prs' && subTab() === 'merge' && /Merging/.test(words(q('.ps-head .ps-dim')) || '') && spotted(MERGE), 10000, 'the merge lands');
      check('a merge waiting on CI opens on ACME-12\'s PRs tab, on Merge, its run\'s line in the head taking the arrival cue',
        [where('prs'), subTab(), /^Merging 1 of 1 · started .*; Pause stops after the current PR$/.test(words(q('.ps-head .ps-dim'))), spotted(MERGE)], [[STACK.SPACE, 'prs'], 'merge', true, true]);
      cuedDone();

      await leave(STACK.SPACE);
      openCued('ac1');
      await until(() => where('stacks')[1] === 'stacks' && !!q('.sk-check') && /G2 api/.test(words(q('.sk-check .bk-prog-now')) || '') && spotted(CHECK), 10000, 'the check lands');
      check('a build check running opens on ACME-12\'s Stacks tab, its strip running and saying what builds, its line taking the arrival cue',
        [where('stacks'), q('.sk-check') && q('.sk-check').dataset.state, words(q('.sk-check .bk-prog-now')), spotted(CHECK)], [[STACK.SPACE, 'stacks'], 'running', 'Checking that each group builds · G2 api', true]);
      // the check moves on while the cue runs: the strip drawn anew keeps it
      const was = shownOf(CHECK);
      PL.feed[PL.check]({ type: 'step', data: { group: 'G2', repo: 'api', state: 'pass', cmd: 'go build ./...' } });
      PL.feed[PL.check]({ type: 'step', data: { group: 'G10', repo: 'api', state: 'run', cmd: 'go build ./...' } });
      await until(() => /G10 api/.test(words(q('.sk-check .bk-prog-now')) || ''), 10000, 'the strip moves on');
      check('the strip drawn anew while the cue runs keeps it on its line', [shownOf(CHECK) !== was, spotted(CHECK), cued(was)], [true, true, false]);
      cuedDone();

      await leave(STACK.SPACE);
      openCued('aw1');
      await until(() => where('walkthrough')[1] === 'walkthrough' && /Reading the workspace/.test(words(q('#wtStatus')) || '') && spotted(WALK), 10000, 'the walkthrough lands');
      check('a walkthrough being written opens on ACME-12\'s Walkthrough tab, following its generation, its run\'s line taking the arrival cue',
        [where('walkthrough'), /^Generating a walkthrough of ACME-12/.test(words(q('#wtStatus'))), /Reading the workspace$/.test(words(q('#wtStatus'))), spotted(WALK)], [[STACK.SPACE, 'walkthrough'], true, true, true]);
      cuedDone();

      // a walkthrough of a group of the stack opens on that group, the space's tab showing it
      await leave(STACK.ROOT + '/G2');
      openCued('aw2');
      await until(() => CB.ws.active().path === STACK.ROOT + '/G2' && where('walkthrough')[0] === STACK.SPACE && where('walkthrough')[1] === 'walkthrough' && spotted(WALK), 10000, 'the group\'s walkthrough lands');
      check('a walkthrough being written of a group of the stack opens on that group\'s Walkthrough tab, cued',
        [CB.ws.active().path, where('walkthrough'), spotted(WALK)], [STACK.ROOT + '/G2', [STACK.SPACE, 'walkthrough'], true]);
      cuedDone();

      // a kind's then runs once the workspace it lands on is the one loaded, its project too: on a
      // group of the stack, whose project loads after its tab switched
      let landed = null;
      CB.jobs.pane('test.landed', 'walkthrough', { then: () => { landed = [CB.ws.active().path, S.pid]; } });
      PL.records.push(rec('at1', 'test.landed', 'running', { go: { label: 'Open', view: 'workspace', args: { path: STACK.ROOT + '/G2' } } }));
      PL.rev++;
      CB.activity.refresh();
      await until(() => CB.activity.all().some(r => r.id === 'at1'), 10000, 'the list holds the record');
      await away();
      CB.activity.open('at1');
      await until(() => !!landed, 10000, 'it lands');
      check('a kind lands, and goes on, once the workspace\'s project is the one loaded', landed, [STACK.ROOT + '/G2', 'acme-12-stack-g2']);

      // from group G2 of its stack, shown: a record of the space lands on the space's own
      CB.ws.open(STACK.ROOT + '/G2');
      await until(() => CB.ws.active().path === STACK.ROOT + '/G2' && S.pid === 'acme-12-stack-g2', 10000, 'G2 shows');
      PL.acts = [];
      openCued('am0');
      // its Open marks it seen by its id; arriving in ACME-12 may ask for the key's records too
      // (CONTRACT 5), sent or skipped as the store's read stands then, so those are left out
      const byId = () => PL.acts.filter(a => a[1].ids).map(a => JSON.parse(JSON.stringify(a)));
      await until(() => where('prs')[1] === 'prs' && byId().length > 0 && spotted(MERGE), 10000, 'the ended merge lands');
      check('an ended merge opens there too, on the space\'s own PRs tab from the group its tab showed, its line cued, and is seen',
        [CB.ws.active().path, where('prs'), subTab(), spotted(MERGE), byId(), PL.records.find(r => r.id === 'am0').seen], [STACK.SPACE, [STACK.SPACE, 'prs'], 'merge', true, [['seen', { ids: ['am0'] }]], true]);
      cuedDone();

      {
        // a group of the space picked while an Open waits to land on the space's own is the user's: the
        // Open takes the tab back once and no more, and the group stays
        CB.ws.open(STACK.ROOT + '/G2');
        await until(() => CB.ws.active().path === STACK.ROOT + '/G2' && S.pid === 'acme-12-stack-g2', 10000, 'G2 shows');
        const setWas = CB.ws.setStack, backs = [];
        CB.ws.setStack = (group, ...rest) => {
          if (!group) { backs.push(rest[0]); if (backs.length === 1) queueMicrotask(() => setWas('G2', STACK.SPACE)); }
          return setWas(group, ...rest);
        };
        let landedOn;
        try { landedOn = await CB.direct.toPane(STACK.SPACE, 'prs'); } finally { CB.ws.setStack = setWas; }
        await sleep(300);
        check('a group picked while an Open waits stays: taken back once, no landing', [landedOn, backs, CB.ws.active().path], [false, [STACK.SPACE], STACK.ROOT + '/G2']);
        CB.ws.setStack('', STACK.SPACE);
        await until(() => CB.ws.active().path === STACK.SPACE && S.pid === 'acme-12', 10000, 'the space shows again');
      }

      // under reduced motion it lands with no cue
      await leave(STACK.SPACE);
      CB.motion.reduced(true);
      CB.activity.open('am1');
      await until(() => where('prs')[1] === 'prs' && subTab() === 'merge' && !!shownOf(MERGE), 10000, 'the merge lands again');
      await sleep(300);
      check('under reduced motion it lands with no cue', [where('prs'), spotted(MERGE)], [[STACK.SPACE, 'prs'], false]);

      await away();
      const went = CB.jobs.open('ax1');
      await sleep(300);
      check('a merge of a ticket with no workspace goes nowhere', [went, active()], [false, WEB]);
      check('the page threw no error', window.ERRORS || [], []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
