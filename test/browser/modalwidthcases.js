'use strict';
// modalwidthcases.js: the browser test of the dialog widths (modal-width), run in modalwidth.html on the
// app as it ships. The page runs itself again in a frame 1440 x 900, one 1280 x 800 and one 600 x 900
// (and run.mjs in a 412 and a 380 one, narrow.js), and in each opens the long case of the list
// dialogs: Add PRs with 3 links, then 12 (it steps up while open), then 2 (it does not step back
// down); Pull in latest main with 6 repos behind (blocks: from 4); Clean up finished tickets with 10;
// Open main workspace with 8 clones; Switch timings (XL always); the six held short on their own
// pages, at 8: Clean up reviews, End terminals and Reword (rows), Ask a question, Create workspace and
// Task work (repos ticks); and a dialog of 9 like rows, whose
// list then turns to progress (read in order) and shrinks. Each says its width (its tier, capped at
// the window less 48px, less 16px under 640px), whether its body scrolls and its footer is in view,
// and its list in two columns where the window has room for two of 280px (down the first, which
// takes the odd row, then on into the second; rows on a line of one height; the reading order the
// DOM's, so Tab's; ← and → across, ↑ and ↓ in order), else in one. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const RUNS = [[1440, 900], [1280, 800], [600, 900]];
  const outer = window.parent === window && !location.hash;
  // STAY names a dialog to open and leave open, the run stopped there (#1440x900:pull): for a shot
  const STAY = decodeURIComponent(location.hash.split(':')[1] || '');
  const stay = name => { if (STAY !== name) return false; window.STAYED = name; return true; };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const part = async fn => { if (window.STAYED) return; try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };

  // the window's rules: a tier's width in it, and whether a list has room for two columns
  const W = innerWidth, H = innerHeight, AT = `${W} x ${H}`;
  const widthOf = tier => Math.min(modalutil.SIZES[tier], W < 640 ? W - 16 : W - 48);
  const TWO = W >= 666;
  // a body in one column (a narrow window) may scroll: that it does not is held where there are two
  const FLAT = 'one column', NOSCROLL = TWO ? false : FLAT;
  const tierOf = m => Object.keys(modalutil.SIZES).find(t => m.classList.contains('wm-' + t));
  const rowsOf = list => [...list.children].filter(r => !r.classList.contains('mo-ghost'));

  // look is what a dialog shows of its width and its body: its tier and width, its body scrolled or
  // not, its footer in view, nothing wider than it
  function look(m) {
    const form = $1(':scope > .form', m) || m, r = m.getBoundingClientRect(), ft = $1('.wm-ft', m).getBoundingClientRect();
    return { tier: tierOf(m), width: Math.round(r.width), scrolls: TWO ? form.scrollHeight > form.clientHeight + 1 : FLAT, footer: ft.top >= r.top && ft.bottom <= r.bottom + 0.5 && ft.bottom <= H,
      spans: Math.abs(ft.width - form.getBoundingClientRect().width) < 1 ? true : `${Math.round(ft.width)} of ${Math.round(form.getBoundingClientRect().width)}`, wide: m.scrollWidth > m.clientWidth };
  }
  // laid is how a list lies: 'two' (two columns, down the first, which takes the odd row, then the
  // second; the rows of a line of one height; the DOM's order the reading order), 'one' (one column
  // in order), or what is wrong
  function laid(list) {
    const rows = rowsOf(list), n = rows.length, at = rows.map(e => e.getBoundingClientRect()), lines = Math.ceil(n / 2);
    const down = (from, to) => at.slice(from, to).every((b, i, a) => !i || (Math.abs(b.left - a[0].left) < 1 && b.top >= a[i - 1].bottom - 0.5));
    if (down(0, n)) return 'one';
    if (n > 1 && Math.abs(at[1].top - at[0].top) < 1 && at[1].left > at[0].right - 0.5) return 'across';
    const across = at.slice(lines).every((b, i) => b.left > at[0].right - 0.5 && Math.abs(b.top - at[i].top) < 1 && Math.abs(b.height - at[i].height) < 1);
    return down(0, lines) && down(lines, n) && across ? 'two' : `neither: ${at.map(b => `${Math.round(b.left)},${Math.round(b.top)}`).join(' ')}`;
  }
  const split = list => (TWO ? 'two' : 'one');
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  // walk presses each key from the control at row `from` and answers the row the keyboard lands on
  // after each, the controls matched by sel
  function walk(list, sel, from, keys) {
    const rows = rowsOf(list), ctl = i => $1(sel, rows[i]);
    ctl(from).focus();
    return keys.map(k => { key(document.activeElement, k); return rows.findIndex(r => r.contains(document.activeElement)); });
  }
  const narrowCut = m => (W < 640 && window.NARROWGUARD ? window.NARROWGUARD.cut(m) : []);
  const shut = async (m, sel) => {
    const b = $1('.row-btns .cancel', m) || $1('.wm-x', m);
    if (b) b.click();
    await until(() => !$1(`${sel}:not(.mo-ghost)`), 5000, `${sel} closes`);
  };

  async function inner() {
    await until(() => window.READY && CB.ws && CB.ws.dashData() && CB.reviewBoard && CB.pullMain && CB.askSpace && CB.dash && CB.switchPerf && CB.modal && CB.taskWork && CB.reviews && CB.term && CB.menu, 30000, 'the app is ready');

    // ---- Add PRs: 3 links M, 12 links XL in two columns, 2 links still XL
    await part(async () => {
      const links = n => Array.from({ length: n }, (_, i) => `Lib: ${MW.pr(i + 1)}`).join('\n');
      CB.reviewBoard.addPRs(links(3));
      const m = () => $1('.modal.rb-paste:not(.mo-ghost)'), list = () => $1('.rb-paste-read .wm-cks', m());
      const read = n => () => m() && m().dataset.read === 'read' && list() && rowsOf(list()).length === n && !$1('.rb-wait', m());
      if (!await until(read(3), 10000, 'Add PRs reads 3 links')) return;
      check(`${AT}: Add PRs with 3 links is M, one column`, [look(m()), laid(list())], [{ tier: 'm', width: widthOf('m'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, 'one']);
      const box = $1('.rb-paste-text', m());
      box.value = links(12);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      if (!await until(read(12), 10000, 'Add PRs reads 12 links')) return;
      await sleep(250);
      if (stay('addprs')) return;
      check(`${AT}: Add PRs steps up to XL at 12 links, its list in ${split()} column${TWO ? 's' : ''}, its body not scrolled, its footer in view`,
        [look(m()), laid(list()), narrowCut(m())], [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, split(), []]);
      if (TWO) {
        check(`${AT}: Add PRs, 12 rows in two columns of 6: → and ← go across a line, ↓ from the foot of the first column on into the second, ↑ back`,
          walk(list(), 'input[type="checkbox"]', 0, ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowRight']), [6, 0, 1, 7, 7]);
        check(`${AT}: Add PRs, from the foot of the first column ↓ goes to the head of the second`, walk(list(), 'input[type="checkbox"]', 5, ['ArrowDown', 'ArrowUp']), [6, 5]);
      }
      box.value = links(2);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      if (!await until(read(2), 10000, 'Add PRs reads 2 links')) return;
      check(`${AT}: Add PRs back to 2 links stays XL, its list in one column`, [look(m()).tier, look(m()).width, laid(list())], ['xl', widthOf('xl'), 'one']);
      await shut(m(), '.modal.rb-paste');
    });

    // ---- Pull in latest main: 6 repos behind, a block each
    await part(async () => {
      CB.pullMain.open(OV.P.a12);
      const m = () => $1('.modal.pm-dialog:not(.mo-ghost)'), list = () => $1('.pm-list', m());
      if (!await until(() => m() && list() && rowsOf(list()).length === MW.PULL.length && !$1('.row-btns .ok', m()).disabled, 10000, 'Pull in latest main lists 6 repos')) return;
      await sleep(250);
      if (stay('pull')) return;
      const cut = rowsOf(list()).filter(r => r.scrollWidth > r.clientWidth + 1 || $1('.pm-choice', r).getBoundingClientRect().right > r.getBoundingClientRect().right + 0.5).length;
      check(`${AT}: Pull in latest main with 6 repos is XL, its blocks in ${split()} column${TWO ? 's' : ''} whole, its body not scrolled, its footer in view`,
        [look(m()), laid(list()), cut, narrowCut(m())], [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, split(), 0, []]);
      await shut(m(), '.modal.pm-dialog');
    });

    // ---- Clean up finished tickets: 10
    await part(async () => {
      CB.dash.show();
      await sleep(300);
      CB.dash.cleanup();
      const m = () => $1('.modal.dash-cleanup:not(.mo-ghost)'), list = () => $1('.cu-rows', m());
      if (!await until(() => m() && list() && rowsOf(list()).length === MW.DONE.length && !$1('.cu-row[data-state="checking"]', m()), 10000, 'Clean up lists 10 finished tickets, each checked')) return;
      await sleep(250);
      if (stay('cleanup')) return;
      check(`${AT}: Clean up finished tickets with 10 is XL, its tickets in ${split()} column${TWO ? 's' : ''}, its body not scrolled, its footer in view`,
        [look(m()), laid(list()), narrowCut(m())], [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, split(), []]);
      if (TWO) check(`${AT}: Clean up, 10 rows in two columns of 5: → and ← across, ↓ on into the second column`, walk(list(), '.cu-pick', 4, ['ArrowRight', 'ArrowLeft', 'ArrowDown']), [9, 4, 5]);
      const fold = $1('.wm-disc > summary', m()), [label, gist] = fold ? [fold.querySelector('span'), fold.querySelector('.wm-disc-r')] : [];
      check(`${AT}: Clean up's What goes says its label on one line and its whole gist, wrapping rather than cut off`,
        [!!fold, !!label && label.getClientRects().length === 1 && label.offsetHeight <= 20, !!gist && gist.scrollWidth <= gist.clientWidth + 1, !!gist && gist.getBoundingClientRect().right <= fold.getBoundingClientRect().right + 0.5],
        [true, true, true, true]);
      await shut(m(), '.modal.dash-cleanup');
    });

    // ---- Open main workspace: 8 clones
    await part(async () => {
      CB.askSpace.openMain();
      const m = () => $1('.modal.as-dialog:not(.mo-ghost)'), list = () => $1('.as-repos', m());
      if (!await until(() => m() && list() && $all('.ds-check', list()).length === MW.REPOS.length, 10000, 'Open main workspace lists 8 clones')) return;
      await sleep(250);
      if (stay('main')) return;
      const perLine = rowsOf(list()).filter(r => Math.abs(r.getBoundingClientRect().top - rowsOf(list())[0].getBoundingClientRect().top) < 1).length;
      check(`${AT}: Open main workspace with 8 repos steps up from L to XL, its repos ticks in a row still, more to a line, its body not scrolled`,
        [look(m()), laid(list()), list().classList.contains('wm-cols'), perLine, narrowCut(m())],
        [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, 'across', false, Math.floor((widthOf('xl') - 2 - 32 + 12) / (140 + 12)), []]);
      await shut(m(), '.modal.as-dialog');
    });

    // ---- Switch timings: XL always, a table, not split
    await part(async () => {
      const m = CB.switchPerf.show();
      await sleep(250);
      if (stay('timings')) return;
      check(`${AT}: Switch timings is XL, one table`, [look(m)], [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }]);
      await shut(m, '.modal.sp-dialog');
    });

    // ---- the six dialogs their own pages hold at a short list, each at its long case (mw-long): a
    // row list of 8 in two columns of 4, a repos grid of 8 ticks (and Ask a question's All) across
    const rowsCase = async ({ name, open, sel, listSel, rowSel, tier, sub, ready = () => true, after = () => {} }) => {
      await part(async () => {
        await open();
        const m = () => $1(`${sel}:not(.mo-ghost)`), list = () => m() && $1(listSel, m());
        if (!await until(() => m() && list() && rowsOf(list()).length === 8 && ready(m()), 10000, `${name} lists 8`)) return;
        await sleep(250);
        if (stay(name)) return;
        check(`${AT}: ${name} with 8 steps up from ${tier.toUpperCase()} to XL, its rows in ${split()} column${TWO ? 's' : ''}, its body not scrolled, its footer in view`,
          [look(m()), laid(list()), narrowCut(m())], [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, split(), []]);
        if (sub) check(`${AT}: ${name} says what it lists under its title`, $1('.wm-sub', m()) && $1('.wm-sub', m()).textContent, sub);
        if (sub) check(`w133c ${AT}: ${name}\'s line under its title shows its tooltip in the app popover`, await tipEach('.wm-sub'), [true, []]);
        if (TWO) check(`${AT}: ${name}, 8 rows in two columns of 4: → and ← across, ↓ from the foot of the first on into the second`,
          walk(list(), rowSel, 3, ['ArrowRight', 'ArrowLeft', 'ArrowDown']), [7, 3, 4]);
        await shut(m(), sel);
      });
      after();
    };
    const gridCase = async ({ name, open, sel, listSel, tier }) => {
      await part(async () => {
        await open();
        const m = () => $1(`${sel}:not(.mo-ghost)`), list = () => m() && $1(listSel, m());
        if (!await until(() => m() && list() && $all('.ds-check input[value]', list()).length === MW.REPOS.length, 10000, `${name} lists 8 clones`)) return;
        await sleep(250);
        if (stay(name)) return;
        const top = r => r.getBoundingClientRect().top, perLine = rowsOf(list()).filter(r => Math.abs(top(r) - top(rowsOf(list())[0])) < 1).length;
        check(`${AT}: ${name} with 8 repos steps up from ${tier.toUpperCase()} to XL, its repos ticks in a row still, more to a line, its body not scrolled`,
          [look(m()), laid(list()), list().classList.contains('wm-cols'), perLine, narrowCut(m())],
          [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, 'across', false, Math.floor((widthOf('xl') - 2 - 32 + 12) / (140 + 12)), []]);
        await shut(m(), sel);
      });
    };

    await rowsCase({ name: 'Clean up reviews', tier: 'm', sel: '.modal.rb-clean', sub: 'The review spaces whose PRs you approved or that merged', listSel: '.cu-rows', rowSel: '.cu-pick',
      open: () => { MW.CLEAN = true; CB.reviewBoard.cleanup(); }, ready: m => !$1('.cu-row[data-state="checking"]', m), after: () => { MW.CLEAN = false; } });
    await gridCase({ name: 'Ask a question', tier: 'l', sel: '.modal.as-ask', listSel: '.aq-repos', open: () => { CB.askSpace.ask(); } });
    await gridCase({ name: 'Create workspace', tier: 'm', sel: '.modal.dash-cw', listSel: '.cw-repos',
      open: () => { (CB.dash.cardMenu('s:' + MW.SID) || []).find(i => i && /Create workspace/.test(String(i.html))).action(); } });
    await gridCase({ name: 'Task work', tier: 'l', sel: '.modal.tw-dialog', listSel: '.tw-repos',
      open: () => { CB.taskWork.open({ id: 'mw-task', text: 'Trace the slow export', kind: 'code' }, '2026-12-22'); } });
    await rowsCase({ name: 'End terminals', tier: 'm', sel: '.modal.term-end', listSel: '.tc-list', rowSel: 'input[type="checkbox"]',
      open: async () => {
        MW.TERM = true;
        CB.term.open();
        if (!await until(() => $all('#bTermTabs .term-tab').length >= MW.TERMS.length, 10000, 'the terminal lists ACME-12\'s 8 sessions')) return;
        const real = CB.menu.show;
        let items = [];
        CB.menu.show = (a, it) => { items = it; };
        try { $1('#bTermTabs .term-tab').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); } finally { CB.menu.show = real; }
        items.find(i => i && /End several/.test(String(i.html))).action();
      },
      after: () => { MW.TERM = false; if (CB.rp && CB.rp.hide) CB.rp.hide(); } });
    check(`${AT}: End terminals: xterm.js asked for of the stub, none 404s`, [MW.XTERM > 0, CALLS.filter(c => /\/vendor\/xterm/.test(c))], [true, []]);
    await rowsCase({ name: 'Reword', tier: 'l', sel: '.modal.rv-reword', listSel: '.rw-list', rowSel: 'input[type="checkbox"]',
      open: async () => { await CB.reviews.load(MW.REWORD); CB.reviews.rewordDrafts(MW.REWORD); } });

    // ---- a dialog of 9 like rows; its list turns to progress (read in order), then shrinks
    await part(async () => {
      const m = document.createElement('div');
      m.className = 'modal mw-pick';
      m.innerHTML = `<div class="form"><h2>Pick the rows</h2><div class="wm-lbl">Rows</div><div class="wm-cks" data-wm-fit="rows">${Array.from({ length: 9 }, (_, i) =>
        `<label class="wm-ck wm-one"><input type="checkbox" checked><span class="wm-ckt">Row ${i + 1}${i === 2 ? ' with a name long enough that it is cut with an ellipsis well before it could reach the other column' : ''}</span></label>`).join('')}</div>` +
        '<div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Go</button></div></div>';
      document.body.appendChild(m);
      const d = CB.modal.adopt(m, { size: 'm', icon: 'check' }), list = $1('.wm-cks', m);
      await sleep(250);
      const cutRow = rowsOf(list)[2].getBoundingClientRect(), right = rowsOf(list)[5].getBoundingClientRect();
      check(`${AT}: 9 like rows: XL, ${split()} column${TWO ? 's' : ''}, 5 lines then 4, a long row cut short of the next column`,
        [look(m), laid(list), getComputedStyle(list).getPropertyValue('--wm-lines'), TWO ? cutRow.right <= right.left : true], [{ tier: 'xl', width: widthOf('xl'), scrolls: NOSCROLL, footer: true, spans: true, wide: false }, split(), '5', true]);
      if (TWO) check(`${AT}: 9 rows: → from the foot of the first column (the odd row) stays, ← from the second column goes across`, walk(list, 'input', 4, ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowLeft']), [4, 5, 0, 0]);
      list.dataset.wmFit = 'order';
      d.refresh();
      check(`${AT}: the same rows read in order (a run's progress): one column, the width kept`, [look(m).tier, laid(list)], ['xl', 'one']);
      list.dataset.wmFit = 'rows';
      for (const r of rowsOf(list).slice(3)) r.remove();
      d.refresh();
      check(`${AT}: down to 3 rows: one column, still XL (no step back down while open)`, [look(m).tier, laid(list)], ['xl', 'one']);
      m.remove();
      const six = document.createElement('div');
      six.className = 'modal mw-pick';
      six.innerHTML = `<div class="form"><h2>Pick</h2><div class="wm-cks" data-wm-fit="rows">${'<label class="wm-ck wm-one"><input type="checkbox"><span class="wm-ckt">Row</span></label>'.repeat(6)}</div><div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Go</button></div></div>`;
      document.body.appendChild(six);
      CB.modal.adopt(six, { size: 'm' });
      check(`${AT}: 6 like rows: M, one column`, [look(six).tier, look(six).width, laid($1('.wm-cks', six))], ['m', widthOf('m'), 'one']);
      six.remove();
    });

    OUT.error = (window.ERRORS || []).join('\n') || null;
  }

  // outer runs the page in a frame of each size of RUNS, one after the other, and gathers what each wrote
  async function framed() {
    for (const [w, h] of RUNS) {
      const f = document.createElement('iframe');
      f.style.cssText = `position:fixed;left:0;top:0;border:0;width:${w}px;height:${h}px;z-index:9999`;
      const got = new Promise(done => {
        const on = e => { if (e.source === f.contentWindow && e.data && e.data.mwOut) { removeEventListener('message', on); done(e.data.mwOut); } };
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
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      if (outer && !window.NARROW) await framed(); else await inner();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    if (window.STAYED) return;
    if (location.hash) window.parent.postMessage({ mwOut: OUT }, '*');
    else document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
