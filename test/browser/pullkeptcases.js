'use strict';
// pullkeptcases.js: Pull in latest main opens at once on the kept status (design/bg-work round 7),
// run in pullkept.html. For a space the page has read nothing of, the dialog reads the status as the
// last fetch left it (main-status fetch=0, which fetches nothing) and shows its rows at once, held
// under the loading bar with Pull in off, while the fetch runs; the fetch's answer replaces them
// whenever it comes, a kept read answering after it changing nothing. Opened again, the dialog stands
// on what the fetch read, its subtitle too. Not a job: no activity record. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const q = s => document.querySelector(s), qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  // two spaces the page has read nothing of; each one's status, kept (fetch=0) and fetched, answered
  // when the case opens its gate
  const A77 = '/home/me/ws/ACME-77', A78 = '/home/me/ws/ACME-78';
  const repo = (name, behind, key) => ({ name, branch: `me/${key}`, behind, offers: [{ strategy: 'rebase' }], default: 'rebase' });
  const STATUS = {
    [A77]: { kept: { repos: [repo('api', 1, 'ACME-77')], title: 'Tidy the export' }, fetch: { repos: [repo('api', 3, 'ACME-77'), repo('web', 2, 'ACME-77')], title: 'Tidy the export' } },
    [A78]: { kept: { repos: [repo('api', 1, 'ACME-78'), repo('lib', 1, 'ACME-78')], title: 'Name the queue' }, fetch: { repos: [repo('api', 5, 'ACME-78')], title: 'Name the queue' } },
  };
  const gates = {}, asked = [];
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), space = u.searchParams.get('workspace');
    if (u.pathname === '/api/workspace/main-status' && STATUS[space]) {
      const which = u.searchParams.get('fetch') === '0' ? 'kept' : 'fetch';
      asked.push(which);
      await new Promise(go => { gates[space + ' ' + which] = go; });
      return new Response(JSON.stringify(STATUS[space][which]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return inner(url, opts);
  };
  const release = (space, which) => { const go = gates[space + ' ' + which]; delete gates[space + ' ' + which]; if (go) go(); return !!go; };

  const dlg = () => q('.pm-dialog');
  const names = () => qa('.pm-dialog .pm-row .pm-name').map(words);
  const sub = () => words(q('.pm-dialog .wm-sub') || q('.pm-dialog .dc-title'));
  const pullIn = () => qa('.pm-dialog button').find(b => /^Pull in/.test(words(b)));
  const held = () => !!dlg() && q('.pm-dialog .pm-repos').getAttribute('data-ld-bar') === 'on';
  const spinning = () => !!q('.pm-dialog .pm-repos > .ld-spin');
  const shut = async () => { const c = q('.pm-dialog .btn.cancel'); if (c) c.click(); await until(() => !dlg(), 3000, 'the dialog closes'); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12', 20000, 'the app ready');
      const records = () => (CB.activity && CB.activity.all ? CB.activity.all().length : 0);
      const before = records();

      await part(async () => {
        CB.pullMain.open(A77);
        await until(() => !!dlg() && asked.includes('kept') && asked.includes('fetch'), 3000, 'the dialog asks for both');
        check('it opens at once, asking for the kept status and the fetch together; while neither answered, the fetch\'s spinner', [[...asked].sort(), spinning()], [['fetch', 'kept'], true]);
        release(A77, 'kept');
        await until(() => names().length > 0, 3000, 'the kept rows');
        await until(() => held(), 3000, 'the loading bar');
        check('the kept status shows at once, its rows held under the loading bar, Pull in off, its title in the subtitle',
          [names(), held(), !!pullIn() && pullIn().disabled, sub().includes('Tidy the export'), spinning()], [['api'], true, true, true, false]);
        release(A77, 'fetch');
        await until(() => names().length === 2 && !held(), 5000, 'the fetched rows, the bar off');
        check('the fetch\'s answer replaces the kept rows; the bar goes and Pull in comes on', [names(), held(), pullIn().disabled], [['api', 'web'], false, false]);
        await shut();
      });

      await part(async () => {
        asked.length = 0;
        CB.pullMain.open(A77);
        await until(() => !!dlg() && asked.includes('fetch'), 3000, 'the second look asks');
        const first = names();
        await until(() => held(), 3000, 'the bar over the kept rows');
        check('opened again, it stands at once on what the fetch read, held, its subtitle too, and asks no kept status', [first, held(), sub().includes('Tidy the export'), [...asked]], [['api', 'web'], true, true, ['fetch']]);
        release(A77, 'fetch');
        await until(() => !held() && !pullIn().disabled, 5000, 'the second fetch');
        await shut();
      });

      await part(async () => {
        // forced: the fetch answers before the kept status; the kept one, late, changes nothing
        asked.length = 0;
        CB.pullMain.open(A78);
        await until(() => !!dlg() && asked.length === 2, 3000, 'ACME-78 asks for both');
        release(A78, 'fetch');
        await until(() => names().length === 1 && !pullIn().disabled, 5000, 'the fetched row');
        release(A78, 'kept');
        await sleep(300);
        check('forced: the fetch answers first; the kept status answering late changes nothing: the fetched row, no bar, Pull in on', [names(), held(), pullIn().disabled, sub().includes('Name the queue')], [['api'], false, false, true]);
        await shut();
      });

      check('Not a job: the dialog\'s reads leave no activity record', records(), before);
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
