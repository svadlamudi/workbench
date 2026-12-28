'use strict';
// hiddendenvscases.js: w127d, the hidden-buttons sweep, for the Environments tab (envs.js) and the
// Stats tab (stats.js), run in hiddend-envs.html on roundsstub.js, envstub.js and envsstub.js (ACME-12's
// envs, ACME-9's sandbox whose space is gone, the dev env queue). Each case is a row of the survey
// (qa/o-chrome/w127-hidden-survey.md, section 4): the button stands in the state that used to hide it,
// off, with why as its tooltip or its status as its label, and a click on it does nothing and sends
// nothing. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const off = el => (el ? [words(el), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  const rows = () => qa('#tabview .envs-row:not(.mo-ghost)');
  // SENT counts what the page sends the server (any request but a read); EMPTY answers an empty
  // history to Stats
  let SENT = 0, EMPTY = false;
  const served = window.fetch;
  window.fetch = (url, opts) => {
    if (String((opts && opts.method) || (url && url.method) || 'GET').toUpperCase() !== 'GET') SENT++;
    if (EMPTY && String(url).endsWith('/api/today/history')) return Promise.resolve(new Response(JSON.stringify({ day: new Date().toISOString().slice(0, 10), days: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    return served(url, opts);
  };
  const quiet = async el => { if (!el) return 'not drawn'; const n = SENT; el.click(); await sleep(200); return SENT === n; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.dash && CB.dash.data() && CB.shell && CB.shell.tabs);
      CB.shell.tabs.show('envs', 'test');
      await until(() => rows().length >= 4);

      // envs.js:168 the drawer of a sandbox whose workspace is gone: Open workspace stands, "Workspace gone"
      const gone = rows().find(r => /ACME-9/.test(words(r.querySelector('.envs-c-ws'))));
      gone.click();
      await until(() => !q('.envs-drawer').classList.contains('hidden') && !!q('.envs-drawer [data-act="open-ws"]'));
      const openWs = q('.envs-drawer [data-act="open-ws"]');
      check('envs.js:168 a sandbox whose workspace is gone: Open workspace stands, off, "Workspace gone", saying so', off(openWs), ['Workspace gone', true, 'Its workspace is gone']);
      const active = (CB.ws.active() || {}).path;
      check('envs.js:168 a click on "Workspace gone" opens nothing and sends nothing', [await quiet(openWs), (CB.ws.active() || {}).path, !q('.envs-drawer').classList.contains('hidden')], [true, active, true]);
      const live = rows().find(r => /ACME-12/.test(words(r.querySelector('.envs-c-ws'))));
      live.click();
      await until(() => !!q('.envs-drawer [data-act="open-ws"]') && !/ACME-9/.test(words(q('.envs-dtitle'))));
      check('envs.js:168 one with its workspace: Open workspace on', off(q('.envs-drawer [data-act="open-ws"]')).slice(0, 2), ['Open workspace', false]);

      // envs.js:411/421-422 a ticket that waits no longer: Leave the queue and Park stand off
      const host = document.createElement('div');
      host.innerHTML = CB.envs.waitHTML({ key: 'ACME-12', path: '/home/me/ws/ACME-12' });
      check('envs.js:411/421 a ticket that waits no longer: Leave the queue stands as "Not in the queue", Park stands, both off, saying why',
        [words(host.querySelector('.envs-whead b')), [...host.querySelectorAll('.envs-wacts [data-w]')].map(off)],
        ['ACME-12 no longer waits for dev', [['Not in the queue', true, 'ACME-12 is not waiting for dev'], ['Park workspace', true, 'ACME-12 is not waiting for dev']]]);
      const waiting = document.createElement('div');
      waiting.innerHTML = CB.envs.waitHTML({ key: 'ACME-20', path: '/home/me/ws/ACME-20' });
      check('envs.js:421 a ticket that waits: both on', [...waiting.querySelectorAll('.envs-wacts [data-w]')].map(b => [words(b), b.disabled]), [['Leave the queue', false], ['Park workspace', false]]);

      // stats.js:124 nothing shipped yet: the periods stand, off
      EMPTY = true;
      CB.shell.tabs.show('stats', 'test');
      await until(() => !!q('#tabview .sx-page .sx-empty') && qa('#tabview .sx-seg button').length === 3, 8000, 'Stats empty');
      const seg = () => qa('#tabview .sx-seg button');
      check('stats.js:124 nothing shipped yet: Day, Week and Month stand, off, saying why', [q('#tabview .sx-seg').hidden, seg().map(off)],
        [false, ['Day', 'Week', 'Month'].map(p => [p, true, 'Nothing shipped yet: periods show once tickets ship'])]);
      const picked = () => seg().map(b => b.getAttribute('aria-checked'));
      const was = picked(), other = seg().find(b => b.getAttribute('aria-checked') !== 'true');
      check('stats.js:124 a click on an off period picks nothing and sends nothing', [await quiet(other), picked()], [true, was]);
      EMPTY = false;
      CB.shell.tabs.show('envs', 'test');
      CB.shell.tabs.show('stats', 'test');
      await until(() => !q('#tabview .sx-page .sx-empty') && qa('#tabview .sx-period .sx-tile').length > 0, 8000, 'Stats with history');
      check('stats.js:124 with a history the periods are on', seg().map(b => [words(b), b.disabled]), [['Day', false], ['Week', false], ['Month', false]]);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT);
  });
})();
