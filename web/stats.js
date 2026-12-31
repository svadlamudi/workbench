'use strict';
// stats.js: the Stats top tab, the history (what is happening now is Home's): Shipped, PRs merged and Reviews
// given by Day / Week / Month against the period before (todayutil.throughput over GET
// /api/today/history), each a labelled bar chart whose bars list what is behind them (statsutil), and
// apart from the period: cycle time, prompts per day and what is in progress (todayutil.statTiles
// over GET /api/today). Opened from a ticket's "→ Stats" (#stats?key=PROJ-12 or
// CB.stats.show(key)) it leads with that ticket's own cycle (prsutil.cycleOf).

(() => {
  const T = todayutil, P = prsutil, SU = statsutil;
  const list = v => (Array.isArray(v) ? v : []);
  const PERIOD_KEY = 'stats.period';
  const PERIODS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
  const h = v => esc(String(v == null ? '' : v));
  const data = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  const st = { host: null, today: null, history: null, err: '', key: '', loading: false, sel: null, tiled: false };

  const period = () => { const p = CB.prefs ? CB.prefs.get(PERIOD_KEY, 'week') : 'week'; return T.PERIODS[p] ? p : 'week'; };

  async function getJSON(path) {
    const res = await fetch('/api/' + path);
    if (!res.ok) throw new Error((await res.text()).trim() || res.statusText);
    return res.json();
  }

  async function load() {
    st.loading = true;
    paint();
    const [today, history] = await Promise.allSettled([getJSON('today'), getJSON('today/history')]);
    st.today = today.status === 'fulfilled' ? today.value : st.today;
    st.history = history.status === 'fulfilled' ? history.value : st.history;
    st.err = history.status === 'rejected' ? history.reason.message : '';
    st.loading = false;
    if (CB.pane && CB.pane.answered) CB.pane.answered('stats');
    paint();
  }

  const shortDay = d => { const x = new Date(d + 'T12:00:00'); return Number.isNaN(+x) ? d : x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
  const span = b => (b.from === b.to ? shortDay(b.from) : `${shortDay(b.from)} – ${shortDay(b.to)}`);

  // tileHTML is one measure by period: its count, the period before, and a bar per period with the
  // ends of the axis named. A bar is a button: its title says its period and count, a click lists
  // what is behind it under the tiles.
  function tileHTML(t, per) {
    const value = T.countWords(t.value, t.cover), last = t.buckets.length - 1, vs = SU.against(t, per), ax = SU.axis(t.buckets, per, shortDay);
    const max = Math.max(1, ...t.buckets.map(b => +b.value || 0));
    const on = st.sel && st.sel.id === t.id ? st.sel.i : -1;
    const cols = t.buckets.map((b, i) => `<button class="sx-bar${b.cover === 'none' ? ' nr' : i === last ? ' now' : ''}" data-bar="${i}" aria-pressed="${i === on}" title="${h(`${span(b)}: ${SU.words(b.value, b.cover)}. Click lists them.`)}" aria-label="${h(`${t.label}, ${span(b)}: ${SU.words(b.value, b.cover)}`)}">`
      + `<i style="height:${b.cover === 'none' ? 2 : Math.max(4, ((+b.value || 0) / max) * 100).toFixed(1)}%"></i></button>`).join('');
    const arrow = vs.dir === 'up' ? '<span class="sx-up">↑</span>' : vs.dir === 'down' ? '<span class="sx-down">↓</span>' : '';
    const few = t.buckets.filter(b => +b.value > 0).length <= SU.FEW_BARS;
    return `<div class="sx-tile" data-id="${h(t.id)}"${few ? ' data-few' : ''}><button class="sx-open" data-open title="${h(`Lists what is behind ${t.label} ${SU.THIS[per]}`)}"><span class="sx-l">${h(t.label)} ${h(SU.THIS[per])}</span>`
      + `<span class="sx-v">${h(value)}</span></button><div class="sx-d">${arrow}${h(vs.text)}</div><div class="sx-cols">${cols}</div>`
      + `<div class="sx-axis" aria-hidden="true"><span>${h(ax.from)}</span><span>${h(ax.unit)}</span><span>${h(ax.to)}</span></div></div>`;
  }

  // behindHTML is the list behind the picked bar: ticket keys open their Board card.
  function behindHTML(tiles) {
    const t = st.sel && tiles.find(x => x.id === st.sel.id), b = t && SU.behind(t, st.sel.i, span);
    if (!b) return '';
    const keys = b.keys.map(k => (SU.isTicket(k) ? `<button class="sx-key" data-key="${h(k)}" title="Opens ${h(k)} on the Board">${h(k)}</button>` : `<span class="sx-key">${h(k)}</span>`)).join('');
    return `<section class="sx-card sx-behind" aria-live="polite"><div class="sx-bhead"><div class="sx-sec">${h(b.title)} · ${h(b.count)}</div>` +
      `<button class="btn-ghost sx-close" data-close title="Close the list (Esc)" aria-label="Close the list">${CB.icon ? CB.icon('x', 16) : '×'}</button></div>` +
      `${keys ? `<div class="sx-keys">${keys}</div>` : ''}${b.note ? `<span class="sx-dim">${h(b.note)}</span>` : ''}</section>`;
  }

  // nowHTML are the numbers no period changes, apart from the period tiles and named so.
  const NOW_GO = { progress: ['board', 'Opens the Board, where they are'] };
  function nowHTML() {
    const tiles = T.statTiles({ today: st.today, data: data() }).filter(t => ['cycle', 'prompts', 'progress'].includes(t.id));
    const lanes = typeof dashutil !== 'undefined' && dashutil.laneOf ? ((data() || {}).tickets || []).map(t => dashutil.laneOf(t.status)).filter(l => (T.ACTIVE_LANES || []).includes(l)) : [];
    const byLane = (T.ACTIVE_LANES || []).map(l => [l, lanes.filter(x => x === l).length]).filter(([, n]) => n).map(([l, n]) => `${n} ${String(typeof wbprofile !== 'undefined' && wbprofile.statusLabel ? wbprofile.statusLabel(l) : l).toLowerCase()}`).join(' · ');
    return tiles.map(t0 => {
      // "In progress" here is tickets on the board; Home's Fleet counts workspaces. The label and the
      // tip say which, and the line under the number splits it by lane.
      const t = t0.id === 'progress' ? { ...t0, label: 'Tickets in progress', delta: byLane, tip: `${t0.tip}\nTickets on the board, by lane. Home's Fleet counts workspaces instead, parked and merged ones apart.` } : t0;
      const spark = t.spark ? `<div class="sx-cols" aria-hidden="true">${t.spark.map((v, i) => `<span class="sx-bar${i === t.spark.length - 1 ? ' now' : ''}" title="${h(`${list(t.days)[i] ? shortDay(t.days[i]) + ': ' : ''}${v}`)}"><i style="height:${Math.max(4, (v / Math.max(1, ...t.spark)) * 100).toFixed(1)}%"></i></span>`).join('')}</div>` : '';
      const go = NOW_GO[t.id];
      // a label's slash may end a line in a narrow tile (Prompts/day)
      const head = `<span class="sx-l">${h(t.label).replaceAll('/', '/<wbr>')}</span><span class="sx-v">${h(t.value)}</span>`;
      return `<div class="sx-tile" data-id="${h(t.id)}" title="${h(t.tip)}">${go ? `<button class="sx-open" data-go="${go[0]}" title="${h(go[1])}">${head}</button>` : `<div class="sx-open">${head}</div>`}<div class="sx-d">${h(t.delta || '')}</div>${spark}</div>`;
    }).join('');
  }

  function ticketHTML(key) {
    const t = ((data() || {}).tickets || []).find(x => x && x.key === key);
    if (!t) return `<section class="sx-card sx-ticket"><div class="sx-sec">${h(key)}</div><span class="sx-dim">Not on the board.</span></section>`;
    const c = P.cycleOf(t);
    return `<section class="sx-card sx-ticket"><div class="sx-sec">${h(key)} · ${h(t.title)}</div><div class="sx-chips">${c.chips.map(x => `<span class="sx-chip">${h(x)}</span>`).join('')}</div></section>`;
  }

  // waitHTML is the history's first load, the one wait (CB.pane.waiting, paneutil.loading): nothing for
  // 300ms, then the skeleton, then "Still loading…"; load() ends it on any answer.
  function waitHTML() {
    const w = CB.pane && CB.pane.waiting ? CB.pane.waiting('stats', paint) : null;
    return `<div class="sx-wait">${paneutil.loading({ rows: 3, waited: w ? w.waited() : paneutil.WAIT.skeleton })}</div>`;
  }

  // paintTiles makes the period's tiles html, keeping each tile (homeutil.morph): its bars ease to
  // their new heights, and its label and number cross-fade from the ones shown (CB.motion); a tile's
  // first paint only shows the helper its words.
  const tpl = document.createElement('template');
  const WORDS = '.sx-tile[data-id] :is(.sx-l, .sx-v)';
  const worded = new WeakSet();
  function paintTiles(box, html) {
    const shown = new Map([...box.querySelectorAll(WORDS)].map(el => [el, el.textContent]));
    tpl.innerHTML = html;
    homeutil.morph(box, tpl.content);
    for (const el of box.querySelectorAll(WORDS)) {
      const now = el.textContent, set = w => (el.classList.contains('sx-v') ? CB.motion.count(el, w) : CB.motion.text(el, w, { box: null }));
      if (!worded.has(el)) { worded.add(el); el.textContent = ''; set(now); continue; }
      if (shown.get(el) === now) continue;
      el.textContent = shown.get(el);
      set(now);
    }
  }

  function paint() {
    const host = st.host;
    if (!host) return;
    const per = period();
    const empty = !!st.history && !st.err && SU.isEmpty(st.history);
    const tiles = st.history && !empty ? T.throughput(st.history, { period: per }) : [];
    const seg = host.querySelector('.sx-seg');
    // the periods stand with nothing shipped yet, off, saying why (w127d)
    // a radio group: one Tab stop, the period picked, and the arrows move it. Its buttons are made once
    // and only marked at each paint, so a repaint (each poll that brings news) leaves the keyboard on them.
    if (seg.children.length !== PERIODS.length) seg.innerHTML = PERIODS.map(([id, label]) => `<button role="radio" data-p="${id}">${label}</button>`).join('');
    for (const b of seg.children) {
      const on = b.dataset.p === per;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle('on', on);
      b.disabled = empty;
      if (empty) b.title = 'Nothing shipped yet: periods show once tickets ship'; else b.removeAttribute('title');
    }
    host.querySelector('.sx-spin').classList.toggle('hidden', !st.loading || !st.history);
    host.querySelector('.sx-ticketslot').innerHTML = st.key ? ticketHTML(st.key) : '';
    // with nothing in the history yet, one line says so: no tiles of dashes, no period to pick. Once
    // tiles showed, the history eases to its new height, so Now below it slides.
    const hist = () => {
      paintTiles(host.querySelector('.sx-period'), empty ? '<div class="sx-empty"><b>Nothing shipped yet.</b><span>Tiles fill in as tickets ship.</span></div>'
        : tiles.map(t => tileHTML(t, per)).join('') || (st.err ? `<div class="sx-dim">${h(`History unavailable: ${st.err}`)}</div>` : waitHTML()));
      host.querySelector('.sx-behindslot').innerHTML = behindHTML(tiles);
    };
    if (st.tiled) CB.motion.resize(host.querySelector('.sx-hist'), hist); else hist();
    st.tiled = tiles.length > 0;
    tpl.innerHTML = st.today ? nowHTML() : '';
    homeutil.morph(host.querySelector('.sx-extra'), tpl.content);
    host.querySelector('.sx-nowhead').hidden = !st.today;
  }

  function mount(host) {
    st.host = host;
    st.tiled = false;
    const m = /^#stats\?key=([A-Za-z0-9-]+)/.exec(location.hash);
    if (m) st.key = m[1];
    // two sections, each under its own head: History with the period it is by, so the control's
    // reach is plain, and Now, which no period changes
    host.innerHTML = '<div class="sx-page"><div class="sx-ticketslot"></div><div class="sx-hist"><div class="sx-head"><h2>History</h2><span class="sx-seg" role="radiogroup" aria-label="Period"></span>' +
      '<span class="ld-spin sx-spin hidden"></span></div><div class="sx-tiles sx-period"></div><div class="sx-behindslot"></div></div>' +
      '<div class="sx-now"><div class="sx-head sx-nowhead" hidden><h2>Now</h2></div><div class="sx-tiles sx-extra"></div></div></div>';
    host.onclick = e => {
      const b = e.target.closest('[data-p]');
      if (b && b.disabled) return;
      if (b && CB.prefs) { CB.prefs.set(PERIOD_KEY, b.dataset.p); st.sel = null; paint(); return; }
      if (e.target.closest('[data-close]')) { closeBehind(); return; }
      const key = e.target.closest('button[data-key]');
      if (key) { CB.shell.tabs.show('board', 'stats'); if (CB.dash && CB.dash.details) CB.dash.details(key.dataset.key); return; }
      const go = e.target.closest('[data-go]');
      if (go) { CB.shell.tabs.show(go.dataset.go, 'stats'); return; }
      const tile = e.target.closest('.sx-period .sx-tile');
      const bar = e.target.closest('[data-bar]'), open = e.target.closest('[data-open]');
      if (tile && (bar || open)) {
        const i = bar ? +bar.dataset.bar : -1, same = st.sel && st.sel.id === tile.dataset.id && (bar ? st.sel.i === i : st.sel.i === -1);
        st.sel = same ? null : { id: tile.dataset.id, i };
        paint();
      }
    };
    host.onkeydown = onKey;
    paint();
    load();
  }

  // onKey: the arrows (and Home, End) move the period in its radio group, picking it; Esc closes the
  // list behind a bar, the keyboard back on what opened it
  const STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  function onKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const seg = e.target.closest && e.target.closest('.sx-seg [data-p]');
    if (seg && (e.key in STEP || e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      const ids = PERIODS.map(([id]) => id), at = ids.indexOf(period());
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : (at + STEP[e.key] + ids.length) % ids.length;
      if (CB.prefs) CB.prefs.set(PERIOD_KEY, ids[next]);
      st.sel = null;
      paint();
      const now = st.host.querySelector(`.sx-seg [data-p="${ids[next]}"]`);
      if (now) now.focus();
      return;
    }
    if (e.key === 'Escape' && st.sel && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); closeBehind(); }
  }

  // closeBehind shuts the list behind a bar and gives the keyboard back to the bar or tile that opened it
  function closeBehind() {
    const was = st.sel;
    st.sel = null;
    paint();
    const tile = was && st.host.querySelector(`.sx-period .sx-tile[data-id="${CSS.escape(was.id)}"]`);
    const back = tile && (was.i >= 0 ? tile.querySelector(`[data-bar="${was.i}"]`) : tile.querySelector('[data-open]'));
    if (back) back.focus({ preventScroll: true });
  }

  CB.shell.tabs.register({ id: 'stats', label: 'Stats', order: 50, icon: 'chart', mount, unmount() { st.host = null; } });
  for (const ev of ['dashboard']) CB.on(ev, () => { if (st.host) paint(); });

  // show opens the tab, led by ticket key's own cycle when given.
  CB.stats = {
    show(key = '') {
      st.key = key;
      if (CB.shell.tabs.current() === 'stats' && st.host) paint(); else CB.shell.tabs.show('stats', 'stats');
    },
  };
})();
