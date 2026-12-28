'use strict';
// hidden-docscases.js: the hidden-buttons sweep (w127e) on the comments on documents (doccomments.js),
// run in hidden-docs.html (run.mjs): the QA Report's strip lists its outdated comments, the passages
// they were on gone: a draft's row has Discard, and a comment sent with a round keeps it, off, saying
// why (Resolve it instead), a click on it discarding nothing. The chip with no comments: qacases.js.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $1 = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const off = el => (el ? [words(el), el.disabled === true, el.title] : null);
  // two comments on the QA report whose passages are gone: a draft, and one sent with round 1
  const gone = (id, status, round) => ({ id, kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-qa-4.md', role: 'qa', heading: '' }, file: '', side: '', start: 3, end: 3,
    anchor: 'A passage that is gone.', body: `comment ${id}`, status, round, created: new Date().toISOString(), updated: new Date().toISOString() });
  PQ.review.comments.push(gone('q8', 'outdated', 0), gone('q9', 'outdated', 1));

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && CB.ws.dashData() && S.pid === 'acme-12', 30000, 'the app is ready');
      await until(() => !!CB.reviews.state(PQ.space), 10000, 'the review is read');
      CB.panes.show('artifacts');
      CB.artifacts.report('ACME-12-qa-4.md');
      const strip = () => $1('#rpArtifacts .dc-strip:not(.hidden)');
      const row = id => strip() && strip().querySelector(`.dc-row[data-id="${id}"]`);
      await until(() => !!row('q8') && !!row('q9'), 15000, 'the Report\'s strip: its outdated comments');
      check('an outdated draft\'s row: Discard on', off(row('q8').querySelector('[data-dc="discard"]')).slice(0, 2), ['Discard', false]);
      const d = row('q9').querySelector('[data-dc="discard"]');
      check('a comment sent with round 1: Discard keeps its place, off, saying why', off(d), ['Discard', true, 'Sent with round 1: Resolve it instead']);
      const was = JSON.stringify(CB.reviews.state(PQ.space).comments.map(c => [c.id, c.status]));
      d.click();
      await sleep(150);
      check('a click on it discards nothing', JSON.stringify(CB.reviews.state(PQ.space).comments.map(c => [c.id, c.status])), was);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
