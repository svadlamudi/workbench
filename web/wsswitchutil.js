'use strict';
// wsswitchutil.js: pure helpers of the workspace switcher (wsswitch.js), which Alt+Tab shows as
// macOS's ⌘Tab shows its apps: the tabs most recently shown first (remember, order) and where a
// press starts and steps (start, step). No DOM, so the node tests load it; the browser sees it as the
// global wsswitchutil.

const wsswitchutil = (() => {
  const MAX = 50; // how many recently shown tabs are kept

  // clean keeps the strings of a stored list, each once, at most MAX.
  function clean(v) {
    const out = [];
    for (const x of Array.isArray(v) ? v : []) if (typeof x === 'string' && x && !out.includes(x)) out.push(x);
    return out.slice(0, MAX);
  }

  // remember puts id first in recent, the tabs shown, most recent first.
  const remember = (recent, id) => (typeof id === 'string' && id ? clean([id, ...clean(recent).filter(x => x !== id)]) : clean(recent));

  // order is ids (the tabs there are, in the strip's order) with the recently shown first, most
  // recent first; the rest keep the strip's order after them.
  function order(recent, ids) {
    const there = clean(ids);
    const seen = clean(recent).filter(x => there.includes(x));
    return [...seen, ...there.filter(x => !seen.includes(x))];
  }

  // start is where a first press picks among n tabs: forward the one shown before (1), backward the
  // least recent (n - 1); -1 when there is none to switch to.
  const start = (n, dir) => (n < 2 ? -1 : dir < 0 ? n - 1 : 1);

  // step moves the pick i by dir among n tabs, wrapping around.
  const step = (i, n, dir) => (n < 1 ? -1 : (((i + (dir < 0 ? -1 : 1)) % n) + n) % n);

  // ORDERS are the orders the row may take (Settings › Workspaces › ⌥Tab order): the most recently
  // shown first, or the workspaces that need you before the rest.
  const ORDERS = ['recent', 'needs'];
  const orderOf = v => (ORDERS.includes(v) ? v : ORDERS[0]);

  // needsYou tells a workspace waits on the user: the one bucketing's answer (steputil.bucketOf).
  const needsYou = it => !!it && (typeof steputil !== 'undefined' ? steputil : require('./steputil.js')).bucketOf(it) === 'you';

  // scope is the row: the ids of the Home tab (dash) and of every workspace that is not parked,
  // hidden or archived, whether or not it has a tab. The one shown (current) keeps slot 1, parked or
  // not; the rest go the most recently shown first, then the open tabs in the strip's order (tabs),
  // then the others as the inventory lists them. With order 'needs' the workspaces that need you
  // come right after slot 1, each part keeping its recency.
  function scope(recent, items, { current = '', dash = '', tabs = [], order: how = ORDERS[0] } = {}) {
    const all = (Array.isArray(items) ? items : []).filter(it => it && typeof it.path === 'string' && it.path);
    const live = all.filter(it => it.path === current || !(it.parked || it.hidden || it.archived));
    const there = new Set(live.map(it => it.path));
    const ids = order(recent, [...(dash ? [dash] : []), ...clean(tabs).filter(p => there.has(p)), ...live.map(it => it.path)]);
    const first = ids.includes(current) ? [current] : [];
    const rest = ids.filter(id => id !== current);
    if (orderOf(how) !== 'needs') return [...first, ...rest];
    const by = new Map(live.map(it => [it.path, it]));
    const you = rest.filter(id => needsYou(by.get(id)));
    return [...first, ...you, ...rest.filter(id => !you.includes(id))];
  }

  // flip is where a quick tap goes: the tab shown before the current one, whatever order the row
  // takes, so the tap stays a reflex; '' when there is none.
  const flip = (recent, items, opts = {}) => scope(recent, items, { ...opts, order: ORDERS[0] }).find(id => id !== opts.current) || '';

  // afterClose is where closing the workspace shown (path) from the rail goes, so the rail still
  // marks where you are (AX-01): the one shown before it, as a quick ⌥Tab goes (flip); Home (dash)
  // when that is Home or there is none.
  const afterClose = (recent, items, path, dash) => flip(recent, items, { current: path, dash }) || dash;

  // digit is the tile a digit key selects among n: '1' the first to '9' the ninth, -1 for any other
  // key or a tile that is not there.
  function digit(key, n) {
    const m = /^(?:Digit|Numpad)?([1-9])$/.exec(String(key == null ? '' : key));
    return m && +m[1] <= n ? +m[1] - 1 : -1;
  }

  // ACTIONS are the chip actions the A key runs from the row, by primary id: the ones that are
  // reversible and ask for nothing (Resume, Continue, Send round, Pull).
  const ACTIONS = ['resume', 'stop-pending', 'send-round', 'pull'];

  // actOf is what A runs on a workspace with this chip and primary: {id, label}, or null when its
  // chip has no action of its own, the action is disabled, needs input (a fresh session asks for its
  // repos first) or is not one of ACTIONS.
  function actOf(chip, primary) {
    const a = chip && chip.action, p = primary;
    if (!a || !a.own || a.disabled || !p || p.disabled || !ACTIONS.includes(p.id)) return null;
    if (/…\s*$/.test(String(a.label))) return null;
    return { id: p.id, label: String(a.label) };
  }

  return { MAX, ORDERS, ACTIONS, clean, remember, order, orderOf, needsYou, scope, flip, afterClose, digit, actOf, start, step };
})();

if (typeof module !== 'undefined') module.exports = wsswitchutil;
