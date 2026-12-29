'use strict';
// reviewutil.js: changes against the base branch as navigation stops and review marks on them (the
// global functions app.js and changes.js use), and the pure helpers of the review diff tab
// (review.js), as the global reviewutil: Monaco's line changes as spans, review marks on them, file
// and change navigation, reverts, the tab's banners, its keys in each mode (reviewing, editing), and
// review comments (GET /api/reviews): their lines on the diff's sides, the spots of those on QA
// captures (the Artifacts tool's), the words of those on a ticket's docs (the Plan tab's and the
// Report's), the kinds of feedback a round carries, threads, counts, the change's unified diff, the
// Submit Review… dialog and the review bars' buttons, in a review space Submit to GitHub…, its
// drafts as reviews of others' pull requests, and Reword…, a draft rewritten by Claude.
// No DOM and no Monaco, so the node tests load it. It loads before app.js.

// changeStops turns /api/changes files into one stop per changed line run, in path and line order.
// A stop's key (path and content ID) names it for review marks; a file without line runs is one stop.
function changeStops(files) {
  const stops = [];
  for (const c of files) {
    if (!c.changes.length) { stops.push({ path: c.path, rel: c.rel, line: 0, end: 0, key: c.rel + '\n' }); continue; }
    const mine = c.changes.map(ch => ({ path: c.path, rel: c.rel, line: Math.max(0, ch.start), end: Math.max(0, ch.end), key: c.rel + '\n' + ch.id }));
    mine.sort((a, b) => a.line - b.line);
    stops.push(...mine);
  }
  return stops;
}

// nextStop finds the stop after (dir 1) or before (dir -1) the given file and line, wrapping around.
function nextStop(stops, rel, line, dir) {
  if (!stops.length) return null;
  const cmp = st => st.rel < rel ? -1 : st.rel > rel ? 1 : st.line - line;
  const stop = dir > 0 ? stops.find(x => cmp(x) > 0) : [...stops].reverse().find(x => cmp(x) < 0);
  if (stop) return { stop, wrapped: false };
  return { stop: dir > 0 ? stops[0] : stops[stops.length - 1], wrapped: true };
}

// nextInFile is nextStop within one file.
function nextInFile(stops, path, line, dir) {
  const mine = stops.filter(st => st.path === path);
  if (!mine.length) return null;
  const stop = dir > 0 ? mine.find(x => x.line > line) : [...mine].reverse().find(x => x.line < line);
  return stop || (dir > 0 ? mine[0] : mine[mine.length - 1]);
}

// stopIndexAt is the index of the stop the line is in, or -1.
function stopIndexAt(stops, path, line) {
  return stops.findIndex(st => st.path === path && line >= st.line && line <= st.end);
}

// fileReview is 'all', 'some' or 'none' of a file's changes reviewed, or null for an unchanged file.
function fileReview(stops, path, reviewed) {
  const mine = stops.filter(st => st.path === path);
  if (!mine.length) return null;
  const n = mine.filter(st => reviewed.has(st.key)).length;
  return n === mine.length ? 'all' : n ? 'some' : 'none';
}

// markKeys adds (on) or removes keys from the stored list, most recent last, keeping at most max.
function markKeys(list, keys, on, max) {
  const drop = new Set(keys);
  const res = list.filter(k => !drop.has(k));
  if (on) res.push(...keys);
  return res.slice(Math.max(0, res.length - max));
}

// changeAtLine is the change whose gutter marker is on the line: an added or changed run covering it,
// else a deletion drawn there (one above the first line is drawn on it), else null.
function changeAtLine(changes, line) {
  return changes.find(c => c.kind !== 'del' && line >= c.start && line <= c.end) ||
    changes.find(c => c.kind === 'del' && Math.max(c.start, 0) === line) || null;
}

const reviewutil = (() => {
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  // andList joins words as a sentence lists them: "a", "a and b", "a, b and c".
  const andList = ws => (ws.length < 2 ? ws.join('') : `${ws.slice(0, -1).join(', ')} and ${ws[ws.length - 1]}`);
  const byRel = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

  // ---- helpers: the teammates, background agents and workflows a turn left running (the server's
  // session helpers, transcript.Running). A round sent to the agent waits for them (bg-hold-approve);
  // a background shell is none of them. With the ticket's own session while it works (kind session,
  // steputil.blockersOf) they are what blocks review: Approve is off until they end.
  const HELPER_KINDS = { session: 'the agent', teammate: 'a teammate', agent: 'an agent', workflow: 'a workflow' };
  const helperName = h => String((h && h.name) || '') || HELPER_KINDS[h && h.kind] || 'a helper';
  const isSession = h => !!h && h.kind === 'session';
  // helpersLabel is the helper button's name, and its popover's: "2 helpers still working", "The agent
  // is still working", "The agent and 2 helpers still working".
  function helpersLabel(hs) {
    const l = list(hs), n = l.filter(h => !isSession(h)).length, agent = l.some(isSession);
    return agent ? (n ? `The agent and ${plural(n, 'helper')} still working` : 'The agent is still working') : `${plural(n, 'helper')} still working`;
  }
  // blockedWhy says why Approve (or Submit review…, verb submit) is off while the agent or its helpers
  // work: "The agent is working · you can approve once it finishes", "Its 2 helpers are still
  // working (a, b) · you can approve once they finish".
  function blockedWhy(hs, verb = 'approve') {
    const l = list(hs), others = l.filter(h => !isSession(h)), agent = l.some(isSession), names = others.length ? ` (${others.map(helperName).join(', ')})` : '';
    if (agent && !others.length) return `The agent is working · you can ${verb} once it finishes`;
    if (agent) return `The agent and its ${plural(others.length, 'helper')} are working${names} · you can ${verb} once they finish`;
    return others.length === 1 ? `Its helper is still working${names} · you can ${verb} once it finishes` : `Its ${others.length} helpers are still working${names} · you can ${verb} once they finish`;
  }
  // NOT_HANDED_OFF is why the foot's Approve is off on a ticket whose agent has sent nothing for
  // review yet (research, planning or implementing, no round); handoffAsk the one line Ask for
  // hand-off sends its idle session.
  const NOT_HANDED_OFF = "The agent hasn't handed this off for review yet";
  const handoffAsk = key => `Please hand ${key || 'this ticket'} off for review now: write the hand-off and set its status to awaiting-review.`;
  // helpersWait says what a held round waits for: "its 2 helpers finish (fable-handoff, fable-ops-skills)";
  // with no list, the conflict's detail ("2 helpers still running: a, b") names them.
  function helpersWait(hs, detail = '') {
    const l = list(hs);
    if (l.length) return `${l.length === 1 ? 'its helper finishes' : `its ${l.length} helpers finish`} (${l.map(helperName).join(', ')})`;
    const m = /^(\d+) helpers? still running: (.+)$/.exec(String(detail || ''));
    return m ? `${+m[1] === 1 ? 'its helper finishes' : `its ${m[1]} helpers finish`} (${m[2]})` : 'its helpers finish';
  }
  // heldText is the foot's and the outcome's words for a round held for helpers: an approval's
  // "Approved · goes to the agent once its 2 helpers finish (…)", another round's "Round 3 queued · …".
  const heldText = (n, verdict, hs, detail = '') => `${verdict === VERDICT_APPROVE || verdict === 'approved' ? 'Approved' : `Round ${n} queued`} · goes to the agent once ${helpersWait(hs, detail)}`;
  // helperRan is how long a helper has run, from its start, "" when unknown: "4 min", "1 h 5 min".
  function helperRan(h, now = Date.now()) {
    const at = Date.parse((h && h.started) || '');
    if (!Number.isFinite(at)) return '';
    const min = Math.max(0, Math.floor((now - at) / 60000));
    return min < 1 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  }
  // helperQuiet is how long a helper has written nothing, once that is QUIET_MIN minutes or more, so
  // a stuck one shows: "quiet 25 min"; "" while it writes, or when unknown (bghold-escape).
  const QUIET_MIN = 10;
  function helperQuiet(h, now = Date.now()) {
    const at = Date.parse((h && h.wrote) || '');
    if (!Number.isFinite(at) || now - at < QUIET_MIN * 60000) return '';
    return `quiet ${helperRan({ started: h.wrote }, now)}`;
  }
  // helperRows are the popover's rows: name, kind, how long it ran, how long it has been quiet.
  const helperRows = (hs, now = Date.now()) => list(hs).map(h => ({ name: helperName(h), kind: HELPER_KINDS[h && h.kind] ? h.kind : 'helper', ran: helperRan(h, now), quiet: helperQuiet(h, now) }));
  // anywayLine heads the Approve dialog opened by Approve anyway: who still works, and what that means
  // ("2 helpers still working (a, b): they may still change files after this").
  const anywayLine = hs => {
    const l = list(hs).filter(h => !isSession(h));
    return l.length ? `${helpersLabel(l)} (${l.map(helperName).join(', ')}): ${l.length === 1 ? 'it' : 'they'} may still change files after this` : '';
  };
  // ANYWAY_HELD is what a round approved anyway waits for while the agent's turn is at work: the turn
  // alone, not the helpers.
  const anywayHeld = (n, verdict) => `${verdict === VERDICT_APPROVE || verdict === 'approved' ? 'Approved' : `Round ${n} queued`} · goes to the agent once its turn ends, without waiting for its helpers`;

  // ---- spans: Monaco's line changes

  // spanOf turns a Monaco ILineChange (1-based; an end of 0 marks an empty side, its start being the
  // line before the gap) into 0-based half-open ranges on both sides, {o0, o1, m0, m1}. An empty side
  // has o0 === o1 (m0 === m1): the number of lines before the gap.
  function spanOf(lc) {
    const o = lc.originalEndLineNumber === 0 ? [lc.originalStartLineNumber, lc.originalStartLineNumber] : [lc.originalStartLineNumber - 1, lc.originalEndLineNumber];
    const m = lc.modifiedEndLineNumber === 0 ? [lc.modifiedStartLineNumber, lc.modifiedStartLineNumber] : [lc.modifiedStartLineNumber - 1, lc.modifiedEndLineNumber];
    return { o0: o[0], o1: o[1], m0: m[0], m1: m[1] };
  }

  // kindOf is 'add' (no base lines), 'del' (no current lines) or 'mod'.
  const kindOf = s => (s.o0 === s.o1 ? 'add' : s.m0 === s.m1 ? 'del' : 'mod');

  const sideOf = (s, side) => (side === 'original' ? [s.o0, s.o1] : [s.m0, s.m1]);

  // anchorLine is the 0-based line of a side a span's checkbox and the caret go on: its first line,
  // or for an empty side the line above the gap (the first line for a gap at the top).
  function anchorLine(s, side) {
    const [a, b] = sideOf(s, side);
    return a < b ? a : Math.max(a - 1, 0);
  }

  // spanAt is the index of the span the 0-based line is in on a side, -1 if none. A span with lines
  // there wins over a gap drawn there.
  function spanAt(spans, side, line) {
    const i = spans.findIndex(s => { const [a, b] = sideOf(s, side); return a < b && line >= a && line < b; });
    return i >= 0 ? i : spans.findIndex(s => { const [a, b] = sideOf(s, side); return a === b && anchorLine(s, side) === line; });
  }

  // stepSpan finds the span after (dir 1) or before (dir -1) the caret's line on a side, skipping
  // the ones ok(i) refuses: from the span the caret is in, the next one by index. -1 when none.
  function stepSpan(spans, side, line, dir, ok = () => true) {
    const at = spanAt(spans, side, line);
    const past = i => (at >= 0 ? (dir > 0 ? i > at : i < at) : (dir > 0 ? anchorLine(spans[i], side) > line : anchorLine(spans[i], side) < line));
    if (dir > 0) { for (let i = 0; i < spans.length; i++) if (past(i) && ok(i)) return i; }
    else for (let i = spans.length - 1; i >= 0; i--) if (past(i) && ok(i)) return i;
    return -1;
  }

  // firstSpan is the first (dir 1) or last (dir -1) span ok(i) takes, -1 if none.
  function firstSpan(spans, dir, ok = () => true) {
    if (dir > 0) { for (let i = 0; i < spans.length; i++) if (ok(i)) return i; }
    else for (let i = spans.length - 1; i >= 0; i--) if (ok(i)) return i;
    return -1;
  }

  // mapLine is the 0-based line of the other side that matches line of side from: lines between
  // changes keep their distance, a line inside a change goes to the same offset in the other side's
  // lines, or the line above a gap there.
  function mapLine(spans, line, from) {
    let delta = 0;
    for (const s of spans) {
      const [a0, a1] = sideOf(s, from), [b0, b1] = sideOf(s, from === 'original' ? 'modified' : 'original');
      if (line < a0) break;
      if (line < a1) return b0 < b1 ? Math.min(b0 + line - a0, b1 - 1) : Math.max(b0 - 1, 0);
      delta = b1 - a1;
    }
    return Math.max(0, line + delta);
  }

  // anchors groups the spans by the 0-based line of the current side their checkbox goes on.
  function anchors(spans) {
    const res = new Map();
    spans.forEach((s, i) => { const l = anchorLine(s, 'modified'); res.set(l, [...(res.get(l) || []), i]); });
    return res;
  }

  // revertedLines are the current lines with span s put back as the base has it.
  const revertedLines = (cur, base, s) => [...cur.slice(0, s.m0), ...base.slice(s.o0, s.o1), ...cur.slice(s.m1)];


  // ---- review marks on spans

  // runSpans places /api/changes runs of one file (in hunk order) on the base side, {o0, o1}, where
  // edits of the working file, saved or not, don't move them: removed lines from oldStart, an added
  // run at its line less the lines the runs above it added.
  function runSpans(changes) {
    let delta = 0; // current lines minus base lines, above the run
    return list(changes).map(c => {
      const removed = list(c.old).length + (c.oldMore || 0), added = c.kind === 'del' ? 0 : Math.max(0, c.end - c.start + 1);
      const o0 = c.kind === 'add' ? Math.max(0, c.start - delta) : c.oldStart || 0;
      const o1 = c.kind === 'add' ? o0 : o0 + removed;
      delta += added - (c.kind === 'add' ? 0 : removed);
      return { o0, o1, kind: c.kind, id: c.id };
    });
  }

  // touches reports whether half-open ranges overlap; an empty one counts where it touches the other.
  function touches(a0, a1, b0, b1) {
    if (a0 === a1 && b0 === b1) return a0 === b0;
    if (a0 === a1) return b0 <= a0 && a0 <= b1;
    if (b0 === b1) return a0 <= b0 && b0 <= a1;
    return a0 < b1 && b0 < a1;
  }

  // mapRuns lists, for every span, the indexes of the runs (runSpans) it shows: those it overlaps on
  // the base side. A gap the diff put a line off a run's gap (repeated lines) takes that run; with
  // pair, spans and runs still unmatched pair up in order when as many are left of each and their
  // kinds agree (the diff and git put a change in different places among repeated lines).
  function mapRuns(spans, runs, { pair = false } = {}) {
    const res = spans.map(s => runs.reduce((acc, r, j) => (touches(s.o0, s.o1, r.o0, r.o1) ? [...acc, j] : acc), []));
    const used = new Set(res.flat());
    spans.forEach((s, i) => {
      if (res[i].length || s.o0 !== s.o1) return;
      const j = runs.findIndex((r, k) => !used.has(k) && r.o0 === r.o1 && Math.abs(r.o0 - s.o0) <= 1);
      if (j >= 0) { res[i] = [j]; used.add(j); }
    });
    if (pair) {
      const freeS = spans.map((_, i) => i).filter(i => !res[i].length), freeR = runs.map((_, j) => j).filter(j => !used.has(j));
      if (freeS.length && freeS.length === freeR.length && freeS.every((i, k) => kindOf(spans[i]) === runs[freeR[k]].kind)) freeS.forEach((i, k) => { res[i] = [freeR[k]]; });
    }
    return res;
  }

  // spanStates is, per span, 'all', 'some' or 'none' of its runs reviewed, or null without runs.
  // keys[j] is run j's review key.
  function spanStates(spanRuns, keys, reviewed) {
    return spanRuns.map(js => {
      if (!js.length) return null;
      const n = js.filter(j => reviewed && reviewed.has(keys[j])).length;
      return n === js.length ? 'all' : n ? 'some' : 'none';
    });
  }

  // counts are a file's differences, the ones a review mark can check off and those checked off.
  function counts(states) {
    const reviewable = states.filter(s => s !== null).length;
    return { differences: states.length, reviewable, reviewed: states.filter(s => s === 'all').length };
  }

  // countText words the toolbar's counter: "3 differences, 1 reviewed". fileState is the review
  // state of a changed file without line runs (binary, or a diff too large), marked as a whole.
  function countText({ differences, reviewable, reviewed }, fileState = null) {
    if (!differences) return 'No differences';
    const n = plural(differences, 'difference');
    if (reviewable) return `${n}, ${reviewed.toLocaleString()} reviewed`;
    if (fileState) return `${n}, ${fileState === 'all' ? 'reviewed' : 'not reviewed'}`;
    return n;
  }

  // countShort is countText for a narrow toolbar: reviewed/differences, the sentence its title.
  function countShort({ differences, reviewable, reviewed }, fileState = null) {
    if (!differences) return '0';
    if (reviewable) return `${(+reviewed || 0).toLocaleString()}/${differences.toLocaleString()}`;
    if (fileState) return fileState === 'all' ? 'Reviewed' : 'Not reviewed';
    return differences.toLocaleString();
  }

  // ---- files

  // changeSet lists the files of an /api/changes result in the Changes view's order: by repo (the
  // root first), each repo's changed files, then its deleted files, then its unversioned ones, each
  // sorted by path. Entries: {path, rel, repo, deleted, untracked, status}.
  function changeSet(changes) {
    if (!changes || !Array.isArray(changes.files)) return [];
    const dirs = list(changes.repos).map(r => r.path).filter(d => typeof d === 'string');
    const repoIn = f => (typeof f.repo === 'string' ? f.repo : repoOf(f.rel, dirs));
    const groups = new Map();
    const group = repo => { if (!groups.has(repo)) groups.set(repo, { tracked: [], deleted: [], untracked: [] }); return groups.get(repo); };
    for (const f of changes.files) if (f && f.path) group(repoIn(f))[f.untracked ? 'untracked' : 'tracked'].push({ path: f.path, rel: f.rel, repo: repoIn(f), deleted: false, untracked: !!f.untracked, status: f.status || 'M' });
    for (const d of list(changes.deleted)) if (d && d.path && typeof d.rel === 'string') group(repoIn(d)).deleted.push({ path: d.path, rel: d.rel, repo: repoIn(d), deleted: true, untracked: false, status: 'D' });
    return [...groups.keys()].sort().flatMap(repo => { const g = groups.get(repo); return [...g.tracked.sort(byRel), ...g.deleted.sort(byRel), ...g.untracked.sort(byRel)]; });
  }

  // repoOf is the repo of a workspace's file as the Changes view groups files: the deepest of dirs
  // (repo directories, '' for the workspace's root) holding it, else the root.
  function repoOf(rel, dirs) {
    let best = '';
    for (const d of list(dirs)) if (d && d.length > best.length && String(rel).startsWith(d + '/')) best = d;
    return best;
  }

  // fileText is the toolbar's place in the change set: "file 3 of 12", "file – of 12" for a file not
  // in it, "No files" for none. While the changes are still read (loading: the wait in ms) it says
  // nothing until LOADING_AFTER, then "Loading files…", never "No files" (perf-r19).
  const LOADING_AFTER = 300;
  const fileText = (index, total, { loading = null } = {}) => (loading != null && !total ? (loading < LOADING_AFTER ? '' : 'Loading files…')
    : !total ? 'No files' : `file ${index >= 0 ? (index + 1).toLocaleString() : '–'} of ${total.toLocaleString()}`);

  // stepFile is the entry after (dir 1) or before (dir -1) path in the change set that ok takes,
  // without wrapping; from a path not in it, the first or the last. null when none.
  function stepFile(set, path, dir, ok = () => true) {
    const at = set.findIndex(e => e.path === path);
    const from = at >= 0 ? at + dir : dir > 0 ? 0 : set.length - 1;
    for (let i = from; i >= 0 && i < set.length; i += dir) if (ok(set[i])) return set[i];
    return null;
  }

  // pendingFile is the next file after path, wrapping around and leaving path itself out, with
  // changes not reviewed yet (stops and reviewed as app.js keeps them); null when none.
  function pendingFile(set, path, stops, reviewed) {
    const at = set.findIndex(e => e.path === path);
    for (let k = 1; k <= set.length; k++) {
      const e = set[(Math.max(at, -1) + k + set.length) % set.length];
      if (e.path === path) continue;
      const st = fileReview(stops, e.path, reviewed);
      if (st && st !== 'all') return e;
    }
    return null;
  }

  // ---- what the tab shows

  // viewOf decides what the tab shows for a file from GET /api/file/base (base, or {error}) and the
  // working file (cur: {exists, binary, large, error}): kind is diff, new (the base commit lacks
  // the file), nobase (no base commit: not a repo, no commits yet), deleted (the working tree lacks
  // it), binary, gone (neither has it) or error; left and right say which models the diff shows
  // ('base', 'file' or 'empty'; null shows no diff).
  function viewOf(base, cur) {
    if (!base || base.error) return { kind: 'error', which: 'base', left: null, right: null };
    if (cur.error) return { kind: 'error', which: 'file', left: null, right: null };
    if (!cur.exists) {
      if (base.exists && base.binary) return { kind: 'binary', deleted: true, large: !!base.large, left: null, right: null };
      if (base.exists) return { kind: 'deleted', left: 'base', right: 'empty' };
      return { kind: 'gone', left: null, right: null };
    }
    if (cur.binary || (base.exists && base.binary)) return { kind: 'binary', large: !!(cur.large || base.large), left: null, right: null };
    if (!base.exists) return { kind: base.commit ? 'new' : 'nobase', left: 'empty', right: 'file' };
    return { kind: 'diff', left: 'base', right: 'file' };
  }

  const eolName = eol => (eol === '\r\n' || eol === 'crlf' ? 'CRLF' : 'LF');

  function sizeText(n) {
    if (!(n >= 0)) return '';
    if (n < 1024) return plural(n, 'byte');
    const units = ['KB', 'MB', 'GB'];
    let v = n / 1024, u = 0;
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
    return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[u]}`;
  }

  // banners lists the banners above the diff, most important first: {kind, tone ('info', 'warn' or
  // 'error'), text, actions} with actions among 'hide', 'close', 'retry', 'review' (the file's
  // review mark, as fileState says), 'unreview', and 'save' and 'discard' (its unsaved edits). ctx: {rel, base (the endpoint's answer), error,
  // identical, eol: {base, cur} line breaks, quitEarly, dirty, hidden (kinds the user hid), canClose,
  // fileState}.
  function banners(view, ctx) {
    const out = [], b = ctx.base || {}, rel = ctx.rel || '';
    const label = b.label || 'the base', at = b.short ? ` (${b.short})` : '';
    const review = ctx.fileState ? [ctx.fileState === 'all' ? 'unreview' : 'review'] : [];
    switch (view.kind) {
      case 'error':
        out.push({ kind: 'error', tone: 'error', text: `${view.which === 'base' ? 'Cannot load the base version' : view.which === 'editor' ? 'Cannot show the diff' : `Cannot open ${rel}`}: ${ctx.error || 'unknown error'}`, actions: view.which === 'editor' ? [] : ['retry'] });
        break;
      case 'gone':
        out.push({ kind: 'gone', tone: 'warn', text: `${rel} no longer exists, here or in ${label}`, actions: ctx.canClose ? ['close'] : [] });
        break;
      case 'deleted':
        out.push({ kind: 'deleted', tone: 'info', text: `Deleted file: ${rel} is in ${label}${at}, not in the working tree`, actions: [] });
        break;
      case 'binary':
        out.push({
          kind: 'binary', tone: 'info', actions: review,
          text: view.large ? `File too large to compare${ctx.size ? ` (${sizeText(ctx.size)})` : ''}` : `Binary file${view.deleted ? ', deleted' : ''}: there is no text to compare`,
        });
        break;
      case 'new':
        out.push({ kind: 'new', tone: 'info', text: `New file: ${rel} is not in ${label}${at}`, actions: [] });
        break;
      case 'nobase':
        out.push({ kind: 'nobase', tone: 'info', text: `No base version: ${b.reason || 'no commit to compare with'}`, actions: [] });
        break;
      default:
        break;
    }
    if (view.kind === 'diff' && ctx.identical && !(ctx.hidden && ctx.hidden.has('identical'))) {
      const eol = ctx.eol && ctx.eol.base && ctx.eol.cur && eolName(ctx.eol.base) !== eolName(ctx.eol.cur)
        ? ` apart from line breaks (${label}: ${eolName(ctx.eol.base)}, current: ${eolName(ctx.eol.cur)})` : '';
      out.push({ kind: 'identical', tone: 'info', text: `Contents are identical${eol}`, actions: ['hide'] });
    }
    if (ctx.quitEarly && view.left && view.right) out.push({ kind: 'approx', tone: 'warn', text: 'The diff took too long to compute and may not be exact', actions: [] });
    if (ctx.dirty && view.right === 'file') out.push({ kind: 'dirty', tone: 'info', text: 'The current version has unsaved changes: they are part of the diff', actions: ['save', 'discard'] });
    return out;
  }

  // baseHeader is the left pane's header: the base commit's short hash and the file, with what the
  // base is as the tooltip.
  function baseHeader(base, rel) {
    const b = base || {};
    if (!b.commit) return { text: rel, title: b.reason ? `No base version: ${b.reason}` : '' };
    return { text: `${b.short || b.commit.slice(0, 8)} ${rel}`, title: `${b.label || 'base'} at ${b.commit}${b.exists ? '' : ' (no such file there)'}` };
  }

  // ---- review comments: sides and lines

  // A comment's side is 'new' (the working file, the diff's right side) or 'old' (the base version,
  // its left side); its start and end are 1-based lines of that side.
  const commentSide = side => (side === 'old' || side === 'original' ? 'old' : 'new');
  const diffSide = side => (commentSide(side) === 'old' ? 'original' : 'modified');

  // spanLines are a span's 1-based lines [a, b] on a side, null where that side is a gap.
  function spanLines(s, side) {
    const [a, b] = sideOf(s, diffSide(side));
    return a < b ? [a + 1, b] : null;
  }

  // changeTarget is what commenting on a whole change takes: its lines on side, or on the other side
  // where side is a gap (a deletion seen from the current version), {side, start, end}.
  function changeTarget(s, side) {
    const want = commentSide(side), other = want === 'new' ? 'old' : 'new';
    const here = spanLines(s, want) || spanLines(s, other);
    return here ? { side: spanLines(s, want) ? want : other, start: here[0], end: here[1] } : null;
  }

  // changeRef is the lines of the current version that a sent change names: its lines there, or the
  // line above a deletion (the first line for one at the top).
  const changeRef = s => (s.m1 > s.m0 ? { from: s.m0 + 1, to: s.m1 } : { from: Math.max(1, s.m0), to: Math.max(1, s.m0) });

  // selectionLines are the 1-based lines a Monaco selection covers; one ending at column 1 of a later
  // line leaves that line out, as Copy Special does.
  function selectionLines(sel) {
    const a = Math.min(sel.startLineNumber, sel.endLineNumber);
    let b = Math.max(sel.startLineNumber, sel.endLineNumber);
    const endCol = sel.endLineNumber >= sel.startLineNumber ? sel.endColumn : sel.startColumn;
    if (b > a && endCol === 1) b--;
    return [a, b];
  }

  // lineLabel names lines in a comment's head: "L12", "L12–14".
  const lineLabel = (start, end) => (end > start ? `L${start}–${end}` : `L${start}`);

  // spanHeader is git's hunk header of a span, "@@ -12,3 +12,4 @@", a side without lines counting from
  // the line before its gap.
  const spanHeader = s => `@@ -${s.o1 > s.o0 ? s.o0 + 1 : s.o0},${s.o1 - s.o0} +${s.m1 > s.m0 ? s.m0 + 1 : s.m0},${s.m1 - s.m0} @@`;

  // ---- the unified diff of a change, for the agent and Claude Code

  // hunkText is one hunk of a unified diff: its header, the context lines before, the removed lines
  // (and how many more the base had), the added ones and the context after, at most max lines of
  // them, ending with a newline. o0 and m0 are where the change starts on each side (0-based).
  function hunkText({ o0, m0, before = [], removed = [], added = [], after = [], more = 0, max = 400 }) {
    const oc = before.length + removed.length + more + after.length, mc = before.length + added.length + after.length;
    const os = o0 - before.length, ms = m0 - before.length;
    const body = [
      ...before.map(l => ' ' + l), ...removed.map(l => '-' + l), ...(more ? [`-… ${plural(more, 'more line')} removed`] : []),
      ...added.map(l => '+' + l), ...after.map(l => ' ' + l),
    ];
    const cut = Math.max(0, body.length - max);
    return [`@@ -${oc ? os + 1 : os},${oc} +${mc ? ms + 1 : ms},${mc} @@`, ...body.slice(0, max), ...(cut ? [`… ${plural(cut, 'more line')}`] : [])].join('\n') + '\n';
  }

  // unifiedDiff is span i of the diff of orig and mod (their lines) as a hunk, with up to context
  // unchanged lines around it that no other span takes.
  function unifiedDiff(orig, mod, spans, i, context = 3) {
    const s = spans[i];
    if (!s) return '';
    const prev = spans[i - 1], next = spans[i + 1];
    const kb = Math.max(0, Math.min(context, s.m0 - (prev ? prev.m1 : 0), s.o0 - (prev ? prev.o1 : 0)));
    const ka = Math.max(0, Math.min(context, (next ? next.m0 : mod.length) - s.m1, (next ? next.o0 : orig.length) - s.o1));
    return hunkText({ o0: s.o0, m0: s.m0, before: mod.slice(s.m0 - kb, s.m0), removed: orig.slice(s.o0, s.o1), added: mod.slice(s.m0, s.m1), after: mod.slice(s.m1, s.m1 + ka) });
  }

  // runSpan is run j of a file's /api/changes runs as a span: its base lines (runSpans) and the
  // current lines it covers, a deletion's gap being below the line it is drawn on.
  function runSpan(changes, j) {
    const runs = list(changes), c = runs[j];
    if (!c) return null;
    const r = runSpans(runs)[j];
    const m0 = c.kind === 'del' ? Math.max(0, c.start + 1) : Math.max(0, c.start);
    return { o0: r.o0, o1: r.o1, m0, m1: c.kind === 'del' ? m0 : Math.max(m0, c.end + 1) };
  }

  // runAt is the index of the first run with lines among the 0-based lines a..b, or of a deletion
  // drawn on one of them; -1 for none.
  function runAt(changes, a, b) {
    const runs = list(changes);
    const j = runs.findIndex(c => c.kind !== 'del' && c.start <= b && c.end >= a);
    return j >= 0 ? j : runs.findIndex(c => c.kind === 'del' && Math.max(c.start, 0) >= a && Math.max(c.start, 0) <= b);
  }

  // runDiff is run j of a file's runs as a hunk, for an editor without the diff: the removed lines
  // the run carries and the added and context lines of lines (the editor's text). {text, span}.
  function runDiff(changes, j, lines, context = 3) {
    const runs = list(changes), c = runs[j], s = runSpan(runs, j);
    if (!s) return null;
    const end = r => (r.kind === 'del' ? r.start + 1 : r.end + 1), start = r => (r.kind === 'del' ? r.start + 1 : r.start);
    const kb = Math.max(0, Math.min(context, s.m0 - (runs[j - 1] ? end(runs[j - 1]) : 0)));
    const ka = Math.max(0, Math.min(context, (runs[j + 1] ? start(runs[j + 1]) : lines.length) - s.m1, lines.length - s.m1));
    const text = hunkText({ o0: s.o0, m0: s.m0, before: lines.slice(s.m0 - kb, s.m0), removed: list(c.old), more: c.oldMore || 0, added: lines.slice(s.m0, s.m1), after: lines.slice(s.m1, s.m1 + ka) });
    return { text, span: s };
  }

  // editorTarget is what Add Review Comment… comments on in an editor of the working file, given its
  // lines and the selection (1-based a..b; empty: the caret's line a): those lines when they touch
  // an added or changed run, else the lines a deletion drawn there removed (the base side); null
  // outside the changes. {side, start, end, anchor, hunk, run}.
  function editorTarget(changes, lines, { a, b, empty }) {
    const runs = list(changes), end = empty ? a : b;
    const j = runAt(runs, a - 1, end - 1);
    if (j < 0) return null;
    const c = runs[j], hunk = spanHeader(runSpan(runs, j));
    if (c.kind !== 'del') return { side: 'new', start: a, end, anchor: lines.slice(a - 1, end).join('\n'), hunk, run: j };
    const old = list(c.old);
    if (!old.length) return null;
    const start = (c.oldStart || 0) + 1;
    return { side: 'old', start, end: start + old.length - 1, anchor: old.join('\n'), hunk, run: j };
  }

  // ---- review comments on QA captures

  // A comment's kind on a QA capture (reviews.go's commentMedia): a spot, a box or a point, on a
  // screenshot or on a frame of a GIF or a video, rather than on lines of a file. Its file is "" and
  // its media names the capture, the spot in shares of the image it is on, and its size.
  const MEDIA = 'media';
  const isMedia = c => !!c && c.kind === MEDIA;

  // MEDIA_WORDS is what a round of the comments on captures covers, as the feedback file says it.
  const MEDIA_WORDS = 'the screenshots and videos';

  // spotPixels is a comment's spot in the pixels of the image it is on (media: width, height, shape,
  // x, y, w, h), as the feedback file names them: a box's inclusive corners {x0, y0, x1, y1}, a
  // point's pixel {x, y}.
  function spotPixels(m) {
    const W = +m.width || 0, H = +m.height || 0, px = (share, n) => Math.round((+share || 0) * n);
    if (m.shape === 'point') return { x: Math.min(W - 1, px(m.x, W)), y: Math.min(H - 1, px(m.y, H)) };
    return { x0: px(m.x, W), y0: px(m.y, H), x1: Math.min(W, px((+m.x || 0) + (+m.w || 0), W)) - 1, y1: Math.min(H, px((+m.y || 0) + (+m.h || 0), H)) - 1 };
  }

  // clockText words a time into a GIF or a video as the feedback file does: 0:04.2.
  function clockText(seconds) {
    const tenths = Math.round(Math.max(0, +seconds || 0) * 10);
    return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, '0')}.${tenths % 10}`;
  }

  // spotLabel titles a spot being commented on: "Box · 626×56 px at 18,950", "Point at 640,402".
  function spotLabel(m) {
    const p = spotPixels(m);
    return m.shape === 'point' ? `Point at ${p.x},${p.y}` : `Box · ${p.x1 - p.x0 + 1}×${p.y1 - p.y0 + 1} px at ${p.x0},${p.y0}`;
  }

  // frameLabel words the frame a comment's spot is on: "Frame 37 · 0:04.2" on a GIF, "0:04.2" on a
  // video, '' on a still image.
  function frameLabel(m) {
    const time = m.time != null ? clockText(m.time) : '';
    return m.frame != null ? [`Frame ${m.frame}`, time].filter(Boolean).join(' · ') : time;
  }

  // mediaPlace says where a comment on a capture is, for its card: "Box 626×70", "Point", then its
  // frame (frameLabel).
  function mediaPlace(c) {
    const m = (c && c.media) || {}, p = spotPixels(m);
    return [m.shape === 'point' ? 'Point' : `Box ${p.x1 - p.x0 + 1}×${p.y1 - p.y0 + 1}`, frameLabel(m)].filter(Boolean).join(' · ');
  }

  // ---- review comments on a ticket's documents

  // A comment's kind on a ticket's doc (reviews.go's commentDoc): lines of its plan, an nt- item's
  // brief, a QA report or its hand-off, rather than of a file of the workspace. Its file and side are
  // "" and its doc names the ticket's key, the doc's name, role and run, and the headings and the
  // words selected of its passage; its lines and anchor are the doc's.
  const DOC = 'doc';
  const isDoc = c => !!c && c.kind === DOC;
  // isLines reports whether a comment is on lines of a file of the workspace, which code review shows.
  const isLines = c => !!c && !c.kind;

  // The kinds of feedback a round carries, in the Submit Review… dialog's order: comments on the plan
  // and an nt- item's brief, on code (and the reviewer's edits), on captures, on the QA reports and
  // the hand-off. KIND_WORDS names them in the dialog, KIND_ON after a count.
  const KIND_PLAN = 'plan', KIND_CODE = 'code', KIND_MEDIA = 'media', KIND_REPORTS = 'reports';
  const KINDS = [KIND_PLAN, KIND_CODE, KIND_MEDIA, KIND_REPORTS];
  const KIND_WORDS = { plan: 'The plan', code: 'Code', media: 'Screenshots and videos', reports: 'QA reports and the hand-off' };
  const KIND_ON = { plan: 'on the plan', code: 'on code', media: 'on screenshots and videos', reports: 'on the QA reports and the hand-off' };
  // What a round of each kind covers, as the feedback file says it.
  const PLAN_WORDS = 'the plan', CODE_WORDS = 'the code', REPORTS_WORDS = 'the QA reports and the hand-off';
  const PLAN_ROLES = ['plan', 'brief'];

  // commentKind is the kind of feedback a comment is: a doc's by its role.
  const commentKind = c => (isMedia(c) ? KIND_MEDIA : isDoc(c) ? (PLAN_ROLES.includes(c.doc && c.doc.role) ? KIND_PLAN : KIND_REPORTS) : KIND_CODE);

  // docPlace says where a comment on a doc is, for its card: "L31–33 · Approach › Where the card goes".
  const docPlace = c => [lineLabel(c.start, c.end), String((c.doc && c.doc.heading) || '')].filter(Boolean).join(' · ');

  // docLabel names the doc a comment is on: "the plan", "the brief", "QA 2", "the hand-off".
  function docLabel(c) {
    const d = (c && c.doc) || {};
    return { plan: 'the plan', brief: 'the brief', qa: `QA ${d.run || '?'}`, handoff: 'the hand-off' }[d.role] || String(d.name || 'the document');
  }

  // DOC_RANK orders docs as a round's file lists them: plans, the brief, the QA reports by run, the
  // hand-off.
  const DOC_RANK = { plan: 0, brief: 1, qa: 2, handoff: 3 };
  const byDoc = (a, b) => (DOC_RANK[a.role] ?? 4) - (DOC_RANK[b.role] ?? 4) || (a.run || 0) - (b.run || 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

  // ---- review comments: threads, counts and markers

  const STATUS = { draft: 'Draft', submitted: 'Submitted', outdated: 'Outdated', resolved: 'Resolved' };
  const statusLabel = st => STATUS[st] || String(st || '');

  // AGENT_NAME is the name of an agent that wrote a comment or a round, as the server takes it
  // (`workbench review --author`); the person using Workbench writes with none.
  const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
  // authorOf is the agent that wrote a comment or a round (its author), '' for the person using
  // Workbench, and for a name the server would not have taken; authorLabel words it for the chip
  // its card shows, "reviewer · agent", '' for the person's own.
  const authorOf = x => { const a = String((x && x.author) || ''); return AGENT_NAME.test(a) ? a : ''; };
  const authorLabel = x => (authorOf(x) ? `${authorOf(x)} · agent` : '');
  const byCreated = (x, y) => (String(x.created || '') < String(y.created || '') ? -1 : String(x.created || '') > String(y.created || '') ? 1 : 0);
  // isOpen: a comment not resolved; isDraft: one not submitted yet (round 0), outdated or not.
  const isOpen = c => !!c && c.status !== 'resolved';
  const isDraft = c => isOpen(c) && !c.round;

  // fileComments sorts the comments of one file (file: from the workspace's root) into the threads
  // shown under their last line, by side, and the outdated ones, listed apart: {threads: [{key, side,
  // end, comments}], outdated}.
  function fileComments(comments, file) {
    const threads = new Map(), outdated = [];
    for (const c of list(comments)) {
      if (!isLines(c) || c.file !== file) continue;
      if (c.status === 'outdated') { outdated.push(c); continue; }
      const side = commentSide(c.side), key = side + ':' + c.end;
      if (!threads.has(key)) threads.set(key, { key, side, end: c.end, comments: [] });
      threads.get(key).comments.push(c);
    }
    for (const t of threads.values()) t.comments.sort(byCreated);
    const order = (x, y) => (x.side !== y.side ? (x.side === 'old' ? -1 : 1) : x.end - y.end);
    return { threads: [...threads.values()].sort(order), outdated: outdated.sort(byCreated) };
  }

  // zoneAfter is where a thread shows: under its last line, in the editor of its side; in the unified
  // viewer, which shows the current version, a base side thread goes below its change there, or
  // below the line its line maps to. {editor: 'original' | 'modified', after: a 1-based line, 0 for
  // above the first}.
  function zoneAfter(t, spans, unified) {
    if (commentSide(t.side) === 'new' || !unified) return { editor: diffSide(t.side), after: t.end };
    const line = t.end - 1, i = spanAt(spans, 'original', line);
    if (i >= 0 && spans[i].o0 < spans[i].o1) return { editor: 'modified', after: spans[i].m1 };
    return { editor: 'modified', after: mapLine(spans, line, 'original') + 1 };
  }

  // commentCounts counts a workspace's comments as the server does (the board's chip, what a round
  // sends): open ones, drafts and those sent, unresolved, of which drafts; and outdated ones apart,
  // which a round lists but which ask for nothing alone. The open ones on lines are also counted by
  // file, those on QA captures apart (media), by capture name, and those on a ticket's docs apart
  // (docs), by doc name. kinds counts each kind of feedback (KINDS): its open comments and drafts, its
  // outdated ones and, of those, the ones never sent (fresh), which are new feedback.
  function commentCounts(comments) {
    const byFile = new Map(), byName = new Map(), byDocName = new Map(), media = { open: 0, drafts: 0, byName }, docs = { open: 0, drafts: 0, byName: byDocName };
    const kinds = Object.fromEntries(KINDS.map(k => [k, { open: 0, drafts: 0, outdated: 0, fresh: 0 }]));
    let open = 0, drafts = 0, outdated = 0;
    for (const c of list(comments)) {
      if (!c) continue;
      const k = kinds[commentKind(c)];
      if (c.status === 'outdated') { outdated++; k.outdated++; if (!c.round) k.fresh++; }
      if (c.status !== 'draft' && c.status !== 'submitted') continue;
      const group = isMedia(c) ? media : isDoc(c) ? docs : null;
      const by = isMedia(c) ? byName : isDoc(c) ? byDocName : byFile, at = isMedia(c) ? String((c.media && c.media.name) || '') : isDoc(c) ? String((c.doc && c.doc.name) || '') : c.file;
      const f = by.get(at) || { open: 0, drafts: 0 };
      open++; f.open++; k.open++;
      if (group) group.open++;
      if (c.status === 'draft') { drafts++; f.drafts++; k.drafts++; if (group) group.drafts++; }
      by.set(at, f);
    }
    return { open, drafts, outdated, byFile, media, docs, kinds };
  }

  // kindsText words the open comments a count holds (commentCounts') of each kind but code, a line
  // each, for a review bar's tooltip: "2 comments on the plan (1 draft)"; '' for none.
  const kindsText = n => (n && n.kinds ? KINDS.filter(k => k !== KIND_CODE && n.kinds[k].open)
    .map(k => `${plural(n.kinds[k].open, 'comment')} ${KIND_ON[k]}${n.kinds[k].drafts ? ` (${plural(n.kinds[k].drafts, 'draft')})` : ''}`).join('\n') : '');

  // barText is the Changes view's review bar: "Round 2 · 5 comments (2 drafts, 1 outdated)", then
  // "Round 1 queued" while rounds wait to reach the agent (queued, their numbers), else "not sent
  // yet" after a round whose prompt reached no session, which goes again (pending).
  function barText(round, n, pending = false, queued = []) {
    const r = `Round ${Math.max(1, round || 1)}`, open = (n && n.open) || 0, outdated = (n && n.outdated) || 0, notes = [];
    if (open && n.drafts) notes.push(plural(n.drafts, 'draft'));
    if (open && outdated) notes.push(`${outdated.toLocaleString()} outdated`);
    const what = open ? plural(open, 'comment') + (notes.length ? ` (${notes.join(', ')})` : '') : outdated ? plural(outdated, 'outdated comment') : 'No comments';
    return `${r} · ${what}${list(queued).length ? ' · ' + queuedText(queued) : pending ? ' · not sent yet' : ''}`;
  }

  // A round's verdict as GET /api/reviews has it, VERDICT_CHANGES or VERDICT_APPROVED, and the one
  // POST /api/reviews/submit takes to approve (its other being VERDICT_CHANGES).
  const VERDICT_CHANGES = 'changes', VERDICT_APPROVED = 'approved', VERDICT_APPROVE = 'approve';

  // fromGitHub reports whether a round sent the feedback of the workspace's PRs on GitHub (prs.js's
  // Send to agent, its prFeedback the ids of GitHub's comments) rather than the reviewer's: it covers
  // none of the changes, and is never the review's round to send again.
  const fromGitHub = r => list(r && r.prFeedback).length > 0;

  // pendingRound is a review's last round when it asked for changes and its prompt did not go out (no
  // session took it, or it waits in the queue), unless it came from GitHub or an agent wrote it (its
  // author: a submit of the person's never sends an agent's round again in its place); null otherwise.
  function pendingRound(st) {
    const rounds = list(st && st.rounds), last = rounds[rounds.length - 1];
    return last && last.verdict === VERDICT_CHANGES && !last.delivered && !fromGitHub(last) && !last.author ? last : null;
  }

  // isNew reports whether a comment is this round's to send as new feedback: a draft, or an outdated
  // comment never sent (the passage it was written on changed before any round took it).
  const isNew = c => !!c && (c.status === 'draft' || (c.status === 'outdated' && !c.round));

  // nextRound is the round a submit asking for changes sends, as the server picks it: the pending
  // round again while nothing came since in the scope (no new comment, no edit, the summary empty or
  // its own) and the scope is its own, else the round being drafted. {n, again}. scope is null for
  // everything; repoAt names a file's repo.
  function nextRound(st, summary = '', scope = null, repoAt = () => '') {
    const p = pendingRound(st), s = String(summary || '').trim();
    const fresh = list(st && st.comments).some(c => isNew(c) && covers(scope, c, repoAt)) || list(st && st.edited).some(rel => inScope(scope, rel, repoAt));
    if (p && !fresh && (!s || s === String(p.summary || '').trim()) && sameScope(p.scope, scope)) return { n: p.n, again: true };
    return { n: Math.max(1, (st && st.round) || 1), again: false };
  }

  // ---- review rounds: what they cover, and the queue

  // inScope reports whether a round's scope ({repos, files, code, media, plan, reports}; null for
  // everything) covers a file, repoAt naming its repo: every file with code.
  const inScope = (scope, rel, repoAt) => !scope || !!scope.code || list(scope.files).includes(rel) || list(scope.repos).includes(repoAt(rel));

  // covers reports whether a round's scope holds a comment, as the server's coversComment does: one on
  // a capture when it holds everything or the screenshots and videos (media), one on a doc when it
  // holds everything or the doc's kind (plan for a plan or a brief, reports for a QA report or the
  // hand-off), one on lines when it holds its file. A comment on a capture or a doc has no file,
  // whose repo would be the workspace's root: by inScope alone, a round of that repo would take it.
  const covers = (scope, c, repoAt) => (isMedia(c) ? !scope || !!scope.media
    : isDoc(c) ? !scope || !!(commentKind(c) === KIND_PLAN ? scope.plan : scope.reports) : inScope(scope, c.file, repoAt));

  // namesFiles reports whether a scope names repos or files, which its round covers rather than all.
  const namesFiles = scope => !!scope && (list(scope.repos).length > 0 || list(scope.files).length > 0);

  // leavesCode reports whether a round of scope leaves all of the code out: a round of the plan, the
  // captures or the reports alone, which tells the agent the code is still being reviewed.
  const leavesCode = scope => !!scope && !scope.code && !namesFiles(scope);

  // sameScope compares scopes as the server does, by every field.
  function sameScope(a, b) {
    const key = s => (s && (namesFiles(s) || s.code || s.media || s.plan || s.reports)
      ? JSON.stringify([[...list(s.repos)].sort(), [...list(s.files)].sort(), !!s.code, !!s.media, !!s.plan, !!s.reports]) : '');
    return key(a) === key(b);
  }

  // ---- a round's one state (roundPhase): the chip, the Rounds pane, Comments and the hand-off all
  // read it, so no two of them word the same round differently.
  //   unsent    recorded, its prompt neither sent nor queued (yours to paste, or to send again)
  //   queued    waits for the agent to be able to take it
  //   sending   Send was just clicked: the server has not answered yet
  //   working   with the agent, which is at work on it
  //   stopped   with the agent, whose session ended before it answered
  //   answered  the agent came back and some of its comments are still open: yours to read
  //   done      nothing of it is left open (or it approved)
  // word is the state in a line of meta, glyph paneutil's state glyph, tone the chip's tone.
  const ROUND_PHASES = {
    unsent: { word: 'not sent', glyph: 'open', tone: 'wait' },
    queued: { word: 'queued', glyph: 'wait', tone: 'wait' },
    sending: { word: 'sending', glyph: 'run', tone: 'work' },
    working: { word: 'agent working', glyph: 'run', tone: 'work' },
    stopped: { word: 'agent stopped', glyph: 'fail', tone: 'fail' },
    answered: { word: 'answered', glyph: 'you', tone: 'you' },
    done: { word: 'done', glyph: 'ok', tone: 'done' },
  };
  // DELIVERED words how a round's prompt reached the agent (reviews.go's delivered values; taken:
  // the agent took its own round itself and recorded what came of it, roundoutcome.go).
  const DELIVERED = { typed: 'Typed into the session', resumed: 'Resumed the session', started: 'Started a session', taken: 'The agent took it itself' };

  // agentOf is what a workspace's agent does, from its inventory item (the one the chip reads):
  // work, stopped (its session died), idle (it rests, or waits on you), '' when not known.
  function agentOf(item) {
    if (!item) return '';
    const step = item.step || {};
    if (step.tone === 'fail' || item.state === 'fail') return 'stopped';
    if (step.tone === 'work' || item.agentWorking || item.state === 'work') return 'work';
    return 'idle';
  }

  // roundPhase is the state of round r: {id, word, glyph, tone, error}. latest says it is the newest
  // round, the only one an agent can still be on; open counts its comments no answer came for yet
  // and yours those the agent answered and left open for you; agent is agentOf's word ('' reads as at work, as a round just delivered is); sending says its
  // Send was clicked and not answered yet. A round with no r (the one being drafted) is only ever
  // sending or unsent.
  function roundPhase(r, { latest = false, open = 0, yours = 0, agent = '', sending = false, bare = false } = {}) {
    const of = (id, extra) => ({ id, ...ROUND_PHASES[id], ...extra });
    const delivered = !!(r && r.delivered), outcome = !!(r && r.outcome && (String(r.outcome.text || '').trim() || r.outcome.summary || list(r.outcome.results).length || r.outcome.commits));
    if (!delivered) {
      if (sending) return of('sending');
      if (r && r.queuedAt) return of('queued', { error: String(r.lastError || '') });
      if (r && r.verdict === VERDICT_APPROVED) return of('done', { word: 'approved' });
      return of('unsent');
    }
    if (r.verdict === VERDICT_APPROVED) return of('done', { word: 'approved' });
    // a round of words alone (bare: it sent no comment) has nothing to close: until its outcome is
    // recorded it stands where the agent does, never done the moment it was sent
    const waits = open > 0 || (bare && latest && !outcome);
    if (!waits) return of(yours > 0 ? 'answered' : 'done');
    if (outcome || !latest) return of('answered');
    if (agent === 'stopped') return of('stopped');
    if (agent === 'idle') return of('answered');
    return of('working');
  }

  // latestRound is a ticket's newest round and its one state (roundPhase): {n, phase}, null before any
  // round. It reads the review summary the dashboard gives each ticket (sent: the last round sent,
  // verdict its verdict, queued the rounds still to reach the agent, open and drafts the comments) and
  // what the ticket's agent does (agent: work, stopped, idle). The header chip says it (steputil's
  // reviewNote) and Approve and Submit review… wait on it (reviewFoot): one source, so they cannot
  // disagree. A round the agent rests on is answered, whatever it left open; an approval is done.
  function latestRound({ sent = 0, verdict = '', queued = [], open = 0, drafts = 0, agent = 'idle' } = {}) {
    const q = list(queued);
    if (q.length) return { n: q[0], phase: roundPhase({ queuedAt: 'queued' }) };
    if (!sent) return null;
    if (verdict === VERDICT_APPROVED) return { n: sent, phase: roundPhase({ delivered: 'sent', verdict }) };
    const busy = agent === 'work' || agent === 'stopped';
    return { n: sent, phase: roundPhase({ delivered: 'sent' }, { latest: true, open: busy ? 1 : Math.max(0, open - drafts), agent }) };
  }

  // REASON_CODE is the server's code before a refusal's words ("no-session: no conversation…"): the
  // words alone are for reading.
  const REASON_CODE = /^[a-z]+(-[a-z]+)+:\s*/;
  // queuedWhy says what a queued round waits for, the one line Rounds and Comments both show: why
  // its last try failed, else that it goes by itself.
  // rewordFailText is a failed rewording's words for its error toast (Z7-06): the server's reason in
  // sentence case, Claude named as Claude.
  function rewordFailText(error) {
    const t = String(error || '').trim().replace(/\bclaude(?=\s)/g, 'Claude') || 'Claude did not answer';
    return t[0].toUpperCase() + t.slice(1);
  }
  // An agent not registered yet is no failure: the round waits for it to start, said in words, no
  // code, no session id, no "last try" (Z7-09).
  const NOT_REGISTERED = /has not registered yet/;
  const starting = error => NOT_REGISTERED.test(String(error || ''));
  const queuedWhy = phase => (phase && starting(phase.error) ? 'waits for the agent to start, then goes by itself'
    : phase && phase.error ? `last try: ${phase.error.replace(REASON_CODE, '')}` : 'goes when the agent is idle');
  // startingWhy is why Send now cannot go while the agent named by error (a round's lastError, a
  // conflict's detail) has not registered yet, so the server refuses until it has; '' when it can go.
  // sendNowWhy is the same of a queued round (Z7-09).
  const startingWhy = error => (starting(error) ? 'The agent is still starting: Send now works once it is up, and the round goes by itself then' : '');
  const sendNowWhy = round => startingWhy(round && round.lastError);

  // queuedRounds are a review's rounds waiting to reach the agent, those asking for changes and the
  // approvals alike, oldest first.
  const queuedRounds = st => list(st && st.rounds).filter(r => r && roundPhase(r).id === 'queued');

  // roundsText names rounds by their numbers: "round 3", "rounds 3 and 4".
  const roundsText = ns => (list(ns).length === 1 ? `round ${ns[0]}` : `rounds ${andList(list(ns).map(String))}`);

  // queuedText words the rounds queued (their numbers): "Round 4 queued", "Rounds 3 and 4 queued".
  function queuedText(ns) {
    const t = roundsText(ns);
    return list(ns).length ? `${t[0].toUpperCase()}${t.slice(1)} queued` : '';
  }

  // againText says what Submit does with a round asking for changes that goes again (nextRound's n):
  // queued, Submit sends the oldest round queued now, as Send Now does, which goes ahead of it when it
  // is another (an approval, say); else it sends it again.
  function againText(st, n) {
    const queued = queuedRounds(st), first = queued[0];
    if (!queued.some(r => r.n === n)) return `Round ${n} reached no agent: sending delivers it again.`;
    if (first.n === n) return `Round ${n} is queued: sending delivers it now.`;
    return `Round ${first.n}${first.verdict === VERDICT_APPROVED ? ', an approval,' : ''} is queued ahead of it: round ${first.n} goes now, and round ${n} after it.`;
  }

  // roundsTip lists the rounds of a review so far, for the Changes view's review bar's tooltip: what
  // each covered, the agent that wrote it, and how it went, a round from GitHub counting its comments
  // as GitHub's. A round asking for changes whose prompt reached no session is not sent yet, and goes
  // again (one from GitHub with Send to agent, an agent's with its own submit); a queued one, an
  // approval too, goes once the agent can take it, with why its last try failed; a ticket's approval
  // neither sent nor queued is not sent, its prompt left to paste. repoName names a repo, when words a
  // round's time.
  function roundsTip(st, repoName = r => r, when = ms => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js')).stamp(ms)) {
    const rounds = list(st && st.rounds);
    if (!rounds.length) return `Round ${(st && st.round) || 1}: no review submitted yet`;
    const pending = pendingRound(st), ticket = !!(st && st.key);
    return rounds.map(r => {
      const gh = fromGitHub(r), n = gh ? list(r.prFeedback).length : list(r.comments).length, at = Date.parse(r.submitted || ''), queued = roundPhase(r).id === 'queued';
      const approved = r.verdict === VERDICT_APPROVED, covers = r.scope ? scopeText(r.scope, repoName) : '', by = authorOf(r);
      const verdict = approved ? `approved${covers ? ` (covers ${covers})` : ''}${queued ? ', queued' : ticket && !r.delivered ? ', not sent' : ''}`
        : queued ? 'changes requested, queued' : r === pending || ((gh || r.author) && !r.delivered) ? 'changes requested, not sent yet' : 'changes requested';
      return `Round ${r.n}${covers && !approved ? ` (${covers})` : ''}${by ? `, by ${authorLabel(r)}` : ''}: ${verdict}${Number.isNaN(at) ? '' : ', ' + when(at)}`
        + `${n ? ` · ${n} comment${n === 1 ? '' : 's'}${gh ? ' from GitHub' : ''}` : ''}${queued && r.lastError ? `\n  ${queuedWhy({ error: r.lastError })}` : ''}`;
    }).join('\n');
  }

  const groupFiles = g => [...list(g.tracked), ...list(g.deleted), ...list(g.untracked)];

  // scopeChoices lists what a Submit Review… round can cover, from the review and the Changes view's
  // groups (wbutil.groupChanges): everything; the kinds of feedback (KINDS: the comments on the plan,
  // on code, on captures, on the QA reports and the hand-off), each with what a round of everything
  // sends of it (an outdated comment never sent counted new) and its outdated comments, code with the
  // files the reviewer edited and the changed files, each offered (avail) while it holds a comment
  // not resolved, and code also while there are edits or changed files, or while the dialog cannot
  // see them (unseen: the Changes view shows another workspace, or has not indexed this one yet), so
  // that left unchecked the round still leaves the code out; a repo (those with comments to send, and
  // repo, the one the dialog opened for, whatever it holds; for an approval, approve, every repo), or
  // picked files, by repo (the changed files and those with comments to send), each with what a round
  // sends there as submitPlan counts it (for an approval, the comments it resolves), and whether all
  // of a file's changes are marked reviewed (reviewed, by its path). {all: {open, drafts}, kinds:
  // {plan, code, media, reports: {open, drafts, outdated}, code also {edited, changed, unseen}}, avail:
  // a Set of kinds, repos: [{repo, open, drafts}], files: [{repo, files: [{rel, path, open, drafts,
  // reviewed}]}]}.
  function scopeChoices(st, groups, { reviewed = () => false, repo = null, approve = false, unseen = false } = {}) {
    const dirs = list(groups).map(g => g.repo), repoAt = rel => repoOf(rel, dirs);
    const plan = submitPlan(st, { repoAt, approve }), sends = new Map(plan.files.map(f => [f.file, f]));
    const byRepo = new Map(list(groups).map(g => [g.repo, new Map()]));
    const add = (r, f) => { if (!byRepo.has(r)) byRepo.set(r, new Map()); byRepo.get(r).set(f.rel, f); };
    for (const g of list(groups)) for (const f of groupFiles(g)) add(g.repo, { rel: f.rel, path: f.path, open: 0, drafts: 0, reviewed: !!reviewed(f.path) });
    for (const [rel, s] of sends) {
      const r = repoAt(rel), had = byRepo.has(r) && byRepo.get(r).get(rel);
      add(r, { rel, path: had ? had.path : '', open: s.open, drafts: s.drafts, reviewed: had ? had.reviewed : false });
    }
    const files = [...byRepo.keys()].sort().map(r => ({ repo: r, files: [...byRepo.get(r).values()].sort(byRel) }));
    const sum = (fs, k) => fs.reduce((n, f) => n + f[k], 0);
    const repos = files.map(g => ({ repo: g.repo, open: sum(g.files, 'open'), drafts: sum(g.files, 'drafts') })).filter(g => approve || g.open || g.repo === repo);
    const every = approve ? submitPlan(st, { repoAt }) : plan;
    const kinds = Object.fromEntries(KINDS.map(k => [k, { open: every.kinds[k].open, drafts: every.kinds[k].drafts, outdated: every.kinds[k].outdated }]));
    Object.assign(kinds[KIND_CODE], { edited: list(st && st.edited).length, changed: list(groups).reduce((n, g) => n + groupFiles(g).length, 0), unseen: !!unseen });
    const avail = new Set(KINDS.filter(k => kinds[k].open + kinds[k].outdated > 0 || (k === KIND_CODE && (kinds[k].edited > 0 || kinds[k].changed > 0 || !!unseen))));
    return { all: { open: plan.open, drafts: plan.drafts }, kinds, avail, repos, files };
  }

  // What the code part of a Submit Review… choice covers: all of the code, a repo, or the files
  // picked.
  const COVERS_ALL = 'all', COVERS_REPO = 'repo', COVERS_FILES = 'files';

  // scopeStart is the choice a Submit Review… dialog opens with (choices: scopeChoices'): every kind
  // offered that holds your feedback (comments to send, outdated ones, for code your edits), code
  // offered for its changed files alone left out, all of the code; or, opened for a repo (a repo
  // header's Submit…), the code of that repo alone. Outside a ticket (kinded false) the dialog has no
  // kinds: the code alone. The files picked to begin with are those with drafts, and those whose
  // changes are all marked reviewed. {kinds: a Set of KINDS, code (a COVERS_ value), repo, files: a
  // Set of rels}.
  function scopeStart(choices, { repo = null, kinded = true } = {}) {
    const files = new Set();
    for (const g of list(choices && choices.files)) for (const f of g.files) if (f.drafts || f.reviewed) files.add(f.rel);
    if (repo !== null && repo !== undefined) return { kinds: new Set([KIND_CODE]), code: COVERS_REPO, repo: repo || '', files };
    if (!kinded) return { kinds: new Set([KIND_CODE]), code: COVERS_ALL, repo: '', files };
    const k = (choices && choices.kinds) || {}, avail = (choices && choices.avail) || new Set();
    const yours = x => !!k[x] && (k[x].open + k[x].outdated > 0 || (x === KIND_CODE && k[x].edited > 0));
    return { kinds: new Set(KINDS.filter(x => avail.has(x) && yours(x))), code: COVERS_ALL, repo: '', files };
  }

  // startVerdict is the verdict a Submit Review… dialog opens on, from its plan (submitPlan's) and the
  // choice it opens with (scopeStart's): Request changes while there is something to send (comments
  // open, or a round that reached no agent), when it opened for a repo (a repo header's Submit…) or
  // before the ticket's work is handed off (early), which an approval waits for. Approve only when
  // it was asked for by name (asked: the header's Approve) on work not shipped yet; otherwise none
  // (''): an approval is never one keystroke away before the reviewer picks it.
  function startVerdict(plan, choice, { early = false, asked = '', shipped = false } = {}) {
    if (asked === VERDICT_APPROVE && !early && !shipped) return VERDICT_APPROVE;
    if (early || (choice && choice.code === COVERS_REPO) || !plan || plan.verdict === VERDICT_CHANGES) return VERDICT_CHANGES;
    return '';
  }

  // shippedOf says a ticket's work is merged or done (its status, or every PR it has merged): there is
  // nothing left for an approval to commit, so Submit Review… offers none.
  function shippedOf(ticket) {
    const t = ticket || {}, prs = list(t.repos).filter(r => r && r.pr && r.pr.url);
    if (['merged', 'done'].includes(String(t.status || t.column || ''))) return true;
    return prs.length > 0 && prs.every(r => String(r.pr.state || '').toUpperCase() === 'MERGED' || !!r.pr.mergedAt);
  }
  const SHIPPED_WHY = 'The work is merged: there is nothing left to approve.';

  // mergedNote is the Send round dialog's line on a ticket some of whose PRs merged: how many, and that a
  // round reworks shipped code; '' with none merged (or no PR).
  function mergedNote(ticket) {
    const prs = list(ticket && ticket.repos).filter(r => r && r.pr && r.pr.url);
    const merged = prs.filter(r => String(r.pr.state || '').toUpperCase() === 'MERGED' || !!r.pr.mergedAt).length;
    if (!merged) return '';
    const what = prs.length === 1 ? 'The PR is merged' : merged === prs.length ? `All ${prs.length} PRs are merged` : `${merged} of ${prs.length} PRs are merged`;
    return `${what}. A new round reworks code that already shipped.`;
  }
  const PICK_VERDICT = 'Pick a verdict first';

  // approveWait is why ticket key's Submit Review… offers no Approve before its work is handed off,
  // shown under the option: the ticket still being planned (its ledger status research), else no
  // hand-off yet.
  const approveWait = (key, status) => status === 'research'
    ? `Approve commits the work and opens draft PRs: ${key} is still being planned. To approve the plan, answer its session's gate in the terminal.`
    : `Approve commits the work and opens draft PRs: ${key} has no hand-off yet; it is offered once the work is handed off for review.`;

  // reviewFoot is the Changes pane's foot in a ticket's own workspace (r28, W115): one button that
  // opens Send round in place, worded for what it would do, or off with the reason beside it; there in
  // every status till the work ships, off before the hand-off and while the agent or its helpers work
  // (helpers: steputil.blockersOf, listed by the spinner button beside it). null where it has no
  // place: no ticket, a review space, the work shipped, merged, done or parked, or its status not
  // known yet. idle: the agent idle at its prompt, which an ask for the hand-off can go to. In: ticket (the review is a
  // ticket's, in its own workspace), status (the ledger's), shipped, prs (PRs open), going (drafts the
  // next round carries), next (its number), rounds (the review's), ev (roundsutil.evidenceOf), queued
  // (rounds not reached the agent), sending (a round on its way, 0 for none), early and earlyWhy (the
  // work not handed off, approveWait), writing (comments being written on the ticket's documents).
  // Out: {label, verdict ('' for none picked), why ('' when it can go), tip, helpers, sendNow (a round
  // held for helpers, which Send now sends), ask (offer Ask for hand-off)}.
  // stranded is the first queued round the dispatcher could not send because its ticket has no Claude
  // session and no conversation to resume (its lastError no-session): it never goes by itself, as the
  // dispatcher only resumes; Send Now starts a session on it. 0 for none.
  const NO_SESSION = 'no-session';
  function stranded(st) {
    const r = queuedRounds(st || {}).find(x => String(x.lastError || '').startsWith(NO_SESSION + ':'));
    return r ? r.n : 0;
  }
  // roundOpener is the one name of what opens Send round on round n carrying going comments: the
  // Changes pane's foot and the Comments menu alike (Z6-27)
  const roundOpener = (n, going) => `Send round ${n} · ${plural(going, 'comment')}…`;
  // START_LABEL is what starts the ticket's session on a round that has none to go to (r29)
  const START_LABEL = 'Start a session and send';
  const FOOT_REVIEWING = new Set(['awaiting-review', 'in-review', 'pr-open']), FOOT_OFF = new Set(['merged', 'done', 'parked']);
  // now is the ticket's newest round and its state (latestRound, as the chip reads it): Approve and
  // Submit review… wait while that round is with the agent, and say so in the chip's words.
  // helpers are what the session's ended turn left running: while any runs a round or an approval waits
  // for them (bg-hold-approve), which the foot says, and its helper button shows them (foot.helpers).
  function reviewFoot({ ticket = false, status = '', shipped = false, prs = 0, going = 0, next = 1, rounds = [], now = null, queued = [], sending = 0, early = false, earlyWhy = '', writing = 0, stranded: lost = 0, helpers = [], idle = false } = {}) {
    const rs = list(rounds), hs = list(helpers), hh = hs.filter(h => !isSession(h));
    // the foot stays on a ticket's workspace till its work ships (Approve off with why while it
    // cannot go); not while its status is unknown yet
    if (!ticket || shipped || FOOT_OFF.has(status) || !(status || rs.length)) return null;
    const handedOff = FOOT_REVIEWING.has(status) || rs.length > 0;
    const last = rs[rs.length - 1], q = list(queued);
    const send = going > 0;
    // a round queued with no session to go to: the foot starts one on it (Send Now), as nothing else will
    if (lost && !send && !writing && !sending) {
      return { label: `${START_LABEL} round ${lost}`, verdict: '', why: '', act: 'start', round: lost,
        tip: `No Claude session runs this ticket and none can be resumed: starts one, in Settings' permission mode, on round ${lost}` };
    }
    const label = send ? roundOpener(next, going) : prs ? 'Submit review…' : 'Approve & open draft PRs…';
    const verdict = send ? VERDICT_CHANGES : prs ? '' : VERDICT_APPROVE;
    let why = '', anyway = '';
    const held = q.length ? rs.find(r => r && r.n === q[0]) || {} : {};
    if (writing) why = `Save or cancel the comment${writing === 1 ? '' : 's'} being written first`;
    else if (sending) why = `Round ${sending} is on its way to the agent`;
    else if (!send && q.length && held.pastHelpers) why = anywayHeld(q[0], held.verdict);
    else if (!send && q.length && hh.length) why = heldText(q[0], held.verdict, hh);
    else if (!send && q.length) why = `Round ${q[0]} has not reached the agent yet · it goes when the agent is idle`;
    else if (!send && last && last.verdict === VERDICT_APPROVE && !prs) why = `Approved in round ${last.n} · the agent is committing and opening the draft PRs`;
    // the chip's reading of the round (steputil.roundNow): one with an open ask of yours waits on you
    else if (!send && now && now.phase.id === 'working') why = now.waits ? `Round ${now.n} waits on you · answer the open ask, then ${prs ? 'submit' : 'approve'} once the agent answers`
      : `The agent is still on round ${now.n} · you can ${prs ? 'submit' : 'approve'} when it answers`;
    else if (!send && now && now.phase.id === 'stopped') why = `The agent stopped before it answered round ${now.n} · resume it, then ${prs ? 'submit' : 'approve'} once it answers`;
    else if (!send && !handedOff) why = NOT_HANDED_OFF;
    // while the agent or its helpers work, Approve is off, not queued (W115): it says what it waits for
    else if (!send && hs.length) {
      why = blockedWhy(hs, prs ? 'submit' : 'approve');
      // a helper that hangs or crashed must not lock Approve for good: it can go anyway (bghold-escape)
      if (hh.length) anyway = prs ? 'Submit anyway…' : 'Approve anyway…';
    }
    else if (!send && !prs && early) why = earlyWhy;
    // a round held for the helpers can go now (Send now): the way out when one hangs
    const heldFor = !send && !writing && !sending && q.length && (hh.length || held.pastHelpers) ? q[0] : 0;
    const tip = why || (send ? 'Pick what the round covers, then it goes to the agent' : prs ? 'Send a round, or approve to have the agent update the open PRs'
      : 'The agent commits each repo, pushes the branch and opens draft PRs; drafts notify no one');
    // an idle agent not handed off yet can be asked to (Ask for hand-off)
    const ask = !send && !handedOff && idle && !hs.length;
    // Send now's words: past the helpers, or, for a round approved anyway that waits for a turn at
    // work, into that turn, which takes it once it ends (W116)
    const sendNowTip = !heldFor ? '' : held.pastHelpers ? `Sends round ${heldFor} to the agent now: it takes it once its turn ends`
      : `Sends round ${heldFor} to the agent now, without waiting for its helpers`;
    return { label, verdict, why, tip, act: 'dialog', round: 0, helpers: hs, sendNow: heldFor, sendNowTip, ask, anyway };
  }
  // approvedToast is what a toast says once an approval went to the agent: repos, the repos it covers.
  const approvedToast = (repos, prs) => (prs ? `Approved · the agent is updating ${repos ? plural(repos, 'PR') : 'the PRs'}`
    : `Approved · the agent is committing and opening ${repos ? plural(repos, 'draft PR') : 'the draft PRs'}`);

  // scopeOnVerdict is the choice left picked as the dialog's verdict changes: the same, its kinds kept
  // for a round asking for changes, as an approval covers its code part alone (scopeOf).
  const scopeOnVerdict = choice => choice;

  // scopeOf is what a choice covers as POST /api/reviews/submit takes it: for an approval, its code
  // part (null for everything, {repos: [repo]}, {files}); for a round asking for changes, null while it
  // holds every kind offered (avail) and all the code, else the kinds checked, the code as all of it,
  // a repo or the files picked. Code is offered while the workspace has changed files, so leaving it
  // unchecked then leaves the code out. {} (nothing checked) is never sent: the server reads it as
  // everything.
  function scopeOf(choice, { verdict = VERDICT_CHANGES, avail = new Set(KINDS) } = {}) {
    if (!choice) return null;
    const codePart = () => (choice.code === COVERS_REPO ? { repos: [choice.repo || ''] } : choice.code === COVERS_FILES ? { files: [...(choice.files || [])].sort() } : null);
    if (verdict === VERDICT_APPROVE) return codePart();
    const kinds = choice.kinds || new Set(KINDS), on = k => kinds.has(k);
    if (choice.code === COVERS_ALL && KINDS.every(k => on(k) || !avail.has(k))) return null;
    const code = on(KIND_CODE) ? codePart() || { code: true } : {};
    return { ...code, ...(on(KIND_PLAN) ? { plan: true } : {}), ...(on(KIND_MEDIA) ? { media: true } : {}), ...(on(KIND_REPORTS) ? { reports: true } : {}) };
  }

  // scopeText words a scope for a person, as the feedback file's covers line does: "the plan",
  // "web", "3 files", "the plan and web and 2 files", "the code and the screenshots and
  // videos", "the QA reports and the hand-off", "everything" for none; repoName names a repo ('' being
  // the workspace's root).
  function scopeText(scope, repoName = r => r) {
    if (!scope) return 'everything';
    const repos = list(scope.repos).map(repoName), files = list(scope.files);
    const code = scope.code ? [CODE_WORDS] : [...repos, ...(files.length ? [files.length === 1 && !repos.length ? files[0] : plural(files.length, 'file')] : [])];
    const words = [...(scope.plan ? [PLAN_WORDS] : []), ...code, ...(scope.media ? [MEDIA_WORDS] : []), ...(scope.reports ? [REPORTS_WORDS] : [])];
    return andList(words) || 'no files';
  }

  // leftOutText says what a round asking for changes leaves for a round of its own: the comments of
  // the kinds offered (avail) but not checked in choice, counts being scopeChoices' kinds: "Left out,
  // for a round of their own: 2 comments on the plan and 1 on code."; '' for none.
  function leftOutText(counts, choice, avail = new Set(KINDS)) {
    const kinds = (choice && choice.kinds) || new Set(KINDS);
    const left = KINDS.filter(k => avail.has(k) && !kinds.has(k) && counts && counts[k] && counts[k].open > 0);
    if (!left.length) return '';
    return `Left out, for a round of their own: ${andList(left.map((k, i) => `${i ? counts[k].open.toLocaleString() : plural(counts[k].open, 'comment')} ${KIND_ON[k]}`))}.`;
  }

  // CODE_LEFT_OUT is what a round leaving the code out says while the workspace has changes or comments
  // on code: the agent is told, as the feedback file's code-left-out line says.
  const CODE_LEFT_OUT = 'The agent is told you are still reviewing the code: it changes what these comments need and says which files it changed.';

  // coveringAll reports whether a round's scope covers every file, which ends the walk back of
  // restAfter and unapproved: none, or all of the code.
  const coveringAll = r => !r.scope || !!r.scope.code;
  // passedOver reports whether a round is none of the reviewer's own walk through the changes: one
  // from GitHub, or one an agent sent (its author), which neither covers nor approves files for them.
  const passedOver = r => fromGitHub(r) || !!r.author;

  // restAfter lists by repo the changed files a round of scope leaves being reviewed, as the server
  // tells the agent: those neither it nor a round with a scope, of either verdict, sent since the last
  // that covered every file (a round without a scope, or of all the code; the rounds from GitHub and
  // the agents' cover none, and are passed over: passedOver) covers. [{repo, files}]; none for a round
  // covering every file, or none of them (the plan, the captures, the reports alone).
  function restAfter(st, scope, groups) {
    if (!namesFiles(scope)) return [];
    const scopes = [scope], rounds = list(st && st.rounds);
    for (let i = rounds.length - 1; i >= 0 && rounds[i] && (!coveringAll(rounds[i]) || passedOver(rounds[i])); i--) if (rounds[i].scope && !passedOver(rounds[i])) scopes.push(rounds[i].scope);
    const out = [];
    for (const g of list(groups)) {
      const n = groupFiles(g).filter(f => !scopes.some(sc => inScope(sc, f.rel, () => g.repo))).length;
      if (n) out.push({ repo: g.repo, files: n });
    }
    return out;
  }

  // restText words what restAfter leaves being reviewed: "api (2 files) and worker (1 file)";
  // repoName names a repo.
  const restText = (rest, repoName = r => r) => andList(list(rest).map(x => `${repoName(x.repo)} (${plural(x.files, 'file')})`));

  // repoProgress sums up each repo of the Changes view's groups for its header: its comments still
  // open and the drafts among them, and its changes reviewed of all of them (stops and reviewed as
  // app.js keeps them); a comment on a capture or a doc is no repo's. Map repo → {open, drafts,
  // done, total}.
  function repoProgress(groups, comments, stops, reviewed) {
    const dirs = list(groups).map(g => g.repo), out = new Map(), repoOfPath = new Map();
    for (const g of list(groups)) {
      out.set(g.repo, { open: 0, drafts: 0, done: 0, total: 0 });
      for (const f of groupFiles(g)) repoOfPath.set(f.path, g.repo);
    }
    for (const st of list(stops)) {
      const p = out.get(repoOfPath.get(st.path));
      if (p) { p.total++; if (reviewed && reviewed.has(st.key)) p.done++; }
    }
    for (const c of list(comments)) {
      const p = isLines(c) && (c.status === 'draft' || c.status === 'submitted') ? out.get(repoOf(c.file, dirs)) : null;
      if (p) { p.open++; if (c.status === 'draft') p.drafts++; }
    }
    return out;
  }

  // commentMarks are the markers of a file's comments in an editor of the working file: a new side
  // comment on its first line, a base side one on the run that removed its lines; outdated and
  // resolved ones get none, and comments on captures and docs, which no file has, none either. [{line
  // (0-based), kind ('draft' or 'open'), comments}].
  function commentMarks(comments, file, changes) {
    const runs = list(changes), rs = runSpans(runs), at = new Map();
    for (const c of list(comments)) {
      if (!isLines(c) || c.file !== file || !isOpen(c) || c.status === 'outdated') continue;
      let line = c.start - 1;
      if (commentSide(c.side) === 'old') {
        const j = rs.findIndex(r => r.o1 > r.o0 && r.o0 <= line && line < r.o1);
        if (j < 0) continue;
        line = Math.max(0, runs[j].start);
      }
      if (!(line >= 0)) continue;
      if (!at.has(line)) at.set(line, []);
      at.get(line).push(c);
    }
    return [...at].sort((x, y) => x[0] - y[0]).map(([line, cs]) => ({ line, kind: cs.some(isDraft) ? 'draft' : 'open', comments: cs.sort(byCreated) }));
  }

  // markerHover is a marker's hover: each comment's status, lines, agent author and Markdown.
  const markerHover = cs => list(cs).map(c => `**${statusLabel(c.status)}** · ${lineLabel(c.start, c.end)}${commentSide(c.side) === 'old' ? ' (base)' : ''}${authorOf(c) ? ` · ${authorLabel(c)}` : ''}\n\n${String(c.body || '').trim()}`).join('\n\n---\n\n');

  // reviewStart is where reviewing a workspace begins: the first file of the change set with a draft
  // or submitted comment on its lines, at its first one, else the first file. {path, rel, comment} or
  // null.
  function reviewStart(changes, comments) {
    const set = changeSet(changes);
    if (!set.length) return null;
    const shown = list(comments).filter(c => isLines(c) && (c.status === 'draft' || c.status === 'submitted'));
    for (const e of set) {
      const mine = shown.filter(c => c.file === e.rel).sort((x, y) => (commentSide(x.side) !== commentSide(y.side) ? (commentSide(x.side) === 'new' ? -1 : 1) : x.start - y.start));
      if (mine.length) return { path: e.path, rel: e.rel, comment: mine[0] };
    }
    return { path: set[0].path, rel: set[0].rel, comment: null };
  }

  // mergeComment and dropComment are a GET /api/reviews state with a comment the server answered put
  // in, or one deleted taken out.
  const mergeComment = (state, c) => ({ ...(state || {}), comments: [...list(state && state.comments).filter(x => x.id !== c.id), c] });
  const dropComment = (state, id) => ({ ...(state || {}), comments: list(state && state.comments).filter(x => x.id !== id) });

  // ---- Submit Review…

  // submitPlan is what the Submit Review… dialog starts from: the verdict (changes while comments are
  // open or a round no session took would go again, else approve), the comments a round of the scope
  // sends, by file, by capture (media) and by doc (docs: their role and run too, plans first) (drafts
  // and the outdated comments never sent, being this round's new ones, and those sent before and
  // still open, but for those of a round still queued, which go with it; for an approval, approve,
  // those it resolves, a queued round's too), its outdated ones sent before, each kind's counts
  // (kinds, commentCounts'), the files the reviewer edited there, the round being drafted, the round
  // not sent yet (pending), the rounds queued and the ticket. A draft left out (out) goes with no
  // round, as the server sends it: it is counted apart (left, A2-17). scope is null for everything,
  // else {repos, files, code, media, plan, reports}; repoAt names a file's repo.
  function submitPlan(state, { scope = null, repoAt = () => '', approve = false } = {}) {
    const st = state || {}, queued = queuedRounds(st).map(r => r.n), leftOut = c => !!c.out && !c.round;
    const covered = list(st.comments).filter(c => c && covers(scope, c, repoAt) && (approve || !(c.round && queued.includes(c.round))));
    const mine = approve ? covered : covered.filter(c => !leftOut(c)), left = approve ? 0 : covered.filter(leftOut).length;
    const n = commentCounts(mine.map(c => (c.status === 'outdated' && !c.round ? { ...c, status: 'draft' } : c)));
    const rows = (by, field) => [...by].map(([at, f]) => ({ [field]: at, open: f.open, drafts: f.drafts })).sort((x, y) => (x[field] < y[field] ? -1 : x[field] > y[field] ? 1 : 0));
    const docOf = new Map(mine.filter(isDoc).map(c => [c.doc.name, c.doc]));
    const docs = [...n.docs.byName].map(([name, f]) => ({ name, role: (docOf.get(name) || {}).role || '', run: (docOf.get(name) || {}).run || 0, open: f.open, drafts: f.drafts })).sort(byDoc);
    return { verdict: n.open || nextRound(st, '', scope, repoAt).again ? VERDICT_CHANGES : VERDICT_APPROVE, open: n.open, drafts: n.drafts, outdated: n.outdated, left,
      files: rows(n.byFile, 'file'), media: rows(n.media.byName, 'name'), docs, kinds: n.kinds, edited: list(st.edited).filter(f => inScope(scope, f, repoAt)),
      round: Math.max(1, st.round || 1), pending: pendingRound(st), queued, key: st.key || '' };
  }

  // planText words a file or a capture of the plan: "3 (1 new)".
  const planText = f => `${f.open.toLocaleString()}${f.drafts && f.drafts < f.open ? ` (${f.drafts.toLocaleString()} new)` : ''}`;

  // filesText names files for a person, max of them and how many more: "a.go, b.go and 3 more".
  const filesText = (files, max = 4) => list(files).slice(0, max).join(', ') + (list(files).length > max ? ` and ${list(files).length - max} more` : '');

  // single reports whether a scope names one thing, a repo or a file, which "its" stands for.
  const single = scope => list(scope && scope.repos).length + list(scope && scope.files).length === 1;

  // scopeRepos are the repos a scope covers: its repos and those of its files, repoAt naming them.
  const scopeRepos = (scope, repoAt) => new Set([...list(scope && scope.repos), ...list(scope && scope.files).map(f => repoAt(f))]);

  const capital = s => (s ? s[0].toUpperCase() + s.slice(1) : s);

  const statusWord = st => (st === 'pr-open' ? 'PR open' : String(st).replace(/-/g, ' '));

  // Why a round did not reach the agent (a submit's or Send Now's conflict) that the outcomes word
  // apart: its claude runs outside Workbench, or the try to send it failed, the round staying queued.
  const CONFLICT_EXTERNAL = 'external', CONFLICT_FAILED = 'failed';
  // CONFLICT_HELPERS is a round held while the session's helpers run (tickettool.ReasonHelpers).
  const CONFLICT_HELPERS = 'helpers';

  // conflictText says why a submitted review did not reach the ticket's session.
  function conflictText(c, key) {
    const who = c.name || (key ? `${key}'s Claude session` : 'The Claude session'), why = c.detail ? ` (${c.detail})` : '';
    switch (c.error) {
      case 'busy': return `${who} is working${why}: retry once its turn ends`;
      case 'waiting': return `${who} is waiting for you${why}: answer it first, then retry`;
      case CONFLICT_EXTERNAL: return `${who} runs outside Workbench${why}: paste the prompt there yourself`;
      case 'no-session': return `${key || 'This workspace'} has no Claude session to send the review to`;
      case 'submitting': return `A submit of ${key || 'this workspace'} is on its way already`;
    }
    return c.error || 'The review did not reach the session';
  }

  const SENT = { typed: s => `Sent to ${s}`, resumed: s => `Resumed ${s} with the review`, started: s => `Started ${s} with the review` };

  // FEEDBACK_FILE is how the file of a round asking for changes is named, <KEY>-feedback-<N>.md: an
  // approval's is <KEY>-approval-<N>.md, which no answer hands a session.
  const FEEDBACK_FILE = /-feedback-\d+\.md$/;

  // gateRounds are the rounds an answer hands a ticket's session waiting for one (answerText), of
  // rounds queued, oldest first: those asking for changes, their feedback files named, up to the first
  // that is none (an approval), which goes in its turn. [{n, feedback}].
  function gateRounds(rounds) {
    const out = [];
    for (const r of list(rounds)) {
      if (!r || !FEEDBACK_FILE.test(String(r.feedback || ''))) break;
      out.push({ n: r.n, feedback: r.feedback });
    }
    return out;
  }

  // answerText is the answer that hands a ticket's session waiting for one rounds now (gateRounds'),
  // oldest first, their feedback files named: the skill reads the files the answer names. "Read review
  // round 3 first: <file>", "Read review rounds 3 and 4 first: <file>, <file>".
  const answerText = rounds => `Read review ${roundsText(list(rounds).map(r => r.n))} first: ${list(rounds).map(r => r.feedback).join(', ')}`;

  // gateText says rounds wait for a ticket's claude waiting for an answer (who, its detail), and the
  // answer that hands them over (answerText).
  function gateText(who, detail, rounds) {
    const ns = list(rounds).map(r => r.n);
    return `${who} is waiting for your answer${detail ? ` (${detail})` : ''}. If it asks you a question, answer it with "${answerText(rounds)}" so it takes these comments before it goes on; else ${roundsText(ns)} go${ns.length === 1 ? 'es' : ''} once it is idle.`;
  }

  // answerCopied is what a review bar's Send Now toasts once it copied the answer that hands rounds
  // (gateRounds') to a session waiting for one (who): Send Now cannot type into it.
  function answerCopied(rounds, who) {
    const ns = list(rounds).map(r => r.n), one = ns.length === 1;
    return `${capital(roundsText(ns))} stay${one ? 's' : ''} queued: ${who} waits for your answer. "${answerText(rounds)}" is copied: paste it as your answer to hand it ${one ? 'the round' : 'the rounds'} now, or ${one ? 'it goes' : 'they go'} once ${who} is idle.`;
  }

  // sendTitle is the one name of sending a round: the palette row (with an ellipsis), the dialog's
  // title and, with its count, the button. approveTitle is the dialog's title while its verdict approves.
  const sendTitle = n => `Send round ${n}`;
  const approveTitle = key => (key ? `Approve ${key}` : 'Approve');

  // countNote says why the dialog's count differs from the drafts the chip counted, when the
  // comments on outdated lines are the whole difference; '' otherwise.
  const countNote = (open, drafted, outdated) => (drafted > open && outdated > 0 && drafted - open === outdated
    ? `${open} of ${drafted} drafts are in this round; ${outdated} ${outdated === 1 ? 'is' : 'are'} on outdated lines and ${outdated === 1 ? 'goes' : 'go'} along in a section of ${outdated === 1 ? 'its' : 'their'} own.` : '');

  // goesText heads the list of what a round sends: its count, and, when it is more than the drafts
  // the chip counted, why: the comments sent before that are still open go again; then the drafts
  // left out, which stay (A2-17).
  const goesText = (open, drafts, left = 0) => `${open} comment${open === 1 ? '' : 's'} go${open === 1 ? 'es' : ''} with it` +
    (drafts && drafts < open ? `: your ${drafts} draft${drafts === 1 ? '' : 's'} and ${open - drafts} sent before that ${open - drafts === 1 ? 'is' : 'are'} still open` : '')
    + (left ? ` · ${left} left out` : '') + ':';

  // foldedLine is a line of Send round's Details as its folded summary says it, max letters at most
  // (A2-17): whole, else by its parts (" · "), each short of what its colon explains, else the parts
  // that fit, else its first words; a count never cut from its noun, "left out" never dropped for an
  // explanation.
  function foldedLine(line, max = 80) {
    const t = String(line || '').replace(/[:.]\s*$/, '').trim();
    if (t.length <= max) return t;
    const parts = t.split(' · ').map(p => p.split(': ')[0]), fit = [];
    for (const p of parts) if ([...fit, p].join(' · ').length <= max) fit.push(p);
    if (fit.length && fit[0] === parts[0]) return fit.join(' · ');
    const words = parts[0].split(' '), out = [];
    for (const w of words) if ([...out, w].join(' ').length + 1 <= max) out.push(w); else break;
    while (out.length > 1 && /^[\d,]+$/.test(out[out.length - 1])) out.pop();
    return `${out.join(' ').replace(/[,;]$/, '')}…`;
  }

  // holdText is the toast of a round held for its Undo window before it goes; undoneText the toast
  // once Undo took it back, held or queued.
  const holdText = (n, key) => `Sending round ${n} to ${key ? `${key}'s agent` : 'the agent'}…`;
  // sendingText is what the Terminals pane says while a round is held, beside its Undo; startedFor
  // the round-sent toast's word for the agent started for it, naming the workspace, not the session.
  const sendingText = n => `Sending round ${n}…`;
  const startedFor = name => `started ${name}'s agent`;
  const undoneText = n => `Round ${n} not sent: its comments are drafts again`;

  // queuedOutcome words a round the agent cannot take now, queued to go once it can: when its session
  // is idle, after the rounds ahead of it; a claude outside Workbench never gets it, the prompt is
  // for the user to run there; a try to send it that failed is tried again. A ticket's claude waiting
  // for an answer (at its gate), as the server says or, behind rounds queued (its conflict queued), as
  // the board shows it (waiting, its name), is handed the round with those queued ahead of it (queued:
  // the review's rounds queued before it) by the answer it is offered (answer, rounds), Copy Answer
  // standing in for Send Now, which cannot type into it; but an approval, or a round behind one, is
  // not.
  // A round held for the session's helpers (bg-hold-approve) says what it waits for, by name.
  function queuedOutcome(r, key, prompt, { waiting = '', queued = [], verdict = '', helpers = [] } = {}) {
    const c = r.conflict || {}, who = r.session || c.name || (key ? `${key}'s Claude session` : "the workspace's claude terminal");
    const res = { ok: true, queued: true, session: r.session || c.name || '', prompt, retry: false, copy: false, sendNow: true, why: startingWhy(c.detail), confirm: false, warn: false, answer: '', rounds: [] };
    if (c.error === CONFLICT_HELPERS && !list(r.ahead).length) return { ...res, text: heldText(r.round || '?', verdict, helpers, c.detail) };
    if (c.error === CONFLICT_EXTERNAL) return { ...res, text: `Queued: ${conflictText(c, key)}`, copy: !!prompt, sendNow: false };
    if (c.error === NO_SESSION) return { ...res, start: true, text: `Queued: ${key || 'this workspace'} has no Claude session to send it to, and no conversation to resume` };
    if (c.error === CONFLICT_FAILED) return { ...res, warn: true, text: `Queued: sending it failed${c.detail ? ` (${c.detail})` : ''}, and it is tried again shortly` };
    // an agent still starting: the round goes by itself once it is up, Send now off till then (Z7-09)
    if (res.why && !list(r.ahead).length) return { ...res, text: 'Queued: the agent is still starting, and the round goes by itself once it is up' };
    const when = `sends when ${who} is idle${c.error === 'waiting' ? ` (it waits for you${c.detail ? ': ' + c.detail : ''})` : ''}`, ahead = list(r.ahead);
    const waits = c.error === 'waiting' ? who : ahead.length ? waiting : '';
    if (waits && key && r.round) {
      const rounds = gateRounds([...ahead.map(n => list(queued).find(q => q && q.n === n) || { n }), { n: r.round, feedback: r.feedback }]);
      if (rounds.length === ahead.length + 1) {
        return { ...res, sendNow: false, answer: answerText(rounds), rounds, text: `Queued${ahead.length ? ` after ${roundsText(ahead)}` : ''}: ${gateText(waits, c.error === 'waiting' ? c.detail : '', rounds)}` };
      }
    }
    if (ahead.length) return { ...res, text: `Queued after ${roundsText(ahead)}: ${when}` };
    if (!c.error || c.error === 'busy' || c.error === 'waiting' || c.error === 'queued') return { ...res, text: `Queued: ${when}` };
    return { ...res, text: `Queued, but ${conflictText(c, key)}` };
  }

  // submitOutcome reads POST /api/reviews/submit's answer, or a refusal's body with its HTTP status:
  // {ok, text, session, prompt, retry, copy, queued, sendNow, confirm, warn}, retry, copy and sendNow
  // being what the dialog offers then, warn what went wrong after the round went out (the ticket not
  // updated, or the prompt's Enter not sent). A round queued went well: it reaches the agent once it
  // can take it (queuedOutcome). confirm asks about an approval held back while rounds have not
  // reached the agent, to send again with force. An approval that met a claude outside Workbench is
  // recorded, its prompt to paste there; one outside a ticket tells no session anything: recorded, its
  // comments resolved, it is done. A partial approval, of scope, says what it approves, repoName
  // naming a repo. round is the round asking for changes the dialog sent; a round queued ahead of it,
  // which went first instead, is named. waiting and queued are queuedOutcome's: the ticket's session
  // the board shows waiting for an answer, and the review's rounds queued before this one.
  function submitOutcome(j, status = 200, { key = '', error = '', verdict = '', scope = null, repoName = r => r, round = 0, waiting = '', queued = [], helpers = [] } = {}) {
    const r = j || {}, prompt = typeof r.prompt === 'string' ? r.prompt : '';
    const none = { queued: false, sendNow: false, confirm: false, warn: false };
    if (r.queued) return queuedOutcome(r, key, prompt, { waiting, queued, verdict, helpers });
    const c = r.conflict || (status === 409 && r.error ? r : null);
    if (c && c.error === 'undelivered') {
      const ns = list(r.pending), t = roundsText(ns);
      return { ...none, ok: false, confirm: true, text: `${t[0].toUpperCase()}${t.slice(1)} ${ns.length === 1 ? "hasn't" : "haven't"} reached the agent yet: approve anyway?`, session: '', prompt, retry: false, copy: false };
    }
    const approves = verdict === VERDICT_APPROVE && scope ? `Round ${r.round || '?'} approves ${scopeText(scope, repoName)}` : '';
    if (c && c.error === CONFLICT_EXTERNAL && verdict === VERDICT_APPROVE && r.round) {
      return { ...none, ok: true, text: `${approves || `Round ${r.round} is approved`}, not sent: ${conflictText(c, key)}`, session: c.name || '', prompt, retry: false, copy: !!prompt };
    }
    if (c) return { ...none, ok: false, text: conflictText(c, key), session: c.name || r.session || '', prompt, retry: c.error !== 'no-session' && c.error !== CONFLICT_EXTERNAL, copy: !!prompt };
    if (status >= 400 || (!status && error)) return { ...none, ok: false, text: r.error || error || 'The review could not be submitted', session: '', prompt, retry: true, copy: !!prompt };
    const session = r.session || '', sent = SENT[r.delivered] && session ? SENT[r.delivered](session) : '';
    const moved = r.status ? `; ${key || 'the ticket'} is ${statusWord(r.status)}` : '', failed = r.ok === false && r.output ? `; ${r.output}` : '';
    if (!sent && verdict === VERDICT_APPROVE && r.ok !== false) {
      const text = approves ? `${approves} and resolves ${single(scope) ? 'its' : 'their'} comments` : `Round ${r.round || '?'} is approved and its comments resolved`;
      return { ...none, ok: true, text: text + moved, session: '', prompt, retry: false, copy: false };
    }
    if (!sent) return { ...none, ok: false, text: `Round ${r.round || '?'} is recorded, but no Claude session took it${moved}`, session, prompt, retry: true, copy: !!prompt };
    const ahead = verdict === VERDICT_CHANGES && round && r.round && r.round !== round ? `Round ${r.round}, queued ahead of round ${round}` : '';
    const head = approves || ahead;
    return { ...none, ok: true, warn: !!failed, text: (head ? `${head}: ${sent[0].toLowerCase()}${sent.slice(1)}` : sent) + moved + failed, session, prompt, retry: false, copy: false };
  }

  // sentToast is what a toast says of a round that went out from the header (Send round, Send now):
  // {text, undo}. Plain words, no session id: "Round 2 sent: 13 comments", with what went wrong after
  // when something did; a round queued says when it goes, and only that one offers Undo (undo: the
  // round to take back, its comments drafts again), since a round delivered cannot be unsent. Any
  // other outcome keeps the outcome's own words. o is submitOutcome's or sendNowOutcome's, j the
  // server's answer, comments how many the round carries.
  // shown is the number the page named before the send: a round file that turned up since pushes
  // the send on (the server never overwrites one), and the toast says so.
  const renumbered = (shown, n) => (shown > 0 && n > shown ? ` (a round ${shown} file was already there)` : '');
  // sentLine is the Send round dialog's result line: the outcome's own words, led by the round the
  // send made when that is not the one the dialog named.
  const sentLine = (text, shown, n) => (renumbered(shown, n) ? `Sent as round ${n}${renumbered(shown, n)}. ${text}` : text);
  function sentToast(o, j, comments = 0, shown = 0) {
    const r = j || {}, n = r.round, k = comments ? `: ${comments.toLocaleString()} comment${comments === 1 ? '' : 's'}` : '';
    if (!o || !n) return { text: (o && o.text) || '', undo: 0 };
    if (o.queued && !o.answer) return { text: `Round ${n} queued${renumbered(shown, n)}${k}. ${o.warn ? o.text.replace(/^Queued: /, '') : 'It goes when the agent is idle'}`, undo: n };
    if (o.ok && r.delivered && r.delivered !== 'none') return { text: `${renumbered(shown, n) ? `Sent as round ${n}${renumbered(shown, n)}` : `Round ${n} sent`}${k}${r.ok === false && r.output ? `. ${r.output}` : ''}`, undo: 0 };
    return { text: o.text, undo: 0 };
  }

  // sendNowOutcome reads POST /api/reviews/deliver's answer, Send Now's, or a refusal's body with its
  // HTTP status: {ok, text, session, prompt, queued}, queued while the round stays in the queue. A
  // round queued for a claude outside Workbench goes once that claude exits: its prompt pasted there
  // would go twice. A ticket's claude waiting for an answer is handed the round, with those queued
  // after it (queued: the review's rounds queued, oldest first), by the answer it is offered (answer,
  // rounds), unless it is an approval. A round typed into a claude at work (working) runs once its
  // turn ends. A round sent says what went wrong after (output), the ticket not updated.
  function sendNowOutcome(j, status = 200, { key = '', error = '', queued = [] } = {}) {
    const r = j || {}, prompt = typeof r.prompt === 'string' ? r.prompt : '', round = `Round ${r.round || '?'}`;
    if (status === 409 && r.error === 'not-queued') return { ok: false, text: r.detail ? `${r.detail[0].toUpperCase()}${r.detail.slice(1)}` : 'No round is queued', session: '', prompt, queued: false };
    if (status >= 400 || (!status && error)) return { ok: false, text: r.error || error || 'The round could not be sent', session: '', prompt, queued: false };
    if (r.conflict) {
      const c = r.conflict, who = c.name || (key ? `${key}'s Claude session` : 'the Claude session'), why = c.detail ? ` (${c.detail})` : '';
      // the round that stayed and those queued after it, else that round alone
      const all = list(queued).filter(Boolean), at = all.findIndex(q => q.n === r.round);
      const rounds = c.error === 'waiting' && key && r.round ? gateRounds(at >= 0 ? all.slice(at) : [{ n: r.round, feedback: r.feedback }]) : [];
      if (rounds.length) {
        return { ok: false, text: `${round} stays queued: ${gateText(who, c.detail, rounds)}`, session: c.name || '', prompt, queued: true, answer: answerText(rounds), rounds };
      }
      // an agent still starting is no session id to read: it goes by itself once up (Z7-09)
      if (c.error === 'busy' && NOT_REGISTERED.test(String(c.detail || ''))) return { ok: false, text: `${round} stays queued: the agent is still starting, and it goes by itself once the agent is up`, session: c.name || '', prompt, queued: true };
      const text = c.error === 'busy' ? `${who} is working${why}: it goes once ${c.name || 'it'} is idle` : c.error === 'waiting' ? `${who} is waiting for you${why}: answer it, then it goes`
        : c.error === CONFLICT_EXTERNAL ? `${who} runs outside Workbench${why}: it goes once that claude exits` : conflictText(c, key);
      return { ok: false, text: `${round} stays queued: ${text}`, session: c.name || '', prompt, queued: true };
    }
    const session = r.session || '', moved = r.status ? `; ${key || 'the ticket'} is ${statusWord(r.status)}` : '';
    const typed = s => (r.working ? `typed into ${s} while it works: Claude Code runs it after this turn` : `sent to ${s}`);
    const how = { typed, resumed: s => `resumed ${s}`, started: s => `started ${s}` }[r.delivered];
    if (!how || !session) return { ok: false, text: `${round} reached no Claude session: paste its prompt yourself`, session: '', prompt, queued: false };
    return { ok: r.ok !== false, text: `${round} ${how(session)}${moved}${r.ok === false && r.output ? `; ${r.output}` : ''}`, session, prompt, queued: false };
  }

  // ---- Submit Review…: an approval, and the commits already on a branch it updates

  // How an approval has the agent take its changes into the commits a repo's branch has already
  // (POST /api/reviews/submit's updates, repo → mode): amend folds them into those commits and
  // force-pushes, follow-up adds a commit on top and pushes normally.
  const UPDATE_AMEND = 'amend', UPDATE_FOLLOW_UP = 'follow-up';

  // updateDefault is how an approval updates a repo's commits unless the reviewer picks otherwise, by
  // the repo's name as the Changes view names it (a nested repo by its directory's): a follow-up commit
  // in the repos the profile keeps granular commits in (granular_repos), amended in the others.
  const updateDefault = name => (list(P.get().granularRepos).includes(String(name || '').split('/').pop()) ? UPDATE_FOLLOW_UP : UPDATE_AMEND);

  // updateRepos lists the repos an approval of scope (null for everything, else {repos, files},
  // repoAt naming a file's repo) covers whose branch has commits already (ahead, of /api/changes's
  // repos) and work not committed yet: changed tracked files (dirty) or unversioned ones in its group
  // of the Changes view's groups. Given committed (GET /api/reviews's, the repos whose commit or PR the
  // ticket's ledger records), those alone: a branch made from another branch has that one's commits
  // too, which an amend would rewrite. Each comes with its name (repoName), its branch and how its
  // commits take the changes by default (updateDefault). [{repo, label, ahead, branch, mode}], by repo.
  function updateRepos({ groups = [], repos = [], scope = null, repoAt = () => '', repoName = r => r, committed = null } = {}) {
    const covered = scope ? scopeRepos(scope, repoAt) : null, ours = committed ? new Set(list(committed)) : null;
    const groupOf = new Map(list(groups).map(g => [g.repo, g])), out = [];
    for (const r of list(repos)) {
      if (!r || typeof r.path !== 'string' || !(+r.ahead > 0) || (covered && !covered.has(r.path)) || (ours && !ours.has(r.path))) continue;
      const g = groupOf.get(r.path) || {};
      if (!r.dirty && !list(g.untracked).length) continue;
      const label = repoName(r.path);
      out.push({ repo: r.path, label, ahead: +r.ahead, branch: r.branch || g.branch || '', mode: updateDefault(label) });
    }
    return out.sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
  }

  // aheadText words the commits a repo's branch has already (updateRepos's row): "2 commits on PROJ-123".
  const aheadText = u => `${plural(u.ahead, 'commit')} on ${u.branch || 'its branch'}`;

  // updateText words how an approval updates a repo's commits (updateRepos's row, mode the one picked):
  // "web: the agent amends its commit and force-pushes with --force-with-lease".
  const updateText = u => (u.mode === UPDATE_FOLLOW_UP ? `${u.label}: the agent adds a follow-up commit and pushes normally`
    : `${u.label}: the agent amends its commit${u.ahead === 1 ? '' : 's'} and force-pushes with --force-with-lease`);

  // pickedUpdates are updateRepos's rows, each with the mode the reviewer picked (picks, a Map repo →
  // mode the dialog keeps across its verdicts and scopes), else its default.
  const pickedUpdates = (rows, picks) => list(rows).map(u => ({ ...u, mode: (picks && picks.get(u.repo)) || u.mode }));

  // submitBody is what a Submit Review… dialog sends (CB.reviews.submit's fields): the verdict, the
  // summary trimmed, the scope (null for everything), force, and for an approval the updates of the
  // rows it shows (updates, pickedUpdates's), repo → mode, null when it shows none.
  function submitBody({ verdict, summary = '', scope = null, updates = [], force = false, pastHelpers = false } = {}) {
    const rows = verdict === VERDICT_APPROVE ? list(updates) : [];
    return { verdict, summary: String(summary || '').trim(), scope, updates: rows.length ? Object.fromEntries(rows.map(u => [u.repo, u.mode])) : null, force: !!force, ...(pastHelpers ? { pastHelpers: true } : {}) };
  }

  // unapproved counts the changed files of groups an approval of scope leaves not approved: those it
  // does not cover whose newest round with a scope since the last covering every file (restAfter's
  // walk, passing over the rounds from GitHub and the agents') asked for changes, or that no such round covers.
  function unapproved(st, scope, groups) {
    const rounds = list(st && st.rounds), approved = new Map();
    const files = list(groups).flatMap(g => groupFiles(g).map(f => ({ rel: f.rel, repo: g.repo })));
    const decide = (sc, ok) => { for (const f of files) if (!approved.has(f.rel) && inScope(sc, f.rel, () => f.repo)) approved.set(f.rel, ok); };
    decide(scope, true);
    for (let i = rounds.length - 1; i >= 0 && rounds[i] && (!coveringAll(rounds[i]) || passedOver(rounds[i])); i--) {
      if (rounds[i].scope && !passedOver(rounds[i])) decide(rounds[i].scope, rounds[i].verdict === VERDICT_APPROVED);
    }
    return files.filter(f => !approved.get(f.rel)).length;
  }

  // asksHere reports whether a round asking for changes (r) asks for some in what scope covers: it
  // covers everything or leaves the code out (a round of the plan may replan and rebuild, one of the
  // captures changes code), a changed file of groups both cover, or one of the comments it sent.
  const asksHere = (st, r, scope, groups, repoAt) => !r.scope || leavesCode(r.scope)
    || list(groups).some(g => groupFiles(g).some(f => inScope(r.scope, f.rel, repoAt) && inScope(scope, f.rel, repoAt)))
    || list(st && st.comments).some(c => c && c.round === r.n && covers(scope, c, repoAt));

  // approvalLines words what an approval of scope does, for the Submit Review… dialog's plan: [{text,
  // warn}]. In a ticket workspace (ticket), a partial approval, of a scope: what the agent commits and
  // the files the reviewer keeps reviewing (restAfter of groups); that the ticket stays in review until
  // an approval of everything, or, once every changed file is approved, to approve everything instead;
  // the open comments it resolves there; the rounds queued that ask for changes there, which the agent
  // makes first and then commits with it, unreviewed; and the other rounds queued it goes after. A
  // scope covering nothing asks for files. An approval of everything: the comments it resolves, those
  // on the plan, the QA reports and the hand-off and captures among them, and the rounds queued,
  // which it takes off the queue when one of them asks for changes (the server holds it back until
  // the reviewer agrees), else goes after. Then how each repo's commits take the changes (updates:
  // updateRepos's rows, each with the mode picked), and the reviewer's edits, which go in the
  // commits. Outside a ticket no agent is told anything: the comments it resolves, and the rounds
  // queued an approval of everything takes off the queue. repoAt names a file's repo, repoName a repo.
  function approvalLines(st, { scope = null, groups = [], repoAt = () => '', repoName = r => r, updates = [], ticket = true } = {}) {
    const p = submitPlan(st, { scope, repoAt, approve: true }), queued = queuedRounds(st), out = [];
    const line = (text, warn = false) => out.push({ text, warn });
    const them = n => (n === 1 ? 'it' : 'them');
    const goesAfter = ns => line(`${capital(roundsText(ns))} ${ns.length === 1 ? 'is' : 'are'} queued: this approval goes after ${them(ns.length)}.`);
    // stillOpen names the open and the outdated apart, so the open count is the scope chip's (Z7-08)
    const stillOpen = (open, outdated) => (open ? `${plural(open, 'comment')} ${open === 1 ? 'is' : 'are'} still open${outdated ? ` and ${outdated.toLocaleString()} outdated` : ''}`
      : `${plural(outdated, 'outdated comment')} ${outdated === 1 ? 'is' : 'are'} still unresolved`);
    const resolved = (open, outdated = 0) => { if (open + outdated) line(`${andList([open ? plural(open, 'open comment') : '', outdated ? plural(outdated, 'outdated comment') : ''].filter(Boolean))} here: approving resolves ${them(open + outdated)}.`, true); };
    if (scope && !scopeRepos(scope, repoAt).size) return [{ text: 'Pick the files this approval covers.', warn: false }];
    if (!scope) {
      const unresolved = p.open + p.outdated, open = list(st && st.comments).filter(isOpen);
      const byKind = [[KIND_PLAN, 'on the plan'], [KIND_REPORTS, 'on the QA reports and the hand-off'], [KIND_MEDIA, 'on captures']]
        .map(([k, words]) => [open.filter(c => commentKind(c) === k).length, words]).filter(([n]) => n).map(([n, words]) => `${n.toLocaleString()} ${words}`);
      if (unresolved) line(`${capital(stillOpen(p.open, p.outdated))}${byKind.length ? `, ${andList(byKind)}` : ''}: approving resolves ${them(unresolved)}.`, true);
      if (queued.some(r => r.verdict === VERDICT_CHANGES)) line(`${queuedText(p.queued)}, not sent to the agent yet: approving takes ${them(p.queued.length)} off the queue.`, true);
      else if (ticket && p.queued.length) goesAfter(p.queued);
    } else if (!ticket) {
      resolved(p.open, p.outdated);
    } else {
      const repos = scopeRepos(scope, repoAt), rest = restAfter(st, scope, groups), own = submitPlan(st, { scope, repoAt });
      line(`The agent commits ${scopeText(scope, repoName)} and opens or updates ${single(scope) ? 'its' : 'their'} draft PR${repos.size > 1 ? 's' : ''}`
        + `${rest.length ? `; you keep reviewing ${restText(rest, repoName)}` : ''}.`);
      if (unapproved(st, scope, groups)) line(P.text('ui.approve_partial_note'));
      else line(P.text('ui.approve_finish_note'), true);
      resolved(own.open, own.outdated);
      const asks = queued.filter(r => r.verdict === VERDICT_CHANGES && asksHere(st, r, scope, groups, repoAt)), after = queued.filter(r => !asks.includes(r));
      if (asks.length) {
        line(`${capital(roundsText(asks.map(r => r.n)))} ${asks.length === 1 ? 'asks for changes here and is' : 'ask for changes here and are'} queued: `
          + 'the agent makes them first, then commits them with this approval, unreviewed.', true);
      }
      if (after.length) goesAfter(after.map(r => r.n));
    }
    if (!ticket) {
      line('Outside a ticket, approving records the round and resolves its comments; no agent is told.');
      return out;
    }
    for (const u of list(updates)) line(updateText(u) + '.');
    if (p.edited.length) line(`Your edits to ${filesText(p.edited)} go in the commit${new Set(p.edited.map(f => repoAt(f))).size > 1 ? 's' : ''}.`);
    return out;
  }

  // ---- the review bars

  // submitButton is what a review bar's Submit Review… shows (the Changes view's, the Plan tab's, the
  // Artifacts tab's, the lightbox's rail): a badge of the new comments of every kind (drafts, and
  // outdated ones never sent), the primary button while there are any, and its title: what they are
  // by kind, the comments sent before and still open going again (but those of a round still queued,
  // which go with it), else what the dialog does. key names the ticket. {badge, primary, title}.
  function submitButton(state, key = '') {
    const st = state || {}, n = Math.max(1, st.round || 1), queued = queuedRounds(st).map(r => r.n), cs = list(st.comments);
    const fresh = cs.filter(isNew), sent = cs.filter(c => c && c.status === 'submitted' && c.round && !queued.includes(c.round));
    const them = x => (x === 1 ? 'it' : 'them'), whose = key ? `${key}'s review` : 'the review';
    const still = sent.length ? `${plural(sent.length, 'comment')} sent with ${roundsText([...new Set(sent.map(c => c.round))].sort((a, b) => a - b))} ${sent.length === 1 ? 'is' : 'are'} still open` : '';
    let title = 'Send round…: request changes, or approve';
    if (fresh.length) {
      const byKind = KINDS.map(k => [k, fresh.filter(c => commentKind(c) === k).length]).filter(([, x]) => x).map(([k, x]) => `${x.toLocaleString()} ${KIND_ON[k]}`);
      title = `Send your ${plural(fresh.length, 'draft comment')} in round ${n} of ${whose}: ${byKind.join(', ')} (Send round… opens on ${them(fresh.length)})`
        + (still ? `; ${still} and go${sent.length === 1 ? 'es' : ''} again with ${them(fresh.length)}` : '');
    } else if (still) title = `${still}: Send round… sends ${them(sent.length)} again as round ${n}`;
    return { badge: fresh.length, primary: fresh.length > 0, title };
  }

  // sendNowTitle is a review bar's Send Now title, for the oldest queued round: it goes now; or, while
  // the ticket's session (waiting, its name) waits for an answer, which nothing types into, the answer
  // that hands it the rounds queued (gateRounds: but an approval). '' with none queued.
  function sendNowTitle(state, key = '', waiting = '') {
    const queued = queuedRounds(state), q = queued[0], rounds = gateRounds(queued);
    if (!q) return '';
    if (waiting && key && rounds.length) {
      const ns = rounds.map(r => r.n);
      return `${waiting} waits for your answer, and Send Now cannot type into it: answer it with "${answerText(rounds)}" to hand it ${roundsText(ns)} now; else ${roundsText(ns)} go${ns.length === 1 ? 'es' : ''} once it is idle.`;
    }
    return `Send round ${q.n} to the agent now, without waiting for its terminal to be idle and quiet`;
  }

  // ---- Submit to GitHub…: a review space's drafts as reviews of others' PRs

  // The events of a review on GitHub, as POST /api/reviews/github takes them, with their words; and
  // what GitHub refuses on the user's own PR, as ghwrite.go's ghReviewWords has it.
  const GH_COMMENT = 'comment', GH_APPROVE = 'approve', GH_REQUEST_CHANGES = 'request_changes';
  const GH_EVENTS = [[GH_COMMENT, 'Comment'], [GH_APPROVE, 'Approve'], [GH_REQUEST_CHANGES, 'Request changes']];
  const GH_OWN = { [GH_APPROVE]: 'approve', [GH_REQUEST_CHANGES]: 'request changes on' };

  // githubRef names a PR of a review space as GitHub does: OWNER/NAME#N.
  const githubRef = pr => `${String((pr && pr.repo) || '')}#${(pr && pr.number) || ''}`;

  // isGitHubDraft reports whether a comment is a draft Submit to GitHub… posts: on lines of code, never
  // sent, not outdated.
  const isGitHubDraft = c => isLines(c) && c.status === 'draft' && !c.round;

  // githubGroups groups a review space's drafts by PR (prs, its marker's, in their order: {url, repo,
  // number, title, dir}), a draft going to the PR whose folder holds its file: {groups: [{url, ref,
  // title, dir, drafts}], other}, every PR a group (a PR without drafts may still be approved), its
  // drafts by file and line; other the drafts no PR takes, on captures, documents or files of no PR's
  // folder.
  function githubGroups(comments, prs) {
    const groups = list(prs).filter(p => p && p.url && p.dir).map(p => ({ url: p.url, ref: githubRef(p), title: String(p.title || ''), dir: String(p.dir), drafts: [] }));
    const other = [];
    for (const c of list(comments)) {
      if (!c || c.status !== 'draft' || c.round) continue;
      const g = isGitHubDraft(c) ? groups.find(x => String(c.file || '').startsWith(x.dir + '/')) : null;
      if (g) g.drafts.push(c); else other.push(c);
    }
    for (const g of groups) g.drafts.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.side === b.side ? 0 : a.side === 'new' ? -1 : 1) || a.start - b.start);
    return { groups, other };
  }

  // githubStart is what the dialog starts with: every draft ticked but those left out in the Comments
  // pane (out), each PR's event a comment and its body empty. {picked: Set of ids, events: Map url →
  // event, bodies: Map url → text}.
  function githubStart(groups) {
    return { picked: new Set(list(groups).flatMap(g => g.drafts.filter(c => !c.out).map(c => c.id))), events: new Map(list(groups).map(g => [g.url, GH_COMMENT])), bodies: new Map(list(groups).map(g => [g.url, ''])) };
  }

  // githubEvents are a PR's choices of event, {value, label, disabled, title}: on the user's own PR
  // (own), approving and requesting changes are off, as GitHub refuses them.
  function githubEvents(own = false) {
    return GH_EVENTS.map(([value, label]) => {
      const off = !!own && !!GH_OWN[value];
      return { value, label, disabled: off, title: off ? `GitHub does not let you ${GH_OWN[value]} your own pull request` : '' };
    });
  }

  // githubPRPlan is what a PR's review does with the choices made (choice, githubStart's) and what GET
  // /api/reviews/github planned for it (plan, null while unread): {going, ticked, inline, folded,
  // why}. It goes with drafts ticked, or an event other than a comment, or a body; inline and folded
  // count the drafts ticked that go on the diff and into the body (null while the plan is unread, all
  // inline where the plan names none); why says what keeps it from going: GitHub not read or the PR
  // closed, its head moved since the space took it, an approval or a request for changes on your own
  // PR, a comment or a request for changes with neither words nor drafts, a request for changes with
  // drafts and no words (GitHub needs a summary to request changes). An empty summary is no body: the
  // drafts and the event post alone.
  function githubPRPlan(group, choice, plan = null) {
    const g = group || { drafts: [] }, ch = choice || {}, picked = ch.picked || new Set();
    const ticked = list(g.drafts).filter(c => picked.has(c.id)).map(c => c.id);
    const event = (ch.events && ch.events.get(g.url)) || GH_COMMENT, body = String((ch.bodies && ch.bodies.get(g.url)) || '').trim();
    const going = ticked.length > 0 || event !== GH_COMMENT || !!body;
    const folds = new Set(list(plan && plan.folded));
    const folded = plan ? ticked.filter(id => folds.has(id)).length : null, inline = plan ? ticked.length - folded : null;
    let why = '';
    if (going && plan && plan.error) why = plan.error;
    else if (going && plan && plan.moved) why = `Its head moved since this space took it (${String(plan.head || '').slice(0, 7)}, now ${String(plan.moved).slice(0, 7)}): bring it up to date first`;
    else if (going && plan && plan.own && GH_OWN[event]) why = `GitHub does not let you ${GH_OWN[event]} your own pull request`;
    else if (going && event !== GH_APPROVE && !body && !ticked.length) why = 'Write a few words: a review that comments or requests changes needs words or comments';
    else if (going && event === GH_REQUEST_CHANGES && !body) why = 'Request changes needs a summary on GitHub';
    return { going, ticked, event, body, inline, folded, why };
  }

  // githubCountText words what a PR's review carries: its drafts inline and folded into its body, or
  // that GitHub is being read for it.
  function githubCountText(p) {
    if (!p || !p.going) return 'Left out: tick drafts, pick an event or write a few words';
    if (!p.ticked.length) return 'No drafts: the review alone';
    if (p.inline == null) return `${plural(p.ticked.length, 'draft')}: reading the diff on GitHub…`;
    const parts = [];
    if (p.inline) parts.push(`${p.inline.toLocaleString()} inline`);
    if (p.folded) parts.push(`${p.folded.toLocaleString()} outside the diff, folded into the body`);
    return parts.join(' · ');
  }

  // githubBody is what Submit to GitHub… posts (POST /api/reviews/github, the workspace aside): the
  // drafts ticked of the PRs going without a why, and a review of each: {ids, reviews: [{url, event,
  // body}]}, plans by PR address (GET /api/reviews/github's).
  function githubBody(groups, choice, plans = new Map()) {
    const ids = [], reviews = [];
    for (const g of list(groups)) {
      const p = githubPRPlan(g, choice, plans.get(g.url) || null);
      if (!p.going || p.why) continue;
      ids.push(...p.ticked);
      reviews.push({ url: g.url, event: p.event, body: p.body });
    }
    return { ids, reviews };
  }

  // githubOutcomes reads POST /api/reviews/github's answer, or its refusal with its status: a toast
  // per PR, {url, ok, text}, refs naming each PR by address; one {ok: false, text} for a refusal of the
  // whole, unknown where the request got no answer, which may have posted all the same.
  function githubOutcomes(j, status, { error = '', refs = new Map() } = {}) {
    if (status !== 200 || !j) {
      if (!status) return [{ ok: false, unknown: true, url: '', text: `Workbench did not answer (${error || 'no answer'}): the reviews may have been posted all the same; look on GitHub` }];
      return [{ ok: false, url: '', text: String((j && j.error) || error || `HTTP ${status}`) }];
    }
    const done = { [GH_APPROVE]: 'Approved', [GH_REQUEST_CHANGES]: 'Requested changes on', [GH_COMMENT]: 'Reviewed' };
    return list(j.results).map(r => {
      const name = refs.get(r.url) || r.url;
      if (!r.ok) return { ok: false, url: r.url, text: `${name}: ${r.error || 'not posted'}` };
      const parts = [];
      if (r.posted) parts.push(`${plural(r.posted, 'comment')} inline`);
      if (r.folded) parts.push(`${r.folded.toLocaleString()} in its body`);
      return { ok: true, url: r.url, reviewURL: r.review_url || r.url, text: `${done[r.event] || done[GH_COMMENT]} ${name}${parts.length ? `: ${parts.join(', ')}` : ''}` };
    });
  }

  // githubButton is what the Changes view's review bar shows in a review space, Submit to GitHub… in
  // place of Submit Review…: a badge of the drafts on the space's PRs, primary while there are any,
  // its title saying what it does. {label, badge, primary, title}.
  function githubButton(state, prs) {
    const { groups } = githubGroups(state && state.comments, prs), n = groups.reduce((x, g) => x + g.drafts.length, 0);
    const on = groups.filter(g => g.drafts.length).map(g => g.ref);
    return { label: 'Submit to GitHub…', badge: n, primary: n > 0,
      title: n ? `Post your ${plural(n, 'draft comment')} to GitHub as a review of ${on.length === 1 ? on[0] : `each of ${on.length} pull requests`} (asks first: pick the drafts, the event and the words)`
        : 'Submit to GitHub…: review the space\'s pull requests on GitHub, approve or request changes' };
  }

  // ---- Reword…: a draft's words rewritten by Claude (POST /api/reviews/comments/reword)

  // REWORD_PRESETS are the ways Reword… offers at a click, each with the instruction the route is
  // sent; REWORD_MAX is the most bytes an instruction may have, as the server takes it.
  const REWORD_PRESETS = [
    { id: 'shorter', label: 'Shorter', instruction: 'Make it shorter: keep the point and what to change, cut the rest.' },
    { id: 'softer', label: 'Softer', instruction: 'Make it softer: friendlier and less absolute, the same point and the same ask.' },
    { id: 'direct', label: 'More direct', instruction: 'Make it more direct: say what is wrong and what to do about it, without hedging.' },
    { id: 'question', label: 'As a question', instruction: 'Turn it into a question to the author that makes the same point.' },
    { id: 'voice', label: 'In my voice (plain, no AI tone)', instruction: 'Rewrite it in my voice: plain and brief, as a colleague would type it, with no AI tone: no filler, no flattery, no headings or bullet lists it does not need.' },
  ];
  const REWORD_MAX = 1024;
  const utf8Bytes = s => new TextEncoder().encode(s).length;

  // rewordable reports whether Reword… is offered on a comment: a draft on lines of code, never sent
  // nor posted to GitHub. agentDrafts are those an agent wrote, which Reword Reviewer Drafts… takes.
  const rewordable = c => isLines(c) && c.status === 'draft' && !c.round && !c.github;
  const agentDrafts = comments => list(comments).filter(c => c && rewordable(c) && !!authorOf(c));

  // rewordAsk is what Reword… sends for a preset (its id, or none) and the words typed: {instruction,
  // label}, the preset's instruction and the words on a line of their own, the label naming them for
  // the card; or {error} for neither, or more than REWORD_MAX bytes.
  function rewordAsk(presetId, text) {
    const p = REWORD_PRESETS.find(x => x.id === presetId), words = String(text || '').trim();
    const instruction = [p ? p.instruction : '', words].filter(Boolean).join('\n');
    if (!instruction) return { error: 'Pick a way to reword it, or say how' };
    const bytes = utf8Bytes(instruction);
    if (bytes > REWORD_MAX) return { error: `That is ${bytes.toLocaleString()} bytes to say how: at most ${REWORD_MAX.toLocaleString()}` };
    const said = words.length > 40 ? `“${words.slice(0, 39).trimEnd()}…”` : `“${words}”`;
    return { instruction, label: p && words ? `${p.label}, ${said}` : p ? p.label : said };
  }

  // A draft's rewording, as the page stages it: {state: 'running', 'ready' or 'failed', label, from
  // (the body it rewords), text (ready), error (failed)}. stagedFresh reports whether a proposal still
  // fits its comment: the comment's words are those it reworded; stageSig is what a card shows of it,
  // which redraws the card as it changes.
  const stagedFresh = (s, c) => !!s && !!c && s.from === c.body;

  // A rewording is a job of the activity store (bg-work round 8): REWORD_JOB its name, rewordRef its
  // place's ref, a draft's workspace and id. rewordStage is what a draft shows of its rewording's
  // record r: running (queued too), its label; ready, done with its proposal ({label, from, text});
  // failed, why; null for none, or one stopped. rid is the record's id.
  const REWORD_JOB = 'review.reword';
  const rewordRef = (ws, id) => `${ws}#${id}`;
  function rewordStage(r) {
    if (!r || r.kind !== 'job' || !r.job || r.job.name !== REWORD_JOB) return null;
    if (['queued', 'running', 'waiting'].includes(r.state)) return { state: 'running', label: String(r.also || ''), rid: r.id };
    if (r.state === 'failed') return { state: 'failed', label: String(r.also || ''), error: String(r.text || '').replace(/^Not reworded: /, ''), rid: r.id };
    const p = r.state === 'done' && r.job.result;
    if (!p || typeof p.text !== 'string') return null;
    return { state: 'ready', label: String(p.label || ''), from: String(p.from || ''), text: p.text, rid: r.id };
  }
  // rewordStages are the stages of a workspace's drafts from the store's records, by draft id: each
  // its newest record's, those in gone (records taken here already: accepted, opened, dropped) left out.
  function rewordStages(records, ws, gone = new Set()) {
    const out = new Map(), at = new Map(), pre = `${ws}#`;
    for (const r of list(records)) {
      const ref = r && r.place && r.place.ref;
      if (!r || !r.job || r.job.name !== REWORD_JOB || r.place.view !== 'comment' || !String(ref || '').startsWith(pre) || gone.has(r.id)) continue;
      const id = ref.slice(pre.length);
      if (at.has(id) && at.get(id) > (r.at || 0)) continue;
      at.set(id, r.at || 0);
      const s = rewordStage(r);
      if (s) out.set(id, s); else out.delete(id);
    }
    return out;
  }
  const stageSig = s => (s ? [s.state, s.label, String(s.text || '').length, s.error || ''].join(':') : '');

  // rewordCounts counts a workspace's rewordings by state; rewordText says them, as Reword Reviewer
  // Drafts… shows them: "2 ready · 1 rewording · 1 failed", '' for none.
  function rewordCounts(staged) {
    const n = { running: 0, ready: 0, failed: 0 };
    for (const s of list(staged)) if (s && s.state in n) n[s.state]++;
    return n;
  }
  const rewordText = n => [n.ready && `${n.ready.toLocaleString()} ready`, n.running && `${n.running.toLocaleString()} rewording`, n.failed && `${n.failed.toLocaleString()} failed`].filter(Boolean).join(' · ');

  // eachLimited runs fn on each item, at most limit at once, in their order; it resolves once all
  // are done, with what each resolved to (null for one that threw).
  async function eachLimited(items, limit, fn) {
    const all = list(items), out = new Array(all.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < all.length) {
        const i = next++;
        try { out[i] = await fn(all[i], i); } catch { out[i] = null; }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, all.length)) }, worker));
    return out;
  }

  // ---- keys

  // reviewKey names the review tab action a keydown runs, or null: X/Y toggle the reviewed mark of
  // the change at the caret (Shift: the whole file), U the unreviewed-only filter, D the old code, C
  // comments on the lines selected or the change at the caret, F7/Shift+F7 and Alt+Down/Up the
  // next/previous difference, Ctrl+Cmd+Right (Ctrl+Alt+Right) reverts the change, Cmd+Down (or F4)
  // jumps to the source, Cmd+Z undoes the last revert, Cmd+0 resets the font size, Shift+F10 opens
  // the menu. Letters also work with Alt, as in editable editors; they match on e.code, which
  // macOS's Option key leaves alone. ctx: the tab's mode ('review', or 'edit' while the current
  // version is edited in it), typing (the key goes to the text being edited there) and mac. Where
  // keys type, the letters take Alt (C too) and only the revert key the platform shows reverts
  // (macOS moves by word part on Ctrl+Alt+Right); while editing, Cmd+Z is the editor's undo.
  function reviewKey(e, { mode = 'review', typing = false, mac = false } = {}) {
    const mod = (e.metaKey ? 1 : 0) + (e.ctrlKey ? 1 : 0), alt = !!e.altKey, shift = !!e.shiftKey;
    const letter = !mod && (alt || !typing);
    if (letter && (e.code === 'KeyX' || e.code === 'KeyY')) return shift ? 'toggleFile' : 'toggle';
    if (letter && !shift && e.code === 'KeyU') return 'filter';
    if (letter && !shift && e.code === 'KeyD') return 'oldCode';
    if (!mod && alt === typing && !shift && e.code === 'KeyC') return 'comment';
    if (!mod && !alt && e.key === 'F7') return shift ? 'prev' : 'next';
    if (!mod && alt && !shift && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) return e.key === 'ArrowDown' ? 'next' : 'prev';
    if (e.ctrlKey && !shift && e.key === 'ArrowRight' && (!typing ? e.metaKey || alt : mac ? e.metaKey && !alt : alt && !e.metaKey)) return 'revert';
    if (mod === 1 && !alt && !shift && e.key === 'ArrowDown') return 'jump';
    if (!mod && !alt && !shift && e.key === 'F4') return 'jump';
    if (mode !== 'edit' && mod === 1 && !alt && !shift && e.code === 'KeyZ') return 'undo';
    if (mod === 1 && !alt && !shift && e.code === 'Digit0') return 'zoomReset';
    if (!mod && !alt && shift && e.key === 'F10') return 'menu';
    return null;
  }

  // modeKey names the mode a keydown switches the review tab to, '' for none: E or Enter edits the
  // current version in the tab (from the base side too; in the text being edited they type), Esc
  // goes back to reviewing. None while something else takes the key (taken: a Monaco widget, a
  // comment's box, a menu, a dialog or a button has it), with a modifier, or while an IME composes.
  function modeKey(e, { mode = 'review', typing = false, taken = false } = {}) {
    if (taken || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return '';
    if (e.key === 'Escape') return mode === 'edit' ? 'review' : '';
    return !typing && (e.code === 'KeyE' || e.key === 'Enter') ? 'edit' : '';
  }

  // editRefusal says why the current version cannot be edited in the tab, '' when it can: view is
  // viewOf's (or the loading one), file the working file's {writable, reason} (null while it is not
  // loaded), name its name.
  function editRefusal(view, file, name = 'The file') {
    const v = view || {};
    if (v.kind === 'loading') return `${name} is still loading`;
    if (v.kind === 'deleted' || v.deleted) return `${name} is deleted: there is no current version to edit`;
    if (v.kind === 'binary') return v.large ? `${name} is too large to edit here` : `${name} is binary: there is no text to edit`;
    if (v.right !== 'file' || !file) return `${name} has no current version to edit`;
    if (!file.writable) return file.reason ? `Read-only: ${file.reason}` : `${name} is read-only`;
    return '';
  }

  const KBD = {
    toggle: ['X', 'X'], toggleFile: ['⇧X', 'Shift+X'], filter: ['U', 'U'], oldCode: ['D', 'D'], comment: ['C', 'C'], next: ['F7', 'F7'], prev: ['⇧F7', 'Shift+F7'],
    revert: ['⌃⌘→', 'Ctrl+Alt+→'], jump: ['⌘↓', 'Ctrl+↓'], undo: ['⌘Z', 'Ctrl+Z'], zoomReset: ['⌘0', 'Ctrl+0'], menu: ['⇧F10', 'Shift+F10'],
    edit: ['E', 'E'], review: ['Esc', 'Esc'],
  };
  // While editing, the letters take Alt and Cmd+Z undoes typing, not the last revert
  const KBD_EDIT = { toggle: ['⌥X', 'Alt+X'], toggleFile: ['⌥⇧X', 'Alt+Shift+X'], filter: ['⌥U', 'Alt+U'], oldCode: ['⌥D', 'Alt+D'], comment: ['⌥C', 'Alt+C'], undo: ['', ''] };
  // kbd is an action's key as the menu and the tooltips show it, in the tab's mode.
  const kbd = (action, mac, mode = 'review') => { const k = (mode === 'edit' && KBD_EDIT[action]) || KBD[action]; return k ? k[mac ? 0 : 1] : ''; };

  return { helpersLabel, helpersWait, heldText, helperRan, helperQuiet, QUIET_MIN, anywayLine, anywayHeld, helperRows, CONFLICT_HELPERS, blockedWhy, NOT_HANDED_OFF, handoffAsk,
    spanOf, kindOf, anchorLine, spanAt, stepSpan, firstSpan, mapLine, anchors, revertedLines, runSpans, touches, mapRuns, spanStates, counts,
    countText, countShort, changeSet, fileText, stepFile, pendingFile, viewOf, eolName, sizeText, banners, baseHeader, reviewKey, modeKey, editRefusal, kbd,
    commentSide, diffSide, spanLines, changeTarget, changeRef, selectionLines, lineLabel, spanHeader, hunkText, unifiedDiff, runSpan, runAt, runDiff,
    editorTarget, statusLabel, AGENT_NAME, authorOf, authorLabel, isOpen, isDraft, isNew, fileComments, zoneAfter, commentCounts, kindsText, barText, pendingRound, nextRound, commentMarks, markerHover,
    reviewStart, mergeComment, dropComment, submitPlan, planText, filesText, conflictText, submitOutcome, sendNowOutcome, repoOf, inScope, covers, namesFiles, leavesCode,
    reviewFoot, approvedToast, stranded, START_LABEL, roundOpener, sameScope, ROUND_PHASES, DELIVERED, roundPhase, latestRound, agentOf, sentToast, renumbered, sentLine, queuedRounds, queuedWhy, queuedText, roundsText, againText, roundsTip, scopeChoices, scopeStart, shippedOf, SHIPPED_WHY, mergedNote, PICK_VERDICT, startVerdict, approveWait, scopeOnVerdict, scopeOf, scopeText, leftOutText,
    CODE_LEFT_OUT, restAfter, restText, repoProgress, VERDICT_CHANGES, VERDICT_APPROVED, VERDICT_APPROVE, COVERS_ALL, COVERS_REPO, COVERS_FILES, UPDATE_AMEND,
    UPDATE_FOLLOW_UP, updateDefault, updateRepos, aheadText, updateText, pickedUpdates, submitBody, approvalLines, gateRounds, answerText, answerCopied, holdText, sendingText, startedFor, sendNowWhy, rewordFailText, undoneText, startingWhy, foldedLine, sendTitle, approveTitle, countNote, goesText,
    submitButton, sendNowTitle, MEDIA, MEDIA_WORDS, isMedia, spotPixels, clockText, spotLabel, frameLabel, mediaPlace, DOC, isDoc, isLines, KIND_PLAN, KIND_CODE,
    KIND_MEDIA, KIND_REPORTS, KINDS, KIND_WORDS, KIND_ON, PLAN_WORDS, CODE_WORDS, REPORTS_WORDS, commentKind, docPlace, docLabel,
    GH_COMMENT, GH_APPROVE, GH_REQUEST_CHANGES, githubRef, isGitHubDraft, githubGroups, githubStart, githubEvents, githubPRPlan, githubCountText,
    githubBody, githubOutcomes, githubButton, REWORD_PRESETS, REWORD_MAX, rewordable, agentDrafts, rewordAsk, stagedFresh, stageSig, rewordCounts,
    REWORD_JOB, rewordRef, rewordStage, rewordStages,
    rewordText, eachLimited,
  };
})();

if (typeof module !== 'undefined') module.exports = { changeStops, nextStop, nextInFile, stopIndexAt, fileReview, markKeys, changeAtLine, reviewutil };
