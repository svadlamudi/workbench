'use strict';
// askspaceutil.js: pure helpers of the ask spaces (askspace.js): the pull request a link names and
// the folders a space and its worktrees get (both as askspace.go makes them), a link copied from a
// PR's page made the PR's own, the question that opens a PR space's chat, what the page says of a
// space opened, refreshed or cleaned up and of a PR space's Default base, the repos a main space
// offers from the clones (under the profile's clones_dir), and the request bodies. No DOM or app.js
// state, so the node tests load it; the browser sees it as the global askspaceutil.

const askspaceutil = (() => {
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const PR = 'pr', MAIN = 'main';
  const PR_PREFIX = 'pr-';
  // What askspace.go takes: a repo's name in a folder name, a pull request's number, the repos of
  // the main space.
  const LIMITS = { slug: 60, number: 999999999, repos: 20 };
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
  // fork the commit its changes are compared with, state open, closed or merged, repos its
  // worktrees' clones.
  function spaceOf(a) {
    const x = a && typeof a === 'object' ? a : {}, t = x.url ? target(x.url) : null;
    return { kind: x.kind === PR ? PR : MAIN, path: str(x.path), name: base(x.path), ref: t ? t.ref : '', url: t ? t.url : '', title: str(x.title),
      base: str(x.base), fork: str(x.fork), state: STATES[x.state] || '', repos: list(x.trees).map(tr => str(tr && tr.name)).filter(Boolean) };
  }

  // defaultNote says what a PR space's Default base is, for the base menu: where the PR forked from
  // its base, which askspace.go keeps as the space's base; '' for any other workspace.
  function defaultNote(a) {
    const s = spaceOf(a);
    return s.kind === PR && s.base ? `where the PR forked from ${s.base}` : '';
  }

  // tip says what an ask space is, for its workspace tab's tooltip.
  function tip(a) {
    const s = spaceOf(a);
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

  // outcomeText says what opening a space did, from askspace.go's answer: made, brought up to date,
  // at the head already, or which worktree stayed as it was or failed, and why.
  function outcomeText(a) {
    const s = spaceOf(a), res = list(a && a.results), fresh = !!(a && a.new);
    const by = (...kinds) => res.filter(r => r && kinds.includes(r.outcome));
    const placed = by(OUTCOMES.created, OUTCOMES.updated, OUTCOMES.current), added = by(OUTCOMES.created), moved = by(OUTCOMES.updated);
    const names = rs => join(rs.map(x => x.name));
    const parts = [];
    const r = placed[0];
    if (s.kind === PR && r) {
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

  // cleanupText says what cleaning a space up removes, and what stays: a PR space's ref of the PR's
  // head goes with its worktree, origin's refs fetched for it stay.
  function cleanupText(a) {
    const s = spaceOf(a), trees = s.repos, pr = s.kind === PR;
    const then = pr ? ', the ref of the PR\'s head Workbench fetched, then the folder' : ', then the folder';
    const what = trees.length ? `the worktree${trees.length === 1 ? '' : 's'} of ${join(trees)} with git worktree remove${then}` : 'the folder';
    return `Removes ${what}. The clones${clonesUnder()}, their branches and ${pr ? 'origin\'s refs' : 'the refs fetched for the space'} stay.`;
  }

  // ---- Ask a Question (askspace.js's ask): where a question reads, the repos, the recent questions

  // Where a question reads the code: the main space at origin/main, a ticket's workspace as it is, or
  // a pull request's space.
  const TICKET = 'ticket';
  const WHERES = [MAIN, TICKET, PR];
  // wheres are the places a question may read here: a pull request's space only while GitHub is on,
  // which fetches it.
  const wheres = () => WHERES.filter(w => w !== PR || P.feature('github'));
  const RECENT = 6; // the questions the dialog lists to reopen, those asked last
  const time = v => Date.parse(v) || 0;

  // repoPicks are the repos Ask a Question offers to read in the main space, from the clones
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

  // keptRepos is what Ask a Question keeps of the repos picked, for next time: {all: true} when every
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

  // questionRequest checks what Ask a Question asks for ({text, images, where, repos, ticket, pr},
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
    return str(key) || base(root);
  }

  // recentQuestions are the questions Ask a Question lists to reopen, of GET /api/agent/sessions?kind=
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
    PR, MAIN, TICKET, WHERES, wheres, RECENT, LIMITS, OUTCOMES, slug, target, normalize, treeDir, spaceOf, defaultNote, tip, prNote, outcomeText, lookupText, repoChoices,
    prRequest, mainRequest, cleanupText, short, repoPicks, keptRepos, ticketSpaces, questionRequest, whereOf, recentQuestions, askPlan, clonesUnder, noClonesText,
    mainFolder,
  };
})();

if (typeof module !== 'undefined') module.exports = askspaceutil;
