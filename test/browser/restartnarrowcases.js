'use strict';
// restartnarrowcases.js: the restart dialog (restart.js) under 900px wide (PLAN 4.6), run in
// restartnarrow.html on the app as it ships. The top page runs it in a frame 820 x 900, and in one
// 1000 x 900 that it narrows to 820 and widens again on the frame's word; run.mjs's 412 and 380
// frames (narrow.js) run it in the page itself. In each the dialog opens by itself on world typical:
//   one column, the dialog the window less 48 (less 16 under 640), the one preview folded out under
//   the selected row; ↓ and End carry it to the row selected, the row and its preview's top in view;
//   the bar on two lines, the carry tick on the second; under 640 the stage column gone; nothing cut
//   inside a word, no button cut off
//   (1000 → 820 → 1000) the preview beside the list, then under the selected row, then back
// Nothing is posted. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const RUNS = [[820, 'fold'], [1000, 'resize']];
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
    if (window.NARROWGUARD) check(`${AT}: no button cut off, no toast squeezed`, [NARROWGUARD.cut(m), NARROWGUARD.toasts()], [[], []]);
    check(`${AT}: nothing was posted`, RS.calls, []);
  }

  // resize: the top page narrows the frame to 820 and widens it again; the one preview moves with it
  async function resize() {
    const m = await opened();
    if (!m) return;
    check('1000 wide: the preview beside the list', under(), 'beside the list');
    key(list(), 'ArrowDown');
    const to = w => { window.parent.postMessage({ rsResize: w }, '*'); return until(() => innerWidth === w, 5000, `the frame is ${w} wide`); };
    await to(820);
    await until(() => under() === 'PROJ-18', 3000, 'the preview folds out at 820');
    check('narrowed to 820: the preview folds out under the selected row, static', [under(), getComputedStyle(prev()).position, $all('.rs-prev', m).length], ['PROJ-18', 'static', 1]);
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
