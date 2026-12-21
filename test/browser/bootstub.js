'use strict';
// bootstub.js: the server boot.html's app talks to (window.fetch), the browser state it starts from
// and a log of what happened when. The Dashboard is the tab shown last (ws.active), as on a reload of
// a page left on it; GET /api/profile answers with test/fixtures/profile.json, read from disk, a real
// asynchronous read, no faster than a loopback request; every other route at once, an unknown one 404.
// boothold.html sets HOLD_API first: every GET /api/ waits until RELEASE().
(() => {
  const AWAY = window.AWAY = '/code/spaces/PROJ-900';
  try { localStorage.clear(); } catch { /* none */ }
  // BOOT_AWAY (bootaway.html) is a reload of a page left away from the Dashboard (a workspace): the
  // Dashboard, Home and Today stay hidden through the boot
  localStorage.setItem('cb.ws.active', JSON.stringify(window.BOOT_AWAY ? AWAY : '#dashboard'));
  if (window.BOOT_AWAY) localStorage.setItem('cb.ws.open', JSON.stringify([{ path: AWAY, key: 'PROJ-900' }]));
  document.documentElement.dataset.profile = 'fixture';

  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));

  // LOG is what happened, in order, each with whether the profile was in then.
  window.LOG = [];
  const log = (what, extra = {}) => LOG.push({ what, profileLoaded: typeof wbprofile !== 'undefined' && wbprofile.isLoaded(), ...extra });
  document.addEventListener('cb:dash-view', e => log('cb:dash-view', { view: e.detail && e.detail.view }));
  document.addEventListener('cb:ready', () => log('cb:ready'));

  const now = Date.now(), iso = t => new Date(t).toISOString();
  const day = iso(now).slice(0, 10), dayFrom = Date.parse(day + 'T00:00:00Z'), yday = iso(dayFrom - 864e5).slice(0, 10);
  const pr = (repo, number, o) => ({ url: `https://github.com/acme/${repo}/pull/${number}`, repo: 'acme/' + repo, number, title: 'PROJ-900: Export invoices as CSV',
    author: 'alice', draft: false, state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', checks: 'green', ticket: 'PROJ-900', onBoard: false, titleKey: 'PROJ-900',
    turn: 'you', since: iso(now - 48 * 60000), updatedAt: iso(now - 48 * 60000), createdAt: iso(now - 3 * 864e5), reasons: [], ...o });
  // the ticket of the workspace BOOT_AWAY reloads into: in review, its PR the inbox's worker#7
  const AWAY_TICKET = () => ({ key: 'PROJ-900', title: 'Export invoices as CSV', status: 'in-review', column: 'in-review', space: { path: AWAY }, sessions: [], lastActivity: iso(now - 3600000),
    repos: [{ name: 'worker', pr: { url: 'https://github.com/acme/worker/pull/7', number: 7, state: 'OPEN', ci: 'green' } }] });
  const spend = { todayUSD: 0, turnsToday: 0, turnsWeek: 0, weekUSD: 0 };
  const ROUTES = {
    'GET /api/projects': () => [],
    'GET /api/dashboard': () => ({ generatedAt: iso(Date.now()), tickets: window.BOOT_AWAY ? [AWAY_TICKET()] : [], sessions: [], epics: [], spaces: [], sessionBoard: {}, refreshEvery: 1800,
      refresh: { running: false, finishedAt: iso(now - 600000), trigger: 'auto' } }),
    'GET /api/today': () => ({ day, dayStart: '00:00', label: 'Today', generatedAt: iso(Date.now()), now: iso(Date.now()), startedAt: iso(now - 3600000),
      nextDayAt: iso(dayFrom + 864e5), utcOffset: '+00:00', zone: 'UTC', journal: { since: iso(dayFrom - 7 * 864e5) }, lockDay: { holds: [], waits: [] }, sources: {},
      statusSince: {}, windows: { today: { from: iso(dayFrom), label: 'Today so far', to: iso(Date.now()) },
        yesterday: { basis: 'activity', day: yday, extra: [], from: iso(dayFrom - 864e5), label: 'Yesterday', skipped: [], to: iso(dayFrom) } },
      recap: { today: { groups: [], totals: {} }, yesterday: { groups: [], totals: {} } }, stats: { cycleDays: {}, days: [], prompts: [], shipped: {} } }),
    'GET /api/today/tasks': q => ({ day: q.get('day'), items: [] }),
    'GET /api/today/history': () => ({ day, days: [], from: yday, generatedAt: iso(Date.now()), github: { backfill: 'done', error: '', fetchedAt: iso(now), from: yday }, reach: {} }),
    'GET /api/inbox': () => ({ fetchedAt: iso(now - 60000), refreshing: false, error: '', login: 'me', lookback: '', orgs: [], rate: { low: false },
      mine: [window.BOOT_AWAY ? pr('worker', 7, { reviewDecision: 'APPROVED', approved: true, mergeState: 'CLEAN', reasons: [{ code: 'ready-to-merge' }] }) : pr('worker', 7)], requested: [pr('web', 46, { author: 'bob', ticket: '', titleKey: '', reasons: [{ code: 'requested', via: 'direct' }] })],
      replied: [], quiet: [], activity: [], total: { mine: 1, requested: 1 }, more: {} }),
    'GET /api/agent/briefing': q => ({ day: q.get('day'), briefing: null, spend }),
    'POST /api/agent/briefing': (q, body) => [202, { day: body.day, briefing: { conv: 'c0ffee00-0000-4000-8000-000000000001', status: 'running', auto: !!body.auto,
      startedAt: iso(Date.now()) }, spend }],
  };
  // readFile reads a file of the tree, relative to the page's base (web/), asynchronously.
  const readFile = rel => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', new URL(rel, document.baseURI).href);
    x.onload = () => resolve(x.responseText);
    x.onerror = () => reject(new Error('cannot read ' + rel));
    x.send();
  });
  const answer = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  window.CALLS = [];
  window.DASH_ANSWERS = [];
  window.BRIEFS = [];
  // HOLD_API (set before this script) holds every GET /api/ until RELEASE(): a server that took the
  // calls and does not answer. A held call's signal still aborts it, as a real fetch's does.
  const held = [];
  window.HELD = () => held.length;
  window.RELEASE = () => { window.HOLD_API = false; held.splice(0).forEach(go => go()); };
  const hold = opts => new Promise((resolve, reject) => {
    held.push(resolve);
    if (opts.signal) opts.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    CALLS.push(key + u.search);
    if (window.HOLD_API && method === 'GET' && u.pathname.startsWith('/api/')) await hold(opts);
    if (key === 'GET /api/profile') {
      const text = await readFile('../test/fixtures/profile.json');
      log('profile answered');
      return answer(text);
    }
    let body = null;
    if (typeof opts.body === 'string') { try { body = JSON.parse(opts.body); } catch { body = opts.body; } }
    if (key === 'POST /api/agent/briefing') { BRIEFS.push(body); log('briefing posted', { inboxRead: CALLS.some(c => c.startsWith('GET /api/inbox')) }); }
    const route = ROUTES[key];
    if (!route) return new Response('404 page not found', { status: 404 });
    // GET /api/dashboard answers under an ETag naming it less generatedAt, and a poll naming that tag
    // with 304 and no body, as the server does; DASH_ANSWERS lists the statuses
    if (key === 'GET /api/dashboard') {
      const { generatedAt, ...same } = route(u.searchParams, body), text = JSON.stringify(same);
      let sum = 0;
      for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) >>> 0;
      const tag = `"${sum.toString(16)}"`, named = new Headers(opts.headers || {}).get('If-None-Match') === tag;
      DASH_ANSWERS.push(named ? 304 : 200);
      return named ? new Response(null, { status: 304, headers: { ETag: tag } })
        : new Response(JSON.stringify({ generatedAt, ...same }), { status: 200, headers: { 'Content-Type': 'application/json', ETag: tag } });
    }
    const r = route(u.searchParams, body);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
