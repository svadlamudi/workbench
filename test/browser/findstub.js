'use strict';
// findstub.js: what find.html adds to overviewstub.js's server: GET /api/findinfiles answering from
// the query (FIND_ASKS keeps what was asked): "retry" two files of ACME-12, one line of them long
// with its match far to the right; "many" a capped answer; a query with an unclosed ( under regex a
// 400; "slow" after a wait; "mo-a", "mo-b" and "mo-big" the motion cases' files; anything else nothing. Every other route is overviewstub.js's.
(() => {
  const base = window.fetch, { P } = window.OV;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const m = (rel, line, text, word) => {
    const ranges = [];
    for (let at = text.toLowerCase().indexOf(word); at >= 0; at = text.toLowerCase().indexOf(word, at + word.length)) ranges.push([at, at + word.length]);
    return { path: `${P.a12}/${rel}`, rel, repo: rel.split('/')[0], line, col: ranges[0] ? ranges[0][0] : 0, text, ranges };
  };
  const LONG = '\t\treturn fmt.Errorf("the upload of %s to the bucket %s failed after %d attempts, the last one with: %w; will retry", name, bucket, n, err)';
  const RETRY = [m('api/worker/retry.go', 11, '// retry runs fn until it answers nil', 'retry'), m('api/worker/retry.go', 41, '\tfor retry := 0; retry < max; retry++ {', 'retry'), m('api/worker/retry.go', 57, LONG, 'retry'),
    m('web/src/upload.ts', 8, 'export const retry = (fn: () => Promise<void>) => fn();', 'retry')];
  // MOVES are the answers of the motion cases (MO-flows-10): two files, one of them swapped, and 70
  const MOVES = { 'mo-a': [m('api/a.go', 1, 'zeta one', 'zeta'), m('api/a.go', 2, 'zeta two', 'zeta'), m('api/b.go', 3, 'zeta three', 'zeta')],
    'mo-b': [m('api/a.go', 1, 'zeta one', 'zeta'), m('api/a.go', 2, 'zeta two', 'zeta'), m('api/c.go', 4, 'zeta four', 'zeta')],
    'mo-big': Array.from({ length: 70 }, (_, i) => m(`api/f${i}.go`, 1, 'zeta', 'zeta')) };
  window.FIND_ASKS = [];
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (u.pathname !== '/api/findinfiles') return base(url, opts);
    const q = u.searchParams.get('q') || '', ask = Object.fromEntries(u.searchParams);
    FIND_ASKS.push(ask);
    if (ask.regex && /\([^)]*$/.test(q)) return json({ error: 'fatal: command line, \'' + q + '\': Unmatched ( or \\(' }, 400);
    if (q === 'slow') await new Promise(r => setTimeout(r, 600));
    if (/^retry$/i.test(q) && !ask.mask && !ask.dir && !ask.word) return json({ matches: RETRY, files: 2, ms: 14, truncated: false });
    if (q === 'many') return json({ matches: RETRY, files: 2, ms: 41, truncated: true });
    if (MOVES[q]) return json({ matches: MOVES[q], files: new Set(MOVES[q].map(x => x.rel)).size, ms: 5, truncated: false });
    return json({ matches: [], files: 0, ms: 3, truncated: false });
  };
})();
