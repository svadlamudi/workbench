'use strict';
// swipecases.js: the browser test of sideways swipes, run in swipe.html (run.mjs). Under the app's own
// stylesheets the page takes no sideways overscroll, so that a trackpad's swipe past the end of what a
// pane can scroll never turns into the browser's Back or Forward; the Board's sections still scroll
// sideways and pass a swipe past their ends on to #dash, which has room to scroll sideways in a window
// narrower than the Board's head; and a wheel's deltaX still scrolls a Monaco diff of long lines, the review
// tab's kind, which takes the wheel, at its left edge too. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const monacoIn = () => new Promise((resolve, reject) => {
    window.require.config({ paths: { vs: 'vendor/monaco-0.57.0/vs' } });
    window.require(['vs/editor/editor.main'], () => resolve(window.monaco), reject);
  });
  // wheel sends a wheel of deltaX pixels over el's middle, and answers whether something took it. Its
  // wheelDeltaX, which Monaco reads, is a real wheel's, against deltaX: a constructed one's would be
  // deltaX itself.
  const wheel = (el, deltaX) => {
    const r = el.getBoundingClientRect();
    const e = new WheelEvent('wheel', { deltaX, wheelDeltaX: -deltaX, deltaMode: 0, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const sideways = el => getComputedStyle(el).overscrollBehaviorX;
      check('the page takes no sideways overscroll, so a swipe past a pane\'s end is no Back or Forward', { html: sideways(document.documentElement), body: sideways(document.body) },
        { html: 'none', body: 'none' });

      const secs = document.querySelector('#board .bd-secs');
      secs.scrollLeft = 120;
      check('the Board\'s sections still scroll sideways, and pass a sideways swipe past their ends on to #dash', { overscroll: sideways(secs), wider: secs.scrollWidth > secs.clientWidth, left: secs.scrollLeft },
        { overscroll: 'auto', wider: true, left: 120 });

      const monaco = await monacoIn();
      const long = n => Array.from({ length: 12 }, (_, i) => `const line${i} = "${'x'.repeat(n + i)}";`).join('\n');
      const diff = monaco.editor.createDiffEditor(document.getElementById('diff'), {
        dimension: { width: 760, height: 300 }, readOnly: true, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false, minimap: { enabled: false },
        scrollBeyondLastLine: false, smoothScrolling: false, diffWordWrap: 'off', scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: false },
      });
      diff.setModel({ original: monaco.editor.createModel(long(240), 'go'), modified: monaco.editor.createModel(long(260), 'go') });
      const mod = diff.getModifiedEditor();
      const lines = mod.getDomNode().querySelector('.view-lines');
      check('the diff\'s lines are wider than its side', await until(() => mod.getScrollWidth() > mod.getLayoutInfo().width + 200), true);

      const forward = wheel(lines, 240);
      const moved = mod.getScrollLeft();
      check('a wheel\'s deltaX scrolls the diff\'s code sideways, and the diff takes the wheel', { moved: moved > 0, taken: forward }, { moved: true, taken: true });
      const back = wheel(lines, -100000);
      check('back past its left edge, the diff stops at its start and still takes the wheel', { left: mod.getScrollLeft(), taken: back }, { left: 0, taken: true });
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
