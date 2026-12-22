'use strict';
// segradioscases.js: the browser test of the segmented controls' hidden inputs (seg-radios), run in
// segradios.html on the app as it ships. Pull in latest main's strategies stay a segmented control
// with no radio painted behind them at rest, while the dialog reads its repos again (held), once it
// sent the pull into a session that works (the owner's screenshot), and in every state segguard.js
// puts each input through; every Settings section and every other dialog here has no hidden input
// that the one .seg-in rule does not keep hidden. Disabled, a control looks settled (seg-settled): its
// chosen option as it was, the others in the dialogs' disabled text and taking no pointer. It writes
// {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const G = () => window.SEGGUARD;

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.pullMain && CB.settings);

      // ---- Pull in latest main: held, settled, every state, and sent into a session that works
      await part(async () => {
        await until(() => CB.pullMain.applies(OV.P.a12) && $all('.cv-pull-n').some(n => !n.classList.contains('hidden') && n.textContent === '5'), 20000, 'the status bar reads ACME-12 5 commits behind origin/main');
        let release;
        MAIN.hold = new Promise(r => { release = r; });
        const asked = MAIN.asked;
        CB.pullMain.open(OV.P.a12);
        await until(() => $1('.modal.pm-dialog .pm-seg input') && MAIN.asked > asked, 5000, 'Pull in latest main opens on its last look and reads the repos again');
        const m = $1('.modal.pm-dialog');
        check('held while it reads the repos again, its strategies are off and no radio is painted behind them', [$all('.pm-seg input', m).every(i => i.disabled), G().shownNow(m)], [true, []]);
        check('held, its strategies look settled: the unchosen ones in the disabled text, taking no pointer, none showing one', G().unsettledNow(m), []);
        release();
        MAIN.hold = null;
        await until(() => $all('.pm-seg input', m).some(i => !i.disabled), 5000, 'the rows take their choices');
        const s = G().scan(m);
        check('its 6 strategy inputs are .seg-in, and none is painted checked, unchecked, focused, disabled or disabled and checked', [s.inputs, s.unmarked, s.shown], [6, [], []]);
        check('disabled, each strategy settles: chosen, it looks as it did; unchosen, it is in the disabled text and takes no pointer; none shows one', s.unsettled, []);
        const ok = $1('.row-btns .ok', m);
        await until(() => !ok.disabled, 5000, 'Pull in can send');
        ok.click();
        await until(() => /Sent to .* while it works/.test(($1('.rs-out', m) || {}).textContent || ''), 5000, 'it says the pull went into the session while it works');
        check('sent into a session that works: the strategies are off, and still no radio is painted behind "Rebase", "Merge" or "Skip"', [$all('.pm-seg input', m).every(i => i.disabled), G().shownNow(m)], [true, []]);
        const t = G().scan(m);
        check('sent, every state of every strategy input still paints none', t.shown, []);
        check('sent, the strategies look settled as the dialog left them: the chosen ones as they were, the others in the disabled text, taking no pointer', [G().unsettledNow(m), t.unsettled], [[], []]);
        $1('.row-btns .cancel', m).click();
        await until(() => !$1('.modal.pm-dialog:not(.mo-ghost)'), 5000, 'Pull in latest main closes');
      });

      // ---- every other dialog and every Settings section: no hidden input outside the one rule
      await part(async () => {
        const seen = [];
        for (const [name, open, sel] of [['Workspace settings', () => CB.settings.openWorkspace(OV.P.a12), '.modal.wm'], ['New ticket workspace', () => CB.dash.newTicketSession(), '.modal.dash-new']]) {
          open();
          await until(() => $1(sel), 5000, `${name} opens`);
          const m = $1(sel), s = G().scan(m);
          seen.push([name, s.unmarked, s.shown, s.unsettled]);
          ($1('.wm-x', m) || $1('.btn.cancel', m)).click();
          await until(() => !$1(`${sel}:not(.mo-ghost)`), 5000, `${name} closes`);
        }
        check('Workspace settings and New ticket workspace: no hidden input without .seg-in, none painted in any state', seen, [['Workspace settings', [], [], []], ['New ticket workspace', [], [], []]]);
      });
      await part(async () => {
        const seen = [];
        for (const sec of ['look', 'workspaces', 'layout', 'agents', 'connections', 'projects', 'advanced']) {
          CB.settings.open(sec);
          await until(() => $1('.set-page .set-body'), 5000, `Settings opens on ${sec}`);
          await sleep(50);
          const s = G().scan($1('.set-page'));
          if (s.unmarked.length || s.shown.length || s.unsettled.length) seen.push([sec, s.unmarked, s.shown, s.unsettled]);
        }
        CB.settings.close();
        check('every Settings section: no hidden input without .seg-in, none painted in any state (its segmented controls are buttons)', seen, []);
      });

      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
