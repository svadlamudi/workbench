'use strict';
// loadcases.js: the browser test of the loading standard's shared marks (design/loading), run in
// load.html on the app as it ships: the spinner on a button at work (busy.js: BUSY_SHOW, BUSY_MIN),
// the bar (load.js: BAR.after, BAR.min, BAR.fade), a long job's line (load.js job: JOB.clockAfter,
// the meter), the skeleton, their reduced-motion forms (run.mjs runs Chrome under reduced motion),
// and that none of the marks they replace is left in a sheet. Each timing is read off the clock as the
// mark changes (a MutationObserver's record), never off a sleep. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const near = (a, b) => Math.abs(a - b) < 0.5;
  // atLeast(took, ms): took is ms or more, as the page's clock can tell: Chrome reads performance.now
  // to 0.1 ms with a jitter of its own, so two readings of one span differ by up to 0.2 ms (a timer
  // that ends a whole millisecond early is still caught)
  const atLeast = (took, ms) => took >= ms - 0.2;
  // past(ms, t0) waits until the clock is ms past t0: a mark due by then would have shown (no mark
  // that should not show can be proven absent sooner)
  const past = (ms, t0) => until(() => performance.now() - t0 >= ms, ms + 5000, false);

  // watch records, from now, each change of what look(el) answers and when (performance.now): the
  // record comes in the microtask right after the DOM change that made it
  function watch(root, look) {
    const seen = [[performance.now(), look()]];
    const mo = new MutationObserver(() => { const v = look(); if (v !== seen[seen.length - 1][1]) seen.push([performance.now(), v]); });
    mo.observe(root, { subtree: true, childList: true, attributes: true });
    return { seen, stop: () => mo.disconnect(), at: v => (seen.find(s => s[1] === v) || [null])[0] };
  }
  // tray is a place for test buttons and regions, over the page
  // ahead(ms, fn) runs fn with the page's clock read ms ahead: forced timing for a wait that ends at a
  // fraction of a millisecond, which a timer, running on whole milliseconds, would end early
  // (until fn's promise settles, if it gives one)
  async function ahead(ms, fn) { const real = performance.now; performance.now = () => real.call(performance) + ms; try { return await fn(); } finally { performance.now = real; } }
  // part runs one mark's cases: a throw in it (on code without that mark) fails it alone
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const tray = () => {
    const t = document.body.appendChild(document.createElement('div'));
    t.style.cssText = 'position: fixed; left: 40px; top: 120px; z-index: 99; display: flex; gap: 8px; color: #BDBDBD';
    return t;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData());
      const T = tray();

      // ---- the spinner on a button at work (busy.js)
      await part(async () => {
        T.innerHTML = '<button type="button" class="tbtn" id="ldQuick">Mark viewed</button><button type="button" class="tbtn" id="ldSlow">Send round 3</button><button type="button" class="ib" id="ldIcon" aria-label="Refresh">' + CB.icon('x', 16) + '</button>';
        const [quick, slow, icon] = ['#ldQuick', '#ldSlow', '#ldIcon'].map($1);
        // a quick answer (before BUSY_SHOW) shows nothing
        const q = watch(quick, () => !!quick.querySelector('.ld-spin'));
        const t0 = performance.now();
        await CB.busy(quick, Promise.resolve('marked'));
        await until(() => !CB.busy.is(quick));
        await past(CB.busy.SHOW + CB.busy.MIN, t0);
        q.stop();
        check('a button answered before BUSY_SHOW never shows a spinner', [q.seen.length, q.seen[0][1]], [1, false]);
        // a slow one: the spinner past BUSY_SHOW, before its words, at least BUSY_MIN, though the answer
        // comes the moment it shows
        let letGo;
        const s = watch(slow, () => !!slow.querySelector('.ld-spin'));
        const s0 = performance.now();
        const work = CB.busy(slow, new Promise(r => { letGo = r; }));
        await upon(() => !!slow.querySelector('.ld-spin'));
        const spin = slow.querySelector('.ld-spin'), shownAt = s.at(true);
        const look = [spin === slow.firstElementChild, spin.getAttribute('aria-hidden'), spin.dataset.size, Math.round(spin.getBoundingClientRect().width)];
        letGo('sent');
        const answered = await work;
        const stillAfterAnswer = !!slow.querySelector('.ld-spin');
        await until(() => !slow.querySelector('.ld-spin') && !CB.busy.is(slow));
        s.stop();
        const goneAt = s.seen[s.seen.length - 1][0];
        check('a slow button: the spinner shows past BUSY_SHOW (150 ms), before its words, 10px, hidden from a screen reader',
          [atLeast(shownAt - s0, CB.busy.SHOW), shownAt - s0 < CB.busy.SHOW + 50, ...look], [true, true, true, 'true', 's', 10]);
        check('answered as it shows, the spinner stays BUSY_MIN (300 ms) at least, then the button is as it was',
          [answered, stillAfterAnswer, atLeast(goneAt - shownAt, CB.busy.MIN), goneAt - shownAt < CB.busy.MIN + 100, slow.disabled, slow.getAttribute('aria-busy')], ['sent', true, true, true, false, null]);
        // forced: the answer read 0.6 ms late leaves 299.4 ms to go, which a timer would end at 299
        let go2;
        const f = watch(slow, () => !!slow.querySelector('.ld-spin'));
        const work2 = CB.busy(slow, new Promise(r => { go2 = r; }));
        await upon(() => !!slow.querySelector('.ld-spin'));
        const fShown = f.at(true);
        await ahead(0.6, () => { go2(); return work2; }); // busy's end reads the clock as work2 settles
        await until(() => !CB.busy.is(slow));
        f.stop();
        check('forced: answered with a fraction of a millisecond to go, it still stays BUSY_MIN whole', atLeast(f.seen[f.seen.length - 1][0] - fShown, CB.busy.MIN), true);
        // in an icon's place: the icon hidden, the spinner its size, the button's width kept
        const w = icon.getBoundingClientRect().width;
        let done;
        const iw = CB.busy(icon, new Promise(r => { done = r; }));
        await upon(() => !!icon.querySelector('.ld-spin'));
        const isp = icon.querySelector('.ld-spin');
        check('an icon button: the spinner takes the icon\'s place at its size, the icon hidden, the width kept',
          [!!icon.querySelector('svg.busy-hid'), Math.round(isp.getBoundingClientRect().width), getComputedStyle(isp).marginRight, near(icon.getBoundingClientRect().width, w)], [true, 16, '0px', true]);
        done();
        await iw;
        await until(() => !CB.busy.is(icon));
      });

      // ---- the spinner's look: one ring in the text's colour, its track at 28%, a quarter arc; its sizes;
      // under reduced motion it stands, a half ring
      await part(async () => {
        T.innerHTML = '<span id="ldLine" style="color: rgb(200, 100, 50)"><span class="ld-spin"></span>Reading the changes…</span>'
          + '<span class="ld-spin" data-size="s" id="ldS"></span><span class="ld-spin" data-size="l" id="ldL"></span><button type="button" class="tbtn" id="ldB"><span class="ld-spin"></span>Push</button>';
        const sp = $1('#ldLine .ld-spin'), cs = getComputedStyle(sp);
        const alpha = c => { const m = /\/\s*([\d.]+)\)$|rgba\([^)]*,\s*([\d.]+)\)$/.exec(c); return m ? +(m[1] || m[2]) : 1; };
        check('the spinner: a ring in currentColor, its track the same at 28%',
          [cs.borderTopColor, alpha(cs.borderLeftColor), cs.borderTopStyle], ['rgb(200, 100, 50)', 0.28, 'solid']);
        check('its sizes: 12px in a line, 10px small and in a button, 16px in an icon\'s place',
          [sp, $1('#ldS'), $1('#ldB .ld-spin'), $1('#ldL')].map(e => Math.round(e.getBoundingClientRect().width)), [12, 10, 10, 16]);
        check('under reduced motion it stands still, a half ring', [matchMedia('(prefers-reduced-motion: reduce)').matches, cs.animationName, cs.borderRightColor === cs.borderTopColor, cs.borderBottomColor === cs.borderTopColor],
          [true, 'none', true, false]);
      });

      // ---- the bar (load.js): past BAR.after, BAR.min at least, a BAR.fade fade
      await part(async () => {
        T.innerHTML = '<div id="ldPane" class="pa" style="position: relative; width: 300px; height: 80px"></div><div id="ldPane2" class="pa" style="position: relative; width: 300px; height: 80px"></div>';
        const pane = $1('#ldPane'), B = paneutil.BAR, bar = () => pane.getAttribute('data-ld-bar') || '';
        // a wait answered before BAR.after: nothing
        const q = watch(pane, bar), q0 = performance.now();
        CB.load.bar(pane, true, { since: q0 - 300 });
        CB.load.bar(pane, false);
        await past(B.after + B.min + B.fade, q0);
        q.stop();
        check('a re-read answered at 300 ms never shows the bar', q.seen.map(s => s[1]), ['']);
        // one asked 300 ms ago shows 80 ms on, at BAR.after
        const l = watch(pane, bar), l0 = performance.now();
        CB.load.bar(pane, true, { since: l0 - 300 });
        await upon(() => bar() === 'on');
        l.stop();
        CB.load.bar(pane, false, { now: true });
        check('a wait that began 300 ms ago (since) shows at BAR.after from its start', [atLeast(l.at('on') - l0, B.after - 300), l.at('on') - l0 < B.after - 300 + 50], [true, true]);
        // a long wait: shown past BAR.after; answered at once, it stays BAR.min, then fades over BAR.fade
        const r = watch(pane, bar);
        const t0 = performance.now();
        CB.load.bar(pane, true);
        await upon(() => bar() === 'on');
        CB.load.bar(pane, false);
        await until(() => bar() === '');
        r.stop();
        const [on, out, gone] = [r.at('on'), r.at('out'), r.seen[r.seen.length - 1][0]];
        check('a long re-read: the bar past BAR.after (380 ms); answered then, on BAR.min (300 ms) at least, then a BAR.fade (120 ms) fade',
          [r.seen.map(s => s[1]), atLeast(on - t0, B.after), on - t0 < B.after + 50, atLeast(out - on, B.min), atLeast(gone - out, B.fade)], [['', 'on', 'out', ''], true, true, true, true]);
        // forced: a wait begun 0.6 ms back, and answered as the clock reads 0.6 ms ahead: each timer
        // left a fraction of a millisecond, the bar still shows at BAR.after and stays BAR.min whole
        const g = watch(pane, bar), g0 = performance.now() - 0.6;
        CB.load.bar(pane, true, { since: g0 });
        await upon(() => bar() === 'on');
        await ahead(0.6, () => CB.load.bar(pane, false));
        await until(() => bar() === '');
        g.stop();
        check('forced: begun and answered at fractions of a millisecond, the bar still shows at BAR.after and stays BAR.min',
          [atLeast(g.at('on') - g0, B.after), atLeast(g.at('out') - g.at('on'), B.min)], [true, true]);
        // asked again while it fades: back on, no second wait
        CB.load.bar(pane, true);
        await upon(() => bar() === 'on');
        CB.load.bar(pane, false);
        await upon(() => bar() === 'out');
        CB.load.bar(pane, true);
        check('asked again while it fades, it is on again at once', bar(), 'on');
        // a host drawn anew while it waits takes the bar as it is (its stable key)
        const pane2 = $1('#ldPane2');
        CB.load.bar(pane2, true, { key: pane });
        check('a pane drawn anew: the bar moves to the new one as it was', [bar(), pane2.getAttribute('data-ld-bar')], ['', 'on']);
        const bs = getComputedStyle(pane2, '::before');
        const ink = T.appendChild(Object.assign(document.createElement('i'), { style: 'color: var(--load-ink)' }));
        check('the bar: 2px on the region\'s top edge, full width, in --load-ink (neutral); reduced motion: a still line at 60%',
          [bs.height, bs.top, bs.left, bs.right, bs.animationName, bs.opacity, bs.backgroundColor === getComputedStyle(ink).color, bs.backgroundColor], ['2px', '0px', '0px', '0px', 'none', '0.6', true, 'rgb(189, 189, 189)']);
        CB.load.bar(pane2, false, { key: pane, now: true });
        check('now: it goes at once', pane2.getAttribute('data-ld-bar'), null);
      });

      // ---- the meter and a long job's line (load.js job): the clock from JOB.clockAfter
      await part(async () => {
        T.innerHTML = '<div style="width: 520px"><div id="ldJob"></div></div>';
        const el = $1('#ldJob'), J = paneutil.JOB;
        let cancelled = 0;
        const t0 = performance.now() - (J.clockAfter - 400);
        const job = CB.load.job(el, { what: 'Suggesting groups', step: 'Claude is reading the changes', usually: 'a minute or two', cancel: { label: 'Cancel', run: () => { cancelled++; } }, t0 });
        const clock = () => el.querySelector('.ld-el').textContent;
        const early = [el.getAttribute('role'), !!el.querySelector(':scope > .ld-spin'), el.querySelector('.ld-t').textContent, clock(), !!document.querySelector('#ldJob + .ld-note')];
        const c = watch(el, clock);
        await until(() => clock() !== '');
        c.stop();
        check('a long job: one line, the spinner, what it does; no clock under JOB.clockAfter (10 s)', early, ['status', true, 'Suggesting groups · Claude is reading the changes', '', false]);
        check('from 10 s the time so far, and what is usual under it',
          [atLeast(c.at('0:10') - t0, J.clockAfter), clock(), (document.querySelector('#ldJob + .ld-note') || {}).textContent], [true, '0:10', 'Usually a minute or two.']);
        el.querySelector('.ld-cancel').click();
        check('Cancel runs the job\'s cancel', cancelled, 1);
        job.set({ what: 'Cleaning up 4 of 7', step: 'ACME-12', n: 3, of: 7 });
        const fill = el.querySelector('.ld-meter > span'), m = el.querySelector('.ld-meter');
        check('counted, the meter joins the line with its numbers: 4px, the fill its share',
          [el.querySelector('.ld-t').textContent, Math.round(m.getBoundingClientRect().height), Math.round(fill.getBoundingClientRect().width / m.getBoundingClientRect().width * 100)], ['Cleaning up 4 of 7 · ACME-12', 4, 43]);
        job.end();
        check('ended, the clock stops and the note goes', !!document.querySelector('#ldJob + .ld-note'), false);
      });

      // ---- the skeleton: still lines at 80% under reduced motion; one drawn at once waits LOADING_AFTER
      await part(async () => {
        T.innerHTML = `<div id="ldSk" style="width: 300px">${paneutil.skeleton(2, { late: true })}</div>`;
        const sks = $1('#ldSk .pa-sks'), line = getComputedStyle($1('#ldSk .pa-sk i'));
        check('the skeleton drawn at once keeps hidden for ld-late, the first quarter of --motion-wait', [sks.hasAttribute('data-late'), getComputedStyle(sks).animationName], [true, 'ld-late']);
        check('its lines stand still at 80% under reduced motion', [line.animationName, line.opacity], ['none', '0.8']);
      });

      // ---- the working dot stays blue and pulses: gopls and Remote at work pulse, never blink
      await part(async () => {
        const g = $1('#sbGopls'), was = g.className;
        g.className = 'sb-gopls busy';
        check('gopls at work: the standard working pulse, not a blink', getComputedStyle(g, '::before').animationName, 'st-pulse');
        g.className = was;
      });

      // ---- a dialog's running step: the plain spinner in the dialog's ink, not blue
      await part(async () => {
        T.innerHTML = `<div class="wm" id="ldWm">${CB.modal.steps([{ state: 'done', text: 'Pushed lib' }, { state: 'run', text: 'Pushing api' }])}</div>`;
        const sp = $1('#ldWm .wm-st[data-state="run"] .ld-spin');
        check('a dialog\'s running step is the spinner in the step\'s own ink', [!!sp, sp && getComputedStyle(sp).borderTopColor === getComputedStyle(sp.parentElement).color], [true, true]);
      });

      // ---- one mark each: none of the indicators the standard replaces is left in a sheet
      await part(async () => {
        const OLD_RULES = /(^|[\s,>+~(])\.(spin|busy-spin|wm-spin|sw-spin|wh-wait|eg-loading|rb-sk)\b|\.icon-btn\.busy\b|\.pa\[data-busy\]/;
        const OLD_FRAMES = ['spin', 'busy-turn', 'wm-spin', 'sw-spin', 'term-spin', 'wh-wait', 'eg-load', 'af-shimmer', 'blink'];
        const left = [], frames = [];
        const walk = rules => { for (const r of rules) { if (r.selectorText && OLD_RULES.test(r.selectorText)) left.push(r.selectorText); if (r.type === CSSRule.KEYFRAMES_RULE && OLD_FRAMES.includes(r.name)) frames.push(r.name); if (r.cssRules) walk(r.cssRules); } };
        for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* another origin's */ } }
        check('no sheet keeps a mark the standard replaced, nor its own keyframes', [left, frames], [[], []]);
        // (the editor's own codicon-spin is Monaco's, not the app's)
        const turns = [], walkTurns = rules => { for (const r of rules) { if (r.type === CSSRule.KEYFRAMES_RULE && /rotate\(360deg\)/.test(r.cssText) && !r.name.startsWith('codicon')) turns.push(r.name); if (r.cssRules) walkTurns(r.cssRules); } };
        for (const sheet of document.styleSheets) { try { walkTurns(sheet.cssRules); } catch { /* another origin's */ } }
        check('one turning keyframe, not four', turns, ['ld-turn']);
      });
      T.remove();
      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
