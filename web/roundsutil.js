'use strict';
// roundsutil.js: the pure helpers of the Rounds tab (rounds.js): a workspace's review rounds as cards,
// newest first, each with its verdict, who sent it, how it reached the agent, what it covered, its
// summary, its comments as they stand now and what came of it; the drafts of the round being written; and the code a
// round's snapshot and the next one's tell apart (GET /api/reviews/rounds/changes), as rows of a
// unified diff.

const roundsutil = (() => {
  const R = typeof reviewutil !== 'undefined' ? reviewutil : require('./reviewutil.js').reviewutil;
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const TAB = 'rounds';
  const SHORTCUT = 'Alt+6';

  // How a round's prompt reached the agent (reviews.go's delivered values).
  const DELIVERED = { typed: 'Typed into the session', resumed: 'Resumed the session', started: 'Started a session' };

  // kindOf is what a round was: an approval, a round of GitHub's PR feedback, an agent's own round, or
  // the reviewer's asking for changes.
  function kindOf(r) {
    if (r.verdict === R.VERDICT_APPROVED) return 'approved';
    if (list(r.prFeedback).length) return 'github';
    if (R.authorOf(r)) return 'agent';
    return 'changes';
  }
  const KIND_LABEL = { approved: 'Approved', github: 'PR feedback', agent: 'Changes requested', changes: 'Changes requested' };

  // stateOf says how a round's prompt went: sent (and how), queued (with why its last try failed),
  // or not sent; an approval outside a ticket goes to no agent, and is recorded alone.
  function stateOf(r, ticket) {
    if (r.delivered) return { id: 'sent', text: DELIVERED[r.delivered] || 'Sent', at: Date.parse(r.deliveredAt || '') || 0 };
    if (r.queuedAt) return { id: 'queued', text: 'Queued', at: Date.parse(r.queuedAt) || 0, error: String(r.lastError || '') };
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
      n: r.n, kind, label: KIND_LABEL[kind], by: R.authorLabel(r), at: Date.parse(r.submitted || '') || 0, state: stateOf(r, ticket),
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
      t.files += list(r.files).length;
      for (const f of list(r.files)) { t.adds += f.adds || 0; t.dels += f.dels || 0; }
      if (r.error) t.errors.push(r.repo ? `${r.repo}: ${r.error}` : r.error);
      t.cut = t.cut || !!r.cut;
    }
    return t;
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

  return { TAB, SHORTCUT, DELIVERED, kindOf, KIND_LABEL, stateOf, whereOf, commentRow, outcomeOf, roundCard, model, headText, offered, stripTitle, changesTotals, changesText, changesTitle, STATUS_WORDS,
    snapRounds, defaultFrom, validSel, sideName, selText, toItems, fromItems, asChanges, placeAnchor, roundThreads };
})();

if (typeof module !== 'undefined') module.exports = roundsutil;
