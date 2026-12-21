'use strict';
// stackstatus.js: pure helpers of the Stacks tab (stacks.js), the groups of a ticket's stack
// (<spaces>/<KEY>-stack/G1..Gn, GET /api/stacks) in the right panel: where each group is at
// (groupState) from its PRs and their details (GET /api/prs), the tab's head (summaryText), the chain
// the groups draw as from the group each one's PRs are based on (chainOf), a group's PR chips and local
// facts, and the Split Off dialog's words: the no-ticket key it suggests (suggestKey), the keys it
// takes (keyKind), the ledger tickets its search finds (ticketMatches), what it will do (splitPlan),
// the request it sends (splitBody) and how that went (splitOutcome). No DOM or stacks.js state, so the
// node tests load it; the browser sees it as the global stackstatus.

const stackstatus = (() => {
  const du = typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js');

  const SHORTCUT = 'Alt+5';     // shows and hides the Stacks tab (stacks.js's chord)
  const PRS_PER_ASK = 20;       // PRs one GET /api/prs names, as prs.js asks
  const MATCHES_MAX = 8;        // ledger tickets the Split Off search lists
  const CHAIN_INDENT_MAX = 4;   // levels of the chain a card indents, deeper ones drawn at the last
  const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
  const NT_KEY = /^nt-[a-z0-9]+(-[a-z0-9]+)*$/;
  const SPLIT_TYPE = 'Task';    // the issue type a Split Off's new Jira issue gets

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const dirOf = p => { const s = str(p); return s.includes('/') ? s.slice(0, s.lastIndexOf('/')) : ''; };
  const andList = ws => (ws.length < 2 ? ws.join('') : `${ws.slice(0, -1).join(', ')} and ${ws[ws.length - 1]}`);

  // STATES are the states a group can be at, each {id, label, tone, open, attention}: open while it
  // has a pull request open, attention when it needs the user before it can move on.
  const STATES = {
    merged: { label: 'Merged', tone: 'merged', open: false, attention: false },
    closed: { label: 'Closed', tone: 'closed', open: false, attention: false },
    retarget: { label: 'Needs retarget', tone: 'warn', open: true, attention: true },
    ci: { label: 'CI failing', tone: 'bad', open: true, attention: true },
    changes: { label: 'Changes requested', tone: 'bad', open: true, attention: true },
    draft: { label: 'Draft', tone: 'draft', open: true, attention: false },
    approved: { label: 'Approved', tone: 'ok', open: true, attention: false },
    review: { label: 'In review', tone: 'open', open: true, attention: false },
    nopr: { label: 'No PR', tone: 'dim', open: false, attention: false },
    local: { label: 'Local only', tone: 'dim', open: false, attention: false },
  };
  const stateOf = id => ({ id, ...STATES[id] });

  // detailOf is what GET /api/prs read of a PR (details: a Map or an object by address; a row that
  // failed, {error}, counts as none), else null.
  function detailOf(details, url) {
    const d = !details ? null : details instanceof Map ? details.get(url) : details[url];
    const row = d && d.row !== undefined ? d.row : d; // prs.js keeps {row, at, error}
    return row && !row.error ? row : null;
  }

  // prsOf are a group's PRs as the tab sees them: GET /api/stacks' facts, its state and draft taken
  // from GitHub's details where read (fresher), with the details' checks and review decision.
  function prsOf(group, details) {
    return list(group && group.prs).filter(p => p && p.url).map(p => {
      const d = detailOf(details, p.url);
      return { ...p, state: str((d && d.state) || p.state).toUpperCase(), draft: d ? !!d.draft : !!p.draft, checks: str(d && d.checks), reviewDecision: str(d && d.reviewDecision), title: str((d && d.title) || p.title) };
    });
  }

  // groupState is where a group is at, one of STATES, in this precedence (onMerged: the branch its PRs
  // are based on, a group's of the stack (on) or another (onBranch), merged):
  //  1. no PR: Local only while none of its repos has an upstream (the branch was never pushed),
  //     else No PR;
  //  2. every PR merged: Merged; none open (some closed unmerged): Closed;
  //  3. with a PR open, judged on the open ones: Needs retarget when the branch it is based on merged
  //     (onMerged), then CI failing when any one's checks are red, then Changes requested when any
  //     one's review decision asks for changes, then Draft when every one is a draft, then Approved
  //     when every one is approved, else In review.
  // An attention state outranks Draft: a draft whose base merged or whose CI fails still needs work.
  function groupState(group, details) {
    const prs = prsOf(group, details);
    if (!prs.length) return stateOf(list(group && group.repos).some(r => r && r.upstream) ? 'nopr' : 'local');
    const open = prs.filter(p => p.state === 'OPEN');
    if (!open.length) return stateOf(prs.every(p => p.state === 'MERGED') ? 'merged' : 'closed');
    if (group.onMerged) return stateOf('retarget');
    if (open.some(p => p.checks === 'red')) return stateOf('ci');
    if (open.some(p => p.reviewDecision === 'CHANGES_REQUESTED')) return stateOf('changes');
    if (open.every(p => p.draft)) return stateOf('draft');
    if (open.every(p => p.reviewDecision === 'APPROVED')) return stateOf('approved');
    return stateOf('review');
  }

  // summaryText heads the tab: "4 stacks · 1 merged · 2 open · 1 needs attention", the counts that
  // are 0 left out (states: groupState of each group).
  function summaryText(states) {
    const s = list(states), n = id => s.filter(x => x && x.id === id).length;
    const open = s.filter(x => x && x.open).length, attention = s.filter(x => x && x.attention).length;
    const parts = [plural(s.length, 'stack')];
    if (n('merged')) parts.push(`${n('merged')} merged`);
    if (open) parts.push(`${open} open`);
    if (attention) parts.push(`${attention} ${attention === 1 ? 'needs' : 'need'} attention`);
    return parts.join(' · ');
  }

  // chainOf lays the groups out as the chain their PRs make, in the server's order: [{id, on, depth,
  // indent, after}], on the group this one's PRs are based on when that is a group of the stack ('' for
  // main), depth how many groups it sits on, indent the depth drawn (at most CHAIN_INDENT_MAX), after
  // whether its base is the card just above it (the connector joins them). A loop of bases, which
  // GitHub would not let PRs make, stops counting where it closes.
  function chainOf(groups) {
    const gs = list(groups).filter(g => g && g.id), ids = new Set(gs.map(g => g.id));
    const onOf = new Map(gs.map(g => [g.id, ids.has(g.on) && g.on !== g.id ? g.on : '']));
    const depthOf = id => {
      const seen = new Set([id]);
      let d = 0;
      for (let at = onOf.get(id); at && !seen.has(at); at = onOf.get(at)) { seen.add(at); d++; }
      return d;
    };
    return gs.map((g, i) => {
      const on = onOf.get(g.id), depth = depthOf(g.id);
      return { id: g.id, on, depth, indent: Math.min(depth, CHAIN_INDENT_MAX), after: !!on && i > 0 && gs[i - 1].id === on };
    });
  }

  // prChips are a group's PRs as its card's chips: [{url, text, tone, ci, title}], text "api #252",
  // tone its state (open, draft, merged or closed, as dashboard.css's .pr-st), ci its checks (green,
  // red, running, '' unread).
  function prChips(group, details) {
    return prsOf(group, details).map(p => {
      const tone = p.state === 'MERGED' ? 'merged' : p.state === 'CLOSED' ? 'closed' : p.draft ? 'draft' : 'open';
      const number = +p.number || du.prRef(p.url).number, repo = str(p.repo || du.prRef(p.url).repo);
      const base = p.base ? ` into ${p.base}` : '';
      return { url: p.url, text: `${repo} #${number}`, tone, ci: ['green', 'red', 'running'].includes(p.checks) ? p.checks : '', title: `${repo} #${number}${p.title ? ': ' + p.title : ''}\n${tone}${base}` };
    });
  }

  // localFacts are a group's local facts on its card: {dirty, ahead, behind, age, at}, dirty while any
  // repo has changes not committed, ahead and behind the most of any repo, age how long ago the newest
  // commit of its repos was ("3h", dashutil.relTime), at that commit's time.
  function localFacts(group, now = Date.now()) {
    const repos = list(group && group.repos).filter(Boolean);
    const at = repos.map(r => str(r.committed)).filter(t => !Number.isNaN(Date.parse(t))).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || '';
    return {
      dirty: !!(group && group.dirty) || repos.some(r => r.dirty),
      ahead: Math.max(0, ...repos.map(r => +r.ahead || 0)),
      behind: Math.max(0, ...repos.map(r => +r.behind || 0)),
      age: at ? du.relTime(at, now) : '',
      at,
    };
  }

  // baseChip is the chip saying what a group's PRs are based on when it is not the default branch:
  // {text, title} "on G1" for a group of the stack (link, chainOf's), else "on <branch>" from onBranch,
  // its owner's prefix left out (me/ACME-9-restore-id: on ACME-9-restore-id); " (merged)" once that
  // base's PRs merged (onMerged, a retarget due); null on the default branch.
  function baseChip(group, link) {
    const g = group || {}, on = (link && link.on) || '', branch = str(g.onBranch), merged = g.onMerged ? ' (merged)' : '';
    if (!on && !branch) return null;
    const name = on || branch.slice(branch.indexOf('/') + 1);
    return { text: `on ${name}${merged}`, title: `Its PRs are based on ${on ? `${on}'s branch` : branch}${branch && on ? ` (${branch})` : ''}${g.onMerged ? ', which merged: retarget them' : ''}` };
  }

  // keyKind is what a Split Off target key is: 'jira' (ACME-9), 'nt' (nt-acme12-pause) or '' for
  // neither, as POST /api/stacks/split takes them.
  const keyKind = key => (JIRA_KEY.test(str(key)) ? 'jira' : NT_KEY.test(str(key)) ? 'nt' : '');

  // slug is words as a no-ticket key's part: lower case, letters and digits, a hyphen between words.
  const slug = s => str(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  // suggestKey is the no-ticket key a group splits off to by default: nt-<parent key lowercased, its
  // non-alphanumerics dropped>-<the group's name as a slug>, nt-acme12-widget-sync for ACME-12's
  // widget-sync. A parent that is a no-ticket item loses its own nt- first; a group with no name
  // goes by its folder's.
  function suggestKey(parentKey, name, id = '') {
    const parent = str(parentKey).replace(/^nt-/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const tail = slug(name) || slug(id);
    return ['nt', parent, tail].filter(Boolean).join('-');
  }

  // projectOf is the Jira project a new issue for a group of parentKey's stack goes in: the parent's
  // project (ACME for ACME-12), '' for a no-ticket parent.
  const projectOf = parentKey => (JIRA_KEY.test(str(parentKey)) ? str(parentKey).replace(/-\d+$/, '') : '');

  // ticketMatches are the ledger's tickets (dashboard data's tickets) a Split Off search q finds, at
  // most MATCHES_MAX: those whose key or title has every word of q, a key named whole first; the
  // parent's own ticket (exclude) and done tickets are left out. With no q, hint's ticket alone
  // (the group's branch names it), if the ledger has it.
  function ticketMatches(tickets, q, { exclude = '', hint = '' } = {}) {
    const ts = list(tickets).filter(t => t && t.key && t.key !== exclude && t.column !== 'done');
    const words = str(q).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return ts.filter(t => t.key === hint).slice(0, 1);
    const hits = ts.filter(t => { const hay = `${t.key} ${str(t.title)}`.toLowerCase(); return words.every(w => hay.includes(w)); });
    const whole = str(q).trim().toLowerCase();
    return hits.sort((a, b) => (b.key.toLowerCase() === whole) - (a.key.toLowerCase() === whole)).slice(0, MATCHES_MAX);
  }

  // splitPlan says what Split Off does with a group of the stack whose parent space is parent: its
  // repos' worktrees move to <the spaces folder>/<key>, which becomes its own workspace and ticket;
  // the PRs and branches stay as they are. key '' (a Jira issue still to create) names it so.
  function splitPlan(group, parent, key) {
    const repos = list(group && group.repos).map(r => r && r.repo).filter(Boolean);
    const target = key ? `${dirOf(parent)}/${key}` : `${dirOf(parent)}/<the new issue's key>`;
    const what = repos.length === 1 ? `its repo (${repos[0]})` : repos.length ? `its ${repos.length} repos (${andList(repos)})` : 'its repos';
    return { target, repos, text: `Moves ${what} into ${key ? `${key}'s` : 'the new issue\'s'} own workspace. Branches, commits and PRs stay as they are.` };
  }

  // splitBody is POST /api/stacks/split's body for a target ({mode, key, title, summary, project,
  // description, force}): mode link (an existing ticket's key), jira (a new issue the server creates
  // first, in the same call: create {project, type, summary, description?}, no key) or nt (a no-ticket
  // key).
  function splitBody(ws, group, t) {
    const body = { ws, group, title: str(t.title).trim(), force: !!t.force }; // a key beside create is refused (400)
    if (t.mode === 'jira') {
      body.create = { project: str(t.project).trim(), type: SPLIT_TYPE, summary: str(t.summary).trim() };
      if (str(t.description).trim()) body.create.description = str(t.description).trim();
      if (!body.title) body.title = body.create.summary;
    } else body.key = str(t.key).trim();
    return body;
  }

  // splitCheck is why a target cannot be split to yet, '' when it can.
  function splitCheck(t) {
    if (t.mode === 'jira') {
      if (!JIRA_KEY.test(`${str(t.project).trim()}-1`)) return 'Name the Jira project the issue goes in, such as ACME';
      return str(t.summary).trim() ? '' : 'Give the new issue a summary';
    }
    const k = str(t.key).trim();
    if (!k) return t.mode === 'link' ? 'Pick the ticket the group splits off to' : 'Give the item a key';
    if (t.mode === 'nt' && keyKind(k) !== 'nt') return 'A no-ticket key is nt- then lower-case words joined by hyphens, such as nt-acme12-pause-window';
    return keyKind(k) ? '' : `${k} is neither a Jira key (ACME-9) nor a no-ticket key (nt-…)`;
  }

  // splitOutcome is what POST /api/stacks/split's answer (r: {ok, status, json, text}) comes to:
  // {ok, key, path, project, notes, moved, created, error, busy, retry, jiraOff}, a failed move (502)
  // naming what moved where before it failed, as a success does; busy the terminal sessions
  // and the agent or walkthrough runs inside the group, as a 409 {busy: true, terminals, runs} names
  // them, which force (End them and split) gets past, unlike a 409 for the target's repos
  // (collisions); key the issue created even when the split failed after; jiraOff, a 503, that the
  // server cannot reach Jira (Jira off, or no twg: its words name Jira or twg, unlike its 503 for
  // missing ticket routes), which rules out a new issue.
  function splitOutcome(r) {
    const j = (r && r.json) || {};
    if (r && r.ok) return { ok: true, key: str(j.key), path: str(j.path), project: str(j.project), notes: list(j.notes).map(str), moved: list(j.moved).map(str), created: !!j.created, error: '', busy: [], retry: false, jiraOff: false };
    const error = str(j.error) || str(r && r.text).split('\n')[0] || 'the request failed';
    const named = [...list(j.terminals).map(t => `terminal ${str(t)}`), ...list(j.runs).map(str)].filter(Boolean);
    const busy = r && r.status === 409 && j.busy === true ? (named.length ? named : [error]) : [];
    return { ok: false, key: str(j.key), path: str(j.path), project: str(j.project), notes: list(j.notes).map(str), moved: list(j.moved).map(str), created: !!j.created, error, busy, retry: !r || !r.status || r.status >= 500, jiraOff: !!r && r.status === 503 && /\b(jira|twg)/i.test(error) };
  }

  // SPLIT_FAILS word, plainly, the steps a split may fail at after the worktrees moved (stacksplit.go's
  // notes); a note none matches is news of what it did (terminals ended, runs left), no failure.
  const SPLIT_FAILS = [[/ failed: /, 'a ticket tool command failed'], [/PR was not looked up/, 'a PR could not be looked up'], [/^go\.work: /, 'the Go workspace file was not updated'],
    [/ledger still names/, 'the ticket it came from still lists it'], [/\bstays?: /, 'something was left behind']];
  // splitToast is the toast of a split that went through: {text, error, title}. The news first; then,
  // an error, the steps after it that did not finish in plain words, their raw text the tooltip.
  function splitToast(o, group) {
    const done = `${group} split off to ${o.key}`, failed = [], raw = [];
    for (const n of o.notes) { const f = SPLIT_FAILS.find(([re]) => re.test(n)); if (f) { raw.push(n); if (!failed.includes(f[1])) failed.push(f[1]); } }
    if (!failed.length) return { text: done, error: false, title: '' };
    return { text: `${done}, but ${andList(failed)}. Hover for what it said.`, error: true, title: raw.join('\n') };
  }

  // failText says why a split failed, for the dialog: that the issue was created first (mode jira,
  // created), the server's words, then what moved already and where, and its notes.
  function failText(o, mode) {
    const moved = o.moved.length ? ` Moved already: ${andList(o.moved)}${o.path ? ' to ' + o.path.replace(/^\/(Users|home)\/[^/]+/, '~') : ''}.` : '';
    const notes = o.notes.length ? ' ' + o.notes.join(' ') : '';
    return `${mode === 'jira' && o.created && o.key ? `Created ${o.key} in Jira, but the split failed: ` : ''}${o.error.replace(/\.$/, '')}${moved || notes ? '.' : ''}${moved}${notes}`;
  }

  // ---- the pane (D39, D42): a group as the one row, the groups bar, the head's word

  const prName = p => `${str(p.repo || du.prRef(p.url).repo)}#${+p.number || du.prRef(p.url).number}`;

  // titleOf is what a group is called in words: its first PR's title, else the subject of its last
  // commit (the title typed in Break Up Changes, which made the commit), else its name, the branch's
  // slug.
  function titleOf(group) {
    const g = group || {}, pr = list(g.prs).find(p => p && str(p.title).trim());
    const subject = list(g.repos).map(r => str(r && r.subject).trim()).find(Boolean);
    return (pr ? str(pr.title).trim() : subject) || str(g.name) || str(g.id);
  }

  // rowState is a group as its row shows it: {st, kind, word}, st the state glyph (paneutil's), kind
  // its part of the groups bar (ok, run, fail, wait, open) and word the state in words. An attention
  // state comes first; else an open PR goes by its checks (running, passing), then by its review.
  function rowState(group, details) {
    const s = groupState(group, details), open = prsOf(group, details).filter(p => p.state === 'OPEN');
    if (s.id === 'merged') return { st: 'ok', kind: 'ok', word: 'merged' };
    if (s.id === 'closed') return { st: 'skip', kind: 'open', word: 'closed' };
    if (s.id === 'nopr' || s.id === 'local') return { st: 'open', kind: 'open', word: 'no PR' };
    if (s.id === 'retarget') return { st: 'you', kind: 'wait', word: 'needs retarget' };
    if (s.id === 'ci') return { st: 'fail', kind: 'fail', word: 'CI failing' };
    if (s.id === 'changes') return { st: 'you', kind: 'wait', word: 'changes requested' };
    if (open.some(p => p.checks === 'running')) return { st: 'run', kind: 'run', word: 'CI running' };
    if (s.id === 'approved') return { st: 'ok', kind: 'ok', word: 'approved' };
    if (open.length && open.every(p => p.checks === 'green')) return { st: 'ok', kind: 'ok', word: 'CI passing' };
    return { st: 'wait', kind: 'wait', word: s.id === 'draft' ? 'draft' : 'in review' };
  }

  // TALLY is the groups bar's parts in order, each a word of rowState's and what the label line says.
  const TALLY = [['ok', 'merged', 'merged'], ['ok', 'CI passing', 'PR passing'], ['ok', 'approved', 'approved'], ['run', 'CI running', 'CI running'], ['fail', 'CI failing', 'CI failing'],
    ['wait', 'needs retarget', 'needs retarget'], ['wait', 'changes requested', 'changes requested'], ['wait', 'in review', 'in review'], ['wait', 'draft', 'draft'], ['open', 'closed', 'closed'], ['open', 'no PR', 'no PR']];
  // tallyParts are the groups bar's parts (paneutil.tally's): one part per state that has groups,
  // its width their count, [[kind, n, word]].
  function tallyParts(rowStates) {
    const rs = list(rowStates);
    return TALLY.map(([kind, word, says]) => [kind, rs.filter(r => r && r.word === word).length, says]).filter(p => p[1] > 0);
  }

  // headState is the pane head's one state word: how many PRs are open, its tone fail while a
  // group's CI fails, prog while one runs, done once every group merged.
  function headState(groups, details) {
    const gs = list(groups), rs = gs.map(g => rowState(g, details));
    const open = gs.flatMap(g => prsOf(g, details)).filter(p => p.state === 'OPEN').length;
    const all = gs.flatMap(g => list(g.prs)).length;
    const status = open ? `${plural(open, 'PR')} open` : all && rs.every(r => r.word === 'merged') ? 'All merged' : all ? 'No PR open' : 'No PRs yet';
    const tone = rs.some(r => r.kind === 'fail') ? 'fail' : rs.some(r => r.kind === 'run') ? 'prog' : rs.length && rs.every(r => r.word === 'merged') ? 'done' : '';
    return { status, tone };
  }

  // evText is the right end of a group's row: "here" on the group shown, its PRs ("web#58", "+1" for
  // more) and its state. A group with no PR says only what its branch is behind by: that no PR is
  // open yet is said once, by the head.
  function evText(group, details, { here = false } = {}) {
    const prs = prsOf(group, details), r = rowState(group, details), f = localFacts(group);
    const what = prs.length ? `${prName(prs[0])}${prs.length > 1 ? ` +${prs.length - 1}` : ''} · ${r.word}` : f.behind ? `${f.behind} behind` : r.word === 'no PR' ? '' : r.word;
    return [here ? 'here' : '', what].filter(Boolean).join(' · ');
  }

  // localWords say a group's local state in words, a repo each: "web · not committed · 1 ahead",
  // "api · 3 behind", a repo with nothing to say left out; "Nothing to commit or push" with none.
  function localWords(group) {
    const out = list(group && group.repos).filter(Boolean).map(r => {
      const facts = [r.dirty ? 'not committed' : '', +r.ahead > 0 ? `${+r.ahead} ahead` : '', +r.behind > 0 ? `${+r.behind} behind` : '', r.upstream === false ? 'not pushed' : ''].filter(Boolean);
      return facts.length ? `${str(r.repo || r.name)} · ${facts.join(' · ')}` : '';
    }).filter(Boolean);
    return out.length ? out.join(', ') : group && group.dirty ? 'Changes not committed' : 'Nothing to commit or push';
  }

  const REVIEW_WORDS = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review required' };
  // prWords are a group's PRs in words, each {url, text}: "web#58 · Draft · review required".
  function prWords(group, details) {
    return prsOf(group, details).map(p => {
      const state = p.state === 'MERGED' ? 'Merged' : p.state === 'CLOSED' ? 'Closed' : p.draft ? 'Draft' : 'Open';
      const ci = p.state !== 'OPEN' ? '' : { red: 'CI failing', running: 'CI running', green: 'CI passing' }[p.checks] || '';
      return { url: p.url, text: [prName(p), state, p.state === 'OPEN' ? REVIEW_WORDS[p.reviewDecision] || '' : '', ci].filter(Boolean).join(' · ') };
    });
  }

  // basedOn says what a group builds on: "G1 · export-endpoint" for a group of the stack, another
  // branch by its name, else its PRs' base or "main"; " (merged)" once that base merged.
  function basedOn(group, link, groups) {
    const g = group || {}, on = (link && link.on) || '', merged = g.onMerged ? ' (merged)' : '';
    if (on) { const b = list(groups).find(x => x && x.id === on); return `${on}${b && b.name && b.name !== on ? ` · ${b.name}` : ''}${merged}`; }
    if (g.onBranch) return str(g.onBranch) + merged;
    return str((list(g.prs).find(p => p && p.base) || {}).base) || 'main';
  }

  // sizeOf is a group's change size as GitHub read its PRs: {added, removed, known}, known false
  // until a PR's details were read.
  function sizeOf(group, details) {
    const rows = list(group && group.prs).map(p => p && detailOf(details, p.url)).filter(Boolean);
    return { added: rows.reduce((s, r) => s + (+r.additions || 0), 0), removed: rows.reduce((s, r) => s + (+r.deletions || 0), 0), known: rows.length > 0 };
  }

  // ---- the build check (stackcheck.go): whether each group builds, live from its job's events or
  // as kept (a group's check, GET /api/stacks), in words; a result says "builds", never "works"

  // CHECK_ORDER is a group's state from its repos': the first of these one of them has.
  const CHECK_ORDER = ['run', 'fail', 'timeout', 'stopped', 'base', 'pass', 'skip'];
  const checkState = repos => CHECK_ORDER.find(st => list(repos).some(r => r && r.state === st)) || (list(repos).length ? 'wait' : '');

  // checkOf is a group's results: the live run's for a group it checks, else those kept, each
  // {state, stale, live, repos}; null with none.
  function checkOf(group, run) {
    const g = group || {}, units = run ? list(run.units).filter(u => u && u.group === g.id) : [];
    if (units.length) return { state: checkState(units), stale: false, live: true, repos: units };
    const c = g.check;
    return c && list(c.repos).length ? { state: checkState(c.repos), stale: !!c.stale, live: false, repos: list(c.repos) } : null;
  }

  // secs is a duration in words: "9s", "1m 48s", "5m".
  function secs(ms) {
    const s = Math.max(0, Math.round((+ms || 0) / 1000)), m = Math.floor(s / 60);
    return m ? `${m}m${s % 60 ? ` ${s % 60}s` : ''}` : `${s}s`;
  }

  // cmdName is a command as a result names it: its first words, up to an option or a shell's
  // operator, three at most, the first a program's name without its folder.
  function cmdName(cmd) {
    const words = [];
    for (const w of str(cmd).trim().split(/\s+/)) {
      if (!w || /^-|^(&&|\|\||\||;)$/.test(w) || words.length === 3) break;
      words.push(words.length ? w : w.slice(w.lastIndexOf('/') + 1));
    }
    return words.join(' ');
  }

  // repoWords are a repo's result in words, as a group's row and the strip's steps say it.
  function repoWords(r) {
    const x = r || {};
    return { run: 'building', wait: 'waiting', pass: 'builds', fail: 'does not build', base: 'fails on main as well', timeout: `timed out after ${secs(x.ms)}`,
      stopped: 'stopped', stale: 'checked before the last commit', skip: `not checked: ${str(x.reason) || 'no build command'}` }[x.state] || str(x.state);
  }

  // checkWords are a group's row's words: "building api", "does not build · api", "builds", "fails on
  // main as well", "not checked: no build command"; "checked before the last commit" once a repo
  // moved on since.
  function checkWords(c) {
    if (!c) return '';
    if (c.stale) return 'checked before the last commit';
    const rs = list(c.repos), of = st => rs.filter(r => r.state === st).map(r => str(r.repo));
    if (c.state === 'run') return `building ${of('run').join(', ')}`;
    if (c.state === 'fail') return `does not build · ${of('fail').join(', ')}`;
    if (c.state === 'pass') { const not = of('skip'); return not.length ? `builds · ${not.join(', ')} not checked` : 'builds'; }
    if (c.state === 'skip') { const why = [...new Set(rs.map(r => str(r.reason)))]; return why.length === 1 ? repoWords(rs[0]) : 'not checked'; }
    if (c.state === 'timeout') return repoWords(rs.filter(r => r.state === 'timeout').sort((a, b) => b.ms - a.ms)[0]);
    return repoWords({ state: c.state });
  }

  // checkLine is a repo's result in a group's detail: "api does not build · go build · exit 1 · 9s".
  function checkLine(r) {
    const x = r || {}, ran = ['pass', 'fail', 'base'].includes(x.state);
    return [`${str(x.repo)} ${repoWords(x)}`, x.cmd && x.state !== 'skip' ? cmdName(x.cmd) : '', ran && x.state !== 'pass' ? `exit ${+x.code || 0}` : '', ran ? secs(x.ms) : ''].filter(Boolean).join(' · ');
  }

  // checkSummary is the strip's line once a run is over, or for the results kept: "All 3 groups
  // build", "1 of 3 groups does not build", else how many groups are at each state (stale: checked
  // before the last commit); then how long the run took, when known. failing says whether a group
  // does not build.
  function checkSummary(states, { ms = 0, stopped = false } = {}) {
    const sts = list(states).filter(Boolean), n = sts.length, count = st => sts.filter(x => x === st).length, fail = count('fail');
    let line;
    if (fail) line = `${fail} of ${plural(n, 'group')} ${fail === 1 ? 'does' : 'do'} not build`;
    else if (n && count('pass') === n) line = n === 1 ? 'The group builds' : `All ${n} groups build`;
    else {
      line = [[count('pass'), 'builds', 'build'], [count('base'), 'fails on main as well', 'fail on main as well'], [count('timeout'), 'timed out', 'timed out'],
        [count('stopped'), 'stopped', 'stopped'], [count('skip') + count('wait'), 'not checked', 'not checked'], [count('stale'), 'checked before the last commit', 'checked before the last commit']].filter(p => p[0]).map(([k, one, many], i) => `${i ? k : plural(k, 'group')} ${k === 1 ? one : many}`).join(', ');
      if (stopped) line = `Stopped: ${line}`;
    }
    return { line: ms ? `${line} · ${secs(ms)}` : line, failing: fail > 0 };
  }

  // checkHint is the plain fact a failing group's detail gives in a Stacked stack: the next group,
  // built on it in a repo that fails, builds, so the failing one probably needs something it adds.
  function checkHint(groups, i, checkFor) {
    const gs = list(groups), g = gs[i], c = g && checkFor(g);
    if (!c || c.stale || c.state !== 'fail') return '';
    const failing = list(c.repos).filter(r => r.state === 'fail').map(r => r.repo);
    const next = gs.slice(i + 1).find(n => list(n.repos).some(r => r && failing.includes(r.repo) && r.localBase));
    const nc = next && checkFor(next);
    return nc && nc.state === 'pass' && !nc.stale ? `${next.id} builds, so ${g.id} probably needs something ${next.id} adds.` : '';
  }

  // summaryLine is the pane's collapsed line (pa-scale): "3 groups · 2 PRs open".
  const summaryLine = (groups, details) => { const gs = Array.isArray(groups) ? groups : []; return gs.length ? `${gs.length} group${gs.length === 1 ? '' : 's'} · ${headState(gs, details).status}` : ''; };

  return { summaryLine, titleOf, rowState, tallyParts, headState, evText, localWords, prWords, basedOn, sizeOf, SHORTCUT, failText, baseChip, PRS_PER_ASK, MATCHES_MAX, CHAIN_INDENT_MAX, SPLIT_TYPE, STATES, detailOf, prsOf, groupState, summaryText, chainOf, prChips, localFacts,
    keyKind, suggestKey, projectOf, ticketMatches, splitPlan, splitBody, splitCheck, splitOutcome, splitToast,
    checkState, checkOf, checkWords, checkLine, checkSummary, checkHint, cmdName, repoWords, secs };
})();

if (typeof module !== 'undefined') module.exports = stackstatus;
