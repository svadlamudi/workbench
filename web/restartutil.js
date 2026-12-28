'use strict';
// restartutil.js: the pure half of the dialog that offers to resume the agent sessions a restart of
// the Mac ended (restart.js draws it; design/resume-after-restart/PLAN.md §4). From the dashboard's
// `restart` record: which rows can be ticked, the groups in their order, what is left to resume, and
// every sentence the dialog says (its head, the carry tick, a row's state line and its cut-off turn,
// what Resume will do, the foot's note). No DOM, so the node tests load it; the browser sees it as
// the global restartutil.

const restartutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const ms = v => { const t = Date.parse(str(v)); return Number.isFinite(t) ? t : 0; };
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

  // KINDS are the four groups, in the order the list draws them: the state dot each row wears (the
  // app's fixed meanings: blue an agent's work, orange yours, a ring idle), the label a row's state
  // line leads with, the group's name and what it holds.
  const ORDER = ['cut', 'wait', 'idle', 'cant'];
  const KINDS = {
    cut: { st: 'work', label: 'Cut off mid-turn', name: 'Cut off mid-turn', about: 'the restart ended them while they worked' },
    wait: { st: 'you', label: 'Was waiting on you', name: 'Were waiting on you', about: 'a question or a finished turn you had not answered' },
    idle: { st: 'idle', label: 'Idle', name: 'Idle', about: 'their turn ended and nothing was asked' },
    cant: { st: '', label: "Can't resume", name: "Can't resume", about: 'no conversation to continue, or nowhere to continue it' },
  };
  const kindOf = row => (ORDER.includes(row && row.kind) ? row.kind : 'idle');

  // CANT are a row's words when it cannot resume: the short one its row shows, the state line's
  // and the paragraph that says why (two: whether a new session can start or not)
  const CANT = {
    'no-conversation': { short: 'No conversation', line: 'no conversation',
      why: 'Claude quit before its first prompt, so it wrote no conversation and claude --resume has nothing to open.',
      start: 'A new session starts the ticket again with the same repos.' },
    'no-directory': { short: 'Directory gone', line: 'directory gone',
      why: 'A conversation only continues from the directory it ran in, and that directory is gone.',
      start: 'A new session starts the ticket again in its workspace.' },
  };
  const cantOf = row => CANT[str(row && row.cant)] || CANT['no-conversation'];

  const stopped = row => !!row && row.state === 'stopped';
  // tickable: a row the page may tick, one still stopped that can resume
  const tickable = row => stopped(row) && kindOf(row) !== 'cant';
  const rowsOf = restart => list(restart && restart.sessions).filter(r => r && r.id);

  // left is how many of a restart's sessions are still stopped and can resume: what keeps the dialog
  // offered (Home's "Resume stopped…", ⌘K) and lets it open by itself
  const left = restart => rowsOf(restart).filter(tickable).length;

  // groups are the list's groups in ORDER, each its rows' ids in the record's order; a group with no
  // row is left out. Taken when the dialog opens and kept while it is open.
  function groups(restart) {
    const rows = rowsOf(restart);
    return ORDER.map(kind => ({ kind, ids: rows.filter(r => kindOf(r) === kind).map(r => r.id) })).filter(g => g.ids.length);
  }

  // ticksOnOpen are the ids ticked as the dialog opens: every row that can resume
  const ticksOnOpen = restart => rowsOf(restart).filter(tickable).map(r => r.id);

  // groupTick is a group head's tick over its rows that can be ticked: 'all', 'some' (the dash) or
  // 'none'; 'none' too for a group with nothing to tick (Can't resume), whose tick is off
  function groupTick(rows, ticked) {
    const can = list(rows).filter(tickable), on = can.filter(r => ticked.has(r.id)).length;
    return !can.length || !on ? 'none' : on === can.length ? 'all' : 'some';
  }

  // clock is a time of day as the head says it, 24-hour: "09:12"
  const clock = t => { const d = new Date(ms(t)); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  // ago is how long ago, in whole words: "under a minute ago", "38 minutes ago", "3 hours ago", "2 days ago"
  function ago(t, now = Date.now()) {
    const d = Math.max(0, now - ms(t));
    if (d < MINUTE) return 'under a minute ago';
    if (d < HOUR) return `${plural(Math.floor(d / MINUTE), 'minute')} ago`;
    if (d < 2 * DAY) return `${plural(Math.floor(d / HOUR), 'hour')} ago`;
    return `${plural(Math.floor(d / DAY), 'day')} ago`;
  }

  // took is how far into its turn a session was cut off: "14 min", "1h 9m"; '' without both stamps
  function took(from, to) {
    const a = ms(from), b = ms(to);
    if (!a || !b || b < a) return '';
    const m = Math.floor((b - a) / MINUTE);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
  }

  // head is the line under the title: when the Mac restarted, how many sessions it ended, and how
  // many are still stopped (a later open, some resumed) or cannot resume
  function head(restart, { now = Date.now(), mac = true } = {}) {
    const r = restart || {}, rows = rowsOf(r), ended = Number(r.ended) || rows.length;
    const still = rows.filter(stopped), cant = still.filter(x => kindOf(x) === 'cant').length;
    const start = `${mac ? 'This Mac' : 'This machine'} restarted at ${clock(r.at)}, ${ago(r.at, now)}, and ended ${plural(ended, 'agent session')}`;
    if (still.length < rows.length) return `${start}; ${still.length} ${still.length === 1 ? 'is' : 'are'} still stopped.`;
    return `${start}. A ticked one continues its conversation in its own directory${cant ? `; ${cant} can't` : ''}.`;
  }

  // counts is the bar's "5 of 5 ticked": ticked rows of those that can be
  function counts(rows, ticked) {
    const can = list(rows).filter(tickable);
    return { on: can.filter(r => ticked.has(r.id)).length, of: can.length };
  }

  // carry is the carry tick's words and whether it can be ticked: off with nothing cut off ticked
  function carry(rows, ticked) {
    const n = list(rows).filter(r => tickable(r) && kindOf(r) === 'cut' && ticked.has(r.id)).length;
    return n ? { on: true, words: `Tell the ${n} cut off mid-turn to carry on` } : { on: false, words: 'None cut off mid-turn is ticked: nothing to carry on' };
  }

  // go is Resume's label: "Resume 5", or "Resume" (off) with nothing ticked
  const go = n => (n ? `Resume ${n}` : 'Resume');

  // note is the foot's left line for the ticks as they stand (PLAN §4.5, first match): nothing
  // ticked; some that cannot resume; some unticked; all ticked. A session Home has no Stopped row for
  // (home false: no ticket's) is never said to be in Home: with any, the note says where each kind stays.
  function note(rows, ticked) {
    const still = list(rows).filter(stopped), { on, of } = counts(still, ticked), off = of - on;
    const cant = still.filter(r => kindOf(r) === 'cant').length, others = still.filter(r => r.home === false).length;
    const own = n => (n === 1 ? 'with its own Resume' : 'each with its own Resume');
    if (!on) return 'Nothing is ticked. Tick a session to resume it, or leave them all with Not now.';
    if (others) {
      const home = still.length - others, rest = others === 1 ? 'the 1 other stays under Resume stopped…' : `the ${others} others stay under Resume stopped…`;
      return home ? `Not now leaves the ${plural(home, 'ticket session')} stopped in Home, ${own(home)}; ${rest}` : `Not now leaves them where they were: ${rest}`;
    }
    if (cant) return `${cant} can't resume and ${cant === 1 ? 'stays' : 'stay'} in Home.${off ? ` So ${off === 1 ? 'does the 1 unticked' : `do the ${off} unticked`}.` : ''} Not now leaves the rest there too.`;
    if (off) return `${off} unticked ${off === 1 ? 'stays' : 'stay'} stopped in Home, ${own(off)}.`;
    return `Not now leaves ${of === 1 ? 'it' : `all ${of}`} stopped in Home, ${own(of)}.`;
  }

  // PART are a row's words in its age column while the batch job has it: nothing while it waits its
  // turn, then "Starting…" (with the app's spinner), "Resumed" or "Failed"
  const PART = { queued: '', running: 'Starting…', done: 'Resumed', failed: 'Failed' };
  const partWords = p => (p ? PART[p.state] || '' : '');

  // FAILED are why a part failed, as the foot says it after "did not:", by its error (PLAN 2.2)
  const FAILED = { 'no-directory': 'its directory is gone', 'no-conversation': 'it has no conversation to resume' };
  const lowerFirst = w => (/^[A-Z][a-z]/.test(w) ? w.charAt(0).toLowerCase() + w.slice(1) : w); // a sentence's first word, not a key
  const failedWhy = p => FAILED[p.error] || lowerFirst(str(p.text).replace(/[.\s]+$/, '')) || 'it did not start';

  // jobNote is the foot's line while the batch job runs and once it ended with failures (PLAN 4.5):
  // "Resuming 2 of 5 · PROJ-15 is starting"; "4 resumed. PROJ-9 did not: its directory is gone. It
  // stays stopped in Home."; "3 resumed. 2 did not; select one to see why. They stay stopped in Home."
  // A row whose key others share is named as it reads apart (named: "PROJ-25 #2 is starting").
  // parts are the job's (keyed by conversation id), rows the dialog's by id, ended whether it ended.
  function jobNote(parts, rows, ended) {
    const ps = list(parts), keyOf = p => (rows.get(p.key) ? named(rows.get(p.key)) : str(p.text || p.key));
    if (!ended) {
      const i = ps.findIndex(p => p.state === 'running' || p.state === 'queued');
      return i < 0 ? `Resuming ${ps.length} of ${ps.length}` : `Resuming ${i + 1} of ${ps.length} · ${keyOf(ps[i])} is starting`;
    }
    const done = ps.filter(p => p.state === 'done').length, failed = ps.filter(p => p.state !== 'done');
    if (!failed.length) return '';
    const head = done ? `${done} resumed.` : 'None resumed.', home = failed.filter(p => (rows.get(p.key) || {}).home !== false).length;
    if (failed.length === 1) return `${head} ${keyOf(failed[0])} did not: ${failedWhy(failed[0])}. ${home ? 'It stays stopped in Home.' : 'It stays under Resume stopped…'}`;
    const where = home === failed.length ? 'They stay stopped in Home.' : home ? 'They stay where they were stopped.' : 'They stay under Resume stopped…';
    return `${head} ${failed.length} did not; select one to see why. ${where}`;
  }

  // stateLine is the preview's state: "Cut off mid-turn · running Bash, 14 min in", "Was waiting on
  // you · asked a question", "Idle for 6d" (age is the page's way of wording an age: homeutil's),
  // "Can't resume · no conversation"; "Idle · its last turn stopped 5d ago without a reply" for a turn
  // that stopped long before the restart (stoppedAt, w129a: the server reads it as idle)
  function stateLine(row, age = () => '') {
    const r = row || {}, k = kindOf(r), doing = str(r.doing);
    if (r.state === 'resumed') return untickable(r);
    if (k === 'cant') return `${KINDS.cant.label} · ${cantOf(r).line}`;
    if (k === 'cut') { const t = took(r.promptAt, r.cutAt); return [KINDS.cut.label, doing && `${doing}${t ? `, ${t} in` : ''}`].filter(Boolean).join(' · '); }
    if (k === 'wait') return [KINDS.wait.label, doing].filter(Boolean).join(' · ');
    if (str(r.stoppedAt)) return `${KINDS.idle.label} · its last turn stopped ${stoppedAgo(r, age)} without a reply`;
    const idleFor = age(r.lastActive);
    return `${KINDS.idle.label}${idleFor ? ` for ${idleFor}` : ''}`;
  }

  // stoppedAgo is how long ago a stale turn stopped (stoppedAt, w129a): "5d ago", or "long ago"
  // with no age to word it
  const stoppedAgo = (r, age) => { const a = age(r.stoppedAt); return a ? `${a} ago` : 'long ago'; };

  // staleWords are the agent's side of a turn that stopped without a reply well before the restart
  // (stoppedAt), in words of its own: a row cut off mid-turn's words, even denied, would read as one
  function staleWords(row, age = () => '') {
    return `This turn stopped ${stoppedAgo(row || {}, age)} without a reply, before the restart.`;
  }

  // cutWords are the agent's side of a turn the restart cut off: nothing of it was written (PLAN 2.6)
  function cutWords(row) {
    const r = row || {}, t = took(r.promptAt, r.cutAt), doing = str(r.doing);
    return `The restart cut it off${t ? ` ${t} into this turn` : ''}${doing ? `${t ? ',' : ''} while it was ${doing}` : ''}.`;
  }

  // after is what Resume does to a row: its kind, and for one cut off whether carry on is ticked
  function after(row, carryOn) {
    const k = kindOf(row);
    if (k === 'cut') return carryOn ? 'It is told to carry on from where it stopped' : 'It waits for your next prompt: carry on is not ticked';
    if (k === 'wait') return 'It waits for your answer, as it did before';
    return 'It waits for your next prompt';
  }

  // why is a row that cannot resume, said: {short, why (its paragraph), start} where start is the
  // words in place of Start session… when none can start ('' when one can)
  function why(row) {
    const r = row || {}, c = cantOf(r), can = !!r.canStart;
    const start = can ? '' : r.ticket ? 'Nothing to start: its workspace is gone too' : "Nothing to start here: it was not a ticket's session";
    return { short: c.short, why: can ? `${c.why} ${c.start}` : c.why, start };
  }

  // resumedWords say where a resumed row runs now: its own conversation ("Resumed in PROJ-12-2"), or,
  // for one a fresh session of its ticket replaced, that session, which is not this conversation
  // ("Ticket started fresh in PROJ-12-3"). short: the list's one word.
  function resumedWords(row, short) {
    const r = row || {}, fresh = r.how === 'replaced';
    const words = fresh ? 'Ticket started fresh' : 'Resumed';
    if (short) return fresh ? 'Started fresh' : words;
    return r.resumedAs ? `${words} in ${r.resumedAs}` : words;
  }

  // untickable is why a row's tick is off, its tooltip: resumed already, or the server's sentence of
  // why it cannot resume
  function untickable(row) {
    const r = row || {};
    if (r.state === 'resumed') return resumedWords(r);
    const w = str(r.cantWhy);
    return w ? w.charAt(0).toUpperCase() + w.slice(1) : cantOf(r).short;
  }

  // onPayload is what a new payload does to an open dialog (PLAN 4.8), from the record it drew
  // (before) to the new one (after); job: a batch job of this dialog runs or ended failed. It answers
  // {close: true} (again: true when another restart happened, for the auto-open to look at it; silent:
  // answered in another tab), or {close: false, rows}: each row the dialog has, with what happened to
  // it (resumed, cant: it can no longer resume, back: it can again). Rows the dialog has not are left
  // out, and none it has goes: rows never move, appear or disappear while it is open.
  function onPayload(before, after, { job = false } = {}) {
    if (!after || (!left(after) && !job)) return { close: true };
    if (before && after.boot !== before.boot) return { close: true, again: true };
    if (before && !before.answered && after.answered && !job) return { close: true, silent: true };
    const now = new Map(rowsOf(after).map(r => [r.id, r]));
    const rows = rowsOf(before).filter(r => now.has(r.id)).map(was => {
      const r = now.get(was.id), cantNow = kindOf(r) === 'cant', cantWas = kindOf(was) === 'cant';
      return { id: r.id, row: r, resumed: was.state !== 'resumed' && r.state === 'resumed', cant: cantNow && !cantWas, back: cantWas && !cantNow };
    });
    return { close: false, rows };
  }

  // KEYS are the list's keys that move its cursor (PLAN 4.4); step is where one takes it from at, of
  // n places (heads and rows): one up or down, stopping at the ends, or the first or the last
  const KEYS = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' };
  function step(key, at, n) {
    const k = KEYS[key];
    if (k === undefined || n <= 0) return at;
    if (k === 'first') return 0;
    if (k === 'last') return n - 1;
    return Math.min(n - 1, Math.max(0, at + k));
  }

  // number is a row's number among the rows of its key, from its tmux name: "#2" of PROJ-25-2; '' for
  // a name that is not its key's
  function number(row) {
    const r = row || {}, key = str(r.key), name = str(r.name);
    return name.startsWith(key + '-') && name.length > key.length + 1 ? '#' + name.slice(key.length + 1) : '';
  }
  // apart is how a row whose key others share reads apart from them, by the server's label (w129a:
  // their conversations' titles, else their tmux names): {n, title, form}. A title stands in the
  // row's title (form 'title'); a name shows as its number after the key, the row's own title after
  // it (form 'name'); a row alone in its key has no label and reads as ever (form '').
  function apart(row) {
    const r = row || {}, label = str(r.label);
    if (!label) return { n: '', title: str(r.title), form: '' };
    if (label !== str(r.name)) return { n: '', title: label, form: 'title' };
    return { n: number(r) || label, title: str(r.title), form: 'name' };
  }
  // named is a row as the foot names it: its key, and where its key is shared what tells it apart:
  // "PROJ-25 #2", "PROJ-25 “Document the cursor in the API guide”"
  function named(row) {
    const r = row || {}, a = apart(r);
    return a.form === 'name' ? `${str(r.key)} ${a.n}` : a.form === 'title' ? `${str(r.key)} “${a.title}”` : str(r.key);
  }

  // shortId is a conversation id as the preview prints it: its first 8, then "…"
  const shortId = id => (str(id).length > 8 ? `${str(id).slice(0, 8)}…` : str(id));

  return { ORDER, KINDS, KEYS, kindOf, tickable, left, groups, ticksOnOpen, groupTick, clock, ago, took, head, counts, carry, go, note, partWords, jobNote, stateLine, cutWords, staleWords, after, why, untickable, resumedWords, onPayload, step, shortId, number, apart, named };
})();

if (typeof module !== 'undefined') module.exports = restartutil;
