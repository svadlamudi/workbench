'use strict';
// home.js: the Home top tab (CB.shell.tabs id home), the control room. One state bar (a segment per
// state, as wide as its count; a click shows only those), Needs you on the left (one row per
// workspace: its state, its key, what is asked in the asker's words, its PRs, how long it has waited
// and one verb; a click, Enter and the verb all go to the exact spot; the selected row opens in place
// with the question, its options and Send), and on the right the fleet by stage and the merge ladder.
// It is live: it reads CB.inventory, CB.asks and the inbox as they change, and answers through
// CB.asks.answer. All the wording, ranking and grouping is homeutil's.
(() => {
  const CB = window.CB;
  const H = homeutil;
  const U = shellutil;
  const TAB_KEYS = { b: 'board', q: 'envs' };
  const HISTORY_EVERY = 5 * 60000;

  const keyed = new WeakSet();
  let host = null, frame = 0, sized = null, first = true;
  let relaid = false; // the next render is a new layout of the same page (a width, the reader): it moves nothing
  const ui = { sel: '', open: true, opened: new Set(), picks: new Map(), reply: '', draft: '', sending: false, status: null, filter: '', more: new Set(), reader: false };
  const shownCounts = new Map();
  let history = null, historyAt = 0;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const items = () => (CB.inventory ? CB.inventory.all() : []);
  const itemOf = path => (path && CB.inventory ? CB.inventory.get(path) : null);
  const dashData = () => (CB.dash && CB.dash.data ? CB.dash.data() : null) || {};
  const sessions = () => dashData().sessions || [];
  const ticketOf = key => (key && (dashData().tickets || []).find(t => t && t.key === key)) || null;
  const inbox = () => (CB.today && CB.today.inbox ? CB.today.inbox() : null);
  const openOnBoard = key => { if (!key) return; CB.shell.tabs.show('board', 'ask'); if (CB.dash && CB.dash.details) CB.dash.details(key); };

  // TREND_DAYS is the Shipped card's window at every width, Stats' Month (Z5-22): one answer to
  // "how much did I ship".
  const TREND_DAYS = 30;

  // model is everything Home draws, computed once per render.
  function model() {
    const now = Date.now(), its = items();
    const needs = H.rows(CB.asks ? CB.asks.list() : [], its, { sessions: sessions(), inbox: inbox(), now });
    const groups = ui.filter ? needs.groups.filter(g => g.state === ui.filter) : needs.groups;
    const pathOf = key => { const it = key && its.find(i => i.key === key && i.kind !== 'review' && i.kind !== 'review-request'); return it ? it.path : ''; };
    return {
      now, needs, groups, flat: H.flat(groups, ui.opened), segments: H.summary(its, CB.asks ? CB.asks.list() : [], { now }).segments,
      fleet: H.lanes(its, { now, parked: ui.filter === 'parked' || ui.reader }),
      ladder: H.ladder(inbox(), { steps: typeof todayutil !== 'undefined' ? todayutil.prSteps : null, pathOf }),
      trend: H.trend(history, TREND_DAYS), done: H.glance(its, { now }).done,
    };
  }

  // ---------------------------------------------------------------- the state bar

  function barHTML() {
    return `<div class="hm-segs" role="group" aria-label="Workspaces by state">${H.STATES.map(id => `<button class="hm-seg" data-seg="${id}" data-tone="${H.STATE_TONE[id]}" aria-pressed="false">`
      + `<b class="hm-seg-n" data-count="seg:${id}">0</b><span class="hm-seg-l">${esc(H.STATE_WORDS[id])}</span></button>`).join('')}</div><div class="hm-meta"></div>`;
  }

  function paintBar(root, m, calm) {
    for (const s of m.segments) {
      const el = root.querySelector(`.hm-seg[data-seg="${s.id}"]`);
      el.style.flexGrow = String(s.n);
      el.toggleAttribute('data-zero', !s.n);
      el.setAttribute('aria-pressed', String(ui.filter === s.id));
      el.title = s.tip;
      if (el.querySelector('.hm-seg-l').textContent !== s.label) el.querySelector('.hm-seg-l').textContent = s.label;
      el.disabled = !s.n && ui.filter !== s.id;
      count(el.querySelector('.hm-seg-n'), s.n, calm);
    }
    root.querySelector('.hm-segs').toggleAttribute('data-filtered', !!ui.filter);
    root.querySelector('.hm-meta').innerHTML = metaHTML();
  }

  // Home reads the environments itself (GET /api/envs/all, the Environments tab's own read), on its
  // mount and every ENVS_EVERY after, so the bar's line is true before that tab was ever opened; until
  // the first answer it names no number.
  const ENVS_EVERY = 60000;
  const envs = { all: null, timer: 0, busy: false };
  async function readEnvs() {
    if (envs.busy || document.hidden) return;
    envs.busy = true;
    try {
      const res = await fetch('/api/envs/all');
      if (res.ok) { envs.all = await res.json(); schedule(); }
    } catch (_) { /* the line keeps what it last read */ }
    envs.busy = false;
  }

  // metaHTML is the right end of the bar: the environments in one line and how fresh GitHub's read is.
  function metaHTML() {
    const known = !!envs.all;
    const rows = known && typeof envsutil !== 'undefined' ? envsutil.rows(envs.all, { tickets: dashData().tickets || [] }) : [];
    const bad = rows.filter(r => r.tone === 'bad').length;
    const queue = (typeof dashutil !== 'undefined' && dashutil.queueView ? dashutil.queueView(dashData()) : null) || {};
    const envWords = [!known ? 'Environments' : rows.length ? `${rows.length} environment${rows.length === 1 ? '' : 's'}` : 'No environments', bad ? `${bad} in trouble` : '', queue.holder ? `dev env held by ${queue.holder.key}` : ''].filter(Boolean).join(' · ');
    const ib = inbox();
    const read = ib && ib.fetchedAt ? Date.parse(ib.fetchedAt) : 0;
    const gh = ib && ib.error ? 'GitHub: cannot read' : read ? `GitHub read ${paneutil.when(Math.min(read, Date.now()))}` : 'GitHub not read yet';
    const off = H.offFleet(items());
    return (off.n ? `<span class="hm-off" title="${esc(off.tip)}">+ ${esc(off.words)}</span>` : '')
      + `<button class="hm-env hit" data-act="envs" data-bad="${bad > 0}" title="Opens Environments">${CB.icon('server', 12)}<span>${esc(envWords)}</span></button>`
      + `<span class="hm-gh" data-stale="${!read || Date.now() - read > 15 * 60000}" title="${esc(ib && ib.error ? ib.error : 'PR pips, the merge ladder and the PR asks come from this read')}">${CB.icon('pr', 12)}<span>${esc(gh)}</span></span>`;
  }

  // ---------------------------------------------------------------- rows

  // fitPips keeps every pip whole or bare: in a row whose pips do not fit beside its sentence, the
  // last pip that still spells its ref goes to its two marks, then the one before, until they fit.
  // It starts from every ref shown, so a wider window gives them back.
  const PIP_GAP = 5;
  function fitPips(root) {
    for (const box of root.querySelectorAll('.hm-pips')) {
      const full = [...box.querySelectorAll('.hm-pip:not(.hm-pip-bare):not(.hm-pip-more)')];
      for (const p of full) p.classList.remove('hm-pip-fit');
      if (!box.clientWidth) continue;
      // the pips sit at the row's end, so what does not fit runs out at the start, where no scroll width tells
      const shown = () => [...box.children].filter(p => p.offsetWidth > 0), needs = () => shown().reduce((w, p) => w + p.offsetWidth, 0) + PIP_GAP * Math.max(0, shown().length - 1);
      while (full.length && needs() > box.clientWidth) full.pop().classList.add('hm-pip-fit');
    }
  }

  // fitTips gives what Home's width folds in a row its words back as its tooltip (w130a), after each
  // draw and as the width changes: a name its room cuts (wordclip: "payments-…") the whole name, and
  // only a cut name has one; a verb folded to its icon (home.css) the verb whole before where it goes.
  // It writes through the title property, which tips.js stands in for while the pointer is on one.
  const tipTo = (el, want) => { if (el.title !== want) el.title = want; if (!want && el.getAttribute('title') === '') el.removeAttribute('title'); };
  function fitTips(root) {
    for (const row of root.querySelectorAll('.hm-row')) {
      if (!row.getClientRects().length) continue;
      const n = row.querySelector('.hm-name'), v = row.querySelector('.hm-verb'), word = v && v.querySelector('.hm-verb-w');
      if (n && window.wordclip && wordclip.shown) { const whole = n.textContent; tipTo(n, whole && wordclip.shown(n) !== whole ? whole : ''); }
      if (word) tipTo(v, !word.getClientRects().length ? `${v.dataset.verb} · ${v.dataset.go}` : word.textContent === v.dataset.verb ? v.dataset.go : `${v.dataset.verb} ${v.dataset.go}`);
    }
  }

  // barePip is a row's pip for a PR its sentence names already: the two marks, the ref in its tip.
  const barePip = p => `<span class="hm-pip hm-pip-bare" data-checks="${p.checks}" data-review="${p.review}" title="${esc(p.tip)}" aria-label="${esc(p.ref)}"><i class="hm-pip-c"></i><i class="hm-pip-r"></i></span>`;
  // pipMin is the room a row keeps for its pips (--pipmin) whatever its sentence: each one's two marks (26 px
  // and the gap), and the "+N" past three.
  const pipMin = n => Math.min(n, 3) * 31 - 5 + (n > 3 ? 40 : 0);
  const pipHTML = (p, words = false) => `<span class="hm-pip" data-checks="${p.checks}" data-review="${p.review}" title="${esc(p.tip)}"><i class="hm-pip-c"></i><i class="hm-pip-r"></i><span>${esc(p.ref)}</span>${words ? `<em>${esc(p.tip.split(': ').slice(1).join(': '))}</em>` : ''}</span>`;
  const waitHTML = w => (w.words ? `<span class="hm-wait" data-tone="${w.tone}"${w.over ? ' data-over' : ''} title="Waiting ${esc(w.words)}. The bar spreads the first hours and is full at ${H.WAIT_CAP / 3600000} h"><i style="width:${Math.max(3, Math.round(w.frac * 100))}%"></i></span><span class="hm-age">${esc(w.words)}</span>` : '<span class="hm-wait" data-tone="none"></span><span class="hm-age"></span>');
  const toneOf = (r, g) => (r.kind === 'stopped' || g.state === 'stopped' ? 'fail' : 'you');

  // verbShort is a verb as the row's button shows it: the column fits six letters, so Start session…
  // is Start… there, whole in the tooltip and on the open row's button.
  const verbShort = v => (v === H.START ? 'Start…' : v === H.ALLOW ? 'Allow…' : typeof chiputil !== 'undefined' && chiputil.verb ? chiputil.verb(v) : v);

  function rowHTML({ row: r, group: g, sub }, m) {
    const sel = r.id === ui.sel, open = sel && (ui.open || ui.reader);
    const more = !sub && g.more ? `<button class="hm-more hit" data-act="more" aria-expanded="${ui.opened.has(g.id)}" title="${ui.opened.has(g.id) ? 'Fold' : 'Show'} the other ${g.more === 1 ? 'ask' : g.more + ' asks'} of ${esc(g.name)}">${ui.opened.has(g.id) ? 'fewer' : `+${g.more} more`}</button>` : '';
    return `<div class="hm-row${sub ? ' hm-sub' : ''}" data-key="${esc(r.id)}" data-group="${esc(g.id)}" data-kind="${r.kind}" role="option" aria-selected="${sel}" tabindex="${sel ? 0 : -1}"${r.pips.length ? ` style="--pipmin:${pipMin(r.pips.length)}px"` : ''}>`
      + `<button class="hm-caret hit" data-act="expand" aria-expanded="${open}" tabindex="-1" title="${open ? 'Fold' : 'Show the question here'} (Space)" aria-label="${open ? 'Fold' : 'Show the question here'}">${CB.icon('chevron-right', 12)}</button>`
      + `<span class="st" data-st="${toneOf(r, g)}"></span>`
      + `<span class="hm-name wclip"${r.path ? ` data-path="${esc(r.path)}"` : ''}>${sub ? '' : esc(r.name)}</span>`
      + `<span class="hm-say"><span class="hm-text wclip" title="${esc(r.tip)}">${esc(r.text)}</span>${more}`
      + `<span class="hm-pips">${r.pips.slice(0, 3).map(p => (p.ref && r.text.includes(p.ref) ? barePip(p) : pipHTML(p))).join('')}${r.pips.length > 3 ? `<span class="hm-pip hm-pip-more" title="${esc(r.pips.slice(3).map(p => p.ref).join(', '))}">+${r.pips.length - 3}</span>` : ''}</span></span>`
      + waitHTML(r.wait)
      + `<button class="hm-verb" data-act="go" data-verb="${esc(r.verb)}" data-go="${esc(r.tip)}" tabindex="-1" title="${esc(r.verb === verbShort(r.verb) ? r.tip : `${r.verb} ${r.tip}`)}" aria-label="${esc(r.verb)}">${CB.icon(H.verbIcon(r.verb), 13)}<span class="hm-verb-w">${esc(verbShort(r.verb))}</span></button></div>`
      + (open ? detailHTML(r, g) : '');
  }

  const decisionsOf = a => needsutil.decisionsOf(a).filter(d => d.options.length).map(d => ({ ...d, uid: a.id + '#' + d.id }));
  const pickOf = d => (ui.picks.has(d.uid) ? ui.picks.get(d.uid) : d.pick);
  const statusWords = s => (s.status === 'delivered' ? `Sent to ${s.key}: delivered` : s.status === 'queued' ? `Sent to ${s.key}: queued` : s.status === 'undone' ? 'Not sent' : `Not delivered to ${s.key}: ${s.error || 'failed'}`);

  // goLabel is the open row's button to the exact spot: the row's own verb, and where it lands.
  function goLabel(r) {
    if (r.kind === 'stopped') return `${r.verb} in ${r.name}`;
    if (r.path) return `${r.verb} in ${r.name}`;
    const label = String((r.ask.act && r.ask.act.label) || '');
    return /↗/.test(label) ? `${r.verb} on GitHub ↗` : r.ask.session ? `${r.verb} in its terminal` : r.ask.key && !r.ask.key.startsWith('~') ? `${r.verb} on the Board` : r.verb;
  }

  function detailHTML(r, g) {
    const it = itemOf(r.path);
    const stage = it && it.stage ? `<div class="hm-stage">${U.stepperHTML(it.stage)}</div>` : '';
    const title = it && it.title ? `<div class="hm-ttl">${esc(it.title)}</div>` : '';
    const goBtn = primary => `<button class="${primary ? 'bp' : 'btn-ghost hm-b'}" data-act="go" title="${esc(r.tip)}">${esc(goLabel(r))} <span class="kd">↵</span></button>`;
    if (r.kind === 'stopped') {
      return `<div class="hm-detail" data-for="${esc(r.id)}">${title}<div class="hm-q">${esc(r.text)}</div><div class="hm-acts">${goBtn(true)}</div></div>`;
    }
    const a = r.ask, target = H.targetOf(a, sessions());
    const ds = decisionsOf(a), canSend = ds.length > 0 && !!target;
    const composing = ui.reply === a.id && !!target && r.tier === 0;
    const topics = H.topicsOf(a);
    const starting = H.startOf(a.key, sessions());
    const where = r.tier === 0 ? (target ? (r.path ? '' : `${target.agent} in ${target.where}`) : r.path ? 'no session running' : starting.where) : '';
    const names = r.path ? [a.session, a.tmux, a.askedBy, target && target.where, ...sessions().filter(s => s && a.key && s.ticket === a.key).flatMap(s => [s.id, s.name, s.tmux && s.tmux.session])] : [];
    const d = H.detailOf(r, { context: [...H.contextOf(a).split(' · '), where], decisions: ds.length > 1 ? ds.map(x => x.text) : [], drop: names });
    const ctx = [...d.ctx, r.wait.words && r.wait.words !== 'now' ? `waiting ${r.wait.words}` : 'asked now'].join(' · ');
    const mayReply = !!target && r.tier === 0;
    const blocks = ds.map((d, n) => `${ds.length > 1 ? `<div class="hm-dq">${n + 1} of ${ds.length} · ${esc(d.text)}</div>` : ''}<div class="hm-tiles" style="--n:${Math.min(4, d.options.length)}">`
      + d.options.map((o, i) => `<button class="hm-tile" data-d="${esc(d.uid)}" data-o="${i}" aria-pressed="${canSend && i === pickOf(d)}"${canSend ? '' : ' disabled'} title="${esc(o.detail || o.label)}${n === 0 ? ` (${i + 1})` : ''}">`
        + `<span class="hm-tile-h"><b>${H.GLYPHS[i] || i + 1} ${esc(o.label)}</b>${o.recommended ? '<span class="hm-rec">recommended</span>' : ''}</span>${o.detail ? `<span class="hm-tile-d">${esc(o.detail)}</span>` : ''}</button>`).join('') + '</div>').join('');
    const sendLabel = ds.length > 1 ? `Send ${ds.length} answers to the agent` : ds.length ? `Send ${H.GLYPHS[pickOf(ds[0])] || ''} to the agent` : '';
    const cons = `sends your answer to ${H.agentWords(target, r.path || a.key ? r.name : '')}; nothing commits or pushes`;
    // Send, Start and Reply stand in their slots, off with why: no session to answer, a session
    // already running, the ticket done, or the reply being written below (w127d2)
    const busy = composing ? 'Replying below: send or cancel first' : '';
    const whyStart = r.path ? null : target ? H.START_RUNNING : H.startWhy(ticketOf(a.key), sessions());
    const sendOn = canSend && !busy, start = whyStart === '' && !busy;
    const offBtn = (act, label, why) => `<button class="btn-ghost hm-b" data-act="${act}" disabled title="${esc(why)}">${esc(label)}</button>`;
    const acts = (!ds.length ? '' : sendOn ? `<button class="bp" data-act="send" title="${esc(cons)} (⌘↵)">${esc(sendLabel)} <span class="kd">⌘↵</span></button>`
      : offBtn('send', sendLabel, busy || 'No agent session running to send your answer to'))
      + (whyStart == null ? '' : start ? `<button class="${sendOn ? 'btn-ghost hm-b' : 'bp'}" data-act="start" title="Opens New Ticket Session for ${esc(a.key)}; nothing it waits on can happen before one runs">${esc(starting.label)}</button>`
        : offBtn('start', whyStart === H.START_RUNNING ? 'Session running' : starting.label, busy || whyStart))
      + goBtn(!busy && !sendOn && !start)
      + (r.tier !== 0 ? '' : mayReply && !busy ? `<button class="btn-ghost hm-b" data-act="reply" title="Write to ${esc(target.words)} here; it goes as a message">Reply here…</button>`
        : offBtn('reply', 'Reply here…', busy || 'No agent session running to reply to'))
      + (sendOn ? `<span class="hm-cons">${esc(cons)}</span>` : '');
    return `<div class="hm-detail" data-for="${esc(r.id)}">${title}`
      + `<div class="hm-q">${esc(d.lead)}</div>`
      + (d.body ? (() => {
        const f = H.fold(d.body), all = !f.rest || ui.reader || ui.more.has(r.id); // the reader has the room: the whole message
        return `<div class="hm-full">${esc(all ? d.body : f.head)}</div>` + (f.rest && !ui.reader ? `<button class="hm-link hm-morebody" data-act="body" aria-expanded="${all}" title="${all ? 'Fold the message' : 'Show the rest of the message'}">${all ? 'Less' : 'More'}</button>` : '');
      })() : '')
      + (d.sub ? `<div class="hm-sub2">${esc(d.sub)}</div>` : '')
      + `<div class="hm-ctx">${esc(ctx)}</div>${stage}`
      + (topics.length ? `<div class="hm-topics-h">${target ? 'The agent will ask you about' : 'A session will ask you about'}</div><ul class="hm-topics" aria-label="What the gate asks about">${topics.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '')
      + (r.pips.length ? `<div class="hm-prlines">${r.pips.map(p => pipHTML(p, true)).join('')}</div>` : '')
      + (a.explainer ? '<div class="hm-explainer"></div>' : '')
      + blocks
      + `<div class="hm-acts">${acts}</div>`
      + (composing ? H.composerHTML({ ask: a, target, name: r.path || a.key ? r.name : '', draft: ui.draft, cls: 'hm' }) : '')
      + '</div>';
  }

  // What a state's workspaces do, for the line under a filter none of whose workspaces asks anything:
  // [one, many].
  const NO_ASK = {
    stopped: ['has a stopped agent', 'have a stopped agent'], you: ['waits on you', 'wait on you'], agent: ['has an agent working', 'have an agent working'],
    others: ['waits on others', 'wait on others'], idle: ['is idle', 'are idle'], done: ['is merged', 'are merged'], parked: ['is parked or quiet', 'are parked or quiet'],
  };
  // the last segment's line says what it holds: parked, quiet, or both
  const REST_NO_ASK = { Parked: ['is parked', 'are parked'], Quiet: ['is quiet', 'are quiet'] };

  // againHTML is "Resume stopped…" (PLAN 4.7, design/resume-after-restart): while sessions a restart
  // ended can still resume, it opens their dialog (CB.restart) again
  function againHTML() {
    const n = CB.restart ? CB.restart.left() : 0, r = n && CB.restart.record();
    if (!n || !r) return '';
    const tip = `Opens the list of the ${n === 1 ? 'session' : `${n} sessions`} the restart at ${restartutil.clock(r.at)} ended`;
    return `<button class="hm-again hit" data-act="resume-stopped" title="${esc(tip)}">Resume stopped…</button>`;
  }

  function needsHTML(m) {
    const n = m.needs, f = ui.filter, segOf = id => m.segments.find(s => s.id === id) || {};
    const sub = [n.stopped ? `${n.stopped} stopped agent${n.stopped === 1 ? '' : 's'}` : '', n.asks ? 'ranked by what is blocked' : ''].filter(Boolean).join(' · ');
    const head = `<div class="hm-head"><h2>Needs you</h2><b class="hm-n" data-count="asks" title="${esc(needing().tip)}: the same number as the Home badge">${needing().n}</b><span class="hm-dim hm-headsub wclip">${esc(sub)}</span>`
      + againHTML()
      + (f ? `<button class="hm-filter hit" data-act="unfilter" title="Show every state again">Only ${esc(segOf(f).label || H.STATE_WORDS[f])} ${CB.icon('x', 12)}</button>` : '')
      + `<span class="hm-keys" aria-hidden="true"><span class="hm-keys-ic" title="j k move · ↵ go · ⌘↵ send">${CB.icon('help', 12)}</span><span class="hm-key"><span class="kd">j</span><span class="kd">k</span> move</span><span class="hm-key"><span class="kd">↵</span> go</span><span class="hm-key"><span class="kd">⌘↵</span> send</span></span></div>`;
    const status = ui.status ? `<div class="hm-sent" data-status="${esc(ui.status.status)}">${esc(statusWords(ui.status))}</div>` : '';
    const lit = f ? segOf(f).n || 0 : 0, words = (f === 'parked' && REST_NO_ASK[segOf(f).label]) || NO_ASK[f];
    const empty = f ? `${lit} workspace${lit === 1 ? '' : 's'} ${words[lit === 1 ? 0 : 1]}. Nothing for you there.` : 'Nothing needs you right now.';
    const rows = m.flat.map(x => rowHTML(x, m)).join('') || `<div class="hm-empty">${esc(empty)}</div>`;
    const gone = CB.asks && CB.asks.obsolete ? CB.asks.obsolete() : [];
    const obs = gone.length ? `<div class="hm-obs-h">No longer needed · not counted</div>${gone.map(a => `<div class="hm-obs" data-obs="${esc(a.id)}"><span class="st" data-st="idle"></span><b>${esc(a.key || 'Session')}</b>`
      + `<span class="hm-obs-t">${esc(a.title)}${a.obsoleteWhy ? ` (${esc(a.obsoleteWhy)})` : ''}</span><button class="btn-ghost hm-b" data-act="dismiss" title="Remove it from this list">Dismiss</button></div>`).join('')}` : '';
    const longest = Math.min(34, Math.max(8, ...m.flat.filter(x => !x.sub).map(x => x.row.name.length)));
    return head + status + `<div class="hm-rows" role="listbox" aria-label="Needs you" style="--name:${longest}">${rows}</div>` + obs;
  }

  // ---------------------------------------------------------------- the fleet and the ladder

  const dim = c => (ui.filter && c.state !== ui.filter ? ' data-dim' : '');
  const chipTip = c => `${c.name}${c.title ? ' · ' + c.title : ''}: ${c.line}${c.working && c.state !== 'agent' ? ' · its agent is running' : ''}${c.asks && c.state !== 'you' ? ` · ${c.asks} open ask${c.asks === 1 ? '' : 's'}` : ''}. Click opens it.`;

  function fleetHTML(m, wide) {
    const f = m.fleet;
    const head = `<div class="hm-head"><h2>Fleet</h2><b class="hm-n" data-count="fleet">${f.total}</b><span class="hm-dim hm-headsub wclip">by stage${f.parked ? ` · ${H.restWords(f.rest)} not shown` : ''}${ui.reader && f.lanes.some(l => l.chips.some(c => c.state === 'parked')) ? ' · parked and quiet ones dashed' : ''}${f.done ? ` · ${f.done} merged below` : ''}</span>`
      + `<span class="hm-legend" aria-hidden="true">${['fail', 'you', 'work', 'wait', 'idle'].map(t => `<span><i class="st" data-st="${t}"></i>${{ fail: 'stopped', you: 'you', work: 'working', wait: 'blocked', idle: 'idle' }[t]}</span>`).join('')}`
      + '<span title="A ring pulses round the dot while the workspace\'s agent runs"><i class="hm-chip-dot hm-legend-run"></i>agent running</span><span title="The open asks of the workspace"><b class="hm-chip-n">2</b>asks</span></span></div>';
    if (!f.total) return head + '<div class="hm-empty">No workspaces yet.</div>';
    if (wide) {
      return head + `<div class="hm-lanes" style="grid-template-columns:${f.lanes.map(l => (l.chips.length ? 'minmax(0, 1fr)' : 'max-content')).join(' ')}">${f.lanes.map(l => `<div class="hm-lane" data-lane="${l.id}"${l.chips.length ? '' : ' data-empty title="No workspace at this stage"'}><div class="hm-lane-h"><span>${esc(l.label)}</span><b>${l.chips.length || ''}</b></div>`
        + `<div class="hm-lane-chips">${l.chips.map(c => `<button class="hm-chip" data-path="${esc(c.path)}" data-tone="${c.tone}" data-state="${c.state}"${c.working ? ' data-working' : ''}${dim(c)} title="${esc(chipTip(c))}" aria-label="${esc(chipTip(c))}">`
          + `<i class="hm-chip-dot"></i><span class="wclip">${esc(c.name)}</span>${c.asks ? `<b class="hm-chip-n">${c.asks}</b>` : ''}</button>`).join('')}</div></div>`).join('')}</div>`;
    }
    const at = id => H.LANES.findIndex(([x]) => x === id);
    const lines = f.lanes.flatMap(l => l.chips).map(c => `<button class="hm-line" data-path="${esc(c.path)}" data-tone="${c.tone}" data-state="${c.state}"${c.working ? ' data-working' : ''}${dim(c)} title="${esc(chipTip(c))}" aria-label="${esc(chipTip(c))}">`
      + `<i class="hm-chip-dot"></i><b class="wclip">${esc(c.name)}</b><span class="hm-stagebar" title="${esc(H.LANES[at(c.lane)][1])}">${H.LANES.map(([id], i) => `<i${i < at(c.lane) ? ' data-done' : i === at(c.lane) ? ' data-cur' : ''}></i>`).join('')}</span>`
      + `<span class="hm-line-stage">${esc(H.LANES[at(c.lane)][1])}</span><span class="hm-line-now">${esc(c.brief)}</span></button>`).join('');
    return head + `<div class="hm-lines" style="--now:${Math.max(8, ...f.lanes.flatMap(l => l.chips).map(c => c.brief.length))}">${lines}</div>`;
  }

  function ladderHTML(m) {
    const l = m.ladder, ib = inbox();
    const head = `<div class="hm-head"><h2>Merge ladder</h2><b class="hm-n" data-count="prs">${l.open}</b><span class="hm-dim hm-headsub wclip">your open PRs by distance to merge</span>`
      + `<span class="hm-legend" aria-hidden="true"><span><i class="hm-pip-c" data-k="green"></i>checks</span><span><i class="hm-pip-r" data-k="approved"></i>review</span></span></div>`;
    const done = m.done.map(it => `<button class="hm-chip" data-path="${esc(it.path)}" data-tone="done" data-state="done"${ui.filter && ui.filter !== 'done' ? ' data-dim' : ''} title="${esc(H.nowLine(it, m.now))}. Click opens ${esc(it.key || it.name)}, whose header cleans it up.">`
      + `<i class="hm-chip-dot"></i><span>${esc(it.key || it.name)}</span></button>`).join('');
    const wrap = done ? `<div class="hm-wrap"><span class="hm-wrap-h">Merged · clean up</span><b>${m.done.length}</b><div class="hm-rung-prs">${done}</div></div>` : '';
    if (!ib) return head + '<div class="hm-empty">GitHub has not been read yet.</div>' + wrap;
    if (!l.open) return head + '<div class="hm-empty">No open PRs of yours.</div>' + wrap;
    return head + `<div class="hm-rungs">${l.rungs.map((r, i) => `<div class="hm-rung" data-rung="${r.id}" style="--step:${i}"><div class="hm-rung-h"><span>${esc(r.label)}</span><b>${r.prs.length || ''}</b></div>`
      + `<div class="hm-rung-prs">${r.prs.map(p => `<span class="hm-pr" data-url="${esc(p.url)}"><button class="hm-pip hm-pr-open" data-act="pr" data-checks="${p.checks}" data-review="${p.review}" title="${esc(p.tip)}. Click opens ${p.path ? "its workspace's PRs pane" : 'it on GitHub'}.">`
        + `<i class="hm-pip-c"></i><i class="hm-pip-r"></i><span>${esc(p.ref)}</span>${p.key ? `<em>${esc(p.key)}</em>` : ''}</button>`
        + (r.id === 'ready' ? `<button class="hm-verb hm-merge" data-act="pr" data-verb="Merge" title="Opens ${p.path ? `${esc(p.key)}'s PRs pane on Merge` : 'it on GitHub'}; nothing merges from here">Merge</button>`
          : '<button class="hm-verb hm-merge" data-act="pr" data-verb="Merge" disabled title="Not ready to merge: checks or review still pending">Merge</button>') + '</span>').join('') || '<span class="hm-dim hm-none">none</span>'}</div></div>`).join('')}</div>` + wrap;
  }

  function trendHTML(m) {
    const t = m.trend;
    if (!t) return '';
    const w = 280, h = 44, step = w / (t.points.length - 1), y = n => (h - 4 - (n / Math.max(1, t.max)) * (h - 10));
    const pts = t.points.map((p, i) => `${(i * step).toFixed(1)},${y(p.n).toFixed(1)}`).join(' ');
    const last = t.points[t.points.length - 1];
    const days = t.points.map(p => `<i title="${esc(p.day)}: ${p.n} shipped"></i>`).join('');
    const dayWords = d => { const x = new Date(d + 'T12:00:00'); return Number.isNaN(x.getTime()) ? d : x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
    const mid = t.points[Math.floor((t.points.length - 1) / 2)];
    const axisX = `<span class="hm-axis-x" aria-hidden="true"><b>${esc(dayWords(t.points[0].day))}</b><b>${esc(dayWords(mid.day))}</b><b>today</b></span>`;
    // Few days shipped anything: a short line with a dot and its count on each such day, not a
    // tall plot round one spike.
    const sparse = ui.reader && t.active < H.SPARSE_DAYS;
    const dots = sparse ? t.points.map((p, i) => (p.n ? `<i class="hm-dot-day" style="left:${(i / (t.points.length - 1) * 100).toFixed(1)}%" title="${esc(dayWords(p.day))}: ${p.n} shipped"><b>${p.n}</b></i>` : '')).join('') : '';
    return `<div class="hm-head"><h2>Shipped</h2><b class="hm-n" data-count="shipped">${t.total}</b><span class="hm-dim hm-headsub wclip">in ${t.points.length} days · today ${last.n} · most in a day ${t.max}</span>`
      + `<button class="hm-filter hm-tostats hit" data-act="stats" title="Opens Stats: the history">History</button></div>`
      + (sparse ? `<div class="hm-chart" data-sparse><div class="hm-dots" role="img" aria-label="Tickets shipped per day, ${t.points.length} days, ${t.total} in all">${dots}</div>${axisX}</div>` : '')
      + (sparse ? '' : `<div class="hm-chart"><span class="hm-axis-y" aria-hidden="true"><b>${t.max}</b><b>0</b></span>`
      + `<div class="hm-sparkbox"><svg class="hm-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Tickets shipped per day, ${t.points.length} days, ${t.total} in all">`
      + `<line class="hm-spark-zero" x1="0" x2="${w}" y1="${y(0)}" y2="${y(0)}"/><line class="hm-spark-max" x1="0" x2="${w}" y1="${y(t.max)}" y2="${y(t.max)}"/><polyline points="${pts}"/></svg>`
      + `<i class="hm-spark-dot" style="top:${(y(last.n) / h * 100).toFixed(1)}%"></i><div class="hm-spark-days">${days}</div></div>`
      + `${axisX}</div>`);
  }

  // What the agent's session last said and did, for the reader's Recent: GET /api/sessions/transcript
  // by session id, as the jump preview reads it, kept SAID_FRESH and read once per shown row.
  const SAID_LINES = 12, SAID_FRESH = 30000;
  const said = new Map(); // by session id: {at, messages}
  function saidIdOf(row, it) {
    const own = row.ask && row.ask.session ? sessions().find(s => s && s.id === row.ask.session) : null;
    const s = own || (it && CB.crew && CB.crew.session ? CB.crew.session(it.path) : null);
    const id = (s && ((s.tmux && s.tmux.claudeSession) || s.id)) || '';
    return /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id) ? id : '';
  }
  async function readSaid(id) {
    const held = said.get(id);
    if (!id || (held && Date.now() - held.at < SAID_FRESH)) return;
    said.set(id, { at: Date.now(), messages: held ? held.messages : [] });
    try {
      const r = await fetch('/api/sessions/transcript?' + new URLSearchParams({ id, limit: String(SAID_LINES) }));
      if (!r.ok) return;
      said.set(id, { at: Date.now(), messages: (await r.json()).messages || [] });
      if (ui.reader) render();
    } catch { /* Recent stays the ledger's dates */ }
  }

  // alsoHTML is what the reader shows under the open row, so a short one does not leave the column
  // empty: the workspace's other asks (else the next ones in the list) and what it did last.
  function alsoHTML(cur, m) {
    const next = H.nextRows(m.groups, cur.row.id), it = itemOf(cur.row.path);
    const line = r => `<button class="hm-nextrow" data-sel="${esc(r.id)}" title="Opens it here"><b>${esc(next.own ? r.verb : r.name)}</b><span>${esc(r.text)}</span><em>${esc(next.own ? '' : r.verb)}</em></button>`;
    const recent = it && typeof wsjumputil !== 'undefined' && wsjumputil.recentActivity ? wsjumputil.recentActivity(it, (said.get(saidIdOf(cur.row, it)) || { messages: [] }).messages, { now: m.now, max: 6, asked: false }) : [];
    if (it) readSaid(saidIdOf(cur.row, it));
    return (next.rows.length ? `<div class="hm-also"><div class="hm-lbl">${next.own ? `Also in ${esc(next.name)}` : 'Up next'}</div>${next.rows.map(line).join('')}</div>` : '')
      + (recent.length ? `<div class="hm-also"><div class="hm-lbl">Recent</div>${recent.map(l => `<div class="hm-recent"><span>${esc(l.ago)}</span>${esc(l.text)}</div>`).join('')}</div>` : '');
  }

  // ---------------------------------------------------------------- motion (CB.motion)

  // count shows a number through CB.motion.count from the one last shown under its key: it
  // cross-fades when the number changed, and not on a calm render or a box's first paint, which
  // only shows the helper the box.
  const counted = new WeakSet();
  function count(el, to, calm) {
    const key = el.dataset.count, from = shownCounts.has(key) && !calm ? shownCounts.get(key) : to;
    shownCounts.set(key, to);
    if (counted.has(el)) el.textContent = String(from);
    else { counted.add(el); el.textContent = ''; CB.motion.count(el, from); }
    CB.motion.count(el, to);
  }

  // paint makes a panel the markup html, keeping the nodes that stay (homeutil.morph): the children
  // of each box lists names move to their new places, new ones come in and gone ones leave
  // (CB.motion.list), and the panel eases to its new height, its content clipped to it, so what lies
  // below it slides (W65). A box whose dimming (data-dim, the state filter) turns eases its opacity
  // there (CB.motion.tint) rather than switching in a frame (W65). fill runs
  // inside that change, for what the page puts in the panel itself. A calm render, and a box drawn
  // for the first time, only show the helper the box.
  const tpl = document.createElement('template');
  const listKey = n => (n.dataset && (n.dataset.key || n.dataset.path || n.dataset.url || (n.dataset.for && 'for:' + n.dataset.for) || (n.dataset.obs && 'obs:' + n.dataset.obs))) || '';
  function paint(panel, html, lists, calm, fill) {
    tpl.innerHTML = html;
    const fresh = tpl.content, boxes = calm ? [] : lists.flatMap(sel => [...panel.querySelectorAll(sel)]);
    const dims = calm ? null : new Map([...panel.querySelectorAll('[data-path]')].map(e => [e, [e.hasAttribute('data-dim'), getComputedStyle(e).opacity]]));
    boxes.reduceRight((inner, box, i) => () => CB.motion.list(box, inner, listKey, i ? {} : { box: panel, clip: true }), () => { H.morph(panel, fresh); if (fill) fill(); })();
    if (dims) for (const [e, [dim, opacity]] of dims) if (e.isConnected && dim !== e.hasAttribute('data-dim')) CB.motion.tint(e, { opacity });
    for (const box of lists.flatMap(sel => [...panel.querySelectorAll(sel)])) if (!boxes.includes(box)) CB.motion.list(box, () => {}, listKey);
  }

  // ---------------------------------------------------------------- the first step, and the server out of reach

  const features = () => (typeof wbprofile !== 'undefined' && wbprofile.isLoaded() ? wbprofile.get().features || {} : {});

  // firstHTML is Home with no workspace: one card in the control room's own look, with one primary.
  function firstHTML() {
    const f = H.firstStep(features());
    const btn = (b, cls) => `<button class="${cls}" data-first="${b.act}" title="${esc(b.tip)}">${esc(b.label)}</button>`;
    return `<div class="hm-first"><div class="hm-first-lanes" aria-hidden="true">${f.steps.map((s, i) => `<span style="--i:${i}"><i></i>${esc(s)}</span>`).join('')}</div>`
      + `<h2>${esc(f.title)}</h2><p>${esc(f.line)}</p><div class="hm-acts">${btn(f.primary, 'bp')}${btn(f.secondary, 'btn-ghost hm-b')}${btn(f.third, 'hm-link')}</div></div>`;
  }

  const FIRST = {
    jira: () => { if (CB.dash && CB.dash.start) CB.dash.start(''); },
    noticket: () => { if (CB.dash && CB.dash.newTicketSession) CB.dash.newTicketSession('', { mode: 'local' }); },
    // setup done once already opens it again with its exits (✕, Cancel, Esc back to Home); only a first launch has none
    connect: async () => {
      if (!(CB.setup && CB.setup.open)) { if (CB.settings) CB.settings.open('connections'); return; }
      const st = await fetch('/api/setup?probe=0').then(r => (r.ok ? r.json() : null), () => null);
      CB.setup.open(null, { again: !(st && st.done === false) });
    },
    project: () => { if (typeof addProjectDialog === 'function') addProjectDialog(); },
    sample: b => { if (CB.setup && CB.setup.openSample) CB.setup.openSample(b); },
  };

  // The server out of reach, or slow to answer: app.js's one probe (CB.reach) finds it, and Home
  // says it in one quiet band over everything, in the status bar's words, since what it shows is then
  // the last it read. Reached again, Home reads again.
  const net = () => (CB.reach && CB.reach.state ? CB.reach.state() : { down: false, slow: false });
  const probe = () => (CB.reach ? CB.reach.probe(false) : Promise.resolve(true));
  if (CB.on) CB.on('reach', ({ down, slow }) => {
    if (!down && !slow && CB.dash && CB.dash.refresh) { CB.dash.refresh(); if (CB.asks && CB.asks.load) CB.asks.load(); }
    schedule();
  });
  function paintDown(root) {
    const n = net(), words = connutil.line(n);
    let band = root.querySelector('.hm-down:not(.mo-ghost)');
    if (!n.down && !n.slow) { if (band) CB.motion.leave(band); return; }
    if (band) { CB.motion.text(band.querySelector('span'), words); return; }
    band = document.createElement('div');
    band.className = 'hm-down';
    band.setAttribute('role', 'status');
    band.innerHTML = `${CB.icon('alert', 13)}<span>${esc(words)}</span><button class="hm-link" data-act="retry" title="${esc(connutil.WORDS.retryTip)}">${esc(connutil.WORDS.retry)}</button>`;
    root.prepend(band);
    if (!first) CB.motion.enter(band);
  }

  // ---------------------------------------------------------------- render

  function build(el) {
    if (window.wordclip) wordclip.watch(el); // its names and titles cut where a word ends (wordclip.js)
    el.innerHTML = `<div class="hm" data-own-keys tabindex="-1"><header class="hm-bar">${barHTML()}</header>`
      + '<div class="hm-grid"><section class="hm-panel hm-needs" aria-label="Needs you"></section><section class="hm-panel hm-reader" aria-label="The selected row" hidden></section>'
      + '<div class="hm-side"><section class="hm-panel hm-fleet" aria-label="Fleet"></section><section class="hm-panel hm-ladder" aria-label="Merge ladder"></section><section class="hm-panel hm-trend" aria-label="Shipped"></section>'
      + '<section class="hm-panel hm-tasks" aria-label="Today\'s list"></section></div></div></div>';
    el.onclick = onClick;
    el.oninput = e => {
      if (!e.target.matches || !e.target.matches('.hm-reply-in')) return;
      ui.draft = e.target.value;
      const send = e.target.closest('.hm-reply').querySelector('.ask-composer-send');
      if (send) send.disabled = !ui.draft.trim();
    };
    if (!keyed.has(el)) { keyed.add(el); el.addEventListener('keydown', onComposerKey, true); }
    const root = el.querySelector('.hm');
    if (CB.railPreview && CB.railPreview.attach) CB.railPreview.attach(root, '.hm-chip[data-path], .hm-line[data-path], .hm-name[data-path]', { verb: rowVerb });
    if (sized) sized.disconnect();
    // The tiers' styles are container queries (home.css), right in the first frame at a new size. What
    // the tier draws differently (the fleet's lanes, the reader's columns) is drawn here, after that
    // frame's layout and before its paint, so no frame shows the old tier (M8).
    sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (!host || !root.isConnected) return;
      if (widthOf(root) === root.dataset.w && readerOf(root) === root.hasAttribute('data-reader')) { fitPips(root); fitTips(root); return; }
      relaid = true;
      clearTimeout(frame);
      render();
    });
    if (sized) sized.observe(root);
    if (CB.today && CB.today.mount) CB.today.mount(root.querySelector('.hm-tasks'));
  }

  // The room Home has is the width inside its padding, the one its container queries read (home.css
  // @container hm), so a tier here and there begin at the same pixel: wide from WIDE_FROM (Home 1800px
  // wide), mid from MID_FROM (1300).
  const WIDE_FROM = 1764, MID_FROM = 1264;
  const roomOf = root => { const s = getComputedStyle(root); return root.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); };
  // widthOf names the layout by the room Home has: wide (the 12 columns with the lanes as columns),
  // mid (7 + 5, the fleet a line per workspace) or narrow (one column, fleet and ladder side by side).
  const widthOf = root => { const room = roomOf(root); return room >= WIDE_FROM ? 'wide' : room >= MID_FROM ? 'mid' : 'narrow'; };
  // From READER_FROM (Home 2200px wide) the page is three columns: the rows, the selected row's detail
  // in a reader of its own (so the list never moves under a long message), and the fleet, ladder and
  // trend. The columns fill the window's height.
  const READER_FROM = 2164;
  const readerOf = root => roomOf(root) >= READER_FROM;

  // placeReader moves the open row's detail from under its row into the reader, under the row's name
  // and verb; with no row open the reader says how to open one.
  // placeLadder puts the merge ladder under the rows in the reader layout (a column of the two, so
  // the widest column is not empty below a short list) and back between fleet and trend otherwise.
  // The panels are moved, never re-made, so what is typed or focused in them stays.
  function placeLadder(root, on) {
    const grid = root.querySelector('.hm-grid'), needs = root.querySelector('.hm-needs'), ladder = root.querySelector('.hm-ladder'), side = root.querySelector('.hm-side');
    let col = root.querySelector('.hm-col');
    if (on && !col) {
      col = document.createElement('div');
      col.className = 'hm-col';
      grid.insertBefore(col, needs);
      col.append(needs, ladder);
    } else if (!on && col) {
      grid.insertBefore(needs, col);
      side.insertBefore(ladder, side.querySelector('.hm-trend'));
      col.remove();
    }
  }

  function placeReader(root, m) {
    const reader = root.querySelector('.hm-reader'), on = root.hasAttribute('data-reader');
    placeLadder(root, on);
    reader.hidden = !on;
    if (!on) { reader.replaceChildren(); return; }
    const detail = root.querySelector('.hm-needs .hm-detail:not(.mo-ghost)'), cur = m.flat.find(x => x.row.id === ui.sel);
    const head = document.createElement('div');
    head.className = 'hm-head';
    head.innerHTML = detail && cur ? `<h2>${esc(cur.row.name)}</h2><span class="hm-dim hm-headsub wclip">${esc(cur.row.verb)}</span>`
      : `<h2>${cur ? esc(cur.row.name) : 'Nothing needs you'}</h2><span class="hm-dim hm-headsub wclip">${cur ? '' : 'An ask opens here as it arrives'}</span>`;
    const also = document.createElement('div');
    also.className = 'hm-alsos';
    also.innerHTML = cur ? alsoHTML(cur, m) : '';
    reader.replaceChildren(head, ...(detail ? [detail] : []), also);
  }

  function render() {
    frame = 0;
    if (!host) return;
    const root = host.querySelector('.hm');
    if (!root) return;
    paintDown(root);
    // the skeleton and the first-run card draw over the panels: the next paint is a whole one
    if (!readEnough()) { painted.delete(root); paintWait(root); return; }
    if (root.hasAttribute('data-loading')) { root.removeAttribute('data-loading'); if (CB.pane && CB.pane.answered) CB.pane.answered(WAIT_KEY); }
    if (!items().length && !(CB.asks && CB.asks.list().length)) { painted.delete(root); root.dataset.empty = 'true'; root.querySelector('.hm-needs').innerHTML = firstHTML(); return; }
    if (host.contains(document.activeElement) && document.activeElement.matches('textarea, input')) return;
    delete root.dataset.empty;
    const w = widthOf(root);
    if (root.dataset.w !== w) root.dataset.w = w;
    ui.reader = readerOf(root);
    root.toggleAttribute('data-reader', ui.reader);
    const m = model();
    if (!m.flat.some(x => x.row.id === ui.sel)) {
      const g = m.groups.find(x => x.rows.some(r => r.id === ui.sel));
      const lead = m.flat.find(x => x.row.kind === 'ask') || m.flat[0];
      ui.sel = g ? g.rows[0].id : lead ? lead.row.id : '';
    }
    const calm = first || relaid;
    relaid = false;
    // a poll that changed nothing Home says draws nothing (perf #10): the same markup, selection and
    // layout as the last paint leave the page as it is
    const html = { needs: needsHTML(m), fleet: fleetHTML(m, root.dataset.w === 'wide' && !ui.reader), ladder: ladderHTML(m), trend: trendHTML(m) };
    const cur = m.flat.find(x => x.row.id === ui.sel);
    const sig = JSON.stringify([html, metaHTML(), m.segments, ui.sel, ui.open, ui.filter, root.dataset.w, ui.reader, !!m.trend,
      cur && ui.reader ? alsoHTML(cur, m) : '', cur && cur.row.ask ? cur.row.ask.explainer || '' : '']);
    if (!calm && sig === painted.get(root)) return;
    painted.set(root, sig);
    paintBar(root, m, calm);
    const needs = root.querySelector('.hm-needs');
    // the keyboard follows the selected row when it was on the list (or nowhere); on a stage segment,
    // the side cards or a field it stays (Z5-18)
    const a = document.activeElement, hadFocus = !a || a === document.body || !!(a.closest && a.closest('.hm-needs, .hm-reader'));
    const fill = () => {
      const ex = needs.querySelector('.hm-explainer'), cur = m.flat.find(x => x.row.id === ui.sel);
      if (ex && cur && cur.row.ask) { if (CB.explainer && CB.explainer.render) CB.explainer.render(ex, cur.row.ask.explainer); else ex.textContent = cur.row.ask.explainer; }
      placeReader(root, m);
    };
    paint(needs, html.needs, ['.hm-rows'], calm, fill);
    paint(root.querySelector('.hm-fleet'), html.fleet, ['.hm-lines', '.hm-lane-chips'], calm);
    paint(root.querySelector('.hm-ladder'), html.ladder, ['.hm-rung-prs'], calm);
    const trend = root.querySelector('.hm-trend');
    paint(trend, html.trend, [], calm);
    trend.hidden = !m.trend;
    for (const el of root.querySelectorAll('.hm-panel [data-count]')) count(el, +el.textContent, calm);
    fitPips(root);
    fitTips(root);
    const sel = needs.querySelector('.hm-row[aria-selected="true"]:not(.mo-ghost)');
    if (sel && hadFocus && !host.querySelector('.hm-reply-in')) sel.focus({ preventScroll: true });
    first = false;
  }

  const schedule = () => { if (host && !frame) frame = setTimeout(render, 16); };
  const painted = new WeakMap(); // Home's root -> what its last paint said (render's signature)

  // Before the board's first answer, and before the projects that hold the workspaces are read (boot),
  // Home knows no workspace, so it says none of its counts or its empty lines: the one first-load wait
  // (CB.pane.waiting, paneutil.loading) draws nothing for 300ms, then the skeleton, then "Still
  // loading…" (W58-2). The bar keeps its height, its numbers unsaid (r15fable-4).
  const WAIT_KEY = 'home';
  const boardRead = () => !!(CB.dash && CB.dash.data && CB.dash.data()) && (!CB.boot || CB.boot.done);

  // After the board, the first paint also waits for every other read that changes a count or a row
  // (W67-4): which workspaces are review spaces (GET /api/askspaces), the review flow's first read
  // (their PRs, spaces, watch and merged PRs), the asks and the PR inbox. Each read holds it at most
  // SETTLE_MAX past when the scheduler sent it (cb:net-sent, its first since the board), so one that
  // fails cannot hold Home; one still queued behind other reads (CB.net.waits) has not started its
  // wait, so Home does not show early only to step when it lands. A read sent before the board, or
  // on a page with no scheduler, waits from the board. A source a page lacks counts as read; once
  // shown, Home stays shown. The Home tab's badge (and so the anvil's) waits on the same reads,
  // whether Home shows or not, so it too says its number once, final (r15fable-4).
  const SETTLE_MAX = 6000;
  const SOURCES = [
    [() => CB.ws, 'askKnown', ['/api/askspaces']],
    [() => CB.reviewFlow, 'settled', ['/api/prs/reviews', '/api/askspaces', '/api/askspaces/watch', '/api/prs/reviews/extra']],
    [() => CB.asks, 'known', ['/api/asks']],
    [() => CB.today, 'inboxKnown', ['/api/inbox']],
  ];
  let boardAt = 0, settleTimer = 0, shownOnce = false;
  const sentAt = new Map(); // /api/ path -> when the scheduler first sent a read of it since the board
  document.addEventListener('cb:net-sent', e => {
    const path = e.detail && e.detail.path;
    if (!boardAt || shownOnce || !path || sentAt.has(path)) return;
    sentAt.set(path, Date.now());
    if (SOURCES.some(([, , paths]) => paths.includes(path))) recheck();
  });
  const hasRead = (o, f) => !o || typeof o[f] !== 'function' || !!o[f]();
  // holdsUntil is when an unread source stops holding Home: SETTLE_MAX past the board and past each
  // of its reads sent since, Infinity while one of its reads not yet sent waits (a later step of the
  // review flow's chain queued behind others, too)
  function holdsUntil([o, f, paths]) {
    if (hasRead(o(), f)) return 0;
    const queued = CB.net && typeof CB.net.waits === 'function' ? CB.net.waits : () => false;
    return Math.max(boardAt, ...paths.map(p => (sentAt.has(p) ? sentAt.get(p) : queued(p) ? Infinity : 0))) + SETTLE_MAX;
  }
  function settled() {
    if (shownOnce) return true;
    if (!boardAt) boardAt = Date.now();
    const end = Math.max(...SOURCES.map(holdsUntil)), left = end - Date.now();
    if (left <= 0) {
      shownOnce = true;
      // the badge was held until now: what draws it (the tab row, the rail's anvil, the Tree's Home
      // row) draws again on cb:inventory
      queueMicrotask(() => { if (CB.inventory && CB.inventory.refresh) CB.inventory.refresh(); });
      return true;
    }
    if (CB.reviewFlow && !CB.reviewFlow.settled()) CB.reviewFlow.read();
    if (left !== Infinity) { clearTimeout(settleTimer); settleTimer = setTimeout(() => { settleTimer = 0; recheck(); }, left); }
    return false;
  }
  // recheck looks again once a read lands or a wait ends: Home redraws, or, while it does not show,
  // the gate alone runs, for the badge.
  function recheck() {
    if (host) schedule();
    else if (!shownOnce) readEnough();
  }
  const readEnough = () => {
    if (boardRead()) return settled();
    boardAt = 0; shownOnce = false; sentAt.clear();
    return false;
  };
  const LOADING = 'Loading the workspaces…';
  function paintWait(root) {
    const w = CB.pane && CB.pane.waiting ? CB.pane.waiting(WAIT_KEY, schedule) : null;
    const PU = paneutil, waited = w ? w.waited() : PU.WAIT.skeleton;
    root.setAttribute('data-loading', '');
    // the bar stands while the board is read: its segments off and no number named, the
    // environments line "Loading…" (w127d2)
    for (const el of root.querySelectorAll('.hm-seg')) { el.disabled = true; el.title = LOADING; el.querySelector('.hm-seg-n').textContent = '–'; }
    root.querySelector('.hm-meta').innerHTML = `<button class="hm-env hit" data-act="envs" disabled title="${LOADING}">${CB.icon('server', 12)}<span>Loading…</span></button>`;
    root.querySelector('.hm-needs').innerHTML = PU.loading({ rows: 5, waited });
    root.querySelector('.hm-fleet').innerHTML = PU.loading({ rows: 4, waited });
    root.querySelector('.hm-ladder').innerHTML = '';
    root.querySelector('.hm-trend').hidden = true;
  }

  async function loadHistory() {
    if (Date.now() - historyAt < HISTORY_EVERY) return;
    historyAt = Date.now();
    try { const r = await fetch('/api/today/history'); if (r.ok) { history = await r.json(); schedule(); } } catch { /* the trend stays hidden */ }
  }

  // ---------------------------------------------------------------- actions

  const current = () => { const m = model(); return { m, at: m.flat.find(x => x.row.id === ui.sel) || null }; };
  // rowVerb is the verb of a workspace's first row, the one its card's action says too; '' with none
  const rowVerb = path => { const g = model().needs.groups.find(x => x.path === path); return g && g.rows[0] ? g.rows[0].verb : ''; };
  const rowOf = (m, id) => { for (const g of m.needs.groups) for (const r of g.rows) if (r.id === id) return r; return null; };

  // go takes a row to the exact spot: its workspace on the pane its ask is answered at (CB.direct), a
  // stopped workspace as it is (its header resumes it), an ask with no workspace through its own act
  // (its session's terminal, its review request, its PR), else its ticket's Board card.
  function go(r) {
    if (!r) return;
    if (r.kind === 'stopped') { CB.inventory.activate(r.path); return; }
    const a = r.ask;
    if (r.path && CB.direct) { CB.direct.toAsk({ ...a, workspace: r.path }); return; }
    if (r.path) { CB.inventory.activate(r.path); return; }
    if (a.act && typeof a.act.run === 'function') { a.act.run(); return; }
    if (a.key && !a.key.startsWith('~')) openOnBoard(a.key);
  }

  // openPR opens a PR of the ladder where it is worked on: its workspace's PRs pane (which leads with
  // Merge when it can merge), or GitHub for a PR no workspace holds. Nothing merges from Home.
  function openPR(url) {
    const p = model().ladder.rungs.flatMap(r => r.prs).find(x => x.url === url);
    if (!p) return;
    if (p.path && CB.direct) CB.direct.toAsk({ id: 'home:pr:' + p.ref, kind: 'merge', workspace: p.path, key: p.key, title: p.ref });
    else window.open(p.url, '_blank', 'noopener');
  }

  function select(id, { open = true, focus = true } = {}) {
    if (ui.sel !== id) { ui.reply = ''; ui.draft = ''; }
    ui.sel = id;
    ui.open = open || ui.reader; // the reader always shows the selected row
    render();
    const el = focus && host && host.querySelector('.hm-row[aria-selected="true"]:not(.mo-ghost)');
    if (el) { el.focus({ preventScroll: true }); reveal(el); }
  }

  // reveal brings a row into view with its open detail: the detail's end first (its Send button),
  // then the row, so a detail taller than the window still starts at its row.
  function reveal(el) {
    const detail = el.nextElementSibling && el.nextElementSibling.classList.contains('hm-detail') ? el.nextElementSibling : null;
    if (detail && detail.scrollIntoView) detail.scrollIntoView({ block: 'nearest' });
    if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }

  function move(by) {
    const { m } = current();
    const at = m.flat.findIndex(x => x.row.id === ui.sel);
    const next = m.flat[Math.max(0, Math.min(m.flat.length - 1, at + by))];
    if (next) select(next.row.id, { open: ui.open });
  }

  async function send(r, opts) {
    if (ui.sending || !r || !r.ask) return null;
    ui.sending = true;
    const a = r.ask, ds = decisionsOf(a);
    ui.reply = '';
    ui.draft = '';
    try {
      const res = await CB.asks.answer(a, opts.text ? { text: opts.text } : { choices: ds.map(pickOf) });
      ui.status = { ...res, key: r.path || a.key ? r.name : 'the agent', ids: [a.id] };
      if (res.status !== 'failed') for (const d of ds) ui.picks.delete(d.uid);
      return res;
    } finally {
      ui.sending = false;
      render();
    }
  }

  function openReply(r) {
    ui.reply = r.ask.id;
    ui.draft = '';
    render();
    const box = host && host.querySelector('.hm-reply-in');
    if (box) box.focus();
  }

  function closeReply() {
    ui.reply = '';
    ui.draft = '';
    if (host && host.contains(document.activeElement)) document.activeElement.blur();
    render();
    const sel = host && host.querySelector('.hm-row[aria-selected="true"]:not(.mo-ghost)');
    if (sel) sel.focus({ preventScroll: true });
  }

  function sendReply(r) {
    const text = ((host && host.querySelector('.hm-reply-in')) || {}).value || '';
    if (!text.trim()) return;
    if (host && host.contains(document.activeElement)) document.activeElement.blur();
    send(r, { text });
  }

  function setFilter(state) {
    ui.filter = ui.filter === state ? '' : state;
    render();
  }

  const RUN = {
    go,
    send: r => send(r, {}),
    reply: openReply,
    'reply-send': sendReply,
    'reply-cancel': closeReply,
    body: r => { if (ui.more.has(r.id)) ui.more.delete(r.id); else ui.more.add(r.id); render(); },
    start: r => (CB.dash && CB.dash.newTicketSession ? CB.dash.newTicketSession(r.ask.key) : openOnBoard(r.ask.key)),
  };

  function onClick(e) {
    const t = e.target;
    const seg = t.closest('.hm-seg[data-seg]');
    if (seg) { setFilter(seg.dataset.seg); return; }
    const firstBtn = t.closest('[data-first]');
    if (firstBtn) { (FIRST[firstBtn.dataset.first] || (() => {}))(firstBtn); return; }
    const nextRow = t.closest('[data-sel]');
    if (nextRow) { selectAsk(nextRow.dataset.sel); return; }
    const b = t.closest('[data-act]');
    if (b && b.disabled) return;
    const act = b ? b.dataset.act : '';
    if (act === 'retry') { if (CB.reach) CB.reach.probe(true).then(ok => { if (!ok) toast('Still can\'t reach Workbench'); }); return; }
    if (act === 'envs') { CB.shell.tabs.show('envs', 'home'); return; }
    if (act === 'stats') { CB.shell.tabs.show('stats', 'home'); return; }
    if (act === 'unfilter') { setFilter(ui.filter); return; }
    if (act === 'resume-stopped') { if (CB.restart) CB.restart.open(); return; }
    if (act === 'pr') { openPR(b.closest('[data-url]').dataset.url); return; }
    if (act === 'dismiss') { const a = CB.asks.obsolete().find(x => x.id === b.closest('[data-obs]').dataset.obs); if (a) CB.asks.dismiss(a); return; }
    const chip = t.closest('.hm-chip[data-path], .hm-line[data-path]');
    if (chip) { if (CB.direct) CB.direct.toWorkspace(chip.dataset.path); else CB.inventory.activate(chip.dataset.path); return; }
    const m = model();
    const tile = t.closest('[data-d][data-o]');
    if (tile) { ui.picks.set(tile.dataset.d, +tile.dataset.o); render(); return; }
    const rowEl = t.closest('.hm-row[data-key]');
    if (rowEl) {
      const r = rowOf(m, rowEl.dataset.key);
      if (act === 'expand') { select(r.id, { open: !(ui.sel === r.id && ui.open) }); return; }
      if (act === 'more') { const g = rowEl.dataset.group; if (ui.opened.has(g)) ui.opened.delete(g); else ui.opened.add(g); render(); return; }
      go(r);
      return;
    }
    const detail = t.closest('.hm-detail[data-for]');
    if (detail && act && RUN[act]) RUN[act](rowOf(m, detail.dataset.for));
  }

  // onComposerKey sends the reply on ⌘↵ (Ctrl+↵) and closes it on Esc, before any other key handler.
  function onComposerKey(e) {
    if (!host || !e.target.closest || !e.target.closest('.hm-reply')) return;
    const { m } = current(), r = rowOf(m, ui.sel);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeReply(); }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); if (r && r.ask) sendReply(r); }
  }

  // onKey: j k ↑ ↓ move the selection, Enter goes where the row goes, ⌘↵ sends the picked answer (or
  // goes when there is none to send), Space folds the open row, 1-9 pick an option, B and Q change tab.
  // CARD_KEYS are the keys Today's list card takes on a task (today.js): Home's own stay Home's there
  const CARD_KEYS = new Set([' ', 'Enter', 'Delete', 'Backspace', 'ArrowUp', 'ArrowDown']);
  function onKey(e) {
    if (!host || CB.shell.tabs.current() !== 'home' || e.altKey) return;
    if (e.target.closest && e.target.closest('input, textarea, [contenteditable], .monaco-editor, .xterm')) return;
    if (e.target.closest && e.target.closest('.hm-tasks') && CARD_KEYS.has(e.key)) return;
    if (!host.contains(e.target) && e.target !== document.body) return;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    const mod = e.metaKey || e.ctrlKey;
    const { m, at } = current();
    const r = at ? at.row : null;
    if (e.key === 'Enter' && mod) {
      handled();
      if (r && r.ask && decisionsOf(r.ask).length && H.targetOf(r.ask, sessions())) send(r, {}); else go(r);
      return;
    }
    if (mod) return;
    if (TAB_KEYS[e.key] && !e.shiftKey) { handled(); CB.shell.tabs.show(TAB_KEYS[e.key], 'key'); return; }
    const down = e.key === 'ArrowDown' || (e.key === 'j' && !e.shiftKey), up = e.key === 'ArrowUp' || (e.key === 'k' && !e.shiftKey);
    if (down || up) { handled(); move(down ? 1 : -1); return; }
    if (e.key === 'Enter') {
      if (e.target.closest && e.target.closest('button, a') && !e.target.closest('.hm-row')) return;
      handled();
      go(r);
      return;
    }
    if (e.key === ' ' && r && !(e.target.closest && e.target.closest('button:not(.hm-caret):not(.hm-verb), .hm-chip, .hm-line'))) { handled(); select(r.id, { open: !ui.open }); return; }
    if (/^[1-9]$/.test(e.key) && r && r.ask && ui.open) {
      const d = decisionsOf(r.ask)[0];
      if (d && +e.key <= d.options.length) { ui.picks.set(d.uid, +e.key - 1); handled(); render(); }
    }
  }

  function mount(el) {
    host = el;
    first = true;
    ui.status = null;
    ui.reply = '';
    build(el);
    render();
    const sel = el.querySelector('.hm-row[aria-selected="true"]:not(.mo-ghost)') || el.querySelector('.hm');
    sel.focus({ preventScroll: true });
    if (CB.dash && CB.dash.view && CB.dash.view() !== 'today' && CB.dash.setView) CB.dash.setView('today');
    loadHistory();
    readEnvs();
    clearInterval(envs.timer);
    envs.timer = setInterval(() => { if (host) readEnvs(); }, ENVS_EVERY);
  }

  function unmount() {
    host = null;
    if (CB.today && CB.today.mount) CB.today.mount(null);
    clearInterval(envs.timer);
    if (sized) { sized.disconnect(); sized = null; }
  }

  // The badge counts the workspaces that need you (CB.inventory.needing), the number Needs you heads
  // its list with; its tooltip says the asks in them.
  const needing = () => (CB.inventory && CB.inventory.needing ? CB.inventory.needing() : { n: 0, asks: 0, tip: '' });
  const badge = () => { if (!readEnough()) return null; const n = needing(); return n.n ? { n: n.n, you: true, tip: n.tip } : null; };

  CB.shell.tabs.register({ id: 'home', label: 'Home', order: 10, icon: 'home', key: 'T', badge, mount, unmount });

  // The dashboard's T, B and Q keys change its view under Home: they move between the tabs.
  CB.on('dash-view', d => {
    if (!CB.dash || !CB.dash.visible || !CB.dash.visible() || !d) return;
    const cur = CB.shell.tabs.current();
    if (d.view === 'today' && cur === 'home' && !host) CB.shell.tabs.show('home', 'key');
    else if (host && d.view !== 'today' && CB.shell.tabs.forView(d.view)) CB.shell.tabs.show(CB.shell.tabs.forView(d.view), 'key');
  });
  CB.on('dash', d => { if (d && d.visible && !host && CB.shell.tabs.current() === 'home') CB.shell.tabs.show('home', 'dash'); });
  for (const ev of ['inventory', 'asks', 'inbox', 'booted', 'askspaces', 'review-flow', 'asks-known']) CB.on(ev, recheck);
  // a payload draws Home again only when it changed how many of a restart's sessions can resume
  let restartLeft = 0;
  CB.on('dashboard', () => { const n = CB.restart ? CB.restart.left() : 0; if (n === restartLeft) return; restartLeft = n; recheck(); });
  window.addEventListener('keydown', onKey, true);

  if (CB.palette && CB.palette.register) {
    // Yesterday, from the history, with no page: today.js reads the day when asked
    CB.palette.register({ id: 'today.copyStandup', title: 'Copy standup', subtitle: 'Yesterday and today as bullets, to the clipboard', icon: 'today', keywords: 'standup copy yesterday daily scrum',
      when: () => !!(CB.today && CB.today.copyStandup), run: () => CB.today.copyStandup() });
    CB.palette.register({ id: 'today.copyDetailed', title: 'Copy detailed', subtitle: 'Yesterday in detail, every event by ticket, to the clipboard', icon: 'today', keywords: 'standup copy yesterday detailed day recap',
      when: () => !!(CB.today && CB.today.copyDetailed), run: () => CB.today.copyDetailed() });
  }

  // selectAsk opens Home on the row of an ask (the workspace header's "Answer the question…").
  function selectAsk(id) {
    const g = H.rows(CB.asks ? CB.asks.list() : [], items(), {}).groups.find(x => x.rows.some(r => r.id === id));
    if (g && g.rows[0].id !== id) ui.opened.add(g.id);
    ui.filter = '';
    ui.sel = id;
    ui.open = true;
    render();
  }

  CB.home = { probe, render: () => render(), select: id => select(id), selectAsk, filter: state => { ui.filter = H.STATES.includes(state) ? state : ''; render(); }, state: () => ({ sel: ui.sel, open: ui.open, filter: ui.filter }) };
})();
