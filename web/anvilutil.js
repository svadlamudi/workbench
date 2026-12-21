'use strict';
// anvilutil.js: what the anvil's card says (anvilcard.js). The anvil is the Home entry that heads
// the rail, the Tree and the tab strip; resting on it lists the top views, each on one line: its
// glance (meta), a few counts and dots in the app's state colours, read at a look; the whole of it
// in words (line) is the row's tooltip and aria-label.
const anvilutil = (() => {
  const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const AGE_SHOWN = HOUR; // how long the oldest ask has waited before Home's glance shows its age
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const joined = parts => parts.filter(Boolean).join(' · ');

  // age is a span in the card's words: 5m, 2h, 3d.
  function age(ms) {
    const a = Math.max(0, +ms || 0);
    if (a < HOUR) return `${Math.max(1, Math.round(a / MIN))}m`;
    if (a < 2 * DAY) return `${Math.round(a / HOUR)}h`;
    return `${Math.round(a / DAY)}d`;
  }

  // homeLine is Home in a line: what needs you in the badge's own words (steputil.needing's tip: "13
  // asks in 7 workspaces · 1 ask not in a workspace") and how long the oldest has waited, then the
  // workspaces by state (homeutil.counts): stopped, working, waiting on others.
  function homeLine(counts, asks, now, needing) {
    const c = counts || {}, open = list(asks), need = needing || {};
    const times = open.map(a => Date.parse(a && a.since)).filter(t => t > 0);
    const needs = open.length ? joined([need.n && need.tip ? need.tip : plural(open.length, 'ask'), times.length ? `oldest ${age(now - Math.min(...times))}` : '']) : '';
    const fleet = joined([c.stopped ? `${c.stopped} stopped` : '', c.working ? `${c.working} working` : '', c.others ? `${c.others} waiting` : '']);
    return joined([needs, fleet]) || (c.total ? `Nothing needs you · ${plural(c.total, 'workspace')}` : 'No workspaces yet');
  }

  // boardLine counts the board's tickets and the pull requests to review, and of those how many
  // others asked you to review (requests).
  function boardLine(board) {
    const b = board || {};
    const reviews = b.reviews ? plural(b.reviews, 'review') + (b.requests ? `, ${b.requests} requested of you` : '') : '';
    return joined([b.tickets ? plural(b.tickets, 'ticket') : '', reviews]) || 'No tickets on the board';
  }

  // envsLine counts the environments, then who holds the dev env's lock and who waits for it.
  // known: false until the environments were read once: the line names no number then.
  function envsLine(envs) {
    const e = envs || {};
    if (e.known === false) return 'Environments';
    return joined([e.count ? plural(e.count, 'environment') : '', e.bad ? `${e.bad} in trouble` : '', e.holder ? `${e.name || 'dev env'} held by ${e.holder}` : '', e.waiting ? `${e.waiting} waiting` : '']) || 'No environments running';
  }

  // The glance's marks: a count badge (tone 'you' orange, else neutral), a dot in a state's colour
  // with its number, a plain dim number, a dim age, a shortcut.
  const badge = (n, tone = '') => ({ kind: 'badge', n, tone });
  const dot = (n, tone) => ({ kind: 'dot', n, tone });
  const count = n => ({ kind: 'count', n });

  // homeMeta is Home at a glance: the asks waiting on you as the orange badge (the anvil's own
  // count, needing.n), the oldest one's age once it has waited AGE_SHOWN, then the workspaces stopped
  // (red) and working (blue). Where they are and who else waits are Home's to say.
  function homeMeta(counts, asks, now, needing) {
    const c = counts || {}, open = list(asks), need = needing || {}, out = [];
    const n = need.n || open.length;
    if (n) out.push(badge(n, 'you'));
    const times = open.map(a => Date.parse(a && a.since)).filter(t => t > 0);
    const waited = times.length ? now - Math.min(...times) : 0;
    if (n && waited >= AGE_SHOWN) out.push({ kind: 'age', text: age(waited) });
    if (c.stopped) out.push(dot(c.stopped, 'fail'));
    if (c.working) out.push(dot(c.working, 'work'));
    return out;
  }

  // boardMeta is the Board at a glance: its tickets, a plain number; the reviews as a badge, orange
  // while others asked you for any (it counts those), else neutral.
  function boardMeta(board) {
    const b = board || {}, out = [];
    if (b.tickets) out.push(count(b.tickets));
    if (b.requests) out.push(badge(b.requests, 'you'));
    else if (b.reviews) out.push(badge(b.reviews));
    return out;
  }

  // envsMeta is the environments at a glance: how many, a plain number, and a dot only where one
  // needs a look: red for those in trouble, orange for others waiting on your dev env's lock.
  function envsMeta(envs) {
    const e = envs || {}, out = [];
    if (e.known === false) return out;
    if (e.count) out.push(count(e.count));
    if (e.bad) out.push(dot(e.bad, 'fail'));
    if (e.holder && e.waiting) out.push(dot(e.waiting, 'you'));
    return out;
  }

  const METAS = {
    home: (x, now) => homeMeta(x.counts, x.asks, now, x.needing),
    board: x => boardMeta(x.board),
    envs: x => envsMeta(x.envs),
  };

  const LINES = {
    home: (x, now) => homeLine(x.counts, x.asks, now, x.needing),
    board: x => boardLine(x.board),
    envs: x => envsLine(x.envs),
    stats: x => x.stats || 'Shipped, cycle time, prompts',
  };
  const ORDER = ['home', 'board', 'envs', 'stats'];

  // rows are the card's rows: the listed top views in their order (order: the ids as the user put
  // them, which the Home tab row shares; else the card's own), then Settings, which has no line; each
  // {id, label, icon, line, meta, kbd, current}: line the row in words, meta its glance (homeMeta…),
  // kbd its shortcut (keys: {id: key}). tabs: [{id, label, icon, hidden}]; current: the view shown.
  function rows({ tabs, current = '', now = Date.now(), order = null, keys = {}, ...live } = {}) {
    const known = new Map(list(tabs).map(t => [t.id, t]));
    const first = list(order).length ? list(order) : ORDER, rank = id => first.indexOf(id) + 1 || 99;
    const shown = list(tabs).filter(t => t && !t.hidden && t.id !== 'settings').sort((a, b) => rank(a.id) - rank(b.id));
    const settings = { id: 'settings', label: 'Settings', ...(known.get('settings') || {}), icon: 'settings' };
    return [...shown, settings].map(t => ({
      id: t.id, label: t.label || t.id, icon: t.icon || 'home',
      line: LINES[t.id] ? LINES[t.id](live, now) : '',
      meta: METAS[t.id] ? METAS[t.id](live, now) : [],
      kbd: (keys && keys[t.id]) || '',
      current: t.id === current,
    }));
  }

  // markHTML is the anvil itself, the app's orange mark, wherever a nav mode puts its Home entry.
  const markHTML = () => '<span class="anvil-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M2.5 7.5Q5.5 6 8 6H21V9.5H17.5C16.6 9.5 16 10.2 16 11V13C16 13.6 16.5 14 17 14.2L19 15V18H6V15L8 14.2C8.5 14 9 13.6 9 13V11C9 10.2 8.4 9.5 7.5 9.5C5.5 9.5 3.8 8.8 2.5 7.5Z"/></svg></span>';

  return { markHTML, age, AGE_SHOWN, homeLine, boardLine, envsLine, homeMeta, boardMeta, envsMeta, rows };
})();

if (typeof module !== 'undefined') module.exports = anvilutil;
