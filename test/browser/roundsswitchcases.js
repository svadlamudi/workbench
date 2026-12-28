'use strict';
// roundsswitchcases.js: the browser test of Rounds across workspace switches, run in roundsswitch.html
// on the app as it ships, in a frame 1440 x 900 the page opens of itself and in run.mjs's 412 and 380
// frames (narrow.js). ACME-12's review has rounds, ACME-9's nothing. Rounds is shown at ACME-12; a
// switch to ACME-9 and back is read at the switch (the strip as the workspace's tab shows, before its
// project has loaded) and once the project has: the strip offers Rounds at both from the first (w127e:
// an empty Rounds offers Open Comments, so it is never hidden by state), ACME-9's not open, and
// ACME-12's Rounds comes back open and stays, its place kept with it open. Its review emptied, Rounds
// stays open on its empty pane, Open Comments on, the place kept open as the user left it, and it
// shows again as the workspace is entered once its review has rounds again. A workspace entered the
// first time, its place kept with Rounds open by a session before, keeps it open while its review is
// read, not yet known to have nothing. o-home's W124 walk found
// Rounds closed by a switch and kept closed, at every width: the review read the workspace left
// (w125b). It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const RUNS = [[1440, 900]];
  const outer = !!window.OUTER;
  const W = window.NARROW || innerWidth;
  const check = (label, got, want) => OUT.cases.push({ label: `w125b at ${W}: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const q = s => document.querySelector(s);

  // what shows of Rounds: its strip button offered, its pane shown in its slot
  const slot = () => (CB.dock && typeof CB.dock.slotOf === 'function' && CB.dock.slotOf('rounds')) || 'right';
  // offered: on; a workspace with no rounds keeps the button in its place, off (w127b)
  const button = () => { const b = q('#rstrip [data-rtool="rounds"]'); return !!b && !b.classList.contains('hidden') && !b.disabled; };
  const open = () => CB.panes.active(slot()) === 'rounds';
  const look = () => ({ button: button(), open: open() });
  // kept is how ACME-12's place keeps its right slot (localStorage, rp.places)
  const keptAt = path => { const p = (JSON.parse(localStorage.getItem('cb.rp.places') || '{}') || {})['ws:' + path]; return p ? { tab: p[slot()].tab, shown: p[slot()].shown } : null; };
  const kept = () => keptAt(ROUNDS.SPACE);
  const settle = async pid => { await until(() => S.pid === pid && !!CB.reviews.state(CB.reviews.workspace()), 10000, `${pid} is loaded`); await sleep(400); frame(); };
  // enter switches to a workspace as its tab does and reads the strip and the pane at once: the
  // workspace's tab shows, its project still on its way
  const enter = path => { CB.ws.open(path); frame(); return { ...look(), pidThen: S.pid === PROJECTS.find(p => p.path === path).id ? 'loaded' : 'on its way' }; };

  async function inner() {
    const { SPACE } = ROUNDS;
    await until(() => window.READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE), 30000, 'the app is ready at ACME-12');
    CB.panes.show('rounds', 'test');
    await until(() => open() && button(), 10000, 'Rounds shows at ACME-12');
    check('Rounds shows at ACME-12, its strip button offered', look(), { button: true, open: true });

    const away = enter(OTHER);
    check('switched to ACME-9 (no review): at once, its strip offers Rounds, not open (w127e)', away, { button: true, open: false, pidThen: 'on its way' });
    await settle('acme-9');
    check('at ACME-9 loaded: the Rounds button offered, Rounds not open', look(), { button: true, open: false });

    const back = enter(SPACE);
    check('back at ACME-12: at once, Rounds is open again and offered', back, { button: true, open: true, pidThen: 'on its way' });
    await settle('acme-12');
    check('at ACME-12 loaded: Rounds stays open, its place kept with it open', [look(), kept()], [{ button: true, open: true }, { tab: 'rounds', shown: true }]);

    // ---- its review emptied, Rounds stays: its empty pane offers Open Comments (w127e)
    const was = { comments: REVIEW.comments, rounds: REVIEW.rounds };
    REVIEW.comments = []; REVIEW.rounds = [];
    await CB.reviews.load(SPACE).catch(() => {});
    const empty = () => q('#rpRounds .pa-empty');
    await until(() => !!empty(), 5000, 'Rounds shows its empty pane as the review empties');
    check('its review emptied: Rounds stays open on its empty pane, Open Comments on, and the place keeps it open, as the user left it',
      [look(), kept(), (empty().querySelector('.eh') || {}).textContent, [...empty().querySelectorAll('.tp-btns .tp-btn')].map(b => [b.textContent.trim(), b.disabled])],
      [{ button: true, open: true }, { tab: 'rounds', shown: true }, 'No rounds yet', [['Open Comments', false]]]);
    Object.assign(REVIEW, was);
    await CB.reviews.load(SPACE).catch(() => {});
    await until(() => button(), 5000, 'the button is offered again');
    enter(OTHER);
    await settle('acme-9');
    const again = enter(SPACE);
    await settle('acme-12');
    check('its review has rounds again: left and entered, ACME-12 shows Rounds open', [again, look()], [{ button: true, open: true, pidThen: 'on its way' }, { button: true, open: true }]);

    // ---- a workspace entered the first time this session, its place kept with Rounds open
    const first = enter(LATER);
    const unread = !CB.reviews.state(LATER);
    await settle('acme-7');
    check('ACME-7, entered first, its review not read yet: Rounds its place kept open stays open, offered once its review is read',
      [unread, first.open, look(), keptAt(LATER)], [true, true, { button: true, open: true }, { tab: 'rounds', shown: true }]);
  }

  // outer runs the page again in a frame of each size of RUNS and gathers what each wrote
  async function framed() {
    for (const [w, h] of RUNS) {
      const f = document.createElement('iframe');
      f.style.cssText = `position:fixed;left:0;top:0;border:0;width:${w}px;height:${h}px;z-index:9999`;
      const got = new Promise(done => {
        const on = e => { if (e.source === f.contentWindow && e.data && e.data.rsOut) { removeEventListener('message', on); done(e.data.rsOut); } };
        addEventListener('message', on);
        setTimeout(() => done({ cases: [], error: `the ${w} x ${h} frame wrote nothing in 90s` }), 90000);
      });
      f.src = location.href.split('#')[0] + `#${w}x${h}`;
      document.body.appendChild(f);
      const r = await got;
      OUT.cases.push(...r.cases);
      if (r.error) OUT.error = [OUT.error, `${w} x ${h}: ${r.error}`].filter(Boolean).join('\n');
      f.remove();
    }
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      if (outer) await framed(); else await inner();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    if (location.hash) window.parent.postMessage({ rsOut: OUT }, '*');
    else document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
