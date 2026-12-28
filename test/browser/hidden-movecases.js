'use strict';
// hidden-movecases.js: the hidden-buttons sweep (w127e) on a review space's outdated draft in
// Comments, run in hidden-move.html (run.mjs): its Move to new line keeps its place, off, saying why,
// while where it moved is being read and once the read finds no matching line on the new code
// (Rewrite it), a click on it moving nothing; Rewrite and Drop stay on. GET /api/reviews/outdated is
// held until a case answers it. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const { SPACE } = PUBLISH;
  // the read of where the outdated draft moved, held until answer() lets it go with no line for it
  let answer = null;
  const held = new Promise(r => { answer = r; });
  const real = window.fetch;
  window.fetch = async (url, opts) => {
    if (!/\/api\/reviews\/outdated/.test(String(url))) return real(url, opts);
    await held;
    return new Response(JSON.stringify({ workspace: SPACE, moves: [{ id: 'o1', file: 'api-308/pkg/x.go', was: 42, line: 0, text: '' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY, 30000, 'the app is ready');
      const was = CB.ws.askSpace;
      CB.ws.askSpace = p => (p === SPACE ? MARK : was(p));
      await CB.reviews.load(SPACE);
      CB.inventory.refresh();
      CB.panes.show('comments');
      const btns = () => qa('.cm-move .btn').map(b => [words(b), b.disabled, b.disabled ? b.title : '']);
      await until(() => qa('.cm-move .btn').length === 3, 10000, 'the outdated draft\'s actions');
      check('while where it moved is read: Move to new line keeps its place, off, saying so', btns(),
        [['Move to new line', true, 'Looking for its line on the new code…'], ['Rewrite', false, ''], ['Drop', false, '']]);
      answer();
      await until(() => /No matching/.test(q('.cm-move [data-act="move"]').title), 10000, 'the read answers');
      check('no matching line on the new code: Move to new line off, saying to rewrite it', btns(),
        [['Move to new line', true, 'No matching line on the new code: Rewrite it'], ['Rewrite', false, ''], ['Drop', false, '']]);
      const posts = POSTS.length;
      q('.cm-move [data-act="move"]').click();
      await sleep(150);
      check('a click on it moves nothing', [POSTS.length - posts, REVIEW.comments.find(c => c.id === 'o1').status], [0, 'outdated']);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
