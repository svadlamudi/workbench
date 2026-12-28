'use strict';
// netschedutil.js: the pure part of netsched.js, the request scheduler every /api fetch of the page
// goes through. Chrome sends at most 6 requests at once to a host over HTTP/1.1, shared by every tab
// on it; slow reads and other tabs' polls filling them made a switch's own requests wait seconds. So
// a tab sends at most MAX at once, holds SPARE of them for interactive work (a switch, a click), and
// lets background polls have at most BG_MAX. What a request is, which goes next, which ones are the
// same read, which workspace one is for, and which tab polls for all. No DOM, so the node tests load
// it; the browser sees the global netschedutil.

const netschedutil = (() => {
  const MAX = 4, SPARE = 2, BG_MAX = 2;
  // SWITCH_QUIET_MS after a workspace switch no background read starts (perf r35): a poll that takes
  // the server a second (the dashboard's build) would hold a slot the switch's reads wait for
  const SWITCH_QUIET_MS = 2000;
  // SWITCH_HELD wait out that quiet even as 'visible' (a poll is, within INPUT_MS of the switch's click):
  // slow polls no pane of the workspace shown waits for
  const SWITCH_HELD = ['/api/dashboard'];
  const CLASSES = ['interactive', 'visible', 'background'];
  // INPUT_MS: a read asked this soon after a click or key is that input's (interactive)
  const INPUT_MS = 1500;
  // PARK_MS: a read of a workspace left, stopped by the switch, is sent again this long after, unless
  // its workspace shows again first (then at once)
  const PARK_MS = 15000;
  // Across tabs: the leader's answers to polls serve the other tabs' polls for FRESH_MS; a follower
  // waits up to FOLLOW_MS for the leader's next answer to a poll the leader made within SEEN_MS. The
  // leader holds a lease of LEASE_MS, renewed every BEAT_MS while its tab shows. A tab counts as
  // another one about for PEER_MS after its last beat: Chrome runs a hidden tab's timers late, down to
  // once a minute after five minutes, and a tab closing says so at once.
  const FRESH_MS = 4000, FOLLOW_MS = 3000, SEEN_MS = 20000, LEASE_MS = 3000, BEAT_MS = 1000, PEER_MS = 65000;
  // POLLS are the reads the page repeats on a timer, the same for every tab: without input they are
  // background work, and their answers are shared across tabs.
  const POLLS = ['/api/dashboard', '/api/asks', '/api/stat', '/api/tickets/plans', '/api/tickets/merge', '/api/sessions',
    '/api/sessions/activity', '/api/remote-control', '/api/reviews', '/api/envs', '/api/envs/all', '/api/projects',
    '/api/taskspaces', '/api/askspaces', '/api/stacks', '/api/prs/workspace', '/api/drafts', '/api/artifacts'];
  // STREAMS hold their connection for as long as they run, a stream or a long poll (gopls's diagnostics,
  // which waits up to 20 s for news, perf r35): never queued, never counted
  const STREAMS = ['/api/agent/stream', '/api/diagnostics'];

  // apiPath is url's path when it is the page's own /api/, else ''.
  function apiPath(url, origin) {
    let u;
    try { u = new URL(String(url), origin); } catch { return ''; }
    return u.origin === new URL(origin).origin && u.pathname.startsWith('/api/') ? u.pathname : '';
  }

  // classify says what a request is: 'interactive' (a write, or a read just after a click or key, or
  // asked so), 'background' (a poll without input, or any read of a hidden tab, or asked so), else
  // 'visible' (what a shown pane loads). A caller asks with fetch's own `sched` option (fetch(url,
  // { sched: 'background' })), which a plain fetch ignores: `priority` is fetch's, high, low or auto.
  function classify({ method = 'GET', path = '', now = 0, lastInput = -Infinity, hidden = false, sched = '' }) {
    if (CLASSES.includes(sched)) return sched;
    const read = method === 'GET' || method === 'HEAD';
    if (!read) return 'interactive';
    if (hidden) return 'background';
    const input = now - lastInput < INPUT_MS;
    if (POLLS.includes(path)) return input ? 'visible' : 'background';
    return input ? 'interactive' : 'visible';
  }

  // STUCK_MS: a request in flight this long no longer keeps an interactive one waiting (a hung server,
  // a slow read): Chrome's own limit still holds it back, as before the scheduler
  const STUCK_MS = 5000;

  // canStart says whether one more request of cls may go with counts ({interactive, visible,
  // background, stuck}) in flight; stuck of them have been out STUCK_MS or more.
  function canStart(cls, counts) {
    const all = counts.interactive + counts.visible + counts.background;
    if (cls === 'interactive') return all - (counts.stuck || 0) < MAX;
    if (all >= MAX - SPARE) return false; // SPARE stay free for interactive work at all times
    return cls !== 'background' || counts.background < BG_MAX;
  }

  // pick is the index in queue ([{cls}], oldest first) of the next request to send, or -1: the
  // oldest of the most urgent class that may start.
  function pick(queue, counts) {
    for (const cls of CLASSES) {
      if (!canStart(cls, counts)) continue;
      const i = queue.findIndex(e => e.cls === cls);
      if (i >= 0) return i;
    }
    return -1;
  }

  // more is the more urgent of two classes
  const more = (a, b) => (CLASSES.indexOf(a) <= CLASSES.indexOf(b) ? a : b);

  // joins says whether a read of class cls joins an identical one asked age ms ago: a poll or a
  // pane's read joins any, but one the user just asked for (Try again, a refresh) only one asked
  // within JOIN_MS, so it never waits on an older read that may hang.
  const JOIN_MS = 1000;
  const joins = (cls, age) => cls !== 'interactive' || age < JOIN_MS;

  // joinKey is what identical reads in flight share: a GET or HEAD without a body, by its URL; null
  // for anything else.
  function joinKey(method, url, hasBody) {
    return (method === 'GET' || method === 'HEAD') && !hasBody ? `${method} ${url}` : null;
  }

  // tagOf is the workspace a read is for, from its query: {workspace, project} ('' for none).
  function tagOf(url, origin) {
    let q;
    try { q = new URL(String(url), origin).searchParams; } catch { return { workspace: '', project: '' }; }
    return { workspace: q.get('workspace') || q.get('ws') || '', project: q.get('project') || '' };
  }
  // isFor says whether a tag names the workspace ws ({path, pid}).
  const isFor = (tag, ws) => !!ws && ((!!tag.workspace && tag.workspace === ws.path) || (!!tag.project && (tag.project === ws.pid || tag.project === ws.path)));
  // stale says whether a read tagged tag was for the workspace left (from) and not the one shown (to).
  const stale = (tag, from, to) => isFor(tag, from) && !isFor(tag, to);

  // forShown says whether the read of url is for the workspace ws ({path, pid, key}): by its query's
  // workspace or project (isFor), or its ticket's key (a ticket's plans, artifacts and merge).
  function forShown(url, origin, ws) {
    if (!ws) return false;
    if (isFor(tagOf(url, origin), ws)) return true;
    try { return !!ws.key && new URL(String(url), origin).searchParams.get('key') === ws.key; } catch { return false; }
  }

  // firstRead is the class a read asked in a switch's quiet goes as: the first read of a poll's path
  // for the workspace the switch showed (asked: the paths read for it since the switch) is what its
  // panes wait on, not a poll, so one classed background (no input lately) goes visible, which the
  // quiet does not hold. A class asked for (sched), a hidden tab's, a later read of the path, and a
  // read of another workspace or of none keep theirs.
  function firstRead({ cls, sched = '', hidden = false, quiet, path, url, origin, ws, asked }) {
    if (cls !== 'background' || CLASSES.includes(sched) || hidden || !quiet || !POLLS.includes(path) || asked.has(path)) return cls;
    return forShown(url, origin, ws) ? 'visible' : cls;
  }

  // lease decides the poll leader's lease: cur is the one stored ({id, until, shown} or null), me
  // this tab, shown whether its page shows. A shown tab takes a free or lapsed lease, or one a hidden
  // tab holds; a hidden tab keeps its own, or takes a free one (with every tab hidden one still polls,
  // for the desktop notifications), but not while a shown tab is about (shownPeer: one beat lately),
  // whose lease only lapsed because its timers ran late. The lease to store, or cur unchanged when
  // another tab keeps it.
  function lease(cur, me, shown, now, shownPeer = false) {
    const mine = !!cur && cur.id === me, live = !!cur && cur.until > now;
    if (mine || (shown && (!live || !cur.shown)) || (!shown && !live && !shownPeer)) return { id: me, until: now + LEASE_MS, shown };
    return cur;
  }

  // follow says what a tab does with a background read: 'fresh' (another tab's answer to it is fresh
  // enough), 'send' (the leader asks; so does a follower once the leader showed it does not ask it),
  // 'wait' (for the leader's next answer: it asked lately, or may), or 'hold' (a hidden tab waits for
  // an answer or to show). answer: the last one another tab sent {at}; other: another tab leads;
  // ownAt: when this tab last waited for it in vain.
  function follow({ leader, hidden, answer, now, other = false, ownAt = 0 }) {
    if (answer && now - answer.at < FRESH_MS) return 'fresh';
    if (leader) return 'send';
    if (hidden) return 'hold';
    if (answer && now - answer.at < SEEN_MS) return 'wait';
    if (other && !(ownAt && now - ownAt < SEEN_MS)) return 'wait';
    return 'send';
  }

  return { MAX, SPARE, BG_MAX, SWITCH_QUIET_MS, SWITCH_HELD, CLASSES, INPUT_MS, PARK_MS, FRESH_MS, FOLLOW_MS, SEEN_MS, LEASE_MS, BEAT_MS, PEER_MS, POLLS, STREAMS,
    JOIN_MS, STUCK_MS, apiPath, classify, canStart, pick, more, joins, joinKey, tagOf, isFor, stale, forShown, firstRead, lease, follow };
})();

if (typeof module !== 'undefined') module.exports = netschedutil;
