'use strict';
// shellutil.js: pure helpers of the shell (shell.js, inventory.js, rail.js, wsheader.js): one state
// per workspace, its initials and group label, the lifecycle stepper, what comes next, the HTML of
// the shared marks, the asks' order, the prefs schema, and the inventory folded from the overview's
// cards. No DOM, so the node tests load it; the browser sees it as the global shellutil.

const shellutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const STATES = ['you', 'work', 'wait', 'waitYou', 'idle', 'done', 'fail'];
  const STATE_WORDS = { you: 'Needs you', work: 'Agent working', wait: 'Blocked on others', waitYou: 'Blocked on you', idle: 'Idle', done: 'Done', fail: 'Failed or stopped' };

  const isOpenAsk = a => !!a && (a.state == null || a.state === 'open');

  function isDone(card, extra) {
    if (extra.merged || extra.approved) return true;
    const lane = str(card.lane);
    if (lane === 'merged' || lane === 'done' || lane === 'staging') return true;
    const prs = card.prs || {};
    return prs.n > 0 && prs.merged === prs.n;
  }

  function stateOf(card, asks, extra) {
    const c = card || {}, x = extra || {};
    const open = list(asks).filter(isOpenAsk);
    if (x.stopped || (x.dead && +x.exitCode !== 0)) return 'fail';
    if (open.length && x.blocked) return 'waitYou';
    if (open.length) return 'you';
    if (c.status === 'working' || c.status === 'starting') return 'work';
    if (c.status === 'waiting' || c.status === 'turn') return 'you';
    if (x.waitingOn) return 'wait';
    if (isDone(c, x)) return 'done';
    return 'idle';
  }

  const digitsOf = s => str(s).replace(/\D/g, '');
  const isNt = k => /^nt-/.test(str(k));
  const stackBase = k => str(k).replace(/-stack$/, '');

  function wordInitials(key) {
    const words = str(key).replace(/^nt-/, '').split(/[-_\s]+/).filter(w => w && !/^\d+$/.test(w));
    if (!words.length) return str(key).slice(0, 2).toUpperCase();
    if (words[0].length <= 2) return words[0].toUpperCase();
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return words[0].slice(0, 2).toUpperCase();
  }

  function initials(items) {
    const out = new Map();
    const numbered = [], worded = [];
    for (const it of list(items)) {
      if (!it || !it.path) continue;
      const key = str(it.key) || str(it.name) || str(it.path).split('/').pop();
      const base = stackBase(key);
      const digits = isNt(base) ? '' : digitsOf(base);
      (digits ? numbered : worded).push({ path: it.path, digits, label: digits ? '' : wordInitials(base) });
    }
    const counts = (rows, f) => rows.reduce((m, r) => m.set(f(r), (m.get(f(r)) || 0) + 1), new Map());
    for (const r of numbered) r.label = r.digits.slice(-3);
    const c3 = counts(numbered, r => r.label);
    for (const r of numbered) if (c3.get(r.label) > 1) r.label = r.digits.slice(-4);
    const all = [...numbered, ...worded];
    const seen = new Map();
    const clash = counts(all, r => r.label);
    for (const r of all) {
      if (clash.get(r.label) > 1) {
        const n = seen.get(r.label) || 0;
        seen.set(r.label, n + 1);
        out.set(r.path, n ? r.label + String.fromCharCode(97 + n - 1) : r.label);
      } else out.set(r.path, r.label);
    }
    return out;
  }

  function shortName(group) {
    const g = group || {};
    if (str(g.short).trim()) return str(g.short).trim().slice(0, 7).toUpperCase();
    const words = str(g.name).split(/\s+/).filter(Boolean);
    const word = words.find(w => w.toLowerCase() !== 'my') || words[0] || '';
    return word.slice(0, 7).toUpperCase();
  }

  const BUILD_STEPS = [
    { id: 'research', label: 'Research' }, { id: 'plan', label: 'Plan' }, { id: 'implement', label: 'Implement' },
    { id: 'qa', label: 'QA' }, { id: 'review', label: 'Review' }, { id: 'ship', label: 'Ship' },
  ];
  const REVIEW_STEPS = [
    { id: 'request', label: 'Request' }, { id: 'first', label: 'First pass' }, { id: 'yours', label: 'Your pass' },
    { id: 'publish', label: 'Submit' }, { id: 'rereview', label: 'Re-review' }, { id: 'approve', label: 'Approve' },
  ];
  const STATUS_STEP = { todo: 'research', research: 'research', implementing: 'implement', verifying: 'qa', 'awaiting-review': 'review', 'in-review': 'review', 'pr-open': 'ship', merged: 'ship', done: 'ship' };

  function stageOf(ticket, extra) {
    const t = ticket || {}, x = extra || {};
    const steps = x.review ? REVIEW_STEPS : BUILD_STEPS;
    let cur = x.cur && steps.some(s => s.id === x.cur) ? x.cur : '';
    if (!cur && !x.review) {
      const status = str(t.status || t.column);
      const prsOpen = status === 'in-review' && (Array.isArray(t.repos) ? t.repos : []).some(r => r && r.pr && r.pr.url);
      cur = /^gate:/.test(str(t.next)) || x.planOpen ? 'plan' : prsOpen ? 'ship' : STATUS_STEP[status] || '';
    }
    if (!cur) cur = steps[0].id;
    const at = steps.findIndex(s => s.id === cur);
    const finished = !x.review && ['merged', 'done'].includes(str(t.status || t.column));
    const notes = x.notes || {};
    return {
      cur,
      steps: steps.map((s, i) => ({ id: s.id, label: s.label, done: i < at || (finished && i === at), cur: i === at && !finished, note: str(notes[s.id]) })),
    };
  }

  function nextOf(item) {
    const it = item || {};
    if (it.next && it.next.actor) return { actor: it.next.actor, text: str(it.next.text) };
    const state = it.state || '';
    const first = list(it.asks).find(isOpenAsk);
    if (state === 'fail') return { actor: 'stopped', text: 'Stopped' };
    if (first) return { actor: 'you', text: 'You: ' + str(first.title) };
    if (state === 'you' || state === 'waitYou') return { actor: 'you', text: 'You: ' + (str(it.status) || 'your turn') };
    if (state === 'work') return { actor: 'agent', text: 'Agent: ' + (str(it.status) || 'working') };
    if (state === 'wait') return { actor: 'others', text: 'Waiting: ' + (str(it.status) || 'on others') };
    if (state === 'done') return { actor: 'none', text: 'Done' };
    return { actor: 'none', text: '' };
  }

  const dotHTML = state => `<span class="st" data-st="${esc(STATES.includes(state) ? state : 'idle')}" title="${esc(STATE_WORDS[state] || STATE_WORDS.idle)}"></span>`;
  const badgeHTML = n => (+n > 0 ? `<span class="av-badge">${+n > 99 ? '99+' : +n}</span>` : '');

  // An avatar under 24px whose label is longer than two characters (av-s) is its ring and tile alone:
  // a number of four digits cannot be read at that size, and two letters can.
  function avatarHTML(item, { sel = false, size = 30, badge } = {}) {
    const it = item || {}, state = STATES.includes(it.state) ? it.state : 'idle';
    const n = badge == null ? +it.askCount || 0 : +badge;
    const label = str(it.initials) || wordInitials(it.key || it.name || '');
    const tip = [it.key || it.name, it.title].filter(Boolean).join(' · ');
    return `<span class="av${+size < 24 && (label.length > 2 || state === 'done') ? ' av-s' : ''}" data-st="${state}"${sel ? ' data-cur="true"' : ''} data-path="${esc(it.path)}" style="--av:${+size}px" title="${esc(tip)}">`
      + `<span class="av-ini">${esc(label)}</span>${badgeHTML(n)}${state === 'done' ? '<span class="av-done">✓</span>' : ''}</span>`;
  }

  function stepperHTML(stage) {
    const steps = list(stage && stage.steps);
    return `<span class="stepper">${steps.map(s => `<span class="step"${s.done ? ' data-done' : ''}${s.cur ? ' data-cur' : ''}>${esc(s.label)}${s.cur && s.note ? ' · ' + esc(s.note) : ''}</span>`).join('<span class="step-sep" aria-hidden="true">›</span>')}</span>`;
  }

  // sameStep is true when the Next text only repeats what the primary button already says.
  const stepWords = t => str(t).toLowerCase().replace(/^(next|you|agent|waiting):\s*/g, '').replace(/^(next|you):\s*/, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  function sameStep(text, label) {
    const a = stepWords(text), b = stepWords(label);
    return !!a && !!b && (a === b || a.startsWith(b) || b.startsWith(a));
  }

  function nextHTML(next, primaryLabel = '') {
    const n = next || {};
    if (!str(n.text) || sameStep(n.text, primaryLabel)) return '';
    const text = /^Next:/.test(n.text) ? n.text : 'Next: ' + n.text;
    return `<span class="next" data-actor="${esc(n.actor || 'none')}">${esc(text)}</span>`;
  }

  // sortAsks orders a workspace's asks by the one order (steputil.askOrder): what the inventory's
  // item.asks lead with is what Home's row leads with. steputil loads after this file, so it is
  // reached here, not at the top.
  function sortAsks(asks) {
    const S = typeof steputil !== 'undefined' ? steputil : require('./steputil.js');
    return list(asks).filter(Boolean).map((a, i) => ({ a, i })).sort((x, y) => S.askOrder(x.a, y.a) || (x.i - y.i)).map(r => r.a);
  }

  const NAVS = ['tree', 'tabs', 'grid', 'one'];
  const PREFS = {
    'ws.nav': { default: 'tree', choices: NAVS },
    'ws.navShut': { default: true, choices: [true, false] },
    'rail.hover': { default: 'preview', choices: ['preview', 'peek'] },
    'ui.stripStyle': { default: 'icons', choices: ['icons', 'label', 'rotated'] },
    'ui.stripHover': { default: 'tooltip', choices: ['tooltip', 'expand'] },
    launch: { default: 'last', choices: ['last', 'home'] },
    'ws.switcher': { default: true, choices: [true, false] },
    'jump.view': { default: 'list', choices: ['list', 'grid'] },
    'ui.density': { default: 'comfortable', choices: ['comfortable', 'compact'] },
    'ui.textSize': { default: 13, choices: [12, 13, 14, 15, 16, 17, 18] },
    'ui.editorSize': { default: 'same', choices: ['same', 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24] },
    'ui.termSize': { default: 'same', choices: ['same', 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24] },
    'notify.desktop': { default: true, choices: [true, false] },
  };

  function prefValue(key, v) {
    const p = PREFS[key];
    if (!p) return v;
    if (v === undefined || v === null) return p.default;
    if (typeof p.default === 'number') { const n = +v; return p.choices.includes(n) ? n : p.default; }
    if (p.choices.some(c => typeof c === 'number') && v !== '' && typeof v !== 'boolean' && p.choices.includes(+v)) return +v;
    return p.choices.includes(v) ? v : p.default;
  }

  function migrateNav(stored) {
    const s = stored || {};
    return { nav: prefValue('ws.nav', s.nav), navShut: typeof s.navShut === 'boolean' ? s.navShut : PREFS['ws.navShut'].default };
  }

  const PARK_DAYS = 7;
  const DAY = 86400000;

  function inventoryOf(cards, asks, groups, hidden, { now = Date.now(), tickets = new Map(), marks = new Map() } = {}) {
    const hide = hidden instanceof Set ? hidden : new Set(list(hidden));
    const open = list(asks).filter(isOpenAsk);
    const byPath = new Map();
    for (const a of open) if (a.workspace) byPath.set(a.workspace, [...(byPath.get(a.workspace) || []), a]);
    const cs = list(cards).filter(c => c && c.path && (c.kind !== 'project' || c.tab));
    const ini = initials(cs);
    const items = cs.map(c => {
      const mine = sortAsks(byPath.get(c.path) || []);
      const ticket = c.key && tickets.get ? tickets.get(c.key) || null : null;
      const idleLong = c.activity > 0 && now - c.activity > PARK_DAYS * DAY;
      const kind = c.kind === 'pr' || c.kind === 'main' ? 'review' : c.kind === 'ticket' && /-stack$/.test(str(c.key)) ? 'stack' : c.kind;
      const g = c.group ? list(groups).find(x => x.id === c.group.id) || c.group : null;
      const item = {
        path: c.path, pid: c.pid == null ? null : c.pid, key: str(c.key), name: str(c.name), title: str(c.ask), kind,
        group: g ? { id: g.id, name: g.name, short: shortName(g), color: g.color } : null,
        open: !!c.tab, hidden: hide.has(c.path),
        parked: c.lane === 'parked' || (idleLong && !mine.length && c.status !== 'working' && c.status !== 'starting'),
        archived: false,
        asks: mine, askCount: mine.length,
        since: c.activity ? new Date(c.activity).toISOString() : '',
        initials: ini.get(c.path) || '',
        sessions: [], terminals: 0, changed: c.changed, ticket, mark: marks.get ? marks.get(c.path) || null : null, card: c,
        status: str(c.detail) || str(c.words),
      };
      item.state = stateOf(c, mine, {});
      item.stage = stageOf(ticket || { status: c.lane, next: c.next }, {});
      item.next = nextOf(item);
      return item;
    });
    const total = items.reduce((n, it) => n + it.askCount, 0);
    const loose = open.filter(a => !items.some(it => it.path === a.workspace));
    return { items, asks: sortAsks(open), askCount: total + loose.length, loose };
  }

  // PAGES are the views' names as their top tabs print them, plus the Board in Review mode's and the
  // Grid's (the strip's map button)
  const PAGES = { home: 'Home', today: 'Today', board: 'Board', reviews: 'Review board', envs: 'Environments', stats: 'Stats', settings: 'Settings', map: 'Workspace map' };
  // pageName is what the window's title and the page's one heading call the view: a top tab's name
  // (label: the tab's own, for one PAGES does not list), on a workspace its key, else its project's
  // name; '' when nothing shows
  function pageName({ view = '', label = '', ws = null, project = null } = {}) {
    if (view === 'ws') return str(ws && (ws.key || ws.name)) || str(project && project.name);
    return PAGES[view] || str(label);
  }
  // titleOf is the window's title for a page name
  const titleOf = name => (name ? `${name} – Workbench` : 'Workbench');
  // mainOf is the id of the node that is the page's main region: the Grid's, the workspace's, the
  // Dashboard's for a view it draws (legacy), else the top tabs' own
  function mainOf(view, legacy = false) {
    if (view === 'map') return 'overview';
    if (view === 'ws' || !view) return 'center';
    return legacy ? 'dash' : 'tabview';
  }

  // popAt is where a popover w × h goes by its control's box r in a window vw × vh (CB.shell.pop):
  // on its side when it fits there, else on the other side, else above or below it (beside it, for one
  // asked above or below), else on the side with the most room; m inside the window along its edge,
  // so it is never pushed back over its control while a side has room (W133e). {side, x, y}
  const GAP = { right: 8, left: 8, top: 6, bottom: 6 };
  const NEXT = { right: ['right', 'left', 'bottom', 'top'], left: ['left', 'right', 'bottom', 'top'], top: ['top', 'bottom', 'right', 'left'], bottom: ['bottom', 'top', 'right', 'left'] };
  function popAt(r, w, h, side, vw, vh, m = 4) {
    const order = NEXT[side] || NEXT.bottom;
    const spare = s => (s === 'right' ? vw - m - r.right - GAP.right - w : s === 'left' ? r.left - GAP.left - m - w : s === 'top' ? r.top - GAP.top - m - h : vh - m - r.bottom - GAP.bottom - h);
    const at = order.find(s => spare(s) >= 0) || order.reduce((a, b) => (spare(b) > spare(a) ? b : a));
    const x = at === 'right' ? r.right + GAP.right : at === 'left' ? r.left - GAP.left - w : r.left;
    const y = at === 'top' ? r.top - GAP.top - h : at === 'bottom' ? r.bottom + GAP.bottom : r.top;
    const clamp = (v, hi) => Math.max(m, Math.min(hi, v));
    return { side: at, x: clamp(x, vw - w - m), y: clamp(y, vh - h - m) };
  }

  return {
    STATES, STATE_WORDS, BUILD_STEPS, REVIEW_STEPS, PREFS, NAVS, PARK_DAYS,
    stateOf, initials, shortName, stageOf, nextOf, dotHTML, avatarHTML, stepperHTML, nextHTML, sameStep, badgeHTML,
    sortAsks, prefValue, migrateNav, inventoryOf, isOpenAsk,
    PAGES, pageName, titleOf, mainOf, popAt,
  };
})();

if (typeof module !== 'undefined') module.exports = shellutil;
