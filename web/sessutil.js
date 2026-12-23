'use strict';
// sessutil.js: a workspace is all its sessions (D40). rowsOf(sessions, ctx) reads every agent
// session of a workspace (each claude or codex terminal, the ticket's own session, a reviewer's;
// a plain shell is no agent and never counts) into one row each: {key, name, label, state, tone,
// glyph, text, age, tip, asks}. aggregate(states, stepState) is the workspace's one state by the
// precedence needs you, stopped mid-work, working, blocked, idle, and done only when every session
// and the step are done. summary(item, ctx) is both for an inventory item; lift(step, summary)
// raises a step that says less than its sessions do. html(rows, opts) draws the rows the hover
// card, the ⌥Tab quick look and the ⌘J preview list under the chip: the most urgent first, four at
// most, then "+N more". No DOM, so the node tests load it; the browser sees the global sessutil.

const sessutil = (() => {
  const C = typeof chiputil !== 'undefined' ? chiputil : require('./chiputil.js');
  const S = typeof steputil !== 'undefined' ? steputil : require('./steputil.js');
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isOpen = a => !!a && (a.state == null || a.state === 'open');

  // PRECEDENCE is the order a workspace's state is picked in: the first any session or the step is in.
  const PRECEDENCE = ['need', 'stop', 'work', 'wait', 'idle', 'done'];
  const TONE = { need: 'you', stop: 'fail', work: 'work', wait: 'wait', idle: 'idle', done: 'done' };
  // WORD names each state in steputil's one table of state words
  const WORD = { need: S.bucketWord('you'), stop: S.bucketWord('stopped'), work: S.bucketWord('working'), wait: S.bucketWord('waiting'), idle: S.bucketWord('idle'), done: S.bucketWord('done') };
  const GLYPH = { stop: 'x', done: 'check' };
  const MAX_ROWS = 4;
  const WAIT_ASKS = new Set(['blocked', 'devenv']);

  const kindOf = s => str((s && s.agent) || (s && s.tmux && s.tmux.kind));
  // isAgent keeps the sessions that count for a workspace's state: an agent's, never a plain shell's.
  const isAgent = s => !!s && ['claude', 'codex'].includes(kindOf(s));
  const nameOf = s => str((s && s.tmux && s.tmux.session) || (s && s.name));
  const keyOf = s => str((s && s.tmux && s.tmux.claudeSession) || (s && s.id) || nameOf(s));
  // idsOf are the names an ask may know a session by: its transcript's ids and its terminal's name.
  const idsOf = s => [...new Set([s && s.id, s && s.runtimeId, s && s.name, s && s.tmux && s.tmux.session, s && s.tmux && s.tmux.claudeSession].map(str).filter(Boolean))];
  const isDead = s => !!(s && s.tmux && s.tmux.dead) || (!!s && s.state === 'exited');

  // exitOf is the code a dead session ended with, null when nothing tells.
  function exitOf(s, activity) {
    const a = activity || {}, t = (s && s.tmux) || {};
    const code = a.exitCode != null && a.exitCode !== '' ? a.exitCode : t.deadStatus;
    return code == null || code === '' ? (t.deadSignal ? `signal ${t.deadSignal}` : null) : +code;
  }
  // diedMidWork says a session's program ended on a failure: its work was cut short.
  const diedMidWork = (s, activity) => { const code = isDead(s) ? exitOf(s, activity) : null; return code != null && code !== 0; };

  const display = s => {
    if (s.state !== 'idle' || kindOf(s) !== 'claude' || s.detail === 'interrupted') return str(s.state);
    return /^background[ :]/.test(String(s.detail || '')) ? 'working' : 'turn'; // a turn that left background work (dashutil.displayState)
  };

  // stateOf is one session's state. ctx: {asks (the open asks that are its own), activity, quiet (the
  // workspace's step is not yours, so a turn that ended rests), hush (the workspace keeps its
  // sessions' prompts back: paused, stopped, or a review with a step of its own), finished (the
  // step is done), parked (the workspace is parked, which is what ended its sessions: none of them
  // counts as stopped)}. A session waiting at a prompt asks, whatever the step says.
  function stateOf(session, ctx) {
    const s = session || {}, c = ctx || {}, asks = list(c.asks), d = display(s);
    if (isDead(s)) return diedMidWork(s, c.activity) && !c.parked ? 'stop' : 'done';
    if (asks.length) return asks.every(a => WAIT_ASKS.has(str(a.kind))) ? 'wait' : 'need';
    if ((d === 'waiting' && !c.hush) || ((d === 'waiting' || d === 'turn') && !c.quiet)) return 'need';
    if (d === 'working' || d === 'starting') return 'work';
    return c.finished ? 'done' : 'idle';
  }

  const base = p => str(p).split('/').filter(Boolean).slice(-2).join('/');
  const when = s => str(s.since || s.lastActive) || (s.tmux && +s.tmux.activity ? +s.tmux.activity * 1000 : '');

  // tabLabel names a session by what it is, never by its terminal's id: the ticket's own agent is
  // Agent, a review space's Reviewer, another claude claude, a codex codex and a shell the login
  // shell's name, each numbered from the second as the server numbers its names (<base>-2 is
  // 'Agent 2', <base>-sh-3 'sh 3'). A name the user gave the tab (names, by session name) comes first.
  // s is a terminal's session ({name, kind, role}) or a dashboard's ({tmux: {session, kind, role}}).
  const NAME_MAX = 40;
  function tabLabel(s, { names = null, shell = 'shell' } = {}) {
    const name = nameOf(s), t = (s && s.tmux) || s || {}, kind = str(t.kind || (s && s.agent)), role = str(t.role);
    const given = names && typeof names[name] === 'string' ? names[name] : '';
    if (given) return given;
    const base = kind === 'codex' ? 'codex' : kind === 'shell' ? str(shell) || 'shell'
      : role === 'ticket' || kind === 'ticket' ? 'Agent' : /^review-/.test(name) || role === 'review' ? 'Reviewer' : 'claude';
    const n = /-(\d+)$/.exec(name);
    return n && +n[1] > 1 ? `${base} ${n[1]}` : base;
  }
  // keptNames reads the stored tab names: {session name: label}; rename answers them with one set, or
  // taken back when the label is empty.
  const keptNames = v => Object.fromEntries(Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? v : {}).filter(([k, x]) => k && typeof x === 'string' && x.trim()).map(([k, x]) => [k, x.trim().slice(0, NAME_MAX)]));
  function rename(names, name, label) {
    const out = { ...keptNames(names) }, to = str(label).trim().slice(0, NAME_MAX);
    if (to) out[name] = to; else delete out[name];
    return out;
  }
  // endsAtOnce says closing a terminal needs no question: its program exited, or it is a shell at its
  // prompt (the pane's command is the shell itself, loginShell or one of the usual ones).
  const SHELLS = /^-?(?:sh|bash|zsh|fish|dash|ksh|tcsh|csh)$/;
  function endsAtOnce(s, loginShell = '') {
    const t = s || {}, cmd = str(t.command).split('/').pop();
    if (t.dead) return true;
    return str(t.kind) === 'shell' && !!cmd && (SHELLS.test(cmd) || cmd === str(loginShell).split('/').pop());
  }

  // labelOf names a session on a card's row: an agent by its session's name, a codex by its kind,
  // numbered from the second.
  function labelOf(s) {
    const name = nameOf(s);
    if (kindOf(s) !== 'codex') return name || str(s.transcript && s.transcript.title) || 'claude';
    const n = /-codex-(\d+)$/.exec(name);
    return n && +n[1] > 1 ? `codex ${n[1]}` : 'codex';
  }

  const CLIP_MAX = 24;
  const roleOf = s => str(s && s.tmux && s.tmux.role) || str(s && s.role);

  // shortOf names a session inside its own workspace's card, where the workspace's name would only
  // repeat: the title its conversation was given, else its kind and number ("Ticket agent",
  // "Reviewer", "Codex 2", "Session 2"), else what its name adds to the workspace's. ws: the
  // workspace's key or name.
  function shortOf(s, ws) {
    const name = nameOf(s), title = str(s && s.transcript && s.transcript.title).trim(), role = roleOf(s);
    if (title && title !== name) return title;
    if (kindOf(s) === 'codex') { const n = /-codex-(\d+)$/.exec(name); return n && +n[1] > 1 ? `Codex ${n[1]}` : 'Codex'; }
    if (role === 'ticket' || (ws && name === `${ws}-claude`)) return 'Ticket agent';
    if (/^review/.test(role)) return 'Reviewer';
    const rest = ws && name.startsWith(ws + '-') ? name.slice(str(ws).length + 1) : '';
    if (/^\d+$/.test(rest)) return `Session ${rest}`;
    return rest || name || labelOf(s);
  }

  // midClip cuts a name too long for its row in the middle, so that the end that tells two
  // sessions apart stays.
  function midClip(text, max = CLIP_MAX) {
    const t = str(text);
    if (t.length <= max) return t;
    const tail = Math.floor((max - 1) / 2), head = max - 1 - tail;
    return `${t.slice(0, head).trimEnd()}…${t.slice(-tail).trimStart()}`;
  }

  function textOf(s, state, asks, activity) {
    const a = activity || {};
    if (state === 'need' || state === 'wait') return str(asks[0] && asks[0].title) || str(s.waitingFor) || (s.detail && s.detail !== 'your turn' ? str(s.detail) : '') || 'your turn';
    if (state === 'stop') { const code = exitOf(s, a); return str(a.exitReason) && a.exitReason !== `status ${code}` ? str(a.exitReason) : typeof code === 'number' ? `exit ${code}` : str(code) || 'stopped'; }
    if (state === 'work') return a.writing ? `writing ${base(a.writing)}` : str(a.lastLine) || (s.detail && s.detail !== 'working' ? str(s.detail) : '') || 'working';
    if (state === 'done') return isDead(s) ? 'exited' : 'at rest';
    return s.detail === 'interrupted' ? 'interrupted' : display(s) === 'turn' ? 'turn ended' : display(s) === 'waiting' ? 'at its prompt' : str(a.lastLine) || 'nothing running';
  }

  // rowsOf are the workspace's agent sessions as rows, the most urgent first and the latest first
  // among equals. ctx: {asks (the workspace's asks), activities ({[key or name]: activity}), now,
  // quiet, finished, ws (the workspace's key or name, which a row's short name leaves out)}.
  function rowsOf(sessions, ctx) {
    const c = ctx || {}, acts = c.activities || {}, open = list(c.asks).filter(isOpen), now = c.now || Date.now();
    const seen = new Set();
    const rows = list(sessions).filter(isAgent).filter(s => { const k = keyOf(s); if (seen.has(k)) return false; seen.add(k); return true; }).map(s => {
      const ids = idsOf(s), mine = open.filter(a => (a.session && ids.includes(str(a.session))) || (a.tmux && ids.includes(str(a.tmux))));
      const activity = acts[keyOf(s)] || acts[nameOf(s)] || null;
      const state = stateOf(s, { asks: mine, activity, quiet: c.quiet, hush: c.hush, finished: c.finished, parked: c.parked });
      const dead = isDead(s) && s.tmux && +s.tmux.deadTime ? +s.tmux.deadTime * 1000 : '';
      const text = textOf(s, state, mine, activity), label = labelOf(s), age = C.age(dead || when(s), now);
      const title = str(s.transcript && s.transcript.title);
      return { key: keyOf(s), name: nameOf(s), label, short: shortOf(s, str(c.ws)), kind: kindOf(s), state, tone: TONE[state], glyph: GLYPH[state] || 'dot', pulse: state === 'work', text, age, asks: mine, at: Date.parse(str(when(s))) || +when(s) || 0,
        background: state === 'work' && s.state === 'idle' && /^background[ :]/.test(str(s.detail)),
        tip: `${label}${title && title !== label ? ` (${title})` : ''}: ${WORD[state]}, ${text}${age && age !== 'now' ? `, ${age}` : ''}. Click opens its terminal` };
    });
    return rows.sort((a, b) => PRECEDENCE.indexOf(a.state) - PRECEDENCE.indexOf(b.state) || b.at - a.at || a.label.localeCompare(b.label));
  }

  // stepState is the state a workspace's step stands for, '' for none.
  function stepState(step) {
    const s = step || {};
    return { you: 'need', fail: 'stop', work: 'work', wait: 'wait', done: 'done', idle: 'idle' }[str(s.tone)] || '';
  }

  // aggregate is the state of a workspace from its sessions' states and its step's: the first of
  // PRECEDENCE that any of them is in, so done only when all of them are; idle with nothing to go by.
  function aggregate(states, step = '') {
    const all = [...list(states), step].filter(s => PRECEDENCE.includes(s));
    return PRECEDENCE.find(s => all.includes(s)) || 'idle';
  }

  // asksOf collects the asks across the sessions, the most urgent session's first, then those no
  // session owns, each once: what "1 of N ›" cycles.
  function asksOf(rows, asks) {
    const out = [], seen = new Set();
    for (const a of [...list(rows).flatMap(r => r.asks), ...list(asks).filter(isOpen)]) if (a && !seen.has(a.id)) { seen.add(a.id); out.push(a); }
    return out;
  }

  // summary is an inventory item's sessions and state: {rows, state, tone, word, asks, counts}. ctx:
  // {activities, now}.
  function summary(item, ctx) {
    const it = item || {}, c = ctx || {}, step = it.step || null;
    const hush = !!step && (step.word === 'Paused' || step.tone === 'fail' || it.kind === 'review' || it.kind === 'review-request');
    const rows = rowsOf(it.agents || it.sessions, { ws: it.key || it.name, parked: !!it.parked, asks: it.asks, activities: c.activities, now: c.now, quiet: !!step && step.actor !== 'you', hush, finished: !!step && step.tone === 'done' });
    const state = aggregate(rows.map(r => r.state), stepState(step));
    const counts = Object.fromEntries(PRECEDENCE.map(s => [s, rows.filter(r => r.state === s).length]));
    return { rows, state, tone: TONE[state], word: WORD[state], asks: asksOf(rows, it.asks), counts };
  }

  // flags are what the step needs of the sessions before it is worked out (steputil.stepOf reads
  // them as item.crew's): stopped, the name of a session other than own that died mid-work,
  // deadSessions, the names asks may know the dead ones by, and prompting, a live session waiting at
  // its prompt. own is the agent's own session.
  function flags(sessions, own, activities) {
    const acts = activities || {}, all = list(sessions).filter(isAgent), ownKey = own ? keyOf(own) : '';
    const died = all.find(s => keyOf(s) !== ownKey && diedMidWork(s, acts[keyOf(s)] || acts[nameOf(s)]));
    const prompting = all.find(s => !isDead(s) && s.state === 'waiting');
    return { stopped: died ? labelOf(died) : '', stoppedSession: died ? nameOf(died) : '', deadSessions: all.filter(isDead).flatMap(idsOf), prompting: prompting ? labelOf(prompting) : '' };
  }

  // lift raises a step to what its sessions say when they outrank it: a session waiting at its
  // prompt that no ask speaks for makes the step yours (Reply, at that session's terminal), and a
  // session at work in a workspace whose step rests (idle, watching, blocked, done) makes it
  // Working. A stop is the step's own to say (steputil.stepOf reads the sessions' flags). Lifted only by
  // sessions whose turn ended with background work left (a shell, teammates, agents), the step says
  // so (background): the agent answered, and its round with it (steputil.roundNow, bgagent-turn).
  function lift(step, sum) {
    const s = step || {}, m = sum || {};
    if (m.state === 'need' && s.actor !== 'you' && s.tone !== 'fail') {
      const row = list(m.rows).find(r => r.state === 'need');
      return row ? { ...s, word: 'Reply', actor: 'you', tone: 'you', count: 1, primary: '', next: `${row.label}: ${row.text}`, lifted: 'need', session: row.name } : s;
    }
    if (m.state !== 'work' || s.tone === 'work') return s;
    const working = list(m.rows).filter(r => r.state === 'work'), row = working.find(r => !r.background) || working[0];
    const background = working.length > 0 && working.every(r => r.background);
    return { ...s, word: 'Working', actor: 'agent', tone: 'work', count: 0, next: `${row ? row.label : 'A session'} is working`, lifted: 'work', ...(background ? { background } : {}) };
  }

  // LIVE are the states a session gets a row of its own for: asking (or blocked on an ask), stopped
  // mid-work, working. split sorts rows into those (live) and the ones at rest (quiet: idle, turn
  // ended, exited), which a card folds into one line.
  const LIVE = new Set(['need', 'wait', 'stop', 'work']);
  function split(rows) {
    const all = list(rows);
    return { live: all.filter(r => LIVE.has(r.state)), quiet: all.filter(r => !LIVE.has(r.state)) };
  }
  // quietLine words the sessions at rest in one line: "+2 idle" under live rows, "2 idle sessions" alone.
  const quietLine = (n, alone) => (n < 1 ? '' : alone ? `${n} idle session${n === 1 ? '' : 's'}` : `+${n} idle`);

  // html draws the rows: one for each session that asks, stopped or works, then one quiet line for
  // the rest. opts: {icon (name, size) => svg, max, attr (the attribute a click reads the
  // session's name from)}. One line a row: glyph, the session's short name (cut in the middle when
  // too long), what it asks or does, age; nothing wraps.
  function html(rows, { icon = () => '', max = MAX_ROWS, attr = 'data-sess' } = {}) {
    const parts = split(rows), shown = parts.live.slice(0, max), more = parts.live.length - shown.length;
    const rest = quietLine(parts.quiet.length, !shown.length);
    if (!shown.length && !rest) return '';
    const glyph = r => (r.glyph === 'dot' ? `<span class="cdot${r.pulse ? ' pulse' : ''}"></span>` : icon(r.glyph, 11));
    return `<div class="ssl" role="list" aria-label="Sessions">${shown.map(r => `<div class="ssr" role="button" tabindex="0" ${attr}="${esc(r.name)}" data-state="${r.state}" data-tone="${r.tone}" title="${esc(r.tip)}" aria-label="${esc(r.tip)}">`
      + `<span class="ssg">${glyph(r)}</span><span class="ssn">${esc(midClip(r.short || r.label))}</span><span class="sst">${esc(r.text)}</span>${r.age ? `<span class="ssa">${esc(r.age)}</span>` : ''}</div>`).join('')}`
      + (more > 0 ? `<div class="ssr ssm" role="button" tabindex="0" ${attr}="" title="Opens the workspace's terminals">+${more} more</div>` : '')
      + (rest ? `<div class="ssr ssm ssq" role="button" tabindex="0" ${attr}="" title="${esc(parts.quiet.map(r => `${r.short || r.label}: ${r.text}`).join('\n'))}">${rest}</div>` : '') + '</div>';
  }

  // endHold is ending sessions as a hold (CB.notify.hold): End several's picked, or one tab's × or End
  // ({name, label, busy}), in the workspace where ({key, path}): its ticket and place, its words, by the
  // one's label or how many, what stops, what Undo keeps, the lead of a failure (whose rest is POST
  // /api/sessions/end's "1 of 3 ended · api-sh-2: <why>", or one's why alone), and its one request.
  function endHold(picked, where = {}) {
    const all = list(picked), one = all.length === 1, what = one ? str(all[0].label || all[0].name) : `${all.length} terminals`;
    const busy = all.filter(p => p.busy).map(p => str(p.label || p.name));
    const also = busy.length === 1 ? `${busy[0]} stops mid-step` : busy.length ? `${busy.length} stop mid-step` : one ? 'its programs stop' : 'their programs stop';
    return {
      key: str(where.key), place: where.path ? { view: 'terminal', ref: str(where.path) } : null,
      text: `Ending ${what}`, done: `Ended ${what}`, failed: one ? 'Not ended' : 'Not all ended', also, undone: one ? `${what} keeps running` : 'they keep running',
      commit: { method: 'POST', url: '/api/sessions/end', body: { names: all.map(p => str(p.name)) } },
    };
  }

  return { PRECEDENCE, TONE, WORD, MAX_ROWS, isAgent, nameOf, keyOf, idsOf, isDead, diedMidWork, stateOf, labelOf, tabLabel, NAME_MAX, keptNames, rename, endsAtOnce, endHold, shortOf, midClip, split, quietLine, rowsOf, stepState, aggregate, asksOf, summary, flags, lift, html };
})();

if (typeof module !== 'undefined') module.exports = sessutil;
