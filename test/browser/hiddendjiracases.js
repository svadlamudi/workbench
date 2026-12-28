'use strict';
// hiddendjiracases.js: w127d2, the hidden-buttons sweep, for the Show of an issue a search of Jira
// found (dashutil.hitActs and hitShowOff, drawn at dashboard.js:2562 on the Board's row and :2604 as
// issueMenu's item), run in hiddend-jira.html on palettework.html's world: GET /api/jira/search finds
// PROJ-300 for "audit trail", no card of it on the Board, and PROJ-124 for "zebra crossing", one the
// Board has. Each case is a row of the survey (qa/o-chrome/w127-hidden-survey.md, section 3): Show
// stands in its slot, off, with why as its tooltip, and a click on it does nothing and asks nothing.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timeout', 'ok'); return false; } await sleep(30); } return true; }
  const one = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const off = el => (el ? [el.textContent.trim(), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  const row = key => one(`.bj-row[data-key="${key}"]`);
  const acts = key => (row(key) ? [...row(key).querySelectorAll('.bj-acts > *')].map(b => b.textContent.trim()) : ['not drawn']);
  const show = key => row(key) && row(key).querySelector('[data-act="show"]');
  function search(q) {
    const i = one('.bd-search-in');
    i.value = q;
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  }
  // quiet clicks el and says whether nothing changed: no POST, the search and its rows as they were
  const seen = () => [POSTS.length, one('.bd-search-in').value, all('.bj-row').map(r => r.dataset.key), CB.dash.view ? CB.dash.view() : ''];
  const quiet = async el => {
    if (!el) return 'not drawn';
    const was = JSON.stringify(seen());
    el.click();
    await sleep(200);
    return JSON.stringify(seen()) === was;
  };
  const menuShow = hit => { const it = (CB.dash.issueMenu(hit) || []).find(i => /Show/.test(i.html || '')); return it ? [/bm-off/.test(it.html), it.title] : ['not drawn']; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      CB.dash.show();
      CB.dash.setView('board');
      await until(() => CB.dash.data() && one('.bcard[data-id="t:PROJ-123"]'));

      // dashutil.js:2643-2644 (dashboard.js:2562) a hit the Board has no card of: Show stands, off
      search('audit trail');
      await until(() => !!row('PROJ-300'), 8000, 'the Board lists PROJ-300 from Jira');
      check('dashutil.js:2643 (dashboard.js:2562) a hit with no card on the Board: Show stands in its slot, off, saying why', off(show('PROJ-300')), ['Show', true, 'No card on the board yet']);
      check('dashutil.js:2643 the row\'s actions keep their places, Show among them', acts('PROJ-300'), ['Assign to me', 'Show', 'Start…', 'Open in Jira', 'Copy ticket']);
      check('dashutil.js:2643 a click on Show off does nothing and asks nothing', await quiet(show('PROJ-300')), true);
      // dashboard.js:2604 the same hit's item, as the palette lists it (CB.dash.issueMenu)
      const hit300 = JIRA['audit trail'][0];
      check('dashutil.js:2643 (dashboard.js:2604) its menu item stands, off, saying why', menuShow(hit300), [true, 'No card on the board yet']);

      // a hit the Board has a card of: Show is on
      search('zebra crossing');
      await until(() => !!row('PROJ-124'), 8000, 'the Board lists PROJ-124 from Jira');
      check('dashutil.js:2643 (dashboard.js:2562) a hit with a card on the Board: Show is on, saying what it does', off(show('PROJ-124')), ['Show', false, 'Show its card on the board']);
      check('dashutil.js:2643 (dashboard.js:2604) its menu item is on', menuShow(JIRA['zebra crossing'][0]), [false, 'Show its card on the board']);
      check('the page threw no error', (window.ERRORS || []).slice(), []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
