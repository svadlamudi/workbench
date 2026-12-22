'use strict';
// askspaceutil.js: pure helpers of the ask spaces (askspace.js): the pull request a link names and
// the folders a space and its worktrees get (both as askspace.go makes them), a link copied from a
// PR's page made the PR's own, the question that opens a PR space's chat, what the page says of a
// space opened, refreshed or cleaned up and of a PR space's Default base, the repos a main space
// offers from the clones (under the profile's clones_dir), and the request bodies; a review space's
// ticket key, its links read from what was pasted, its folders (as reviewspace.go makes them) and its
// request. No DOM or app.js
// state, so the node tests load it; the browser sees it as the global askspaceutil.

const askspaceutil = (() => {
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const PR = 'pr', MAIN = 'main', REVIEW = 'review';
  const PR_PREFIX = 'pr-', REVIEW_PREFIX = 'review-';
  // What askspace.go takes: a repo's name in a folder name, a pull request's number, the repos of
  // the main space, the pull requests of a review space.
  const LIMITS = { slug: 60, number: 999999999, repos: 20, prs: 40, guidance: 2000 };
  // A review space's ticket, as reviewspace.go takes it: a Jira key, or a no-ticket key that reads as
  // no Jira key (nt-12 is NT-12's).
  const JIRA_KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/, NT_KEY = /^nt-[a-z0-9]+(?:-[a-z0-9]+)*$/, NT_JIRA = /^nt-[0-9]+$/;
  const MAX_KEY = 64, MAX_NT = 57; // a key's characters, a no-ticket key's (dashboard.go's maxNoTicketKey)
  const TIP_PRS = 6; // pull requests a review space's tooltip names, the rest counted
  const SHORT = 7; // characters of a commit's id the page shows
  // A pull request's path, as the ticket routes take it (prPathRe), and what may follow it on its
  // page: its tabs (/files, /commits/<id>, /checks).
  const PR_PATH = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/([0-9]+)$/;
  const PR_PAGE = /^(\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/[0-9]+)(?:\/[^?#]*)?$/;
  // OWNER/REPO#N, a pull request on github.com as GitHub writes it.
  const SHORTHAND = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#([0-9]+)$/;
  // What became of a worktree, as askspace.go answers it.
  const OUTCOMES = { created: 'created', updated: 'updated', current: 'current', kept: 'kept', failed: 'failed' };
  const STATES = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' };

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const ghName = s => /^[A-Za-z0-9._-]+$/.test(s) && s !== '.' && s !== '..';
  const short = oid => str(oid).slice(0, SHORT);
  const join = names => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);
  const base = path => str(path).replace(/\/+$/, '').replace(/^.*\//, '');

  // slug is a repo's name in a folder name, as askspace.go's askspaceSlug spells it: lower-case ASCII
  // letters and digits in kebab case, at most LIMITS.slug characters; '' for a name without any.
  function slug(name) {
    const s = str(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return s.length > LIMITS.slug ? s.slice(0, LIMITS.slug).replace(/-+$/, '') : s;
  }

  // target reads a pull request's link as askspace.go does (askspaceTargetOf):
  // https://HOST/OWNER/REPO/pull/N with no user, query or fragment, its number from 1 to
  // LIMITS.number and its repo's name holding a letter or a digit. It answers {url, host, owner, repo,
  // number, name, ref}, url the link rebuilt from those parts, name the PR space's folder; null for a
  // link askspace.go refuses.
  function target(link) {
    let u;
    try { u = new URL(str(link).trim()); } catch { return null; }
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash) return null;
    const m = PR_PATH.exec(u.pathname);
    if (!m) return null;
    const [, owner, repo] = m, number = parseInt(m[3], 10);
    if (!(number >= 1 && number <= LIMITS.number) || !ghName(owner) || !ghName(repo) || !slug(repo)) return null;
    const host = u.hostname.toLowerCase();
    return { url: `https://${host}/${owner}/${repo}/pull/${number}`, host, owner, repo, number, name: `${PR_PREFIX}${slug(repo)}-${number}`, ref: `${repo}#${number}` };
  }

  // normalize makes what was pasted a pull request's own link: a link to one of its tabs, or with a
  // query or a fragment, gives the PR's link; OWNER/REPO#N gives the one on github.com. '' for
  // anything else.
  function normalize(text) {
    const s = str(text).trim(), sh = SHORTHAND.exec(s);
    if (sh) { const t = target(`https://github.com/${sh[1]}/${sh[2]}/pull/${sh[3]}`); return t ? t.url : ''; }
    let u;
    try { u = new URL(s); } catch { return ''; }
    const m = PR_PAGE.exec(u.pathname);
    if (!m || u.protocol !== 'https:' || u.username || u.password) return '';
    const t = target(`https://${u.host}${m[1]}`);
    return t ? t.url : '';
  }

  // treeDir is a repo's worktree folder in a space, as askspace.go names it.
  const treeDir = repo => slug(repo);

  // spaceOf names a space for the page, as an answer or a listing gives it: {kind, path, name, ref,
  // url, title, base, fork, state, repos}, ref the PR's repo#n, base its base branch as origin's ref,
  // fork the commit its changes are compared with, state open, closed or merged, repos its worktrees'
  // clones (a review space's: their folders); a review space's has its ticket too (key) and its pull
  // requests (prs), each {url, ref, title, dir, base, fork}.
  function spaceOf(a) {
    const x = a && typeof a === 'object' ? a : {}, t = x.url ? target(x.url) : null, review = x.kind === REVIEW;
    const s = { kind: review ? REVIEW : x.kind === PR ? PR : MAIN, path: str(x.path), name: base(x.path), ref: t ? t.ref : '', url: t ? t.url : '', title: str(x.title),
      base: str(x.base), fork: str(x.fork), state: STATES[x.state] || '', repos: list(x.trees).map(tr => str(tr && (review ? tr.dir : tr.name))).filter(Boolean) };
    if (!review) return s;
    const prs = list(x.prs).map(p => [p, p && target(p.url)]).filter(([, pt]) => pt)
      .map(([p, pt]) => ({ url: pt.url, ref: pt.ref, title: str(p.title), dir: str(p.dir), base: str(p.base), fork: str(p.fork) }));
    return { ...s, key: str(x.key), prs };
  }

  // defaultNote says what a PR space's Default base is, for the base menu: where the PR forked from
  // its base, which askspace.go keeps as the space's base, and in a review space where each PR forked
  // from its own; '' for any other workspace.
  function defaultNote(a) {
    const s = spaceOf(a);
    if (s.kind === REVIEW) return 'where each PR forked from its base';
    return s.kind === PR && s.base ? `where the PR forked from ${s.base}` : '';
  }

  // tip says what an ask space is, for its workspace tab's tooltip: a review space names its ticket,
  // its title and its pull requests, TIP_PRS of them, the rest counted.
  function tip(a) {
    const s = spaceOf(a);
    if (s.kind === REVIEW) {
      const refs = s.prs.map(p => p.ref), more = refs.length - TIP_PRS;
      const prs = refs.length ? `: ${more > 0 ? refs.slice(0, TIP_PRS).join(', ') + ` and ${more} more` : join(refs)}` : '';
      return `Review space: ${s.key || s.name}${s.title ? ` “${s.title}”` : ''}, ${refs.length} pull request${refs.length === 1 ? '' : 's'}${prs}`;
    }
    if (s.kind === PR) return `Ask space: pull request ${s.ref || s.name}${s.title ? ` “${s.title}”` : ''}${s.base ? `, compared with ${s.base}` : ''}`;
    return s.repos.length ? `Ask space: the latest main of ${join(s.repos)}` : 'Ask space: the latest main of the repos picked';
  }

  // prNote is the first question of a new PR space's chat: which pull request the workspace holds,
  // at which head and compared with what (its base, at the commit where it forked), then a short
  // overview asked for.
  function prNote(a) {
    const s = spaceOf(a), res = list(a && a.results), r = res.find(x => x && x.head) || {};
    const what = `pull request ${s.ref || s.name}${s.title ? `, “${s.title}”` : ''}${s.url ? ` (${s.url})` : ''}`;
    const fork = s.fork ? ` at ${short(s.fork)}, where it forked` : '';
    const where = `${r.name ? `${r.name} is` : 'it is'} checked out at its head${r.head ? ' ' + short(r.head) : ''}${s.base ? ` and compared with ${s.base}${fork}` : ''}`;
    return `This workspace is ${what}: ${where}, so its changes are the PR's diff. Give me a short overview of what it changes and how, then I'll ask about the details.`;
  }

  // reviewNote is the first question of a new review space's chat: which ticket's pull requests it
  // holds, each in its folder compared with its base, then a short overview asked for.
  function reviewNote(a) {
    const s = spaceOf(a);
    const prs = s.prs.map(p => `${p.ref}${p.title ? ` “${p.title}”` : ''} in ${p.dir}/, compared with ${p.base || 'its base'}${p.fork ? ` at ${short(p.fork)}` : ''}`);
    return `This workspace holds the pull requests of ${s.key || s.name}${s.title ? `, “${s.title}”` : ''}, each checked out at its head: ${prs.join('; ')}. `
      + 'Give me a short overview of what they change together and how, then I\'ll ask about the details.';
  }

  // outcomeText says what opening a space did, from askspace.go's answer: made, brought up to date,
  // at the head already, or which worktree stayed as it was or failed, and why.
  function outcomeText(a) {
    const s = spaceOf(a), res = list(a && a.results), fresh = !!(a && a.new);
    const by = (...kinds) => res.filter(r => r && kinds.includes(r.outcome));
    const placed = by(OUTCOMES.created, OUTCOMES.updated, OUTCOMES.current), added = by(OUTCOMES.created), moved = by(OUTCOMES.updated);
    const names = rs => join(rs.map(x => x.name));
    const parts = [];
    const r = placed[0];
    if (s.kind === REVIEW && r) {
      const what = [added.length && `${names(added)} added`, moved.length && `${names(moved)} brought to their PRs' latest heads`].filter(Boolean);
      if (fresh) parts.push(`Made ${s.name}: ${names(placed)} at their PRs' heads`);
      else parts.push(what.length ? `${s.name}: ${what.join(', ')}` : `${s.name} is up to date`);
    } else if (s.kind === PR && r) {
      if (fresh) parts.push(`Made ${s.name}: ${r.name} at the PR's head ${short(r.head)}`);
      else if (r.outcome === OUTCOMES.updated) parts.push(`Brought ${s.name} to the PR's latest head ${short(r.head)}`);
      else if (r.outcome === OUTCOMES.created) parts.push(`Made the worktree of ${s.name} again at the PR's head ${short(r.head)}`);
      else parts.push(`${s.name} is at the PR's head ${short(r.head)} already`);
    } else if (r) {
      const what = [added.length && `${names(added)} added`, moved.length && `${names(moved)} brought up to date`].filter(Boolean);
      if (fresh) parts.push(`Made ${s.name}: ${names(placed)} at the latest main`);
      else parts.push(what.length ? `${s.name}: ${what.join(', ')}` : `${s.name} is up to date`);
    }
    for (const k of by(OUTCOMES.kept)) {
      const at = short(k.head) || 'where it is';
      parts.push(k.note ? `${k.name} ${k.note}, so it stays at ${at}` : `${k.name} stays at ${at}`);
    }
    for (const f of by(OUTCOMES.failed)) parts.push(`${f.name} failed: ${f.note || 'unknown error'}`);
    return parts.join('; ') || `Opened ${s.name}`;
  }

  // lookupText says what Start does with the PR a lookup found (GET /api/askspaces/pr): make its
  // space, or bring the one there to the PR's latest head, or leave it as it is, and why.
  function lookupText(l) {
    const x = l && typeof l === 'object' ? l : {};
    if (!x.exists) return 'Start makes the space: a worktree at the PR\'s head, beside an agent that answers questions about it.';
    if (x.kept) return `The space is there and its worktree ${x.kept}: Start opens it as it is.`;
    return 'The space is there: Start brings it to the PR\'s latest head and opens it.';
  }

  // clonesUnder names where the clones are as the dialogs say it, " under <clones_dir>" (the
  // profile's dirs.clones), '' without one; noClonesText says there is no clone to pick: none there,
  // or no clones_dir.
  const clonesUnder = () => (P.get().dirs.clones ? ` under ${P.get().dirs.clones}` : '');
  const noClonesText = () => (P.get().dirs.clones ? `No clones under ${P.get().dirs.clones}` : 'Set clones_dir to pick repos');

  // mainFolder is where the main space's worktrees go, as the dialog names it: <spaces_dir>/main/.
  const mainFolder = () => `${P.get().dirs.spaces}/main/`;

  // repoChoices are the repos the main space offers, from the clones (clonesUnder): each checked, and
  // there when the main space holds its worktree already.
  function repoChoices(clones, space) {
    const there = new Set(list(space && space.trees).map(t => str(t && t.name)));
    return [...new Set(list(clones).filter(c => typeof c === 'string' && c))].map(name => ({ name, on: true, there: there.has(name) }));
  }

  // prRequest is the body of POST /api/askspaces for a pull request's link: {body}, or {message}.
  function prRequest(link) {
    const t = target(normalize(link) || link);
    return t ? { body: { kind: PR, url: t.url } } : { message: 'Paste a pull request\'s link: https://github.com/OWNER/REPO/pull/N' };
  }

  // mainRequest is the body of POST /api/askspaces for the repos picked: {body}, or {message} as
  // askspace.go would refuse them.
  function mainRequest(picked) {
    const repos = [...new Set(list(picked).map(r => str(r).trim()).filter(Boolean))];
    if (!repos.length) return { message: 'Pick a repo' };
    if (repos.length > LIMITS.repos) return { message: `${repos.length} repos, at most ${LIMITS.repos}` };
    const dirs = new Map();
    for (const r of repos) {
      const d = treeDir(r);
      if (dirs.has(d)) return { message: `${dirs.get(d)} and ${r} would share the folder ${d}` };
      dirs.set(d, r);
    }
    return { body: { kind: MAIN, repos } };
  }

  // cleanupText says what cleaning a space up does, in one plain sentence: the space goes, the clones
  // stay. cleanupDetail is the same for whoever wants the mechanics, the sentence's tooltip: a PR
  // space's ref of the PR's head goes with its worktree (a review space's of each PR's), origin's
  // refs fetched for it stay.
  const SPACE_WORD = { [PR]: 'PR space', [REVIEW]: 'review space', [MAIN]: 'ask space' };
  function cleanupText(a) {
    const s = spaceOf(a);
    return `Removes this ${SPACE_WORD[s.kind] || 'space'} from your machine. Your clones${clonesUnder()} and their branches stay.`;
  }
  function cleanupDetail(a) {
    const s = spaceOf(a), trees = s.repos, pr = s.kind === PR || s.kind === REVIEW;
    const then = s.kind === REVIEW ? ', the refs of the PRs\' heads Workbench fetched (but one another space holds still), then the folder'
      : pr ? ', the ref of the PR\'s head Workbench fetched, then the folder' : ', then the folder';
    const what = trees.length ? `the worktree${trees.length === 1 ? '' : 's'} of ${join(trees)} with git worktree remove${then}` : 'the folder';
    return `Removes ${what}. The clones${clonesUnder()}, their branches and ${pr ? 'origin\'s refs' : 'the refs fetched for the space'} stay.`;
  }

  // removalPlan words a clean up's preflight (the dry run of POST /api/askspaces/remove: {sessions,
  // refused, atWork, waiting, blocked, belongings}) with the space's unpublished drafts by place
  // (drafts): {lines: [{tone: 'fail'|'warn'|'', text}], refused, needsForce, force, remove}. Every
  // terminal that ends is named once: one at work in red, which Force ends; one that only waits for
  // you (waiting) on the plain line, with no Force to tick. Drafts that go are named and counted on
  // the button; force is the Force tick's words, naming exactly what it gets past; refused means
  // nothing removes it.
  function removalPlan(plan, drafts = []) {
    const p = plan || {}, names = list(p.sessions), n = drafts.length, lines = [];
    const drafted = n || draftCount(p.belongings), working = !!p.atWork && !p.waiting;
    if (p.refused) lines.push({ tone: 'fail', text: `✕ Cannot be cleaned up: ${p.refused}. Close that terminal first.` });
    if (working) lines.push({ tone: 'fail', text: `✕ At work: ${p.atWork}. Cleaning up ends it.` });
    if (names.length) lines.push({ tone: '', text: `Ends ${names.length === 1 ? 'its session' : 'its sessions'} ${join(names)}${p.atWork && p.waiting ? (names.length === 1 ? ', which waits for you' : ', waiting for you') : ''}.` });
    if (drafted) {
      const shown = drafts.slice(0, 4), more = n - shown.length;
      const which = shown.length ? `: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : '';
      lines.push({ tone: 'warn', text: `${drafted} unpublished draft${drafted === 1 ? '' : 's'} ${drafted === 1 ? 'goes' : 'go'} with it${which}. Not on the PR; a copy is set aside in the backups.` });
    }
    for (const b of list(p.belongings)) {
      if (!b || !b.what || b.kind === 'terminals' || (b.kind === 'review' && drafted)) continue;
      const which = list(b.names).filter(Boolean);
      lines.push({ tone: '', text: `${b.goes ? 'Ends' : 'Keeps'} ${b.what}${which.length ? ': ' + which.join(', ') : ''}${b.goes ? '' : b.why ? ` (${b.why})` : ''}.` });
    }
    if (p.blocked) lines.push({ tone: 'warn', text: p.blocked });
    const past = [...(working ? [`end ${names.length === 1 ? names[0] : 'the sessions'} at work`] : []),
      ...(p.blocked || !working ? ['remove uncommitted changes, commits no branch holds and other files of the folder too'] : [])];
    return { lines, refused: !!p.refused, needsForce: !!(working || p.blocked), force: `Force: ${past.join(', and ')}`,
      remove: drafted ? `Clean up and discard ${drafted} draft${drafted === 1 ? '' : 's'}` : 'Clean up' };
  }

  // draftCount reads the drafts of a plan's review belonging ("a review of 3 comments (1 draft)").
  function draftCount(belongings) {
    for (const b of list(belongings)) {
      const m = /\((\d+) drafts?\)/.exec((b && b.kind === 'review' && b.what) || '');
      if (m) return Number(m[1]);
    }
    return 0;
  }

  // ---- a review space (reviewspace.go): a ticket's pull requests, a worktree each

  // reviewKey reads a review space's ticket as reviewspace.go takes it, trimmed: a Jira key, or a
  // no-ticket key that reads as none; '' for anything else.
  function reviewKey(text) {
    const k = str(text).trim();
    return k.length <= MAX_KEY && (JIRA_KEY.test(k) || (k.length <= MAX_NT && NT_KEY.test(k) && !NT_JIRA.test(k))) ? k : '';
  }

  // typedKey is a key as the dialog takes it typed: a Jira key in any case made upper case, a
  // no-ticket key as it is; '' for none.
  function typedKey(text) {
    const k = str(text).trim();
    return reviewKey(k) || reviewKey(k.toUpperCase());
  }

  // reviewName is the folder of a ticket's review space, review-<key in lower case>; '' for a key it
  // refuses.
  const reviewName = key => (reviewKey(key) ? REVIEW_PREFIX + reviewKey(key).toLowerCase() : '');

  // reviewDir is a pull request's worktree folder in a review space, <repo>-<n>; '' for a link that
  // is none.
  const reviewDir = link => { const t = target(normalize(link) || link); return t ? `${slug(t.repo)}-${t.number}` : ''; };

  // reviewLinks reads the pull requests' links out of what was pasted, one or more to a line, between
  // spaces or commas: {urls, bad}, urls each PR's own link once, bad what reads as none.
  function reviewLinks(text) {
    const urls = [], bad = [];
    for (const w of (Array.isArray(text) ? text : str(text).split(/[\s,]+/)).map(x => str(x).trim()).filter(Boolean)) {
      const n = normalize(w);
      if (!n) bad.push(w); else if (!urls.includes(n)) urls.push(n);
    }
    return { urls, bad };
  }

  // reviewRequest is the body of POST /api/askspaces for a review space ({key, urls, guidance}, urls a
  // list or the text pasted, guidance what its reviewer is told, optional): {body}, or {message} as
  // reviewspace.go would refuse it.
  function reviewRequest({ key, urls, guidance = '' } = {}) {
    const k = typedKey(key);
    if (!k) return { message: 'Give the ticket\'s key: a Jira key such as ABC-12, or nt-<slug>' };
    const { urls: links, bad } = reviewLinks(urls);
    if (bad.length) return { message: `Not a pull request's link: ${bad[0]}` };
    if (!links.length) return { message: 'Paste the ticket\'s pull requests\' links: https://github.com/OWNER/REPO/pull/N' };
    if (links.length > LIMITS.prs) return { message: `${links.length} pull requests, at most ${LIMITS.prs}` };
    const dirs = new Map();
    for (const l of links) {
      const d = reviewDir(l);
      if (dirs.has(d)) return { message: `${dirs.get(d)} and ${l} would share the folder ${d}` };
      dirs.set(d, l);
    }
    const g = String(guidance || '').trim();
    if (new TextEncoder().encode(g).length > LIMITS.guidance) return { message: `The guidance for the reviewer is too long: at most ${LIMITS.guidance} bytes` };
    return { body: { kind: REVIEW, key: k, urls: links, ...(g ? { guidance: g } : {}) } };
  }

  // reviewPlan says what Start does with a review space's request: the folder made or brought up to
  // date, with a worktree of each PR at its head.
  function reviewPlan(req, there) {
    if (!req || !req.body) return 'A worktree of each pull request at its head, each compared with its own base, beside an agent that answers questions about them.';
    const n = req.body.urls.length, name = reviewName(req.body.key);
    return there ? `${name} is there: Start adds the PRs it lacks and brings each to its PR's latest head, then opens it.`
      : `Start makes ${name}: ${n === 1 ? 'a worktree' : `${n} worktrees`} (${req.body.urls.map(reviewDir).join(', ')}) at the PRs' heads, then opens it.`;
  }

  // ---- Ask a question (askspace.js's ask): where a question reads, the repos, the recent questions

  // Where a question reads the code: the main space at origin/main, a ticket's workspace as it is, or
  // a pull request's space.
  const TICKET = 'ticket';
  const WHERES = [MAIN, TICKET, PR];
  // wheres are the places a question may read here: a pull request's space only while GitHub is on,
  // which fetches it.
  const wheres = () => WHERES.filter(w => w !== PR || P.feature('github'));
  const RECENT = 6; // the questions the dialog lists to reopen, those asked last
  const time = v => Date.parse(v) || 0;

  // repoPicks are the repos Ask a question offers to read in the main space, from the clones
  // (clonesUnder), the choice it kept (ask.repos: {all: true} or {repos}) and the repos the main
  // space holds (held): every clone checked for All, else those kept that are still clones, else those
  // the space holds, none at first. All is there (allowed) while the main space can take every clone,
  // LIMITS.repos at most: {all, allowed, choices: [{name, on}]}, all whether it is checked.
  function repoPicks(clones, kept, held = []) {
    const names = [...new Set(list(clones).filter(c => typeof c === 'string' && c))], allowed = names.length <= LIMITS.repos;
    const k = kept && typeof kept === 'object' ? kept : {}, among = want => names.filter(n => want.has(n));
    const keptOn = among(new Set(list(k.repos).map(str)));
    const on = new Set(k.all && allowed ? names : keptOn.length ? keptOn : among(new Set(list(held).map(str))));
    const choices = names.map(name => ({ name, on: on.has(name) }));
    return { all: allowed && choices.length > 0 && choices.every(c => c.on), allowed, choices };
  }

  // keptRepos is what Ask a question keeps of the repos picked, for next time: {all: true} when every
  // clone is, which takes in the clones made since too, else {repos}.
  function keptRepos(picked, clones) {
    const p = [...new Set(list(picked).map(str).filter(Boolean))], names = list(clones).filter(c => typeof c === 'string' && c);
    return names.length && names.every(n => p.includes(n)) ? { all: true } : { repos: p };
  }

  // ticketSpaces are the board's tickets whose workspace is there (data, GET /api/dashboard), which a
  // question may read as they are, the latest active first: [{key, title, path}].
  function ticketSpaces(data) {
    return list(data && data.tickets).filter(t => t && t.key && t.space && t.space.exists && str(t.space.path).startsWith('/'))
      .sort((a, b) => time(b.lastActivity) - time(a.lastActivity) || (a.key < b.key ? -1 : 1))
      .map(t => ({ key: t.key, title: str(t.title), path: t.space.path }));
  }

  // questionRequest checks what Ask a question asks for ({text, images, where, repos, ticket, pr},
  // ticket a workspace's directory) as the routes would refuse it, before anything is made: {space,
  // scope}, space the body of POST /api/askspaces that makes or refreshes the space (null for a
  // ticket's workspace, which opens as it is), scope its directory when known now; or {message}.
  function questionRequest(q) {
    const x = q && typeof q === 'object' ? q : {};
    if (!str(x.text).trim() && !list(x.images).length) return { message: 'Ask a question: type it, or paste an image' };
    switch (x.where) {
      case MAIN: { const r = mainRequest(x.repos); return r.message ? { message: r.message } : { space: r.body, scope: '' }; }
      case TICKET: return str(x.ticket).startsWith('/') ? { space: null, scope: str(x.ticket) } : { message: 'Pick a ticket whose workspace is there' };
      case PR: { const r = prRequest(x.pr); return r.message ? { message: r.message } : { space: r.body, scope: '' }; }
    }
    return { message: 'Pick where to read: origin/main, a ticket\'s workspace or a pull request' };
  }

  // whereOf names where a question was asked, for the recent list: origin/main in the main space,
  // repo#n in a PR space (mark, as GET /api/askspaces lists it), the ticket's key in its workspace,
  // else the workspace's folder.
  function whereOf(root, mark, key) {
    const s = mark && typeof mark === 'object' ? spaceOf({ ...mark, path: root }) : null;
    if (s && s.kind === MAIN && mark.kind === MAIN) return 'origin/main';
    if (s && s.kind === PR && s.ref) return s.ref;
    if (s && s.kind === REVIEW && s.key) return `${s.key}'s PRs`;
    return str(key) || base(root);
  }

  // recentQuestions are the questions Ask a question lists to reopen, of GET /api/agent/sessions?kind=
  // question: the RECENT asked last, each {id, title, root, where, updated, running, gone, toured},
  // gone for one whose workspace is no project any more, toured for one with an answer that came
  // whole, which a walkthrough of code can tour. projects are the projects' directories, markOf the
  // ask space's mark of a directory and keyOf its ticket's key.
  function recentQuestions(convs, { projects = [], markOf = () => null, keyOf = () => '' } = {}) {
    const known = new Set(list(projects));
    return list(convs).filter(c => c && c.kind === 'question' && c.id && c.messages > 0)
      .sort((a, b) => time(b.updated) - time(a.updated)).slice(0, RECENT)
      .map(c => ({ id: c.id, title: str(c.title) || 'A question', root: str(c.root), where: whereOf(c.root, markOf(c.root), keyOf(c.root)), updated: str(c.updated),
        running: !!c.running, gone: !known.has(c.root), toured: !!c.toured }));
  }

  // askPlan says what Ask does where the question reads ({where, repos, ticket, pr, agent}: the
  // repos picked, the ticket's {key, path}, the PR's link and the agent's name), for the dialog.
  function askPlan({ where, repos = [], ticket = null, pr = '', agent = 'Claude' } = {}) {
    const done = 'and answers. Nothing is changed.';
    if (where === TICKET) return ticket ? `Opens ${ticket.key}'s workspace as it is, its branches untouched; then ${agent} reads its code ${done}` : 'Pick a ticket whose workspace is there.';
    if (where === PR) {
      const t = target(normalize(pr));
      return t ? `Fetches ${t.ref} into its PR space, at the PR's head; then ${agent} reads its code ${done}` : 'Paste the pull request\'s link.';
    }
    const names = list(repos).map(str).filter(Boolean);
    return names.length ? `Fetches origin/main into the main space's worktrees of ${join(names)}, moving the clean ones only; then ${agent} reads their code ${done}`
      : 'Pick the repos to read.';
  }

  return {
    PR, MAIN, REVIEW, TICKET, WHERES, wheres, RECENT, LIMITS, OUTCOMES, slug, target, normalize, treeDir, spaceOf, defaultNote, tip, prNote, outcomeText, lookupText, repoChoices,
    prRequest, mainRequest, cleanupText, cleanupDetail, removalPlan, short, repoPicks, keptRepos, ticketSpaces, questionRequest, whereOf, recentQuestions, askPlan, clonesUnder, noClonesText,
    mainFolder, reviewKey, typedKey, reviewName, reviewDir, reviewLinks, reviewRequest, reviewPlan, reviewNote,
  };
})();

if (typeof module !== 'undefined') module.exports = askspaceutil;
