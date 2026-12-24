// gh.mjs stands in for gh in a demo world built or served with --github: a made-up GitHub of the
// board's pull requests and the teammates' (one asking your review, one you asked changes of that
// moved on since, one asking no one), kept in $DEMO_GH_STATE (github/prs.json of the world), as the
// Go tests' gh stand-ins (internal/testkit) stand in for it, with no network. Workbench finds it on
// the login PATH and turns GitHub on. It answers what Workbench asks of gh: gh api graphql (a PR by
// owner, repo and number; PRs by link and the searches, by alias; viewer, rateLimit, nodes), gh api repos/O/R/pulls/N, gh pr list,
// view, merge, ready, comment, edit and review, gh run rerun, gh config get user and gh auth status;
// anything else it refuses as gh refuses an unknown command. A PR whose CI runs goes green ciSeconds
// after it is first read; a merge makes the ticket's other open PRs' CI run again, on their new base.
// gh merges a PR only once it is approved and its CI green, as a protected branch has it.
//
//   gh demo show                     every PR as the state has it
//   gh demo ci URL running|green|red set a PR's CI (running: green again ciSeconds from now)
//
// Each call is logged to $DEMO_GH_LOG. $DEMO_GH_NOW (ms) stands in for the clock, for the tests.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ME = 'jo-example';
const STATE = process.env.DEMO_GH_STATE, LOG = process.env.DEMO_GH_LOG;
const now = () => Number(process.env.DEMO_GH_NOW) || Date.now();
const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const ROLLUP = { green: 'SUCCESS', running: 'PENDING', red: 'FAILURE' };

class Refusal extends Error {
  constructor(text, code = 1, stdout = '') { super(text); this.code = code; this.stdout = stdout; }
}

// ---- the state

function lock() {
  const dir = STATE + '.lock';
  for (let i = 0; ; i++) {
    try { mkdirSync(dir); return () => rmSync(dir, { recursive: true, force: true }); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try { if (Date.now() - statSync(dir).mtimeMs > 10000) rmSync(dir, { recursive: true, force: true }); } catch { /* gone meanwhile */ }
      if (i > 500) throw new Error(`gh: ${dir} stays locked`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

// settle turns the CI of every PR whose time came green, starting the clock of those read first now.
function settle(s) {
  let changed = false;
  for (const p of s.prs) {
    if (p.ci !== 'running') continue;
    if (!p.ciUntil) { p.ciUntil = now() + s.ciSeconds * 1000; changed = true; }
    if (now() >= p.ciUntil) { p.ci = 'green'; delete p.ciUntil; changed = true; }
  }
  return changed;
}

function withState(fn) {
  if (!STATE) throw new Refusal('gh: DEMO_GH_STATE is not set: run gh through the world\'s bin/gh');
  const unlock = lock();
  try {
    const s = JSON.parse(readFileSync(STATE, 'utf8'));
    let changed = settle(s);
    const out = fn(s, () => { changed = true; });
    if (changed) { writeFileSync(STATE + '.tmp', JSON.stringify(s, null, 2) + '\n'); renameSync(STATE + '.tmp', STATE); }
    return out;
  } finally { unlock(); }
}

const find = (s, repo, number) => s.prs.find(p => `${p.owner}/${p.repo}`.toLowerCase() === String(repo).toLowerCase() && p.number === Number(number));
const findURL = (s, url) => s.prs.find(p => p.url === url);
function must(pr, number) {
  if (!pr) throw new Refusal(`GraphQL: Could not resolve to a PullRequest with the number of ${number}. (repository.pullRequest)`);
  return pr;
}

// ---- the answers

export function decision(p) {
  const states = (p.reviews || []).map(r => r.state);
  return states.includes('CHANGES_REQUESTED') ? 'CHANGES_REQUESTED' : states.includes('APPROVED') ? 'APPROVED' : 'REVIEW_REQUIRED';
}

function mergeState(p) {
  if (p.state !== 'OPEN') return 'UNKNOWN';
  return p.ci === 'green' && decision(p) === 'APPROVED' ? 'CLEAN' : p.ci === 'red' ? 'UNSTABLE' : 'BLOCKED';
}

const actor = login => ({ __typename: 'User', login });

// authorOf is who opened a PR: a teammate's PR names them (author), the rest are the viewer's.
export const authorOf = p => p.author || ME;
const byMe = r => r.login === ME;

function node(p) {
  const run = `https://github.com/${p.owner}/${p.repo}/actions/runs/${p.number}00`;
  const check = { __typename: 'CheckRun', name: 'test', conclusion: p.ci === 'green' ? 'SUCCESS' : p.ci === 'red' ? 'FAILURE' : null, detailsUrl: run, url: run };
  const reviews = (p.reviews || []).map(r => ({ state: r.state, submittedAt: r.at || p.updatedAt, author: actor(r.login), commit: { oid: r.sha || p.sha } }));
  const mine = reviews.filter((r, i) => byMe(p.reviews[i])).at(-1);
  return {
    url: p.url, number: p.number, title: p.title, state: p.state, isDraft: !!p.draft,
    createdAt: p.createdAt, updatedAt: p.updatedAt, mergedAt: p.mergedAt || null, closedAt: p.state === 'OPEN' ? null : p.mergedAt || p.updatedAt,
    reviewDecision: decision(p), additions: p.additions || 0, deletions: p.deletions || 0,
    headRefOid: p.sha, headRefName: p.head, baseRefName: p.base || 'main',
    repository: { nameWithOwner: `${p.owner}/${p.repo}`, name: p.repo },
    author: actor(authorOf(p)), viewerDidAuthor: authorOf(p) === ME,
    viewerLatestReview: mine ? { state: mine.state, submittedAt: mine.submittedAt, commit: mine.commit } : null,
    viewerLatestReviewRequest: (p.requested || []).includes(ME) ? { asCodeOwner: false } : null,
    mergeable: p.state === 'OPEN' ? 'MERGEABLE' : 'UNKNOWN', mergeStateStatus: mergeState(p),
    commits: { nodes: [{ commit: { oid: p.sha, statusCheckRollup: ROLLUP[p.ci] ? { state: ROLLUP[p.ci], contexts: { nodes: [check] } } : null } }] },
    latestReviews: { nodes: reviews },
    reviews: { totalCount: reviews.length, nodes: reviews.map((r, i) => ({ id: `PRR_${p.number}_${i}`, url: `${p.url}#pullrequestreview-${p.number}${i}`, state: r.state, body: '', submittedAt: r.submittedAt, viewerDidAuthor: r.author.login === ME, author: r.author })) },
    reviewRequests: { nodes: (p.requested || []).map(login => ({ requestedReviewer: actor(login) })) },
    comments: { totalCount: 0, nodes: [] },
    reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    timelineItems: { nodes: [] },
  };
}

// matches is GitHub's search of q over the world's PRs: the qualifiers Workbench searches by (a
// leading - negates one), the rest of its words in a PR's title. Of the people qualifiers, author,
// involves, review-requested and reviewed-by know the viewer (@me) and a PR's author; nobody else
// is asked of anyone.
const NOBODY = ['commenter', 'mentions', 'assignee', 'team-review-requested'];
const isMe = v => v === '@me' || v === ME;
function compare(value, cond) {
  const m = /^(>=|<=|>|<)?(.+)$/.exec(cond);
  if (!value) return false;
  if (m[2].includes('..')) { const [a, b] = m[2].split('..'); return (a === '*' || value >= a) && (b === '*' || value <= b + '~'); }
  return { '>': value > m[2], '>=': value >= m[2], '<': value < m[2], '<=': value <= m[2] + '~' }[m[1]] ?? value.startsWith(m[2]);
}
export function matches(p, q) {
  for (const tok of String(q).match(/"[^"]*"|\S+/g) || []) {
    const [k0, ...rest] = tok.split(':'), v = rest.join(':');
    if (!v || tok.startsWith('"')) { if (!p.title.toLowerCase().includes(tok.replace(/"/g, '').toLowerCase())) return false; continue; }
    const not = k0.startsWith('-'), k = not ? k0.slice(1) : k0;
    if (['author', 'involves', 'review-requested', 'user-review-requested', 'reviewed-by'].includes(k)) {
      if (people(p, k, v) === not) return false;
      continue;
    }
    switch (k) {
      case 'is':
        if (v === 'issue' || (v === 'open' && p.state !== 'OPEN') || (v === 'merged' && p.state !== 'MERGED') ||
          (v === 'closed' && p.state === 'OPEN') || (v === 'draft' && !p.draft)) return false;
        break;
      case 'head': if (p.head !== v) return false; break;
      case 'base': if ((p.base || 'main') !== v) return false; break;
      case 'repo': if (`${p.owner}/${p.repo}`.toLowerCase() !== v.toLowerCase()) return false; break;
      case 'org': case 'user': if (p.owner.toLowerCase() !== v.toLowerCase()) return false; break;
      case 'merged': if (!compare(p.mergedAt, v)) return false; break;
      case 'updated': if (!compare(p.updatedAt, v)) return false; break;
      case 'created': if (!compare(p.createdAt, v)) return false; break;
      default: if (NOBODY.includes(k)) return false;
    }
  }
  return true;
}

// people answers a people qualifier of a search for p: who opened it, asked for or gave a review.
function people(p, k, v) {
  const who = isMe(v) ? ME : v, asked = (p.requested || []).includes(who), reviewed = (p.reviews || []).some(r => r.login === who);
  switch (k) {
    case 'author': return authorOf(p) === who;
    case 'involves': return authorOf(p) === who || asked || reviewed;
    case 'reviewed-by': return reviewed;
    default: return asked;
  }
}

function graphql(s, vars) {
  const q = vars.query || '', data = {};
  if (/viewer\s*\{\s*login/.test(q)) data.viewer = { login: ME };
  if (/rateLimit/.test(q)) data.rateLimit = { cost: 1, remaining: 4999, resetAt: iso(now() + 3600000) };
  if (/nodes\(ids:/.test(q)) data.nodes = [];
  if (/repository\(owner:/.test(q)) {
    const p = find(s, `${vars.owner}/${vars.repo}`, vars.number);
    if (!p) {
      const body = { data: { repository: { pullRequest: null } }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'], message: `Could not resolve to a PullRequest with the number of ${vars.number}.` }] };
      throw new Refusal(`gh: Could not resolve to a PullRequest with the number of ${vars.number}.`, 1, JSON.stringify(body));
    }
    data.repository = { pullRequest: node(p) };
  }
  for (const m of q.matchAll(/(\w+)\s*:\s*resource\(url:\s*\$(\w+)\)/g)) {
    const p = findURL(s, String(vars[m[2]] || '').replace(/\/$/, ''));
    data[m[1]] = p ? node(p) : null;
  }
  for (const m of q.matchAll(/(?:(\w+)\s*:\s*)?search\(([^)]*)\)(\s*@include\(if:\s*\$(\w+)\))?/g)) {
    if (m[4] && vars[m[4]] !== 'true') continue;
    const name = /query:\s*\$(\w+)/.exec(m[2]), first = /first:\s*(\d+)/.exec(m[2]);
    const hits = s.prs.filter(p => matches(p, name ? vars[name[1]] : '')).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    data[m[1] || 'search'] = { issueCount: hits.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: hits.slice(0, first ? Number(first[1]) : 100).map(node) };
  }
  return JSON.stringify({ data });
}

// fields reads gh's typed fields, -f k=v and -F k=v, and the flags after them.
function fields(args) {
  const vars = {}, flags = {};
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-f' || args[i] === '-F' || args[i] === '--raw-field' || args[i] === '--field') && args[i + 1] !== undefined) {
      const [k, ...v] = args[++i].split('='); vars[k] = v.join('=');
    } else if (args[i].startsWith('-')) {
      flags[args[i]] = args[i + 1] !== undefined && !args[i + 1].startsWith('-') ? args[++i] : true;
    } else (flags._ ||= []).push(args[i]);
  }
  return { vars, flags };
}

const pick = (o, list) => (list ? Object.fromEntries(String(list).split(',').map(k => [k, o[k] ?? null])) : o);
function summary(p) {
  return { number: p.number, url: p.url, title: p.title, state: p.state, isDraft: !!p.draft, createdAt: p.createdAt, updatedAt: p.updatedAt,
    mergedAt: p.mergedAt || null, closedAt: p.state === 'OPEN' ? null : p.mergedAt || p.updatedAt, headRefName: p.head, baseRefName: p.base || 'main',
    headRefOid: p.sha, author: { login: authorOf(p) }, mergeCommit: p.state === 'MERGED' ? { oid: p.mergeSha } : null, reviewDecision: decision(p) };
}

// target is the PR a gh pr command names: a number with -R OWNER/REPO, or its address.
function target(s, flags) {
  const [ref] = flags._ || [];
  const p = /^https:\/\//.test(ref || '') ? findURL(s, ref) : find(s, flags['-R'] || flags['--repo'], ref);
  if (!p) throw new Refusal(`GraphQL: Could not resolve to a PullRequest with the number of ${ref}. (repository.pullRequest)`);
  return p;
}

const STYLE = { '--squash': 'Squashed and merged', '--merge': 'Merged', '--rebase': 'Rebased and merged' };

function prCommand(s, verb, args, dirty, stdin) {
  const { flags } = fields(args);
  const name = p => `${p.owner}/${p.repo}#${p.number}`;
  switch (verb) {
    case 'list': {
      const repo = flags['--repo'] || flags['-R'], head = flags['--head'], state = flags['--state'] || 'open';
      const hits = s.prs.filter(p => `${p.owner}/${p.repo}`.toLowerCase() === String(repo).toLowerCase() && (!head || p.head === head) &&
        (state === 'all' || (state === 'open' ? p.state === 'OPEN' : state === 'merged' ? p.state === 'MERGED' : p.state !== 'OPEN')));
      return JSON.stringify(hits.map(p => pick(summary(p), flags['--json'])));
    }
    case 'view': return JSON.stringify(pick(summary(target(s, flags)), flags['--json']));
    case 'merge': {
      const p = target(s, flags), style = Object.keys(STYLE).find(f => flags[f]) || '--merge';
      if (p.state === 'MERGED') throw new Refusal(`X Pull request ${name(p)} was already merged`);
      if (p.state !== 'OPEN') throw new Refusal(`X Pull request ${name(p)} is closed`);
      if (p.draft) throw new Refusal(`X Pull request ${name(p)} is still a draft`);
      if (p.ci !== 'green' || decision(p) !== 'APPROVED') throw new Refusal(`X Pull request ${name(p)} is not mergeable: the base branch policy prohibits the merge.`);
      Object.assign(p, { state: 'MERGED', mergedAt: iso(now()), updatedAt: iso(now()), mergeSha: p.sha.split('').reverse().join('') });
      for (const o of s.prs) if (o !== p && o.ticket === p.ticket && o.state === 'OPEN') { o.ci = 'running'; o.ciUntil = now() + s.ciSeconds * 1000; }
      dirty();
      return { err: `✓ ${STYLE[style]} pull request ${name(p)} (${p.title})\n` };
    }
    case 'ready': {
      const p = target(s, flags);
      if (!p.draft) return { err: `! Pull request ${name(p)} is already "ready for review"\n` };
      p.draft = false; p.updatedAt = iso(now()); dirty();
      return { err: `✓ Pull request ${name(p)} is marked as "ready for review"\n` };
    }
    case 'comment': { const p = target(s, flags); return `${p.url}#issuecomment-${p.number}${String(stdin.length).padStart(3, '0')}\n`; }
    case 'edit': return target(s, flags).url + '\n';
    case 'review': {
      const p = target(s, flags);
      if (flags['--approve'] || flags['-a']) throw new Refusal('failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)');
      if (flags['--request-changes'] || flags['-r']) throw new Refusal('failed to create review: GraphQL: Can not request changes on your own pull request (addPullRequestReview)');
      return { err: `✓ Reviewed pull request ${name(p)}\n` };
    }
  }
  throw new Refusal(`unknown command "${verb}" for "gh pr"`);
}

// gh answers argv as gh: {out, err, code}.
export function gh(argv, stdin = '') {
  const [cmd, sub, ...rest] = argv;
  try {
    const said = (() => {
      if (cmd === 'config' && sub === 'get') return ME + '\n';
      if (cmd === 'auth' && sub === 'status') return { err: `github.com\n  ✓ Logged in to github.com account ${ME} (the demo's made-up GitHub)\n` };
      if (cmd === 'api' && sub === 'graphql') {
        const { vars, flags } = fields(rest);
        if (flags['--hostname'] && flags['--hostname'] !== 'github.com') throw new Refusal(`gh: the demo's GitHub is github.com alone, not ${flags['--hostname']}`);
        return withState(s => graphql(s, vars));
      }
      if (cmd === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(sub || '')) {
        const [, owner, repo, , number] = sub.split('/');
        return withState(s => {
          const p = must(find(s, `${owner}/${repo}`, number), number);
          return JSON.stringify({ number: p.number, html_url: p.url, title: p.title, state: p.state === 'OPEN' ? 'open' : 'closed', merged: p.state === 'MERGED', head: { sha: p.sha, ref: p.head }, base: { ref: p.base || 'main' } });
        });
      }
      if (cmd === 'pr') return withState((s, dirty) => prCommand(s, sub, rest, dirty, stdin));
      if (cmd === 'run' && sub === 'rerun') {
        const { flags } = fields(rest);
        return withState((s, dirty) => {
          for (const p of s.prs) if (`${p.owner}/${p.repo}` === flags['-R'] && p.ci === 'red') { p.ci = 'running'; p.ciUntil = now() + s.ciSeconds * 1000; dirty(); }
          return { err: `✓ Requested rerun (failed jobs) of run ${(flags._ || [])[0]}\n` };
        });
      }
      if (cmd === 'demo' && sub === 'show') return withState(s => JSON.stringify(s.prs.map(p => ({ url: p.url, state: p.state, ci: p.ci, review: decision(p) })), null, 2));
      if (cmd === 'demo' && sub === 'ci' && ROLLUP[rest[1]]) {
        return withState((s, dirty) => {
          const p = findURL(s, rest[0]);
          if (!p) throw new Refusal(`gh demo: no PR ${rest[0]}`);
          p.ci = rest[1]; delete p.ciUntil;
          if (p.ci === 'running') p.ciUntil = now() + s.ciSeconds * 1000;
          dirty();
          return `${p.url}: CI ${p.ci}\n`;
        });
      }
      throw new Refusal(`unknown command "${[cmd, sub].filter(Boolean).join(' ')}" for "gh"`);
    })();
    const r = typeof said === 'string' ? { out: said } : said;
    return { out: r.out || '', err: r.err || '', code: 0 };
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    return { out: err.stdout ? err.stdout + '\n' : '', err: err.message + '\n', code: err.code };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  if (LOG) appendFileSync(LOG, `${iso(Date.now())} ${JSON.stringify(argv)}\n`);
  const stdin = argv[0] === 'pr' && argv[1] === 'comment' ? readFileSync(0, 'utf8') : ''; // --body-file -
  const r = gh(argv, stdin);
  process.stdout.write(r.out);
  process.stderr.write(r.err);
  process.exitCode = r.code;
}
