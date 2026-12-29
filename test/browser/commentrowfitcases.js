'use strict';
// commentrowfitcases.js: the browser test of the shared comment row's words (paneutil.commentRow) in
// the panes that draw it, run in commentrowfit.html on the app as it ships: the Comments pane, each
// of its tabs, and Rounds, each round's Comments. In a frame 1440 x 900 the page opens of itself, and
// in run.mjs's 412 and 380 frames (narrow.js), no row's words pass its box
// (wbutil.overflows, to any part of a pixel) but one wordclip cut where a word ends, none is cut
// inside a word (WORDCUT.mid), and some are cut (the rows are longer than their room). Where the
// right slot can be sized (not narrow), the Comments pane is narrowed by an eighth of a pixel at a
// time over two pixels and read at each: o-home's W122 walk found its row "Reports is where they look
// today: link the export from there too?" drawn "…to…" by CSS at 1440, 0.625px past its box, the row
// drawn without wclip and the pane never watched (w123c). It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const RUNS = [[1440, 900]];
  const outer = window.parent === window && !location.hash;
  const W = window.NARROW || innerWidth, AT = `at ${W}`;
  const check = (label, got, want) => OUT.cases.push({ label: `w123c ${AT}: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const shown = el => el.getClientRects().length > 0;

  // texts are a pane's comment rows' words as drawn; uncut are those that pass their box by any part
  // of a pixel with no wordclip cut (CSS's "…", wherever the box ends: "…to…"); cut counts those
  // wordclip cut where a word ends
  const texts = root => [...root.querySelectorAll('.pa-cr > .tp-cr > .tp-tx')].filter(shown);
  const uncut = root => texts(root).filter(e => wbutil.overflows(e) && !e.dataset.wclip).map(e => words(e).slice(0, 40));
  const cut = root => texts(root).filter(e => e.dataset.wclip === 'cut').length;
  const settle = async (root, label) => { await frames(); const ok = await until(() => wordclip.settled(root), 5000, label); await frames(); return ok; };
  const mid = root => texts(root).flatMap(e => WORDCUT.mid(e));
  // metas are a pane's fold lines' summaries (paneutil.foldLine's .m: "sent Thu 09:02 · …"), read the
  // same way: o-panes2's w123c walk found Resolved's drawn "sent Th…" by CSS at 412 (w123d). One whose
  // first word does not fit gives way (wclip-gone, "s…" never), its words in its line's tooltip
  const metas = root => [...root.querySelectorAll('.pa-rf > summary > .m')].filter(e => shown(e) && words(e));
  const foldRead = root => [metas(root).filter(e => wbutil.overflows(e) && !e.dataset.wclip).map(e => words(e)), metas(root).flatMap(e => WORDCUT.mid(e)),
    metas(root).filter(e => e.dataset.wclip === 'gone' && e.closest('summary').title !== words(e)).map(e => words(e)), metas(root).length > 0];
  const read = root => [uncut(root), mid(root), texts(root).length > 0, cut(root) > 0];
  // w132d: a row's end (its tag, avatar and state word) is inside the row, whole, at any width: where
  // the row has no room for it on one line it moves under, on a second line at the row's right, the
  // glyph, place and words keeping the first. A row with a tag shown is one line (its tag gives way
  // first, to its dot, then to nothing); one with none breaks its line only where its parts at their
  // least do not fit on one: the glyph, place, avatar and word as wide as they are, the words at their
  // floor (55% of the row, 50% on an agent's tagged row with its word, but never over what the glyph
  // and the place at 12ch of its 11px code font leave: the row less 110.2px).
  const rowsOf = root => [...root.querySelectorAll('.pa-cr > .tp-cr')].filter(shown);
  const box = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
  const content = cr => { const b = cr.getBoundingClientRect(), cs = getComputedStyle(cr); return { left: b.left + parseFloat(cs.paddingLeft), right: b.right - parseFloat(cs.paddingRight) }; };
  const ends = root => rowsOf(root).flatMap(cr => {
    const k = content(cr), id = cr.closest('.pa-cr').dataset.id;
    return [...cr.querySelectorAll(':scope > .pa-tag, :scope > .pa-av, :scope > .tp-ev')].filter(e => getComputedStyle(e).display !== 'none').flatMap(e => {
      const r = e.classList.contains('tp-ev') ? box(e) : e.getBoundingClientRect(), cls = e.className.split(' ')[0];
      return r.right > k.right + 0.5 || r.left < k.left - 0.5 ? [`${id} ${cls} ${(r.right - k.right).toFixed(1)}px past`] : e.classList.contains('tp-ev') && e.scrollWidth > e.clientWidth + 1 ? [`${id} ${cls} cut`] : [];
    });
  });
  const lines = root => rowsOf(root).flatMap(cr => {
    const id = cr.closest('.pa-cr').dataset.id, k = content(cr), w = k.right - k.left, cs = getComputedStyle(cr), gap = parseFloat(cs.columnGap) || 0;
    const parts = [...cr.children].filter(e => getComputedStyle(e).display !== 'none');
    const tx = cr.querySelector(':scope > .tp-tx'), agent = !!(tx && tx.matches(':has(~ .pa-av):has(~ .pa-tag):has(~ .tp-ev)'));
    const least = e => {
      const c = getComputedStyle(e), m = parseFloat(c.marginLeft) + parseFloat(c.marginRight);
      return (e === tx ? Math.min((agent ? 0.5 : 0.55) * w, w - 7.2 * 11 - 31) : e.getBoundingClientRect().width) + m;
    };
    const need = parts.reduce((n, e) => n + least(e), 0) + gap * (parts.length - 1), tagged = parts.some(e => e.classList.contains('pa-tag'));
    const top = parts[0].getBoundingClientRect().top, under = parts.filter(e => e.getBoundingClientRect().top > top + 4);
    // within half a pixel either is right: the widths are read in fractions, laid out in 64ths
    const wrapped = under.length > 0, want = tagged ? false : need > w + 0.5 ? true : need < w - 0.5 ? false : wrapped;
    if (tagged && wrapped) return [`${id}: two lines with its tag shown`];
    if (wrapped !== want) return [`${id}: ${wrapped ? 'two lines' : 'one line'}, its parts need ${need.toFixed(1)}px of ${w.toFixed(1)}`];
    if (!wrapped) return cr.getBoundingClientRect().height > 26.5 ? [`${id}: one line ${cr.getBoundingClientRect().height}px high`] : [];
    const first = parts.filter(e => !under.includes(e)).map(e => e.className.split(' ')[0]), last = under[under.length - 1].getBoundingClientRect();
    if (!first.includes('tp-tx') || under.some(e => !e.matches('.pa-av, .tp-ev'))) return [`${id}: line 1 ${first.join(',')}, line 2 ${under.map(e => e.className.split(' ')[0]).join(',')}`];
    return Math.abs(last.right - k.right) > 0.5 ? [`${id}: line 2 ends ${(k.right - last.right).toFixed(1)}px short of the row's right`] : [];
  });
  const worded = root => rowsOf(root).some(cr => cr.querySelector(':scope > .tp-ev'));
  const fit = root => [ends(root), lines(root)];
  const FIT = [[], []];
  const WHOLE = [[], [], true, true];

  async function inner() {
    const { SPACE } = ROUNDS;
    await until(() => window.READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE), 30000, 'the app is ready');

    // ---- the Comments pane, each tab
    CB.panes.show('comments', 'test');
    const pane = () => q('.cm-pane');
    await until(() => !!pane() && texts(pane()).length > 0, 20000, 'the Comments pane draws its rows');
    const TABS = ['Drafts', 'Open', 'Resolved'], tabName = t => words(t).replace(/\d+$/, '');
    const tab = name => qa('.cm-pane .tp-tab').find(t => tabName(t) === name);
    check('the Comments pane has its three tabs', qa('.cm-pane .tp-tab').map(tabName), TABS);
    for (const name of TABS) {
      tab(name).click();
      await until(() => !!tab(name) && tab(name).getAttribute('aria-selected') === 'true', 5000, `${name} is picked`);
      await settle(pane(), `the Comments pane's ${name} rows are fitted`);
      check(`Comments, ${name}: no row passes its box but one cut where a word ends; none cut inside a word; some cut`, read(pane()), WHOLE);
      await CB.pane.tagsSettled();
      check(`w132d: Comments, ${name}: each row's end inside it, whole, moved under only where the row has no room for it on one line`, [...fit(pane()), name !== 'Open' || worded(pane())], [...FIT, true]);
      check(`w123d: Comments, ${name}: no fold line's summary passes its box but one cut where a word ends or gone, its words in the line's tooltip; none cut inside a word`, foldRead(pane()), [[], [], [], true]);
    }

    // ---- the Comments pane narrowed a pixel at a time, as a drag of its edge sizes it (the layout's
    // own widths, whole pixels), across the width where the demo's row stops fitting whole: one of
    // them leaves it past its box by a fraction of a pixel (o-home's 0.625px), each refit as the
    // ResizeObserver tells it
    if (!window.NARROW) {
      tab('Drafts').click();
      await settle(pane(), 'Drafts again');
      const demo = () => texts(pane()).find(e => words(e) === WORDS.c4);
      const range = document.createRange();
      range.selectNodeContents(demo());
      const was = want.right, now = Math.round(q('#rpanel').getBoundingClientRect().width);
      const edge = now + Math.ceil(range.getBoundingClientRect().width - parseFloat(getComputedStyle(demo()).width));
      const seen = new Set(), states = new Set(), bad = [];
      for (let k = 12; k >= -12; k--) {
        want.right = edge + k;
        layoutSizes('right');
        // a pane never fitted (not watched) is read once, not waited on 25 times
        if (!await settle(pane(), `the pane at ${edge + k}`)) { bad.push(`${edge + k}: never fitted`); break; }
        seen.add(Math.round(pane().getBoundingClientRect().width * 1000) / 1000);
        states.add(demo().dataset.wclip || 'whole');
        for (const t of uncut(pane())) bad.push(`${edge + k}: ${t}`);
        for (const t of mid(pane())) bad.push(`${edge + k}: ${t}`);
      }
      check('Comments narrowed a pixel at a time over 24px, across where "Reports is where they look today: …" stops fitting: the pane takes each width, the row is whole then cut, and no row is left to CSS\'s "…" or cut inside a word at any',
        [seen.size, [...states].sort(), bad], [25, ['cut', 'whole'], []]);
      want.right = was;
      layoutSizes('right');
      await settle(pane(), 'the pane back');
    }

    // w132d: in the 1440 window the docked pane draws every row on one line as before; narrowed as a
    // drag of its edge does (down to the slot's least), each row's end stays inside it, moving under
    // only where the row has no room for it: the Open tab, with c2 and c3, the agent's tagged rows
    if (!window.NARROW) {
      tab('Open').click();
      await until(() => tab('Open').getAttribute('aria-selected') === 'true', 5000, 'Open is picked');
      await settle(pane(), 'Open');
      await CB.pane.tagsSettled();
      check('w132d: Comments docked in the 1440 window: every row on one line, 26px high', rowsOf(pane()).filter(cr => cr.getBoundingClientRect().height > 26.5).map(cr => cr.closest('.pa-cr').dataset.id), []);
      const was = want.right, bad = [];
      for (const w of [520, 480, 460, 440, 420, 400, 380, 360, 340, 320, 300, 280]) {
        want.right = w;
        layoutSizes('right');
        await settle(pane(), `the pane at ${w}`);
        await CB.pane.tagsSettled();
        const [e, l] = fit(pane());
        if (!worded(pane())) bad.push(`${w}: no state word`);
        for (const x of [...e, ...l]) bad.push(`${w}: ${x}`);
      }
      want.right = was;
      layoutSizes('right');
      await settle(pane(), 'the pane back');
      check('w132d: Comments, Open, docked from 520px down to 280: each row\'s end inside it, whole, moved under only where the row has no room for it', bad, []);
    }

    // ---- Rounds: each round's Comments
    CB.panes.show('rounds', 'test');
    const rb = n => q(`#rpRounds .rd-rb[data-id="${n}"]`), view = () => q('#rpRounds .pa-drill');
    const rounds = q('#rpRounds');
    for (const n of [1, 2]) {
      const back = q('#rpRounds .pa-crumb .bk');
      if (back && shown(back) && !(rb(n) && shown(rb(n)))) back.click();
      if (!await until(() => !!rb(n) && shown(rb(n)), 10000, `round ${n} is listed`)) continue;
      rb(n).click();
      await until(() => !!view(), 10000, `round ${n}'s detail`);
      const chip = q('#rpRounds .pa-drill-bar [data-pa-dv="comments"]');
      if (chip) chip.click();
      await until(() => texts(view()).length > 0, 10000, `round ${n}'s comments`);
      await settle(rounds, `round ${n}'s comment rows are fitted`);
      check(`Rounds, round ${n}'s Comments: no row passes its box but one cut where a word ends; none cut inside a word; some cut`, read(rounds), WHOLE);
      await CB.pane.tagsSettled();
      check(`w132d: Rounds, round ${n}'s Comments: each row's end inside it, whole, moved under only where the row has no room for it on one line`, [...fit(rounds), worded(rounds)], [...FIT, true]);
    }
  }

  // outer runs the page again in a frame of each size of RUNS and gathers what each wrote
  async function framed() {
    for (const [w, h] of RUNS) {
      const f = document.createElement('iframe');
      f.style.cssText = `position:fixed;left:0;top:0;border:0;width:${w}px;height:${h}px;z-index:9999`;
      const got = new Promise(done => {
        const on = e => { if (e.source === f.contentWindow && e.data && e.data.crfOut) { removeEventListener('message', on); done(e.data.crfOut); } };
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
      if (outer && !window.NARROW) await framed(); else await inner();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    if (location.hash) window.parent.postMessage({ crfOut: OUT }, '*');
    else document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
