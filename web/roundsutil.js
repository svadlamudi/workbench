'use strict';
// roundsutil.js: the pure helpers of the Rounds tab (rounds.js): a workspace's review rounds as cards,
// newest first, each with its verdict, who sent it, how it reached the agent, what it covered, its
// summary, its comments as they stand now and what came of it; the drafts of the round being written; and the code a
// round's snapshot and the next one's tell apart (GET /api/reviews/rounds/changes), as rows of a
// unified diff.

const roundsutil = (() => {
  const R = typeof reviewutil !== 'undefined' ? reviewutil : require('./reviewutil.js').reviewutil;
  const list = v => (Array.isArray(v) ? v : []);
  const clock = () => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js'));
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const TAB = 'rounds';
  const SHORTCUT = 'Alt+6';

  // How a round's prompt reached the agent (reviewutil's, reviews.go's delivered values).
  const DELIVERED = R.DELIVERED;

  // kindOf is what a round was: an approval, a round of GitHub's PR feedback, an agent's own round, or
  // the reviewer's asking for changes.
  function kindOf(r) {
    if (r.verdict === R.VERDICT_APPROVED) return 'approved';
    if (list(r.prFeedback).length) return 'github';
    if (R.authorOf(r)) return 'agent';
    return 'changes';
  }
  const KIND_LABEL = { approved: 'Approved', github: 'PR feedback', agent: 'Changes requested', changes: 'Changes requested' };
  // labelOf is a round's label: one the PR feedback watch queued (auto) says it went on its own (A-04).
  const labelOf = (r, kind) => (kind === 'github' && r.auto ? 'PR feedback · sent automatically' : KIND_LABEL[kind]);

  // stateOf says how a round's prompt went: sent (and how), queued (with why its last try failed),
  // or not sent; an approval outside a ticket goes to no agent, and is recorded alone.
  function stateOf(r, ticket) {
    const phase = R.roundPhase(r).id;
    if (r.delivered) return { id: 'sent', text: DELIVERED[r.delivered] || 'Sent', at: Date.parse(r.deliveredAt || '') || 0 };
    if (phase === 'queued') return { id: 'queued', text: 'Queued', at: Date.parse(r.queuedAt) || 0, error: String(r.lastError || '') };
    if (r.verdict === R.VERDICT_APPROVED && !ticket) return { id: 'recorded', text: 'Recorded', at: 0 };
    return { id: 'unsent', text: 'Not sent', at: 0 };
  }

  // whereOf says where a comment is, for its row: a file's lines, a doc's passage, a capture's spot.
  function whereOf(c) {
    if (R.isMedia(c)) return [String((c.media && c.media.name) || 'capture'), R.mediaPlace(c)].filter(Boolean).join(' · ');
    if (R.isDoc(c)) return [R.docLabel(c), R.docPlace(c)].filter(Boolean).join(' · ');
    return `${c.file || '?'}:${R.lineLabel(c.start, c.end)}`;
  }

  // commentRow is a comment as a round's card lists it: where, what it says, and how it stands now.
  const commentRow = c => ({
    id: c.id, kind: R.commentKind(c), where: whereOf(c), body: String(c.body || ''), status: String(c.status || ''),
    statusLabel: c.status === 'submitted' ? 'Open' : R.statusLabel(c.status), author: R.authorLabel(c), file: R.isLines(c) ? c.file : '', comment: c,
  });

  // outcomeOf is what came of a round, as the agent that took it recorded it (roundoutcome.go): its
  // Markdown and when; null while none is.
  function outcomeOf(r) {
    const text = String((r.outcome && r.outcome.text) || '').trim();
    return text ? { text, at: Date.parse(r.outcome.at || '') || 0 } : null;
  }

  // roundCard is a round as the tab shows it; its comments are those it sent (or, an approval, those
  // it resolved) that the review still keeps, missing the number it no longer does (a resolved comment
  // goes once the review needs its room: the round's file still has it).
  function roundCard(r, byId, { ticket = false, repoName = x => x } = {}) {
    const kind = kindOf(r), ids = list(r.comments), kept = ids.map(id => byId.get(id)).filter(Boolean);
    const covers = r.scope ? R.scopeText(r.scope, repoName) : '';
    return {
      n: r.n, kind, label: labelOf(r, kind), by: R.authorLabel(r), at: Date.parse(r.submitted || '') || 0, state: stateOf(r, ticket),
      covers, summary: String(r.summary || ''), feedback: String(r.feedback || ''), comments: kept.map(commentRow), missing: ids.length - kept.length,
      github: list(r.prFeedback).length, snapshots: !!r.snapshots && Object.keys(r.snapshots).length > 0, outcome: outcomeOf(r),
    };
  }

  // model is the tab's content for a review state (GET /api/reviews'): the round being written, with
  // its drafts, and the rounds sent, newest first; open counts the comments still open.
  function model(st, opts = {}) {
    const comments = list(st && st.comments), byId = new Map(comments.map(c => [c.id, c])), ticket = !!(st && st.key);
    const rounds = list(st && st.rounds).map(r => roundCard(r, byId, { ...opts, ticket })).reverse();
    const drafts = comments.filter(c => R.isOpen(c) && !c.round).map(commentRow);
    const open = comments.filter(c => c.status === 'submitted').length;
    return { key: (st && st.key) || '', next: Math.max(1, (st && st.round) || 1), drafts, rounds, open, outdated: comments.filter(c => c.status === 'outdated').length };
  }

  // headText sums the review up for the tab's head: "3 rounds · 2 open · 1 draft".
  function headText(m) {
    const parts = [m.rounds.length ? plural(m.rounds.length, 'round') : 'No rounds yet'];
    if (m.open) parts.push(`${m.open.toLocaleString()} open`);
    if (m.drafts.length) parts.push(plural(m.drafts.length, 'draft'));
    return parts.join(' · ');
  }

  // offered says whether a review state gives the tab something to show: a round sent, or a comment.
  const offered = st => !!st && (list(st.rounds).length > 0 || list(st.comments).length > 0);

  // unreadTitle is the strip button's title while a review space's review is not read yet: its first
  // read on its way, or failed. Not "no rounds": the tab is offered then and says which (w129c2).
  const unreadTitle = failed => `Rounds: ${failed ? 'not read' : 'reading…'} (${SHORTCUT})`;
  // stripTitle is the strip button's title: the rounds so far.
  const stripTitle = st => {
    const n = list(st && st.rounds).length;
    return n ? `Rounds: ${n} (${SHORTCUT})` : `Rounds (${SHORTCUT})`;
  };

  // changesTotals sums what a round's changes touched over its repos: files, lines added and removed,
  // and the round they run to (0 for now).
  function changesTotals(ch) {
    const t = { files: 0, adds: 0, dels: 0, to: (ch && ch.to) || 0, errors: [], cut: false };
    for (const r of list(ch && ch.repos)) {
      if (r.merged) t.merged = { base: (t.merged && t.merged.base) || r.merged.base || '', files: ((t.merged && t.merged.files) || 0) + (r.merged.files || 0), commits: ((t.merged && t.merged.commits) || 0) + (r.merged.commits || 0), ...((t.merged && t.merged.mixed) || r.merged.mixed ? { mixed: true } : {}) };
      t.files += list(r.files).length;
      for (const f of list(r.files)) { t.adds += f.adds || 0; t.dels += f.dels || 0; }
      if (r.error) t.errors.push(r.repo ? `${r.repo}: ${r.error}` : r.error);
      t.cut = t.cut || !!r.cut;
    }
    return t;
  }

  // mergedText says the base branch came in between the two sides and what of it the changes leave
  // out (roundsnap.go's merged): "main was merged in between · 633 files not shown"; '' for none.
  // Where its changes could not be told from the ticket's (mixed) they are in the list, and it says so:
  // "origin/main came in between: 489 files differ, its own among them."
  function mergedText(t) {
    const m = t && t.merged;
    if (!m) return '';
    if (m.mixed) return `${m.base || 'The base branch'} came in between: ${plural(t.files || 0, 'file')} differ${t.files === 1 ? 's' : ''}, its own among them.`;
    return `${m.base || 'The base branch'} was merged in between${m.files ? ` · ${plural(m.files, 'file')} not shown` : ''}`;
  }

  // unsizedText is what a round shows in place of its size when the base came in mixed with it
  // ("not sized · origin/main came in"); unsizedTip says why, with the files that differ (n).
  const isMixed = t => !!(t && t.merged && t.merged.mixed);
  const unsizedText = t => `not sized · ${(t && t.merged && t.merged.base) || 'the base branch'} came in`;
  function unsizedTip(t, n) {
    const base = (t && t.merged && t.merged.base) || 'the base branch', files = (t && t.files) || 0;
    return `${plural(files, 'file')} differ${files === 1 ? 's' : ''} between round ${n} and ${t && t.to ? `round ${t.to}` : 'now'}, ${base}'s among them: they could not be told apart from the ticket's`;
  }

  // changesText words those totals: "5 files · +120 −30, up to round 4", "No changes since", "4 files
  // · +3 −1, up to now".
  function changesText(t) {
    if (!t.files) return t.to ? `No changes up to round ${t.to}` : 'No changes since';
    return `${plural(t.files, 'file')} · +${t.adds.toLocaleString()} −${t.dels.toLocaleString()}, up to ${t.to ? `round ${t.to}` : 'now'}`;
  }

  // changesTitle is what the changes' heading says on hover: what they run between.
  const changesTitle = (n, to) => (to ? `What changed between round ${n} going out and round ${to} going out` : `What changed since round ${n} went out, up to the work tree now`);

  // ---- a round's diff in the Changes view and the review tab: the rounds picked, to (the newer side:
  // a round's snapshot, 0 the work tree now) and from (the older: a round's snapshot, 0 the base)

  // snapRounds are the rounds with a snapshot of the code, oldest first: the ones a diff can show.
  const snapRounds = st => list(st && st.rounds).filter(r => r && r.snapshots && Object.keys(r.snapshots).length > 0);

  // defaultFrom is the side a round's diff compares with first: the round before to with a snapshot
  // (before none: the newest), else the base.
  function defaultFrom(st, to) {
    const rs = snapRounds(st).filter(r => !to || r.n < to);
    return rs.length ? rs[rs.length - 1].n : 0;
  }

  // validSel is a picked diff of rounds while the review still has their snapshots, else null.
  function validSel(st, sel) {
    if (!sel || !Number.isInteger(sel.from) || !Number.isInteger(sel.to)) return null;
    const ns = new Set(snapRounds(st).map(r => r.n));
    if (!ns.size || (sel.to && !ns.has(sel.to)) || (sel.from && !ns.has(sel.from))) return null;
    if ((!sel.from && !sel.to) || (sel.to && sel.from >= sel.to)) return null;
    return { from: sel.from, to: sel.to };
  }

  // sideName names a side of a diff of rounds: "Round 3", the base, or now.
  const sideName = (n, side) => (n ? `Round ${n}` : side === 'from' ? 'Base' : 'Now');

  // selText words a diff of rounds: "Round 3 vs round 2", "Now vs round 3", "Round 1 vs the base".
  const selText = sel => `${sideName(sel.to, 'to')} vs ${sel.from ? `round ${sel.from}` : 'the base'}`;

  // toItems are the newer sides the picker offers, newest first: now (since the newest round), then
  // each round with a snapshot (since the one before it); none without a snapshot.
  function toItems(st) {
    const rs = snapRounds(st);
    if (!rs.length) return [];
    const since = n => (n ? `since round ${n}` : 'since the base');
    return [{ to: 0, label: 'Now', sub: since(rs[rs.length - 1].n) }, ...rs.slice().reverse().map(r => ({ to: r.n, label: `Round ${r.n}`, sub: since(defaultFrom(st, r.n)) }))];
  }

  // fromItems are the older sides a diff up to to may compare with: the rounds before it with a
  // snapshot, newest first, then the base.
  function fromItems(st, to) {
    return [...snapRounds(st).filter(r => !to || r.n < to).reverse().map(r => ({ from: r.n, label: `Round ${r.n}` })), { from: 0, label: 'Base' }];
  }

  // asChanges reads GET /api/reviews/rounds/changes' answer as GET /api/changes answers, for the
  // Changes view's rows: files by repo, deleted ones apart, with no runs (no review marks).
  function asChanges(data, ws) {
    const out = { files: [], deleted: [], repos: [] };
    for (const r of list(data && data.repos)) {
      out.repos.push({ path: r.repo });
      for (const f of list(r.files)) {
        const e = { path: `${ws}/${f.rel}`, rel: f.rel, repo: r.repo };
        if (f.status === 'D') out.deleted.push(e);
        else out.files.push({ ...e, status: f.status === 'A' ? 'A' : 'M', changes: [] });
      }
    }
    return out;
  }

  // placeAnchor is where a comment's lines are in a version of its file (lines: its text by line):
  // the lines holding its anchor, the place nearest the comment's own lines where it is more than
  // once; null when the version lacks them. A comment with no anchor keeps its own lines.
  function placeAnchor(lines, c) {
    const text = String((c && c.anchor) || '');
    if (!text) return c && c.end >= 1 && c.end <= lines.length ? { start: c.start, end: c.end } : null;
    const a = text.split('\n'), n = a.length;
    let best = null;
    for (let i = 0; i + n <= lines.length; i++) {
      let k = 0;
      while (k < n && lines[i + k] === a[k]) k++;
      if (k === n) {
        const d = Math.abs(i + 1 - (c.start || 1));
        if (!best || d < best.d) best = { d, start: i + 1 };
      }
    }
    return best ? { start: best.start, end: best.start + n - 1 } : null;
  }

  // roundThreads are the threads a diff of rounds shows of file rel: the comments sent with round from
  // on the left, where they were written, and those sent with round to on the right, each placed by
  // its anchor in that side's text (left, right: lines); up to now the right side shows the comments
  // as the working changes do (open ones and drafts at their lines) but those of round from. Threads
  // {side ('old' or 'new'), end, comments}, a comment placed carrying the lines it is placed on;
  // unplaced counts those whose lines the side lacks.
  function roundThreads(comments, rel, sel, left, right) {
    const threads = new Map();
    let unplaced = 0;
    const add = (side, at, c) => {
      const key = side + ':' + at.end;
      if (!threads.has(key)) threads.set(key, { key, side, end: at.end, comments: [] });
      threads.get(key).comments.push(c);
    };
    const mine = list(comments).filter(c => R.isLines(c) && c.file === rel);
    for (const c of mine) {
      if (sel.from && c.round === sel.from) {
        const at = placeAnchor(left, c);
        if (at) add('old', at, { ...c, start: at.start, end: at.end }); else unplaced++;
      } else if (sel.to && c.round === sel.to) {
        const at = placeAnchor(right, c);
        if (at) add('new', at, { ...c, start: at.start, end: at.end }); else unplaced++;
      } else if (!sel.to && R.isOpen(c) && c.status !== 'outdated' && R.commentSide(c.side) === 'new') add('new', { end: c.end }, c);
    }
    const order = (x, y) => (x.side !== y.side ? (x.side === 'old' ? -1 : 1) : x.end - y.end);
    for (const t of threads.values()) t.comments.sort((x, y) => (String(x.created || '') < String(y.created || '') ? -1 : 1));
    return { threads: [...threads.values()].sort(order), unplaced };
  }

  // STATUS_WORDS names a file's change in a round's changes.
  const STATUS_WORDS = { A: 'Added', M: 'Modified', D: 'Deleted', T: 'Type changed' };

  // evidenceOf is the newest round sent that asked for changes, with what the agent did with each of
  // its comments (FB09): {n, rows: [{n, id, tag, triage, text, did, evidence, verified, declined,
  // reopen}], fixed, declined, open}; null before one went out. A comment the agent resolved can be
  // reopened; verified is the agent's own check, never your acceptance.
  const TRIAGE_TAG = { you: 'Decision', agent: 'For the agent', fyi: 'FYI' };
  function evidenceOf(st, triageOf = c => c.triage || 'agent', summaryOf = c => String(c.body || '').split('\n')[0]) {
    const rounds = list(st && st.rounds).filter(r => r && r.verdict === 'changes' && !list(r.prFeedback).length);
    const last = rounds[rounds.length - 1];
    if (!last) return null;
    const byId = new Map(list(st.comments).map(c => [c.id, c]));
    const rows = list(last.comments).map(id => byId.get(id)).filter(Boolean).map((c, i) => {
      const r = c.resolution || {}, triage = triageOf(c);
      return { n: i + 1, id: c.id, tag: TRIAGE_TAG[triage] || 'For the agent', triage, text: summaryOf(c), did: r.did || '', evidence: list(r.evidence),
        verified: !!r.verified, declined: !!r.declined, reopen: c.status === 'resolved' && !c.github };
    });
    const declined = rows.filter(x => x.declined), done = rows.filter(x => !x.declined && x.did);
    return { n: last.n, delivered: !!last.delivered, feedback: last.feedback || '', rows: rows.filter(x => !x.declined), declinedRows: declined,
      fixed: done.length, verified: done.filter(x => x.verified).length, declined: declined.length, open: rows.filter(x => !x.did && !x.declined).length, total: rows.length };
  }

  // evidenceChips are the round's chips: "5 fixed and QA'd", "3 declined as follow-ups".
  function evidenceChips(ev) {
    if (!ev) return [];
    return [ev.fixed ? `${ev.fixed} fixed${ev.verified === ev.fixed ? " and QA'd" : ''}` : '', ev.declined ? `${ev.declined} declined as follow-up${ev.declined === 1 ? '' : 's'}` : '',
      ev.open ? `${ev.open} not answered yet` : ''].filter(Boolean);
  }

  // ---- the Rounds pane as outcome bars on one scale (D42, f22rounds): a stat per round, the scale
  // the bars share, the convergence head's reading, what a round's detail opens on.

  // ANSWERED is the one word for a comment answered and left open, the answer yours to read: the
  // Comments pane's (commentsutil.ANSWERED) and every round's (N-15; test/wordsguard.test.js)
  const ANSWERED = 'answered';
  const PART_WORDS = { ticket: { ok: 'fixed', rp: ANSWERED, skp: 'skipped', run: 'working', wait: 'queued', open: 'open', outdated: 'outdated' },
    review: { ok: 'resolved', rp: ANSWERED, skp: 'declined', run: 'checking', wait: 'waiting', open: 'open' },
    rereview: { ok: 'resolved', rp: 'answered', fail: 'disputed', open: 'open', block: 'blocking' } };
  const RESULT_STATE = { pass: 'ok', fail: 'fail', run: 'run' };

  // outcomeKind is what came of a comment a round sent: ok (resolved), skp (the agent declined it),
  // rp (the agent answered and it stays open: yours to resolve) or open (no answer yet).
  function outcomeKind(c) {
    const r = (c && c.resolution) || {};
    if (r.declined) return 'skp';
    if (c && c.status === 'resolved') return 'ok';
    return r.did ? 'rp' : 'open';
  }

  // notePlaces names a hand-off note's comments by their places, not by the ids the agent keys them by
  // (Z6-17): each id of the round's comments in text turns into a token, and places lists [token, id,
  // place] for the caller to draw as a link; an id that leads a line says what was done after a dash.
  function notePlaces(text, comments, placeOf) {
    const byId = new Map(list(comments).filter(c => c && String(c.id || '').length >= 6).map(c => [String(c.id), c])), places = [];
    if (!byId.size) return { text: String(text || ''), places };
    const ids = [...byId.keys()].map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const out = String(text || '').replace(new RegExp(`(^|[\\s(\\[])(${ids})\\b(:?)([ \\t]*)`, 'gm'), (all, pre, id, colon, gap, at, whole) => {
      const token = `ZQRDC${places.length}ZQ`, lead = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*$/.test(whole.slice(whole.lastIndexOf('\n', at) + 1, at + pre.length));
      places.push([token, id, placeOf(byId.get(id)) || 'comment']);
      return `${pre}${token}${lead && gap ? ' — ' : colon + gap}`;
    });
    return { text: out, places };
  }

  // durText is a span of time short: 40s, 9m, 2h, 3d; '' for none.
  // elapsedText is time still running, counted as an age is (whole units passed): a round sent "7m
  // ago" has been worked on 7m so far, never 8.
  function elapsedText(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
  }
  function durText(ms) {
    if (!(ms > 0)) return '';
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.round(s / 60)}m`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    return `${Math.round(s / 86400)}d`;
  }

  // firstLine is a note's first line of words, its Markdown marks dropped: the round's one-line summary.
  function firstLine(text) {
    const line = String(text || '').split('\n').map(l => l.trim()).find(l => l && !/^#{1,6}\s*$/.test(l)) || '';
    return line.replace(/^#{1,6}\s+/, '').replace(/^[-*>]\s+/, '').replace(/[*_`]/g, '');
  }

  // resultsOf are a round's tests, QA and CI as recorded with its outcome (roundoutcome.go): [{name,
  // kind, state, st (the glyph), summary, took, output}]; none for a round recorded before they were.
  const resultsOf = r => list(r && r.outcome && r.outcome.results).filter(x => x && x.name).map(x => ({ name: String(x.name), kind: x.kind || 'test', state: RESULT_STATE[x.state] ? x.state : 'run',
    st: RESULT_STATE[x.state] || 'run', summary: String(x.summary || ''), took: String(x.took || ''), output: String(x.output || '') }));

  // roundStat is a round as the pane draws it: its phase (reviewutil.roundPhase, the one state every
  // surface words it by), its outcome bar's parts, its state glyph (fail: a check failed, or the agent
  // stopped on it; run: the agent is on it, or it is being sent; you: an answer waits on you; open:
  // not with the agent yet; ok), the time it took (took: the span; tookText: the span as a line says
  // it, "took 16m", "3m so far"), its one-line summary and its checks. latest is the newest round, the
  // only one that can be live; agent is what the workspace's agent does (reviewutil.agentOf) and
  // sending the number of the round whose Send was just clicked.
  function roundStat(r, byId, { latest = false, now = Date.now(), agent = '', sending = 0 } = {}) {
    const ids = list(r.comments), kept = ids.map(id => byId.get(id)).filter(Boolean), counts = { ok: ids.length - kept.length, rp: 0, skp: 0, open: 0 };
    for (const c of kept) counts[outcomeKind(c)]++;
    // a check still running on a round that has ended never reported: grey "not finished", not a spinner
    const outcome = outcomeOf(r), results = resultsOf(r).map(x => (outcome && x.state === 'run' ? { ...x, state: 'unfinished', st: 'none', summary: x.summary || 'not finished' } : x)), failed = results.some(x => x.state === 'fail');
    // while the round after it is being sent the agent is on that one: this one is no longer the newest
    const phase = R.roundPhase(r, { latest: latest && !(sending > r.n), open: counts.open, yours: counts.rp, agent, sending: sending === r.n, bare: !ids.length });
    // a round the agent took itself has no moment it was typed: its time runs from when it was recorded
    const sentAt = Date.parse((r.delivered === 'taken' ? r.submitted : r.deliveredAt) || '') || 0;
    const queued = phase.id === 'queued', stopped = phase.id === 'stopped', live = phase.id === 'working' || phase.id === 'sending';
    const state = failed || stopped ? 'fail' : live ? 'run' : !r.delivered ? 'open' : counts.rp || (outcome && counts.open) || (latest && phase.id === 'answered') ? 'you' : counts.open ? 'open' : 'ok';
    // open, counted as the Board's card and Comments count it (commentsutil.openLine): every comment
    // on current lines not resolved, the answered ones among them ("3 open · 1 answered"); those whose
    // lines changed since are "outdated", answered or not. The bar keeps one segment a comment.
    const aged = c => c.status === 'outdated' && ['open', 'rp'].includes(outcomeKind(c)), outdated = kept.filter(aged).length;
    const rp = kept.filter(c => outcomeKind(c) === 'rp' && !aged(c)).length, bare = kept.filter(c => outcomeKind(c) === 'open' && !aged(c)).length;
    const W = PART_WORDS.ticket, busy = live ? [['run', counts.open, W.run]] : queued ? [['wait', counts.open, W.wait]] : null, some = ps => ps.filter(p => p[1] > 0);
    const parts = some(busy ? [['ok', counts.ok, W.ok], ['rp', counts.rp, W.rp], ['skp', counts.skp, W.skp], ...busy]
      : [['ok', counts.ok, W.ok], ['rp', rp, W.rp], ['skp', counts.skp, W.skp], ['open', bare, W.open], ['open', outdated, W.outdated]]);
    // the legend partitions the comments as the bar does: its counts add up to the round's (Z6-17)
    const labels = busy ? parts : some([['ok', counts.ok, W.ok], ['skp', counts.skp, W.skp], ['open', bare, W.open], ['rp', rp, W.rp], ['open', outdated, W.outdated]]);
    const span = outcome && sentAt && outcome.at > sentAt ? durText(outcome.at - sentAt) : '';
    const took = phase.id === 'working' ? `${elapsedText(now - sentAt)} so far` : live || queued || stopped ? '' : span;
    const kind = kindOf(r);
    // when is the one moment a round is dated by wherever it is named (Rounds and Comments alike):
    // the send, a queued round's queueing, else when it was written.
    return {
      id: String(r.n), n: r.n, title: `Round ${r.n}`, short: `R${r.n}`, at: Date.parse(r.submitted || '') || 0, when: (queued ? Date.parse(r.queuedAt || '') : sentAt) || Date.parse(r.submitted || '') || 0, kind, label: labelOf(r, kind), state, phase, live, queued, stopped, failed,
      parts, labels, total: ids.length, github: list(r.prFeedback).length, counts, took, tookText: took && !live ? `took ${took}` : took, sum: outcome ? outcome.summary || firstLine(outcome.text) : '', note: outcome, results, resultsRecorded: !!(r.outcome && Array.isArray(r.outcome.results)),
      fail: failed ? (results.find(x => x.state === 'fail' && x.summary) || results.find(x => x.state === 'fail')) : null,
      snapshots: !!r.snapshots && Object.keys(r.snapshots).length > 0, comments: kept, missing: ids.length - kept.length, round: r,
    };
  }

  // roundStats are a review's rounds as stats, newest first.
  // noneText is what a round with no comment of the review says it sent: a PR feedback round sent
  // what its record lists of GitHub (threads, reviews and comments: r.prFeedback), an approval says so.
  const noneText = s => (s && s.github ? `${s.github} sent from GitHub` : s && s.kind === 'approved' ? 'approved, no comments' : 'no comments');
  function roundStats(st, opts = {}) {
    const byId = new Map(list(st && st.comments).map(c => [c.id, c])), rounds = list(st && st.rounds);
    return rounds.map((r, i) => roundStat(r, byId, { ...opts, latest: i === rounds.length - 1 })).reverse();
  }

  const REVIEW_WAVE = 120000; // reviews posted to several PRs within this are one review
  const EVENT_WORDS = { request_changes: 'changes requested', approve: 'approved', comment: 'commented' };
  // ---- a review space's reviews as rounds (the Rounds pane of a review space, D42 r15)

  // reviewWaves are a space's reviews posted to GitHub, oldest first: each the records
  // (rereview.go's PublishRecord) posted within REVIEW_WAVE of its first, as the server waves them.
  function reviewWaves(published) {
    const pubs = list(published).map(p => ({ ...p, t: Date.parse(p.at || '') || 0 })).sort((a, b) => a.t - b.t), waves = [];
    for (const p of pubs) { const w = waves[waves.length - 1]; if (w && p.t - w[0].t <= REVIEW_WAVE) w.push(p); else waves.push([p]); }
    return waves;
  }
  const normURL = u => String(u || '').replace(/\/+$/, '').toLowerCase();
  const prRef = url => { const m = String(url || '').match(/\/([^/]+)\/pull\/(\d+)/); return m ? `${m[1]}#${m[2]}` : String(url || ''); };
  // threadKind is what came of a published comment: ok (done: you checked it, or the author resolved
  // it and the agent did not dispute it, reviewstageutil.threadDone), fail (the agent found it not
  // fixed), rp (answered: a reply, or the agent's word, for you to check) or open (no answer yet).
  function threadKind(t) {
    const x = t || {};
    if (x.myCheck || (x.resolved && x.agentCheck !== 'not-fixed')) return 'ok';
    if (x.agentCheck === 'not-fixed') return 'fail';
    return list(x.replies).length || x.agentCheck ? 'rp' : 'open';
  }
  // commentWords are a published comment's words in its row: its lead line (paneutil.leadLine: past
  // the "sAI:" line and the section heads, a lone code block as its first line), else its first line.
  function commentWords(body) {
    const lead = clock().leadLine(body);
    if (lead.raw) return lead;
    const raw = String(body || '').trim().split('\n')[0];
    return { raw, text: raw, tag: '' };
  }
  // CI_STATE is a PR's CI (the review board's: pass, fail, pending) as a check's state.
  const CI_STATE = { pass: 'pass', fail: 'fail', pending: 'run' }, CI_WORDS = { pass: 'checks pass', fail: 'checks fail', run: 'checks running' };

  // reviewRounds are a review space's reviews as the Rounds pane's stats (roundStat's shape), newest
  // first: each review posted (its records waved, reviewWaves) with what came of its comments on
  // GitHub (view: GET /api/reviews/rereview's threads and PRs; until it is read, the checks kept with
  // st): resolved, answered (yours to check), disputed (the agent found it not fixed) and open, the
  // blocking ones still open named in its label; when it was posted and how long the answers took
  // ("answered in 5h": to the author's last reply; a push has no time of its own); whether its PRs
  // were pushed since; the reviewer's re-review note; and on the newest review alone the PRs' CI now
  // (ctx.ci: url → the board's pass, fail or pending) and the agent's re-check while it runs (ctx.run:
  // {running, n, at}). A space whose reviews were posted before they were kept has one review of
  // all its published comments.
  function reviewRounds(st, view, { now = Date.now(), author = '', run = null, ci = {} } = {}) {
    const v = view || {}, byThread = new Map(list(v.threads).map(t => [t.id, t])), byId = new Map(list(st && st.comments).map(c => [c.id, c])), checks = (st && st.checks) || {};
    let waves = reviewWaves(st && st.published);
    if (!waves.length && list(v.threads).length) {
      const urls = [...new Set(list(v.threads).map(t => t.pr))];
      const prOf = url => list(v.prs).find(p => normURL(p.url) === normURL(url)) || {};
      waves = [urls.map(url => ({ url, t: 0, event: prOf(url).event || '', head: prOf(url).head || '', inline: list(v.threads).filter(t => t.pr === url).map(t => t.id) }))];
    }
    const W = PART_WORDS.rereview, who = author || 'the author', ciOf = url => ci[normURL(url)] || ci[url] || '';
    return waves.map((w, i) => {
      const latest = i === waves.length - 1, n = i + 1, at = w[0].t;
      const ids = [...new Set(w.flatMap(p => [...list(p.inline), ...list(p.folded)]))];
      const threads = ids.map(id => byThread.get(id) || (byId.has(id) ? { id, pr: (w.find(p => [...list(p.inline), ...list(p.folded)].includes(id)) || {}).url || '', body: byId.get(id).body, severity: byId.get(id).severity || '',
        resolved: false, replies: [], agentCheck: (checks[id] || {}).agent || '', agentNote: (checks[id] || {}).agentNote || '', myCheck: !!(checks[id] || {}).mine, unread: true } : null)).filter(Boolean);
      // in the order GitHub's re-review lists them (the server's: review by review, as posted)
      const order = new Map(list(v.threads).map((t, j) => [t.id, j])), at2 = t => (order.has(t.id) ? order.get(t.id) : Infinity);
      threads.sort((a, b) => at2(a) - at2(b));
      const counts = { ok: 0, rp: 0, fail: 0, open: 0 }, kinds = new Map();
      for (const t of threads) { const k = threadKind(t); counts[k]++; kinds.set(t.id, k); }
      const left = threads.length - counts.ok, blocking = threads.filter(t => t.severity === 'blocking' && kinds.get(t.id) !== 'ok').length;
      const urls = [...new Set(w.map(p => p.url).filter(Boolean))], prs = list(v.prs).filter(p => urls.some(u => normURL(u) === normURL(p.url)));
      const later = waves.slice(i + 1).flat(), pushed = latest ? prs.some(p => p.pushed) : w.some(p => { const nx = later.find(x => normURL(x.url) === normURL(p.url) && x.head); return !!(nx && p.head && nx.head !== p.head); });
      const replies = threads.flatMap(t => list(t.replies)), lastAt = Math.max(0, ...replies.map(r => Date.parse(r.at || '') || 0));
      const live = latest && !!(run && run.running);
      const took = live ? `${clock().took(Math.max(0, now - (run.at || now))) || '0s'} so far` : lastAt > at && at ? clock().took(lastAt - at) : '';
      const sub = pushed ? `${who} pushed` : replies.length || counts.fail ? `${who} answered` : latest && counts.open ? `waiting on ${who}` : '';
      const results = latest ? urls.filter(u => ciOf(u) && CI_STATE[ciOf(u)]).map(u => { const state = CI_STATE[ciOf(u)]; return { name: prRef(u), kind: 'ci', state, st: RESULT_STATE[state], summary: CI_WORDS[state], took: '', output: '', url: u }; }) : [];
      const failed = results.some(x => x.state === 'fail');
      const noted = w.slice().reverse().find(p => p.note && p.note.text), note = noted ? { text: String(noted.note.text), at: Date.parse(noted.note.at || '') || 0, by: noted.note.by || '', summary: noted.note.summary || '' } : null;
      const verdict = [...new Set(w.map(p => EVENT_WORDS[p.event] || p.event).filter(Boolean))].join(', ');
      const state = live ? 'run' : counts.fail ? 'fail' : counts.rp ? 'you' : counts.open ? 'wait' : 'ok';
      const parts = [['ok', counts.ok, W.ok], ['rp', counts.rp, W.rp], ['fail', counts.fail, W.fail], ['open', counts.open, W.open]].filter(p => p[1] > 0);
      const labels = blocking ? [...parts, ['open', blocking, W.block]] : parts;
      return {
        id: String(n), n, title: `Review ${n}`, short: `R${n}`, at, when: at, kind: 'review', label: verdict, review: true, latest, who: sub, pushed,
        state, phase: { id: live ? 'working' : 'done', word: '' }, live, queued: false, stopped: false, failed, fail: failed ? results.find(x => x.state === 'fail') : null,
        parts, labels, total: threads.length, left, blocking, github: 0, counts, took, tookText: live ? took : took ? `answered in ${took}` : '',
        sum: note ? note.summary || firstLine(note.text) : verdict ? `${verdict[0].toUpperCase()}${verdict.slice(1)} · on GitHub` : '', note, results, resultsRecorded: latest,
        snapshots: w.some(p => p.head), threads, kinds, comments: threads.map(t => byId.get(t.id)).filter(Boolean), missing: 0, records: w, prs: urls, prsNow: prs, liveN: live ? (run.n || threads.length) : 0,
        errors: latest ? prs.filter(p => p.error).map(p => `${prRef(p.url)}: ${p.error}`) : [],
      };
    }).reverse();
  }

  // reviewConv is a review space's convergence: a column per review, the comments it left open.
  const reviewConv = stats => convOf(list(stats).map(s => ({ ...s, total: s.left })), { unit: 'open', first: 'first review' });

  // reviewDraftingText is the line of the review being written: its drafts not published yet.
  const reviewDraftingText = (next, n) => `Drafting review ${next} · ${n} draft${n === 1 ? '' : 's'}`;

  // scaleOf is the one scale a list's bars share: the most comments a round sent, and the most lines
  // a round's changes touched (diffs: id → {adds, dels}).
  function scaleOf(stats, diffs = {}) {
    return { n: Math.max(1, ...list(stats).map(s => s.total)), diff: Math.max(1, ...list(stats).map(s => { const d = diffs[s.id]; return d ? (d.adds || 0) + (d.dels || 0) : 0; })) };
  }

  // seqText is the counts in a row for a tooltip or a screen reader, never text beside the bars: all
  // of them up to SEQ_MAX rounds, then the first, an ellipsis and the last SEQ_TAIL ("14 → … → 6 → 4").
  const SEQ_MAX = 8, SEQ_TAIL = 5;
  const seqText = ns => (ns.length <= SEQ_MAX ? ns : [ns[0], '…', ...ns.slice(-SEQ_TAIL)]).join(' → ');
  // recentCols are the newest max columns of a convergence, for a one-line visual that must fit.
  const recentCols = (cols, max = SEQ_MAX) => list(cols).slice(-max);
  // fitCount is how many convergence columns a width holds beside the reading (the trend's word and
  // the change), which never gives way: pitch is a column and its gap, reserve the reading's room,
  // pad the head's own padding. Never under FIT_MIN: the first round, the gap and the newest.
  const FIT_MIN = 3;
  const fitCount = (width, { pitch = 27, reserve = 110, pad = 24 } = {}) => (+width > 0 ? Math.max(FIT_MIN, Math.floor((width - pad - reserve) / pitch)) : FIT_MIN * 4);
  // fitCols are the columns drawn where only max fit: all of them while they fit, else the first
  // round (what the change is counted from), one gap column standing for the rounds between
  // ({gap, label: '…', from, to: their labels}), and the newest, so the newest round always shows.
  function fitCols(cols, max) {
    const all = list(cols), n = Math.max(FIT_MIN, +max || 0);
    if (all.length <= n) return all;
    const tail = all.slice(-(n - 2)), left = all.slice(1, all.length - tail.length);
    return [all[0], { gap: true, label: '…', n: 0, from: left[0].label, to: left[left.length - 1].label, count: left.length }, ...tail];
  }
  // chipName is a check's name on a chip: a whole shell line clipped to CHIP_MAX characters (the full
  // name is in the Checks view and the chip's tooltip).
  const CHIP_MAX = 18;
  const chipName = name => { const n = String(name || ''); return n.length > CHIP_MAX ? `${n.slice(0, CHIP_MAX - 1).trimEnd()}…` : n; };

  // convOf is the convergence head: a column per round, oldest first, and its one reading: stalled
  // while the newest finished round has a failing check (an older failure that later rounds passed
  // is history), in progress, the first round, approved (its newest round approved), else the trend. Past
  // max rounds the columns are a window of max of them: the newest, or, with around (a round's id),
  // the ones about that round; earlier and later count the rounds left of and right of the window,
  // and the text keeps the first count and the newest: "22 → … → 5 → 3 comments".
  // approvedLast: the newest round is an approval (a ticket's verdict, or a review posted as one); a
  // round that only sent no comments is not.
  const approvedLast = s => s.kind === 'approved' || (!!s.review && /\bapproved\b/.test(String(s.label || '')));
  function convOf(stats, { unit = 'comments', first = 'first round' } = {}) {
    const old = list(stats).slice().reverse(), ns = old.map(s => s.total), last = old[old.length - 1];
    const trend = ns.length > 1 ? (ns[ns.length - 1] < ns[0] ? 'converging' : ns[ns.length - 1] > ns[0] ? 'growing' : 'steady') : '';
    const done = old.filter(s => !s.live && !s.queued), newest = done[done.length - 1];
    const word = !old.length ? '' : newest && newest.failed ? 'stalled: a check is failing' : last.stopped ? 'agent stopped' : last.live ? 'in progress' : old.length === 1 ? first : approvedLast(last) ? 'approved' : trend;
    return { cols: old.map(s => ({ id: s.id, label: s.short, n: s.total, live: s.live, st: s.failed || s.stopped ? 'fail' : s.live ? 'run' : '' })), text: `${seqText(ns)} ${unit}`, word };
  }

  // sinceOf compares a round with the one before it: {first} for the first, else {prev, from, to,
  // diffFrom, diffTo} ("since round 1: 8 → 5 comments · change +43 −10 → +38 −5").
  function sinceOf(stats, id, diffs = {}) {
    const old = list(stats).slice().reverse(), i = old.findIndex(s => s.id === id);
    if (i < 0) return null;
    if (i === 0) return { first: true };
    const p = old[i - 1], stat = d => (d && ((d.adds || 0) + (d.dels || 0)) ? `+${d.adds || 0} −${d.dels || 0}` : '');
    return { first: false, prev: p.title, from: p.total, to: old[i].total, diffFrom: stat(diffs[p.id]), diffTo: stat(diffs[id]) };
  }

  // DETAIL_VIEWS are a round's detail's views, in the chips' order. firstView is the one it opens
  // on: Checks for a failed round, else the Note (a review: its Comments).
  const DETAIL_VIEWS = ['note', 'comments', 'changes', 'checks'];
  // clip24 keeps a collapsed line to its 24 characters.
  const clip24 = t => (t.length > 24 ? t.slice(0, 23).trimEnd() + '…' : t);
  // collapsedLine is the Rounds pane as one line, for its strip tooltip and collapsed head (pa-scale):
  // the newest round and how far it is, or the check that failed in it; '' with no round.
  function collapsedLine(stats) {
    const s = (stats || [])[0];
    if (!s) return '';
    if (s.fail) return clip24(`${s.title} · ${s.fail.name} failed`);
    if (s.queued) return clip24(`${s.title} · queued`);
    if (s.stopped) return clip24(`${s.title} · agent stopped`);
    return clip24(s.total ? `${s.title} · ${s.counts.ok || 0} of ${s.total} ${s.review ? 'resolved' : 'fixed'}` : `${s.title} · ${s.label.toLowerCase()}`);
  }

  // A review (a review space's) opens on its comments and their answers, the reason to open it, even
  // with a PR's CI red: the CI is the author's to fix, its chip says so.
  const firstView = stat => (stat && stat.review ? 'comments' : stat && stat.failed ? 'checks' : 'note');
  // sideView is the view beside the note when the detail is split: the picked one, never the note.
  const sideView = (stat, view) => (view && view !== 'note' && DETAIL_VIEWS.includes(view) ? view : stat && stat.failed ? 'checks' : 'comments');
  // openResult is the check that shows its output unasked: the first failing one with any.
  const openResult = stat => { const i = list(stat && stat.results).findIndex(x => x.state === 'fail' && x.output); return i < 0 ? '' : String(i); };

  // draftingText is the line of the round being written, in Comments' round head's words
  // (commentsutil.draftingMeta): with open comments of earlier rounds going again (again), the
  // header's Send count split once ("6 drafts + 5 open from earlier rounds · 1 left out", A2-17); with
  // drafts left out, the pair ("20 going · 1 left out"); else how many drafts.
  const draftingText = (next, { going = 0, out = 0, again = 0 } = {}) => {
    const drafts = `${going} draft${going === 1 ? '' : 's'}`, left = out ? ` · ${out} left out` : '';
    return `Drafting round ${next} · ${again > 0 ? `${drafts} + ${again} open from earlier rounds${left}` : out ? `${going} going${left}` : drafts}`;
  };

  return { draftingText, seqText, recentCols, fitCount, fitCols, chipName, TAB, SHORTCUT, DELIVERED, kindOf, KIND_LABEL, stateOf, whereOf, commentRow, outcomeOf, roundCard, model, headText, offered, stripTitle, unreadTitle, changesTotals, mergedText, isMixed, unsizedText, unsizedTip, changesText, changesTitle, STATUS_WORDS,
    snapRounds, defaultFrom, validSel, sideName, selText, toItems, fromItems, asChanges, placeAnchor, roundThreads, evidenceOf, evidenceChips,
    ANSWERED, PART_WORDS, outcomeKind, notePlaces, durText, firstLine, resultsOf, roundStat, roundStats, noneText, reviewWaves, threadKind, commentWords, reviewRounds, reviewConv, reviewDraftingText, prRef, scaleOf, convOf, sinceOf, DETAIL_VIEWS, collapsedLine, firstView, sideView, openResult };
})();

if (typeof module !== 'undefined') module.exports = roundsutil;
