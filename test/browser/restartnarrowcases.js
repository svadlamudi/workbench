'use strict';
// restartnarrowcases.js: the restart dialog (restart.js) under 900px wide (PLAN 4.6), run in
// restartnarrow.html on the app as it ships. The top page runs it in a frame 820 x 900, one 360 x 900 (w130b), one 320 x 900 (w131b), and one
// 1000 x 900 that it narrows to 820 and 560 and widens again on the frame's word; run.mjs's 412 and 380
// frames (narrow.js) run it in the page itself. In each the dialog opens by itself on world typical:
//   one column, the dialog the window less 48 (less 16 under 640), the one preview folded out under
//   the selected row; ↓ and End carry it to the row selected, the row and its preview's top in view;
//   the bar on two lines, the carry tick on the second; under 640 the stage column gone; nothing cut
//   inside a word, no button cut off; a row scrolled into view clear of the bar and the foot as the
//   ticks change the foot; another restart's can't rows, their reasons whole; text size 18, every
//   stage whole
//   (1000 → 820 → 560 → 1000) the preview beside the list, then under the selected row, a row
//   scrolled into view clear of the bar and the foot at 560, then back
// Nothing is posted. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const RUNS = [[820, 'fold'], [360, 'fold'], [320, 'fold'], [1000, 'resize']];
  const ARGS = new URLSearchParams(location.search), MODE = ARGS.get('mode') || 'fold';
  const inFrame = !!location.hash, outer = window.parent === window && !location.hash && !window.NARROW;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  const dialog = () => $1('.modal.rs:not(.mo-ghost)');
  const rowOf = k => $all('.rs-li', dialog()).find(el => text($1('.rs-key', el)) === k);
  const prev = () => $1('.rs-prev', dialog());
  const list = () => $1('.rs-list', dialog());
  const under = () => { const p = prev().previousElementSibling; return p && p.matches('.rs-li') ? text($1('.rs-key', p)) : p && p.matches('.rs-list') ? 'beside the list' : 'elsewhere'; };
  // inView: the row and the top of its preview lie between the sticky bar and the foot
  const inView = k => {
    const top = $1('.rs-bar', dialog()).getBoundingClientRect().bottom, bottom = $1('.wm-ft', dialog()).getBoundingClientRect().top;
    const r = rowOf(k).getBoundingClientRect(), p = prev().getBoundingClientRect();
    return r.top >= top - 0.5 && Math.min(p.bottom, p.top + 40) <= bottom + 0.5;
  };
  const opened = async () => {
    if (!await until(() => dialog() && $1('.rs-prev h3', dialog()) && (!window.wordclip || wordclip.settled(dialog())), 20000, 'the dialog opens by itself')) return null;
    await sleep(100);
    return dialog();
  };

  // w131b: the foot's note reads whole and the buttons stay whole, in the dialog and the window: beside
  // the buttons where they leave it a few words a line (412 and up, as before), on the foot's first
  // line above them under that (380, 360, 320; at 320 "stopped" was cut in a 34px column)
  function footWhole(AT, m) {
    const ft = $1('.wm-ft', m), fl = $1('.wm-fl', ft), btns = $all('.btn', ft), box = el => el.getBoundingClientRect();
    const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    const win = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, stacked = innerWidth <= 380;
    const above = btns.every(b => box(fl).bottom <= box(b).top + 0.5), beside = btns.every(b => box(fl).right <= box(b).left + 0.5 && box(fl).top < box(b).bottom);
    check(`${AT}: w131b: the foot's note reads whole ${stacked ? 'on the foot\'s first line, the buttons under it' : 'beside the buttons'}; the buttons whole, in the dialog and the window`,
      [text($1('.wm-fnote', ft)), fl.scrollWidth <= fl.clientWidth + 0.5 && fl.scrollHeight <= fl.clientHeight + 0.5, stacked ? above : beside,
        btns.map(b => [text(b), b.scrollWidth <= b.clientWidth + 0.5, inside(box(b), box(m)) && inside(box(b), win)])],
      ['Not now leaves all 5 stopped in Home, each with its own Resume.', true, true, [['Not now', true, true], ['Resume 5', true, true]]]);
  }

  async function fold() {
    const W = innerWidth, AT = `${W} wide`, m = await opened();
    if (!m) return;
    const cols = getComputedStyle($1('.rs-split', m)).gridTemplateColumns.split(' ').length;
    check(`${AT}: one column, the dialog ${W < 640 ? 'the window less 16' : 'the window less 48'}, the preview folded out under the selected row`,
      [cols, Math.round(m.getBoundingClientRect().width), under(), getComputedStyle(prev()).position], [1, W - (W < 640 ? 16 : 48), 'PROJ-12', 'static']);
    const all = $1('[data-all="1"]', m).getBoundingClientRect(), carry = $1('.rs-carry', m).getBoundingClientRect();
    const barBox = $1('.rs-bar', m).getBoundingClientRect(), head = $1('.rs-gh', m).getBoundingClientRect();
    check(`${AT}: the bar wraps: the counts, All and None on the first line, the carry tick on the second, inside the bar, the list below it`,
      [carry.top >= all.bottom - 0.5, carry.bottom <= barBox.bottom + 0.5, head.top >= barBox.bottom - 0.5], [true, true, true]);
    check(`${AT}: ${W < 640 ? 'under 640 the stage column goes' : 'the stage column stays'}`,
      $all('.rs-li .rs-stage', m).map(el => getComputedStyle(el).display === 'none'), [0, 1, 2, 3, 4].map(() => W < 640));
    key(list(), 'ArrowDown');
    check(`${AT}: ↓ selects PROJ-18 and carries the preview under it, the row and the preview's top in view`, [under(), text($1('h3 .rs-key', prev())), inView('PROJ-18')], ['PROJ-18', 'PROJ-18', true]);
    key(list(), 'End');
    await sleep(50);
    check(`${AT}: End carries it to the last row, scrolled so the row and its preview's top show`, [under(), inView('nt-tidy-fixtures')], ['nt-tidy-fixtures', true]);
    $1('.rs-ttl', rowOf('PROJ-15')).click();
    await sleep(50);
    check(`${AT}: a click on PROJ-15 carries it there; the keyboard stays on the list`, [under(), inView('PROJ-15'), document.activeElement === list()], ['PROJ-15', true, true]);
    check(`${AT}: no word is cut inside`, WORDCUT.mid(m), []);
    footWhole(AT, m);
    if (window.NARROWGUARD) check(`${AT}: no button cut off, no toast squeezed`, [NARROWGUARD.cut(m), NARROWGUARD.toasts()], [[], []]);
    check(`${AT}: nothing was posted`, RS.calls, []);
    // w128u3 (o-home's walk at 412): a row the browser scrolls into view itself (Tab, find in page)
    // shows whole between the sticky bar and the sticky foot, not under either
    check(`${AT}: a row the browser scrolls into view shows whole between the bar and the foot`, clears(m), [true, true, true, true]);
    // w129b: the foot's note changes with the ticks (at 412 its height with it), and the room kept clear
    // follows it: a row unticked and ticked again
    const tick = () => $1('[data-tick]', rowOf('PROJ-12')).click();
    tick();
    const off = clears(m);
    tick();
    check(`${AT}: as the foot's note changes with a row unticked and ticked again, a row scrolled into view still shows whole between the bar and the foot, the room kept clear the bar's and the foot's as each stands`,
      [off, clears(m)], [[true, true, true, true], [true, true, true, true]]);
    await largeText(AT, await rowsGiveWay(AT));
    await sharedRows(AT);
  }

  // clears scrolls the last row into view, then the first, as the browser does by itself (Tab, find in
  // page): [the body scrolls, the last row ends above the foot, the first starts under the bar, the
  // room kept clear (scroll-padding) is the header and bar's height at the top and the foot's at the
  // bottom as they stand, up to the whole pixel (w131b). A row may end under half a pixel past: the
  // body scrolls by whole pixels, its rows sit on fractions of one]
  function clears(m) {
    const form = $1('.form', m), rows = $all('.rs-li', m), first = rows[0], last = rows[rows.length - 1];
    const hd = $1('.wm-hd', m), bar = $1('.rs-bar', m), ft = $1('.wm-ft', m), cs = getComputedStyle(form);
    const h = el => el.getBoundingClientRect().height;
    const room = [parseFloat(cs.scrollPaddingTop), parseFloat(cs.scrollPaddingBottom)], want = [Math.ceil(h(hd) + h(bar)), Math.ceil(h(ft))];
    form.scrollTop = 0;
    last.scrollIntoView({ block: 'nearest' });
    const lastBottom = last.getBoundingClientRect().bottom, footTop = ft.getBoundingClientRect().top;
    form.scrollTop = form.scrollHeight;
    first.scrollIntoView({ block: 'nearest' });
    const firstTop = first.getBoundingClientRect().top, barBottom = bar.getBoundingClientRect().bottom;
    return [form.scrollHeight > form.clientHeight, Math.round(lastBottom - footTop) <= 0, Math.round(barBottom - firstTop) <= 0, JSON.stringify(room) === JSON.stringify(want) || `room ${room} for ${want}`];
  }

  // w129b: another restart brings rows that share a key (restartstub.js's SHARED, ALIKE and STALE, the
  // server's label on each): restartapart.js's checks
  async function sharedRows(AT) {
    key(list(), 'Escape');
    await until(() => !dialog(), 5000, 'Not now closes it');
    RS.fresh(180, RS.SHARED);
    await CB.dash.refresh();
    const m = await opened();
    if (!m) return;
    await RSAPART(AT, m, { check, until });
  }

  // w129b: at the largest text size (18) a stage and a can't row's reason still show whole, the title
  // giving way first: their columns grow with the text ("Implement" was cut in a 70px column at 1280)
  async function largeText(AT, m) {
    if (!m) return;
    const was = CB.prefs.get('ui.textSize');
    CB.prefs.set('ui.textSize', 18);
    await until(() => getComputedStyle(document.documentElement).getPropertyValue('--fs-sm').trim() === '16.5px' && (!window.wordclip || wordclip.settled(m)), 3000, 'text size 18');
    const cut = $all('.rs-li .rs-stage', m).filter(el => getComputedStyle(el).display !== 'none' && el.scrollWidth > el.clientWidth + 0.5).map(text);
    check(`${AT}: at text size 18 every stage and reason shows whole, the title giving way first; no word cut inside`,
      [$all('.rs-li .rs-stage', m).filter(el => getComputedStyle(el).display !== 'none').length > 0, cut, WORDCUT.mid(m)], [true, [], []]);
    CB.prefs.set('ui.textSize', was == null ? null : was);
    await until(() => getComputedStyle(document.documentElement).getPropertyValue('--fs-sm').trim() === '12px', 3000, 'text size back');
  }

  // w128u3 (o-home's int-w128 walk at 412 and 380): a row keeps one line, its title giving way first
  // (PLAN 4.6): "Directory gone" was cut to "Directory go", no "…", beside a whole "Retry failed export
  // jobs". Another restart brings a can't row of a long title and a stage row of one, one unticked:
  // on every row the stage or the reason shows whole, its words in its tooltip; no word cut inside
  async function rowsGiveWay(AT) {
    key(list(), 'Escape');
    await until(() => !dialog(), 5000, 'Not now closes it');
    RS.fresh(120, [
      { key: 'PROJ-4', title: 'Retry failed export jobs', stage: 0, kind: 'cant', ago: 5760, repo: 'exporter', id: '6b0d4e19', more: { cant: 'no-directory' } },
      { key: 'PROJ-41', title: 'Remove the old export endpoint and its nightly cleanup jobs', stage: 5, kind: 'cant', ago: 5760, repo: 'gateway', id: '9a1e5c03', more: { cant: 'no-directory' } },
      { key: 'PROJ-44', title: 'Rotate the signing keys for every partner integration', stage: 2, kind: 'wait', doing: 'turn ended', youAgo: 300, you: 'Go on', ago: 240, agent: 'Done', repo: 'keys', id: '0f3c2a77' },
    ]);
    await CB.dash.refresh();
    const m = await opened();
    if (!m) return;
    $1('[data-tick]', rowOf('PROJ-44')).click();
    await until(() => rowOf('PROJ-44').getAttribute('aria-checked') === 'false' && (!window.wordclip || wordclip.settled(m)), 3000, 'PROJ-44 unticked, its words fitted');
    const cut = el => el.scrollWidth > el.clientWidth + 0.5 || !!el.dataset.wclip;
    const ends = $all('.rs-li', m).map(r => [text($1('.rs-key', r)), r.getAttribute('aria-checked'), $all('.rs-stage', r).filter(el => getComputedStyle(el).display !== 'none')])
      .flatMap(([k, on, els]) => els.map(el => [k, on, text(el), cut(el) ? 'cut' : 'whole'])).filter(([, , , whole]) => whole !== 'whole');
    // the walk's row (its title cut or not as the width has it) and one whose title must give way under 640
    const cantRow = (k, ttlCut) => { const r = rowOf(k), why = $1('.rs-stage', r), ttl = $1('.rs-ttl', r);
      return [k, text(why), cut(why), ...(ttlCut ? [cut(ttl)] : []), ttl.getBoundingClientRect().right <= why.getBoundingClientRect().left + 0.5]; };
    check(`${AT}: another restart with can't rows of long titles: "Directory gone" whole beside the title; the longer title gives way ${innerWidth < 640 ? '(cut)' : '(whole: there is room)'}`,
      [cantRow('PROJ-4', false), cantRow('PROJ-41', true)], [['PROJ-4', 'Directory gone', false, true], ['PROJ-41', 'Directory gone', false, innerWidth < 640, true]]);
    check(`${AT}: on every row, ticked or not, the stage or the reason shows whole`, ends, []);
    check(`${AT}: another restart: no word is cut inside`, WORDCUT.mid(m), []);
    // the reason's hover is the row's: why it cannot resume, the server's sentence (no title of its own over it)
    const tipOf = el => { const t = el.closest('[title]'); return t ? t.title : ''; };
    check(`${AT}: a can't row's reason, hovered, says why it cannot resume, as the whole row does`,
      ['PROJ-4', 'PROJ-41'].map(k => [k, tipOf($1('.rs-stage', rowOf(k))) === rowOf(k).title && /\S/.test(rowOf(k).title)]), [['PROJ-4', true], ['PROJ-41', true]]);
    return m;
  }

  // resize: the top page narrows the frame to 820, then 560, and widens it again; the one preview moves
  // with it.
  // The dialog hears the width cross 900 by its media query's change, which Chrome sends only in a
  // frame it draws: frameDrawn holds virtual time still for one (frameshim.js), as a browser draws one
  async function resize() {
    const m = await opened();
    if (!m) return;
    check('1000 wide: the preview beside the list', under(), 'beside the list');
    key(list(), 'ArrowDown');
    const to = async w => {
      window.parent.postMessage({ rsResize: w }, '*');
      if (await until(() => innerWidth === w, 5000, `the frame is ${w} wide`) && window.frameDrawn) await frameDrawn();
    };
    await to(820);
    await until(() => under() === 'PROJ-18', 3000, 'the preview folds out at 820');
    check('narrowed to 820: the preview folds out under the selected row, static', [under(), getComputedStyle(prev()).position, $all('.rs-prev', m).length], ['PROJ-18', 'static', 1]);
    // w129b: narrowed again, under 900 still (no media change), the header and the foot wrap anew: the
    // room a scroll into view keeps clear of them follows the window's resize
    await to(560);
    check('narrowed on to 560: a row scrolled into view shows whole between the bar and the foot, the room kept clear theirs at 560', clears(m), [true, true, true, true]);
    await to(1000);
    await until(() => under() === 'beside the list', 3000, 'the preview goes back beside the list');
    check('widened to 1000: the preview back beside the list, sticky under the bar', [under(), getComputedStyle(prev()).position, $all('.rs-prev', m).length], ['beside the list', 'sticky', 1]);
  }

  async function inner() {
    await until(() => window.READY && CB.dash && CB.modal && CB.restart, 30000, 'the app is ready');
    await part(MODE === 'resize' ? resize : fold);
    OUT.error = (window.ERRORS || []).join('\n') || null;
  }

  async function framed() {
    for (const [w, mode] of RUNS) {
      const f = document.createElement('iframe');
      f.style.cssText = `position:fixed;left:0;top:0;border:0;width:${w}px;height:900px;z-index:9999`;
      const got = new Promise(done => {
        const on = e => {
          if (e.source !== f.contentWindow || !e.data) return;
          if (e.data.rsResize) { f.style.width = `${e.data.rsResize}px`; return; }
          if (e.data.rsOut) { removeEventListener('message', on); done(e.data.rsOut); }
        };
        addEventListener('message', on);
        setTimeout(() => done({ cases: [], error: `the ${w} ${mode} frame wrote nothing in 60s` }), 60000);
      });
      f.src = `${location.href.split(/[?#]/)[0]}?world=typical&mode=${mode}#${w}x900`;
      document.body.appendChild(f);
      const r = await got;
      OUT.cases.push(...r.cases);
      if (r.error) OUT.error = [OUT.error, `${w} ${mode}: ${r.error}`].filter(Boolean).join('\n');
      f.remove();
    }
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      if (outer) await framed(); else await inner();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    if (inFrame) window.parent.postMessage({ rsOut: OUT }, '*');
    else document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
