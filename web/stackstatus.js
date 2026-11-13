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
    const what = repos.length ? `${plural(repos.length, 'worktree')} (${andList(repos)})` : 'its worktrees';
    return { target, repos, text: `Moves ${what} to ${target}, with its go.work, and records them in the ledger under ${key || 'the new issue'}. Branches, commits and PRs stay as they are.` };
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

  // failText says why a split failed, for the dialog: that the issue was created first (mode jira,
  // created), the server's words, then what moved already and where, and its notes.
  function failText(o, mode) {
    const moved = o.moved.length ? ` Moved already: ${andList(o.moved)}${o.path ? ' to ' + o.path.replace(/^\/(Users|home)\/[^/]+/, '~') : ''}.` : '';
    const notes = o.notes.length ? ' ' + o.notes.join(' ') : '';
    return `${mode === 'jira' && o.created && o.key ? `Created ${o.key} in Jira, but the split failed: ` : ''}${o.error.replace(/\.$/, '')}${moved || notes ? '.' : ''}${moved}${notes}`;
  }

  return { SHORTCUT, failText, baseChip, PRS_PER_ASK, MATCHES_MAX, CHAIN_INDENT_MAX, SPLIT_TYPE, STATES, detailOf, prsOf, groupState, summaryText, chainOf, prChips, localFacts,
    keyKind, suggestKey, projectOf, ticketMatches, splitPlan, splitBody, splitCheck, splitOutcome };
})();

if (typeof module !== 'undefined') module.exports = stackstatus;
