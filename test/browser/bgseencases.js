'use strict';
// bgseencases.js: a job's end once it was sent to the background, run in bgseen.html (CONTRACT 5,
// the bgseen ruling). A make (a Create workspace job) about the workspace shown, its dialog open,
// sent to the background with Run in background, then ended done while that workspace is still
// shown: its end is unseen, its pill shows and the bell lists it (in Ran without you: the bell's
// number counts only what needs you, w133g). The same make ending while its
// dialog is open is seen as it ends, no pill, the bell not counting it. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 10000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${typeof label === 'function' ? label() : label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const q = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  const bell = () => [...document.querySelectorAll('[data-bell]')].find(b => b.getClientRects().length && !b.closest('.hidden')) || null;
  const counted = () => words(bell() && bell().querySelector('.bell-n'));
  const pill = id => q(`#toast > .nb[data-id="end-${id}"]:not(.nb-gone)`);
  const dialog = () => q('.modal.dash-cw');
  // each change comes with a read of the list already on its way (forced: the race inTab waits out)
  const make = (id, path) => {
    CB.activity.refresh();
    const t = Date.now();
    FAKE.records.unshift({ id, kind: 'job', state: 'running', key: 'ACME-12', text: 'Making its workspace', place: { view: 'workspace', ref: path },
      at: t, changed: t, ended: 0, until: 0, seen: false, can: { undo: false, stop: false, retry: false }, job: { name: 'space.create', usually: 30000 } });
    FAKE.changed();
  };
  const end = (id, path) => {
    CB.activity.refresh();
    Object.assign(FAKE.find(id), { state: 'done', text: 'Made its workspace: 2 worktrees', ended: Date.now(), changed: Date.now(), go: { label: 'Open workspace', view: 'workspace', args: { path } } });
    FAKE.changed();
  };
  const seen = id => !!FAKE.find(id).seen;
  // inTab says the tab's own list has the record in that state: the fake tells every tab of a change,
  // and a read already on its way when it changed answers the list from before
  const inTab = (id, state) => CB.activity.all().some(r => r.id === id && r.state === state);

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12' && !!bell(), 20000, 'the app ready, ACME-12 shown');
      const here = CB.ws.active().path;

      await part(async () => {
        make('make-bg', here);
        await until(() => inTab('make-bg', 'running'), 3000, 'the make in the tab\'s list');
        CB.jobs.open('make-bg');
        await until(() => !!dialog() && /Run in background/.test(words(dialog())), 5000, 'the make\'s dialog, Run in background in it');
        [...dialog().querySelectorAll('.row-btns .btn')].find(b => words(b) === 'Run in background').click();
        await until(() => !dialog(), 3000, 'the dialog goes to the background');
        const before = counted();
        end('make-bg', here);
        await until(() => inTab('make-bg', 'done'), 3000, 'the end in the tab\'s list');
        await until(() => !!pill('make-bg'), 3000, false);
        await sleep(300);
        const ran = () => bellutil.rowsOf(bellutil.triage(CB.activity.sections()).routine).map(r => r.id);
        check('a make sent to the background that ends done with its workspace shown: unseen, its pill shows, the bell lists it in Ran without you; its number, of what needs you (w133g), stays',
          [S.pid, seen('make-bg'), !!pill('make-bg'), words(pill('make-bg') && pill('make-bg').querySelector('.nb-t')), ran().includes('make-bg'), before, counted()],
          ['acme-12', false, true, 'Made its workspace: 2 worktrees', true, before, before]);
        await CB.activity.seen(['make-bg']);
      });

      await part(async () => {
        make('make-fg', here);
        await until(() => inTab('make-fg', 'running'), 3000, 'the make in the tab\'s list');
        CB.jobs.open('make-fg');
        await until(() => !!dialog(), 5000, 'the make\'s dialog');
        const before = counted();
        end('make-fg', here);
        await until(() => inTab('make-fg', 'done'), 3000, 'the end in the tab\'s list');
        await until(() => seen('make-fg'), 3000, false);
        await sleep(300);
        check('the same make ending while its dialog is open is seen as it ends: no pill, the bell not counting it',
          [seen('make-fg'), !!pill('make-fg'), counted(), /Made its workspace: 2 worktrees/.test(words(dialog()))], [true, false, before, true]);
        const done = dialog() && [...dialog().querySelectorAll('.row-btns .btn')].find(b => words(b) === 'Done');
        if (done) done.click();
      });
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
