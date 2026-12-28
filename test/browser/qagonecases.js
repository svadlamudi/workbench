'use strict';
// qagonecases.js: w129h, run in qagone.html (run.mjs). ACME-12's captures as its folder lists them,
// and acme-12_after_deleted.png, gone from it, that a comment is on (qagonestub.js). The gallery
// draws every capture with the gone one last, saying where it was; its viewer shows the annotated
// copy, labelled as what is left of it. Before, rowOf read goneWords, whose definition the redesign
// dropped: the gallery threw and drew nothing ("All 83", an empty grid). It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const tiles = () => $all('#rpArtifacts .af-body .af-tile').filter(el => el.offsetParent);
  const tile = name => tiles().find(el => el.dataset.name === name) || null;
  const WHERE = /^Gone from (~\/ws|\/home\/me\/ws)\/ACME-12\/docs\/qa$/;
  // errors are the page's uncaught errors and its rejections, as their first line
  const errors = [];
  addEventListener('error', e => errors.push(String((e.error && e.error.message) || e.message)));
  addEventListener('unhandledrejection', e => errors.push(String((e.reason && e.reason.message) || e.reason)));

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 10000, 'ACME-12 shown');
      CB.panes.show('artifacts');
      CB.artifacts.view('gallery');
      await until(() => tiles().length > 0, 8000, 'the gallery drew its captures');
      await until(() => !!tile(GONE.name), 5000, 'the gone capture in the gallery');
      check('w129h the gallery draws the captures listed and the gone one, last', [tiles().length >= 5, tiles().length && tiles()[tiles().length - 1].dataset.name], [true, GONE.name]);
      const meta = words(tile(GONE.name)).split(' · ').map(w => w.trim()).find(w => w.startsWith('Gone from')) || words(tile(GONE.name));
      check('w129h the gone capture says where it was', WHERE.test(meta), true);

      // its viewer: the annotated copy, labelled with where the capture was and the comment kept it
      CB.artifacts.open(GONE.name);
      const lbl = () => $1('#rpArtifacts .af-stage-lbl');
      await until(() => !!lbl(), 5000, 'the gone capture\'s stage label');
      const said = words(lbl());
      check('w129h its viewer labels the annotated copy as what is left of it', [WHERE.test(said.split(':')[0]), / the annotated copy kept with comment \d+$/.test(said), (lbl().querySelector('span[title]') || {}).title], [true, true, GONE.path]);
      check('w129h nothing threw (no "goneWords is not defined")', errors.concat(ERRORS || []).filter((e, i, a) => a.indexOf(e) === i), []);
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
