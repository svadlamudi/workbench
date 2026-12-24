// demo.mjs builds the demo world, a ticket of a made-up team in review beside the rest of the team's
// board, and takes the README's screenshots from a Workbench running in that world (shots says which).
// Nothing in the world is anyone's own: the team is Acme (examples/profile), the ticket PROJ-12,
// "Export invoices as CSV", with repos api and web of this folder (repos/), each clone's origin a bare
// repository of the world that moved on after the ticket's branches left it, its plans, QA report and
// hand-off (docs/), captures and a recording rendered from app/invoices.html, the review comments of
// comments.json, sent through Workbench's own routes, and the walkthrough of tour.json; the other
// tickets of the board are board.json's, written into the ledger as they are.
//
//   node testdata/demo/demo.mjs world --out DIR --workbench BIN   build the world in DIR (new or empty)
//   node testdata/demo/demo.mjs shots --out DIR --workbench BIN   take the screenshots in it, into --docs
//   node testdata/demo/demo.mjs all   --out DIR --workbench BIN   both, one after the other
//   node testdata/demo/demo.mjs serve --out DIR --workbench BIN   run Workbench in it until Ctrl-C
//
// --github, with world (once the world is built) or serve, puts the made-up GitHub of gh.mjs on the
// world's PATH: Workbench turns GitHub on, and a merge run, the PRs pane and the inbox read the
// board's PRs from it. shots refuses a world that has it: the screenshots are of GitHub off.
//
// Options: --port (7979), --tmux-socket (workbench-demo), --cdp-port (9339), --chrome (Chrome's
// binary: $CHROME, else macOS's, else google-chrome or chromium on PATH), --docs (where the
// screenshots go, DIR/shots by default) and --fonts DIR: a folder holding Inter and JetBrains Mono
// (Inter-Regular.otf, JetBrainsMono-Regular.ttf and the like), which the page gets in place of Google's
// fonts. Chrome runs headless with a profile of its own in DIR and loads nothing but Workbench's
// pages, those fonts and the world's files; without --fonts the page asks Google for its fonts, as
// Workbench does. BIN is a build of this tree: go build -o /tmp/workbench . from its root.
//
// The world, all of it in DIR: home/, the HOME every program of the demo runs with: code/ the clones,
// code/spaces/PROJ-12 the ticket's space, tickets/ the ledger, .cache/tix the sandbox's made-up logins, bin/tix the ticket tool (tix.mjs) and
// bin/agent, which stands in for claude and codex (agent.mjs), bin/walk, which stands in for claude
// writing a walkthrough (walk.mjs), and with --github bin/gh (gh.mjs, its state in github/prs.json);
// config/, Workbench's config folder,
// examples/profile as its profile; logs/. Workbench answers on 127.0.0.1 only, its terminals on a tmux
// socket of their own, which the demo refuses to share with a tmux server already running and stops
// once done. Its login password is in config/config.json.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jobAnswer, settled } from './jobs.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const KEY = 'PROJ-12', TITLE = 'Export invoices as CSV', REPOS = ['api', 'web'], DOCS = 'ticket-docs';
const AUTHOR = { name: 'Jo Example', email: 'you@example.com' };
const WINDOW = { width: 1600, height: 950 }; // the screenshots' window, as the README's others: the Plan tab is its right panel, 640 wide
const CAPTURE = { width: 1280, height: 800 };
const VIDEO = `${KEY.toLowerCase()}_after_export.webm`; // the QA recording of the export
const SHOT_MARGIN = 16; // px of the page around the Submit Review dialog in its screenshot
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const USAGE = `usage: node testdata/demo/demo.mjs world|shots|all|serve --out DIR --workbench BIN
  [--port 7979] [--tmux-socket workbench-demo] [--cdp-port 9339] [--chrome PATH] [--docs DIR] [--fonts DIR] [--github]`;

function options(argv) {
  const [verb, ...rest] = argv;
  const o = { verb, port: 7979, tmuxSocket: 'workbench-demo', cdpPort: 9339, chrome: '', docs: '', fonts: '', out: '', workbench: '', github: false };
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!(name in o) || name === 'verb') throw new Error(USAGE);
    if (typeof o[name] === 'boolean') { o[name] = true; continue; }
    if (rest[i + 1] === undefined) throw new Error(USAGE);
    o[name] = typeof o[name] === 'number' ? Number(rest[++i]) : rest[++i];
  }
  if (!['world', 'shots', 'all', 'serve'].includes(verb) || !o.out || !o.workbench) throw new Error(USAGE);
  if (o.github && !['world', 'serve'].includes(verb)) throw new Error('--github goes with world or serve: the screenshots are of a world with GitHub off');
  if (!/^[A-Za-z0-9_.-]+$/.test(o.tmuxSocket)) throw new Error(`bad --tmux-socket ${o.tmuxSocket}: letters, digits, '.', '_' and '-'`);
  o.workbench = resolve(o.workbench);
  return o;
}

// ---- the world

// world names the folders of the world in out, and the environment its programs run with: its HOME,
// a PATH of the system's folders and its own bin, and of the caller's variables only TZ.
function world(out) {
  mkdirSync(out, { recursive: true });
  const dir = realpathSync(out), home = join(dir, 'home');
  const w = {
    dir, home, config: join(dir, 'config'), logs: join(dir, 'logs'), tmp: join(dir, 'tmp'), chrome: join(dir, 'chrome'),
    clones: join(home, 'code'), spaces: join(home, 'code', 'spaces'), tickets: join(home, 'tickets'), bin: join(home, 'bin'),
  };
  w.space = join(w.spaces, KEY);
  w.docs = join(w.space, DOCS);
  w.env = {
    HOME: home, USER: 'demo', LOGNAME: 'demo', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TZ: process.env.TZ || 'UTC',
    PATH: `${w.bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: w.tmp,
    XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), XDG_DATA_HOME: join(home, '.local', 'share'),
    GIT_CONFIG_NOSYSTEM: '1', DEMO_AGENT_LOG: join(w.logs, 'agent.log'),
    DEMO_GH_STATE: join(dir, 'github', 'prs.json'), DEMO_GH_LOG: join(dir, 'logs', 'gh.log'),
    TIX_TICKETS: w.tickets, TIX_CLONES: w.clones, TIX_SPACES: w.spaces, TIX_DOCS: DOCS,
  };
  return w;
}

function run(w, cmd, args, opts = {}) {
  return execFileSync(cmd, args, { env: w.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

const git = (w, cwd, ...args) => run(w, 'git', args, {
  cwd, env: { ...w.env, GIT_AUTHOR_NAME: AUTHOR.name, GIT_AUTHOR_EMAIL: AUTHOR.email, GIT_COMMITTER_NAME: AUTHOR.name, GIT_COMMITTER_EMAIL: AUTHOR.email,
    GIT_AUTHOR_DATE: '2026-10-01T09:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T09:00:00Z' },
});
const tix = (w, ...args) => run(w, join(w.bin, 'tix'), args).trim();

// q quotes a word for sh; script writes an executable shell script.
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
function script(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

// tools puts the ticket tool and the stand-ins of the agent and of claude writing a walkthrough in
// the world's bin, run by the node running this, and gives the login shell the world's PATH, and a prompt that names no user or machine, and
// git the demo's author, whom Workbench's own commits (Break Up Changes') name too.
function tools(w) {
  mkdirSync(w.bin, { recursive: true });
  for (const f of ['tix.mjs', 'agent.mjs', 'walk.mjs']) copyFileSync(join(here, f), join(w.bin, f));
  const vars = ['TIX_TICKETS', 'TIX_CLONES', 'TIX_SPACES', 'TIX_DOCS', 'DEMO_AGENT_LOG'].map(k => `${k}=${q(w.env[k])}`).join(' ');
  script(join(w.bin, 'tix'), `${vars} exec ${q(process.execPath)} ${q(join(w.bin, 'tix.mjs'))} "$@"`);
  script(join(w.bin, 'agent'), `DEMO_AGENT_LOG=${q(w.env.DEMO_AGENT_LOG)} exec ${q(process.execPath)} ${q(join(w.bin, 'agent.mjs'))} "$@"`);
  script(join(w.bin, 'walk'), `DEMO_AGENT_LOG=${q(w.env.DEMO_AGENT_LOG)} exec ${q(process.execPath)} ${q(join(w.bin, 'walk.mjs'))} "$@"`);
  writeFileSync(join(w.home, '.profile'), `PATH=${q(w.env.PATH)}\nexport PATH\nPS1='\\W $ '\nexport PS1\n`);
  writeFileSync(join(w.home, '.gitconfig'), `[user]\n\tname = ${AUTHOR.name}\n\temail = ${AUTHOR.email}\n`);
}

// configure writes Workbench's config, its machine keys as examples/profile/config-additions.json
// has them (but jira_rest: Jira is off here), every agent command the stand-in (the walkthrough's
// bin/walk), and copies
// examples/profile in as the profile.
function configure(w, o) {
  mkdirSync(w.config, { recursive: true });
  const agent = [join(w.bin, 'agent')];
  const cfg = {
    listen: `127.0.0.1:${o.port}`, password: randomBytes(9).toString('base64url'), secret: randomBytes(32).toString('hex'),
    projects: [], discover: [], hidden: [], tmux_socket: o.tmuxSocket, refresh_every: '0', auto_walkthrough: false,
    login_shell: '/bin/sh', clones_dir: '~/code', spaces_dir: '~/code/spaces', tickets_dir: '~/tickets', ticket_cli: '~/bin/tix',
    ticket_cwd: '~/code', docs_dir: '~/notes/docs', artifact_dirs: ['~/captures'],
    claude_sessions_dir: '~/.claude/sessions', claude_projects_dir: '~/.claude/projects',
    ticket_command: [...agent, '{key}', '{prompt}'], terminal_claude_cmd: agent, terminal_codex_cmd: agent, agent_cmd: agent,
    walkthrough_cmd: [join(w.bin, 'walk')], codex_cmd: agent,
  };
  writeFileSync(join(w.config, 'config.json'), JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  const profile = join(w.config, 'profile');
  mkdirSync(profile, { recursive: true });
  copyFileSync(join(root, 'examples', 'profile', 'profile.json'), join(profile, 'profile.json'));
  for (const d of ['prompts', 'texts']) cpSync(join(root, 'examples', 'profile', d), join(profile, d), { recursive: true });
  for (const d of ['notes/docs', 'captures', '.claude/sessions', '.claude/projects']) mkdirSync(join(w.home, d), { recursive: true });
}

// repos makes the clones, each with its main branch of repos/<name>/main.
function repos(w) {
  for (const name of REPOS) {
    const clone = join(w.clones, name);
    mkdirSync(clone, { recursive: true });
    git(w, clone, 'init', '-q', '-b', 'main');
    cpSync(join(here, 'repos', name, 'main'), clone, { recursive: true });
    git(w, clone, 'add', '-A');
    git(w, clone, 'commit', '-q', '-m', name === 'api' ? 'List an account\'s invoices' : 'Show an account\'s invoices');
  }
}

// origins gives each clone an origin, a bare repository of the world (origin/), whose main then moves
// on by UPSTREAM's commits, made in a clone of its own: the ticket's branches, made from the clone's
// main, fall behind origin/main, which Pull in latest main offers to bring them up to.
function origins(w) {
  for (const name of REPOS) {
    const bare = join(w.dir, 'origin', name + '.git'), clone = join(w.clones, name);
    git(w, w.dir, 'clone', '-q', '--bare', clone, bare);
    git(w, clone, 'remote', 'add', 'origin', bare);
    git(w, clone, 'fetch', '-q', 'origin');
    git(w, clone, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
  }
}

// UPSTREAM are the commits that land on origin's main after the ticket's branches left it: a line
// added to a file, by repo.
const UPSTREAM = {
  api: [['README.md', '\nInvoices are listed newest first.\n', 'Say how the invoices are ordered'], ['README.md', '\nThe list is paged 50 at a time.\n', 'Document the page size']],
  web: [['README.md', '\nThe invoices list keeps its filters in the URL.\n', 'Note where the list keeps its filters']],
};

function upstream(w) {
  for (const [name, commits] of Object.entries(UPSTREAM)) {
    const tmp = join(w.tmp, 'upstream-' + name);
    git(w, w.dir, 'clone', '-q', join(w.dir, 'origin', name + '.git'), tmp);
    for (const [file, line, subject] of commits) {
      writeFileSync(join(tmp, file), readFileSync(join(tmp, file), 'utf8') + line);
      git(w, tmp, 'commit', '-q', '-am', subject);
    }
    git(w, tmp, 'push', '-q', 'origin', 'main');
    rmSync(tmp, { recursive: true, force: true });
  }
}

// at sets a file's times to the given minutes ago.
const at = (path, minutesAgo) => { const t = new Date(Date.now() - minutesAgo * 60000); utimesSync(path, t, t); };

// ticket starts PROJ-12 with the ticket tool: its space with a worktree of each repo, the changes of
// repos/<name>/ticket left uncommitted in them, and the docs of round 1 of its review.
function ticket(w) {
  tix(w, 'start', KEY, '--title', TITLE, '--jira', `https://example.atlassian.net/browse/${KEY}`);
  tix(w, 'space', KEY, ...REPOS);
  for (const name of REPOS) {
    cpSync(join(here, 'repos', name, 'ticket'), join(w.space, name), { recursive: true });
    git(w, join(w.space, name), 'add', '-A');
    git(w, join(w.space, name), 'commit', '-q', '-m', `${KEY}: ${TITLE}`);
  }
  const ages = { 'PROJ-12-dialog-plan.md': 4320, 'PROJ-12-export-plan.md': 4200, 'PROJ-12-qa-1.md': 2900, 'PROJ-12-review.md': 2880 };
  for (const [name, age] of Object.entries(ages)) {
    copyFileSync(join(here, 'docs', 'round1', name), join(w.docs, name));
    at(join(w.docs, name), age);
  }
  tix(w, 'set', KEY, 'status', 'awaiting-review');
  tix(w, 'set', KEY, 'next', 'review the hand-off');
}

// team writes the rest of the team's board into the ledger beside PROJ-12, as board.json has it, its
// times made of the days, minutes and hours it gives relative to now.
function team(w) {
  const day = n => { const d = new Date(Date.now() - n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const minutesAgo = n => new Date(Date.now() - n * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  const hoursOn = n => new Date(Date.now() + n * 3600000).toISOString().replace(/\.\d+Z$/, 'Z');
  for (const t of JSON.parse(readFileSync(join(here, 'board.json'), 'utf8')).tickets) {
    const sandbox = t.sandbox && { ...t.sandbox, expires: hoursOn(t.sandbox.expires),
      deployed: Object.fromEntries(Object.entries(t.sandbox.deployed || {}).map(([app, d]) => [app, { ...d, at: minutesAgo(d.at) }])) };
    const entry = {
      key: t.key, title: t.title, jira: t.key.startsWith('nt-') ? '' : `https://example.atlassian.net/browse/${t.key}`, status: t.status,
      started: day(t.started), updated: minutesAgo(t.updated), completed: t.completed === undefined ? null : day(t.completed),
      next: t.next || '', notes: '', review: '', ci: t.ci || '', refreshed: minutesAgo(5), repos: t.repos || {}, sessions: {}, deploy: {},
      ...(sandbox ? { sandbox } : {}), jira_sync: null,
    };
    writeFileSync(join(w.tickets, t.key + '.json'), JSON.stringify(entry, null, 2) + '\n');
  }
}

// fakeGitHub puts gh.mjs in the world's bin as gh, which turns Workbench's GitHub on at its next
// start, and writes its state, github/prs.json, unless the world has one: a PR for each the board's
// ledger entries record, its ticket, branch, state and CI as board.json has them, its reviews as
// github.json does, the teammates' PRs github.json lists, and how long a PR's CI runs.
function fakeGitHub(w) {
  const state = w.env.DEMO_GH_STATE;
  if (!existsSync(state)) {
    const gh = JSON.parse(readFileSync(join(here, 'github.json'), 'utf8'));
    const minutesAgo = n => new Date(Date.now() - n * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
    const prs = [];
    for (const t of JSON.parse(readFileSync(join(here, 'board.json'), 'utf8')).tickets) {
      for (const r of Object.values(t.repos || {})) {
        const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(r.pr || '');
        if (!m) continue;
        const state = r.state || 'OPEN', more = gh.prs[r.pr] || {};
        prs.push({ url: r.pr, owner: m[1], repo: m[2], number: Number(m[3]), ticket: t.key, title: `${t.key}: ${t.title}`, state, draft: false,
          ci: r.ci || t.ci || 'none', head: r.branch, base: 'main', sha: createHash('sha1').update(r.pr).digest('hex'),
          createdAt: minutesAgo(t.started * 1440), updatedAt: minutesAgo(t.updated), mergedAt: state === 'MERGED' ? minutesAgo(t.updated) : null,
          additions: more.additions || 0, deletions: more.deletions || 0, requested: more.requested || [],
          reviews: (more.reviews || []).map(v => ({ ...v, at: minutesAgo(t.updated + 30) })) });
      }
    }
    for (const t of gh.teammates || []) {
      const [, owner, repo, number] = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(t.url);
      const sha = createHash('sha1').update(t.url).digest('hex'), before = createHash('sha1').update(t.url + ' before').digest('hex');
      prs.push({ url: t.url, owner, repo, number: Number(number), author: t.author, ticket: t.key, title: `${t.key}: ${t.title}`, state: 'OPEN', draft: false,
        ci: t.ci, head: `${t.author}/${t.key}`, base: 'main', sha, createdAt: minutesAgo(t.days * 1440 + t.updated), updatedAt: minutesAgo(t.updated), mergedAt: null,
        additions: t.additions, deletions: t.deletions, requested: t.requested || [],
        reviews: (t.reviews || []).map(({ before: old, ...v }) => ({ ...v, at: minutesAgo(t.updated + 60), ...(old ? { sha: before } : {}) })) });
    }
    mkdirSync(dirname(state), { recursive: true });
    writeFileSync(state, JSON.stringify({ ciSeconds: gh.ciSeconds, prs }, null, 2) + '\n');
  }
  copyFileSync(join(here, 'gh.mjs'), join(w.bin, 'gh.mjs'));
  const vars = ['DEMO_GH_STATE', 'DEMO_GH_LOG'].map(k => `${k}=${q(w.env[k])}`).join(' ');
  script(join(w.bin, 'gh'), `${vars} exec ${q(process.execPath)} ${q(join(w.bin, 'gh.mjs'))} "$@"`);
}

// revise is the ticket session's answer to review round 1: the plan and the hand-off revised in place
// (docs/round2), and the ticket handed off again.
function revise(w) {
  for (const name of readdirSync(join(here, 'docs', 'round2'))) copyFileSync(join(here, 'docs', 'round2', name), join(w.docs, name));
  tix(w, 'set', KEY, 'status', 'awaiting-review');
  tix(w, 'set', KEY, 'next', 'review round 2');
}

// ---- Workbench

function tmuxBin() {
  const r = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  return ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(p => existsSync(p)) || '';
}

const tmuxAnswers = (w, socket) => spawnSync(tmuxBin(), ['-L', socket, 'list-sessions'], { env: w.env, stdio: 'ignore' }).status === 0;

// serve starts Workbench in the world, its output in logs/workbench.log, once no tmux server answers on
// its socket: stop() ends it and the tmux server it started.
async function serve(w, o) {
  if (!tmuxBin()) throw new Error('tmux is not installed: the review rounds go to a ticket session in tmux');
  if (tmuxAnswers(w, o.tmuxSocket)) throw new Error(`a tmux server answers on the socket ${o.tmuxSocket} already: pick another --tmux-socket`);
  const origin = `http://127.0.0.1:${o.port}`;
  if (await fetch(origin + '/api/session').then(() => true, () => false)) throw new Error(`something answers on ${origin} already: pick another --port`);
  mkdirSync(w.logs, { recursive: true });
  mkdirSync(w.tmp, { recursive: true });
  const log = openSync(join(w.logs, 'workbench.log'), 'a');
  const proc = spawn(o.workbench, ['-config', join(w.config, 'config.json')], { env: w.env, cwd: w.home, stdio: ['ignore', log, log] });
  closeSync(log);
  let exited = false;
  proc.on('exit', () => { exited = true; });
  for (let i = 0; ; i++) {
    if (exited) throw new Error(`Workbench exited: see ${join(w.logs, 'workbench.log')}`);
    try { if ((await fetch(origin + '/api/session')).ok) break; } catch { /* not up yet */ }
    if (i > 150) { proc.kill('SIGKILL'); throw new Error(`Workbench did not answer on ${origin}`); }
    await sleep(100);
  }
  const stop = async () => {
    if (!exited) {
      proc.kill('SIGTERM');
      for (let i = 0; i < 100 && !exited; i++) await sleep(100);
      if (!exited) proc.kill('SIGKILL');
    }
    if (tmuxAnswers(w, o.tmuxSocket)) spawnSync(tmuxBin(), ['-L', o.tmuxSocket, 'kill-server'], { env: w.env, stdio: 'ignore' });
  };
  return { origin, stop, cookie: await signIn(w, origin) };
}

// signIn logs in as the login page does and answers the session cookie.
async function signIn(w, origin) {
  const { password } = JSON.parse(readFileSync(join(w.config, 'config.json'), 'utf8'));
  const res = await fetch(origin + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password }) });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie.includes('=')) throw new Error(`the login failed: ${res.status}`);
  return cookie;
}

async function api(srv, method, path, body) {
  const headers = body ? { cookie: srv.cookie, 'content-type': 'application/json' } : { cookie: srv.cookie };
  const res = await fetch(srv.origin + path, { method, headers, body: body && JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.trim()}`);
  return text ? JSON.parse(text) : null;
}

// lineOf is the first line of a file that holds text, from 1.
function lineOf(path, text) {
  const n = readFileSync(path, 'utf8').split('\n').findIndex(l => l.includes(text));
  if (n < 0) throw new Error(`${path} has no line holding ${JSON.stringify(text)}`);
  return n + 1;
}

// comment leaves one of comments.json's comments as a draft: on lines of a doc, on a capture at the
// spot of its element (spots), a recording's at its time on the still of that frame (uploaded first),
// or on lines of a file of the space.
async function comment(w, srv, spots, c) {
  const workspace = w.space;
  if (c.doc) {
    const start = lineOf(join(w.docs, c.doc), c.at);
    return api(srv, 'POST', '/api/reviews/comments', { workspace, kind: 'doc', doc: { key: KEY, name: c.doc, quote: c.quote || '' },
      start, end: start + (c.lines || 1) - 1, body: c.body });
  }
  if (c.capture) {
    const s = spots[c.capture] && spots[c.capture][c.on];
    if (!s) throw new Error(`no spot of ${c.on} on ${c.capture}`);
    const media = c.shape === 'box' ? { shape: 'box', x: s.x, y: s.y, w: s.w, h: s.h } : { shape: 'point', x: s.x + s.w / 2, y: s.y + s.h / 2 };
    if (c.time !== undefined) {
      const res = await fetch(`${srv.origin}/api/attachments?key=${KEY}`, { method: 'POST', headers: { cookie: srv.cookie, 'content-type': 'image/png' }, body: readFileSync(stillOf(w, c.capture)) });
      if (!res.ok) throw new Error(`POST /api/attachments: ${res.status} ${(await res.text()).trim()}`);
      Object.assign(media, { time: c.time, still: (await res.json()).path });
    }
    return api(srv, 'POST', '/api/reviews/comments', { workspace, kind: 'media', media: { key: KEY, name: c.capture, ...media }, body: c.body });
  }
  const start = lineOf(join(w.space, c.file), c.at);
  return api(srv, 'POST', '/api/reviews/comments', { workspace, file: c.file, side: 'new', start, end: start, body: c.body });
}

const review = (w, srv) => api(srv, 'GET', '/api/reviews?' + new URLSearchParams({ workspace: w.space }));

// rounds leaves review round 1's comments and sends it to the ticket's session (the stand-in), takes
// the session's answer (revise), and leaves round 2's first drafts.
async function rounds(w, srv, spots) {
  const plan = JSON.parse(readFileSync(join(here, 'comments.json'), 'utf8'));
  const made = [];
  for (const c of plan.round1.comments) made.push([await comment(w, srv, spots, c), c.did]);
  const sent = await api(srv, 'POST', '/api/reviews/submit', { workspace: w.space, verdict: 'changes', summary: plan.round1.summary, cols: 160, rows: 48 });
  if (!sent.ok || !sent.delivered || sent.delivered === 'none') throw new Error(`round 1 did not reach the ticket session: ${JSON.stringify(sent)}`);
  revise(w);
  // the agent records what came of round 1: an entry a comment, each led by the comment's id
  const outcome = `## Round 1\n\n${made.filter(([, did]) => did).map(([m, did]) => `- ${m.id} ${did}`).join('\n')}\n`;
  await api(srv, 'POST', '/api/reviews/rounds/outcome', { workspace: w.space, round: 1, outcome });
  const after = await review(w, srv);
  const outdated = after.comments.filter(c => c.status === 'outdated').length;
  if (outdated !== 3) throw new Error(`round 1 left ${outdated} comments outdated, not 3: ${JSON.stringify(after.comments.map(c => [c.status, c.body]))}`);
  const answered = after.comments.filter(c => c.resolution && c.resolution.did && c.resolution.round === 1).length;
  if (answered !== made.length) throw new Error(`round 1's outcome answered ${answered} comments, not ${made.length}`);
  for (const c of plan.round2) await comment(w, srv, spots, c);
}

// STACK is PROJ-14's stack, as Break Up Changes makes one: its space's change, a commit per repo of
// repos/<repo>/stack, broken up into a group per repo, stacked.
const STACK = { key: 'PROJ-14', pieces: [
  { repo: 'api', title: 'Tax per line in the API', slug: 'tax-api' },
  { repo: 'web', title: 'Tax column on the invoice', slug: 'tax-column' },
] };

// stack gives PROJ-14 of the board its space, a worktree of each repo on me/PROJ-14 with the change
// committed, its ledger entry's time kept as board.json has it, then breaks the space up through
// Break Up Changes' own route (POST /api/stacks/breakup, a job waited on to its end, and the stack
// check it starts after) into PROJ-14-stack/G1 and G2.
async function stack(w, srv) {
  const { key, pieces } = STACK, space = join(w.spaces, key), entry = join(w.tickets, key + '.json');
  const was = JSON.parse(readFileSync(entry, 'utf8'));
  tix(w, 'space', key, ...pieces.map(p => p.repo));
  writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, 'utf8')), updated: was.updated }, null, 2) + '\n');
  for (const { repo } of pieces) {
    cpSync(join(here, 'repos', repo, 'stack'), join(space, repo), { recursive: true });
    git(w, join(space, repo), 'add', '-A');
    git(w, join(space, repo), 'commit', '-q', '-m', `${key}: ${was.title}`);
  }
  const changes = await api(srv, 'GET', '/api/stacks/breakup?' + new URLSearchParams({ ws: space }));
  const body = { ws: space, mode: 'stacked', pieces: pieces.map(p => ({ title: p.title, slug: p.slug, files: changes.files.filter(f => f.repo === p.repo).map(f => f.path) })) };
  const { job } = await api(srv, 'POST', '/api/stacks/breakup', body);
  const activity = () => api(srv, 'GET', '/api/activity');
  const made = await jobAnswer(activity, job.id);
  await settled(activity, key);
  const got = made.groups.map(g => [g.id, g.branch]), want = pieces.map((p, i) => [`G${i + 1}`, `me/${key}-${p.slug}`]);
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${key}'s stack is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
}

// remote makes the answers remote.json's made-up Jira issue and pull requests give, as Workbench's
// routes would answer were Jira and GitHub on (the world has neither): GET /api/jira/issue,
// /api/prs/workspace, /api/prs and /api/prs/feedback. Its times are minutes before now, and each
// review thread sits on the line of the space its "on" text is on.
function remote(w) {
  const r = JSON.parse(readFileSync(join(here, 'remote.json'), 'utf8')), i = r.issue;
  const ago = n => new Date(Date.now() - n * 60000).toISOString().replace(/\.\d+Z$/, 'Z'), now = ago(0);
  const issue = {
    key: KEY, url: `https://example.atlassian.net/browse/${KEY}`, summary: TITLE, status: i.status, category: i.category, type: i.type,
    priority: i.priority, assignee: i.assignee, mine: true, reporter: i.reporter, labels: i.labels, parent: i.parent, links: i.links,
    created: ago(i.created), updated: ago(i.updated), description: i.description,
    comments: i.comments.map(c => ({ author: c.author, created: ago(c.at), body: c.body })),
  };
  const prs = r.prs.map(p => ({ ...p, url: `https://github.com/acme/${p.repo}/pull/${p.number}`, title: `${KEY}: ${TITLE}` }));
  const workspace = {
    workspace: w.space, kind: 'ticket', key: KEY, title: TITLE, session: '', prs: prs.map(p => p.url),
    heads: Object.fromEntries(prs.map(p => [p.url, { branch: `me/${KEY}`, base: 'main' }])), recorded: prs.map(p => ({ repo: p.repo, url: p.url })),
  };
  const status = prs.map(p => {
    const threads = p.items.filter(it => it.kind === 'thread'), open = threads.filter(t => !t.resolved);
    return {
      url: p.url, repo: `acme/${p.repo}`, number: p.number, title: p.title, state: 'OPEN', draft: p.draft, author: 'jo-example', viewerDidAuthor: true,
      reviewDecision: p.reviewDecision, approvedBy: [], changesRequestedBy: [], reviewRequested: p.reviewRequested,
      reviewers: p.reviewers.map(x => ({ login: x.login, state: x.state, at: ago(x.at) })), comments: { count: 0, authors: [] },
      threads: { unresolved: open.length, total: threads.length, authors: [...new Set(open.map(t => t.author))].map(login => ({ login })) },
      checks: p.checks, failing: [], mergeable: 'MERGEABLE', mergeState: p.mergeState, additions: p.additions, deletions: p.deletions,
      updatedAt: ago(p.updated), fetchedAt: now,
    };
  });
  const item = (p, it, n) => {
    const url = `${p.url}#discussion_r${p.number}0${n}`;
    const base = { id: `PRRT_${p.repo}${p.number}_${n}`, kind: it.kind, url, author: it.author, mine: !!it.mine, at: ago(it.at), body: it.body, resolved: !!it.resolved, outdated: false };
    if (it.kind !== 'thread') return { ...base, state: it.state, url: `${p.url}#pullrequestreview-${p.number}0${n}` };
    return {
      ...base, path: it.file.split('/').slice(1).join('/'), line: lineOf(join(w.space, it.file), it.on), side: 'new', hunk: '',
      file: join(w.space, it.file), rel: it.file, replies: (it.replies || []).map(x => ({ author: x.author, mine: !!x.mine, at: ago(x.at), body: x.body, url: url + 'r' })),
    };
  };
  const feedback = {
    workspace: w.space, kind: 'ticket', key: KEY, fetchedAt: now, rate: { cost: 1, remaining: 4990, resetAt: ago(-60), low: false },
    prs: prs.map(p => ({ url: p.url, repo: `acme/${p.repo}`, number: p.number, title: p.title, state: 'OPEN', draft: p.draft,
      checkout: join(w.space, p.repo), fetchedAt: now, items: p.items.map((it, n) => item(p, it, n)) })),
  };
  return { issue, workspace, status, feedback };
}

// REMOTE is the page's expression that answers the routes of remote's answers itself, as the browser
// tests' stubs do, and turns the profile's Jira and GitHub on, until the page loads again.
const REMOTE = answers => `(() => {
  const A = ${JSON.stringify(answers)}, inner = window.fetch, p = wbprofile.get();
  wbprofile.set({ ...p, features: { ...p.features, jira: true, github: true } });
  const ROUTES = {
    'GET /api/jira/issue': q => (q.get('key') === A.issue.key ? A.issue : null),
    'GET /api/prs/workspace': () => A.workspace,
    'GET /api/prs': q => A.status.filter(s => q.getAll('url').includes(s.url)),
    'GET /api/prs/feedback': () => A.feedback,
  };
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url && url.url || url), location.origin), route = ROUTES[String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname];
    const body = route && route(u.searchParams);
    return body ? new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }) : inner(url, opts);
  };
  return true;
})()`;

// environment tells Workbench of PROJ-12's sandbox as the ticket tool would, with the file its tool
// keeps the sandbox's logins in, 0600, which the Env tab shows masked.
async function environment(w, srv) {
  const dir = join(w.home, '.cache', 'tix'), creds = join(dir, `${KEY}-e1.json`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(creds, JSON.stringify([
    { role: 'partner', email: 'partner@example.test', password: randomBytes(9).toString('base64url'), console_url: 'https://e1-web.example.test/login' },
    { role: 'admin', email: 'admin@example.test', password: randomBytes(9).toString('base64url'), console_url: 'https://e1-web.example.test/login' },
  ], null, 2) + '\n', { mode: 0o600 });
  const minutesAgo = n => new Date(Date.now() - n * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  await api(srv, 'POST', '/api/envs/set', { workspace: w.space, env: {
    name: 'sandbox', kind: 'sandbox', title: 'Sandbox e1', status: 'ready', author: 'tix', url: 'https://e1-web.example.test',
    expires: new Date(Date.now() + 46 * 3600000).toISOString().replace(/\.\d+Z$/, 'Z'), credsFile: creds,
    links: [{ label: 'Mail', url: 'https://e1-mail.example.test' }],
    fields: [{ label: 'Id', value: 'e1' }, { label: 'api host', value: 'e1-api.example.test' }],
    commands: [{ label: 'Status', cmd: `tix sandbox ${KEY}` }, { label: 'SSH api', cmd: `tix sandbox ${KEY} ssh api` }],
    deployed: [{ app: 'api', commit: 'uncommitted', ref: 'me/PROJ-12', at: minutesAgo(35) }, { app: 'web', commit: 'uncommitted', ref: 'me/PROJ-12', at: minutesAgo(33) }],
  } });
}

// ---- Chrome

function chromeBin(o) {
  if (o.chrome) return o.chrome;
  if (process.env.CHROME) return process.env.CHROME;
  if (existsSync(MAC_CHROME)) return MAC_CHROME;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  throw new Error('no Chrome found: name it with --chrome');
}

// FONT_FILES are the files --fonts may hold, and the faces each gives the page's font families.
const FONT_FILES = [
  ['Inter-Regular', 'Inter', 'normal', 400], ['Inter-Medium', 'Inter', 'normal', 500], ['Inter-SemiBold', 'Inter', 'normal', 600],
  ['Inter-Italic', 'Inter', 'italic', 400], ['Inter-SemiBoldItalic', 'Inter', 'italic', 600],
  ['JetBrainsMono-Regular', 'JetBrains Mono', 'normal', 400], ['JetBrainsMono-SemiBold', 'JetBrains Mono', 'normal', 600],
  ['JetBrainsMono-Italic', 'JetBrains Mono', 'italic', 400],
];
const FONT_HOST = 'https://fonts.gstatic.com/demo/';

// fontFaces finds the fonts of FONT_FILES in dir: the stylesheet that stands in for Google's, and the
// files by the URLs it names.
function fontFaces(dir) {
  const files = new Map(), css = [];
  for (const [base, family, style, weight] of FONT_FILES) {
    const file = ['.woff2', '.otf', '.ttf'].map(ext => join(dir, base + ext)).find(existsSync);
    if (!file) continue;
    const url = FONT_HOST + file.slice(file.lastIndexOf('/') + 1);
    files.set(url, file);
    css.push(`@font-face { font-family: '${family}'; font-style: ${style}; font-weight: ${weight}; font-display: block; src: url(${url}); }`);
  }
  if (!files.size) throw new Error(`--fonts ${dir} holds none of ${FONT_FILES.map(f => f[0]).join(', ')}`);
  return { css: css.join('\n'), files };
}

// launch starts headless Chrome with a profile of its own and a debugging port, every host name
// unresolved but loopback's (and, unless offline, those of Google's fonts), and connects to it.
async function launch(w, o, offline) {
  rmSync(w.chrome, { recursive: true, force: true });
  mkdirSync(w.chrome, { recursive: true });
  const rules = ['MAP * ~NOTFOUND', 'EXCLUDE 127.0.0.1', 'EXCLUDE localhost', ...(offline ? [] : ['EXCLUDE fonts.googleapis.com', 'EXCLUDE fonts.gstatic.com'])];
  const args = ['--headless=new', '--use-mock-keychain', '--password-store=basic', `--user-data-dir=${w.chrome}`, `--remote-debugging-port=${o.cdpPort}`,
    '--remote-debugging-address=127.0.0.1', `--window-size=${WINDOW.width},${WINDOW.height}`, '--force-device-scale-factor=1', `--host-resolver-rules=${rules.join(', ')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--disable-default-apps', '--disable-3d-apis', '--disable-client-side-phishing-detection', '--disable-features=Translate,MediaRouter,OptimizationHints', '--mute-audio', 'about:blank'];
  const proc = spawn(chromeBin(o), args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '', version = null;
  proc.stderr.on('data', d => { err = (err + d).slice(-4000); });
  for (let i = 0; i < 150 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${o.cdpPort}/json/version`)).json(); } catch { await sleep(100); }
  }
  if (!version) { proc.kill('SIGKILL'); throw new Error(`Chrome did not open its debugging port ${o.cdpPort}: ${err}`); }
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('the debugging socket did not open')); });
  let seq = 0;
  const pending = new Map(), listeners = new Set();
  ws.onmessage = m => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(`${msg.error.message} ${msg.error.data || ''}`)); else res(msg.result);
    } else if (msg.method) for (const l of [...listeners]) l(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
  const close = async () => {
    ws.close();
    proc.kill('SIGTERM');
    for (let i = 0; i < 50 && proc.exitCode === null && proc.signalCode === null; i++) await sleep(100);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    rmSync(w.chrome, { recursive: true, force: true });
  };
  return { send, listeners, close };
}

// tab opens a page of the given size and answers commands bound to it: eval, waitFor, go, shot.
async function tab(chrome, size) {
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => chrome.send(method, params, sessionId);
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
  const t = {
    send, sessionId,
    on(method, fn) { const l = m => { if (m.sessionId === sessionId && m.method === method) fn(m.params); }; chrome.listeners.add(l); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(`page: ${(r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text}`);
      return r.result.value;
    },
    async waitFor(expr, what, ms = 20000) {
      let last;
      for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
        try { if ((last = await t.eval(expr))) return last; } catch (e) { last = e.message; }
      }
      throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
    },
    async go(url) {
      let loaded;
      const done = new Promise(r => { loaded = r; });
      const l = m => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') loaded(); };
      chrome.listeners.add(l);
      const r = await send('Page.navigate', { url });
      if (r.errorText) throw new Error(`${url}: ${r.errorText}`);
      await Promise.race([done, sleep(20000)]);
      chrome.listeners.delete(l);
    },
    async shot(path, clip) {
      const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}), captureBeyondViewport: false });
      writeFileSync(path, Buffer.from(r.data, 'base64'));
    },
    close: () => chrome.send('Target.closeTarget', { targetId }),
  };
  return t;
}

// captures renders the QA captures of the space from app/invoices.html, and records the export as a
// video (record); it answers where the elements comments.json puts its spots on sit in each, as
// shares of the capture's width and height.
async function captures(w, chrome) {
  const qa = join(w.docs, 'qa'), spots = {};
  mkdirSync(qa, { recursive: true });
  const page = await tab(chrome, CAPTURE);
  const shots = { before_invoices_overview: 'before', after_invoices_overview: 'after', after_invoices_empty: 'empty' };
  for (const [name, state] of Object.entries(shots)) {
    const file = `${KEY.toLowerCase()}_${name}.png`;
    await page.go(pathToFileURL(join(here, 'app', 'invoices.html')).href + '?state=' + state);
    spots[file] = await page.eval(spotsOf(['#export', '.tip']));
    await page.shot(join(qa, file));
    at(join(qa, file), 2900);
  }
  const video = join(qa, VIDEO);
  spots[VIDEO] = await record(page, video, stillOf(w, VIDEO));
  at(video, 2900);
  await page.close();
  return spots;
}

// stillOf is where the still of a recording's last frame is kept in the world.
const stillOf = (w, name) => join(w.tmp, name + '.still.png');

// spotsOf is the page's expression answering where each of sels sits, as shares of the page's width
// and height, a few pixels around it.
const spotsOf = sels => `Object.fromEntries(${JSON.stringify(sels)}.map(s => [s, document.querySelector(s)]).filter(([, e]) => e).map(([s, e]) => {
  const r = e.getBoundingClientRect(), pad = 6;
  return [s, { x: (r.left - pad) / innerWidth, y: (r.top - pad) / innerHeight, w: (r.width + 2 * pad) / innerWidth, h: (r.height + 2 * pad) / innerHeight }];
}))`;

// FRAMES are the recording's states of app/invoices.html and how long each shows, in ms: the list, the
// pointer on Export CSV, then the download's toast once it is pressed.
const FRAMES = [['idle', 1200], ['after', 900], ['exported', 2200]];

// record writes the recording of the export to path, a WebM a MediaRecorder makes in the page as a
// browser records a tab, of a canvas showing each of FRAMES in turn, and answers the spots of its
// last frame, whose still it writes to still: a comment on that frame is drawn on it.
async function record(page, path, still) {
  const frames = [];
  let spots = {};
  for (const [state, ms] of FRAMES) {
    await page.go(pathToFileURL(join(here, 'app', 'invoices.html')).href + '?state=' + state);
    if (state === 'exported') spots = await page.eval(spotsOf(['#export', '.toast']));
    frames.push([(await page.send('Page.captureScreenshot', { format: 'png' })).data, ms]);
  }
  writeFileSync(still, Buffer.from(frames[frames.length - 1][0], 'base64'));
  await page.go('about:blank');
  const webm = await page.eval(`(async frames => {
    const imgs = await Promise.all(frames.map(([data]) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = 'data:image/png;base64,' + data; })));
    const c = document.body.appendChild(document.createElement('canvas'));
    c.width = ${CAPTURE.width}; c.height = ${CAPTURE.height};
    const ctx = c.getContext('2d'), parts = [];
    ctx.drawImage(imgs[0], 0, 0);
    const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 2000000 });
    rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    rec.start();
    for (let i = 0; i < imgs.length; i++) {
      for (const end = performance.now() + frames[i][1]; performance.now() < end; await new Promise(r => setTimeout(r, 40))) ctx.drawImage(imgs[i], 0, 0);
    }
    rec.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  })(${JSON.stringify(frames)})`);
  const bytes = Buffer.from(webm, 'base64');
  if (bytes.length < 10000) throw new Error(`the recording came out ${bytes.length} bytes`);
  writeFileSync(path, bytes);
  return spots;
}

// ---- the screenshots

// IN_PAGE are the page's helpers of a screenshot: homeShown shows the world's home as ~ wherever the
// page names it, as Workbench shows a home under /Users or /home (and macOS's /private/tmp as /tmp);
// textIn answers the text the page shows within a rectangle, inputs' values among it, and whether a
// canvas, whose text cannot be read, is in it: an editor's own (its minimap) draws the file it shows,
// a file of the world, and does not count.
const IN_PAGE = home => `(() => {
  const homes = ${JSON.stringify([...new Set([home, home.replace(/^\/private(?=\/(tmp|var)\/)/, '')])])};
  const tilde = s => homes.reduce((t, h) => t.split(h).join('~'), s);
  window.demo = {
    homeShown() {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) if (homes.some(h => n.nodeValue.includes(h))) n.nodeValue = tilde(n.nodeValue);
      for (const e of document.querySelectorAll('[title]')) if (homes.some(h => e.title.includes(h))) e.title = tilde(e.title);
    },
    textIn(r) {
      const meets = b => b.width > 0 && b.height > 0 && b.right > r.x && b.left < r.x + r.width && b.bottom > r.y && b.top < r.y + r.height;
      const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange();
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!n.nodeValue.trim()) continue;
        range.selectNodeContents(n);
        if ([...range.getClientRects()].some(meets)) out.push(n.nodeValue);
      }
      for (const e of document.querySelectorAll('input, textarea')) if (meets(e.getBoundingClientRect())) out.push(e.value, e.placeholder || '');
      const canvas = [...document.querySelectorAll('canvas')].some(c => !c.closest('.monaco-editor, .monaco-diff-editor') && meets(c.getBoundingClientRect()));
      return { text: out.join('\\n'), canvas };
    },
  };
})()`;

// checkShown waits out a toast, and refuses a screenshot whose rectangle shows the world's folder, the
// home folder, the user's name or the machine's: the demo is to show nothing of the machine it runs on.
async function checkShown(page, w, clip, name) {
  await page.waitFor(`!document.querySelector('#toast') || document.querySelector('#toast').classList.contains('hidden')`, 'a toast to go', 15000);
  await page.eval('demo.homeShown()');
  const { text, canvas } = await page.eval(`demo.textIn(${JSON.stringify(clip)})`);
  if (canvas) throw new Error(`${name}: a canvas is in the shot, whose text cannot be checked`);
  const user = userInfo().username, host = hostname().replace(/\.local$/, '');
  for (const word of [w.dir, w.dir.replace(/^\/private(?=\/(tmp|var)\/)/, ''), homedir(), user, host].filter(s => s && s.length > 2)) {
    const lines = text.split('\n').filter(l => l.toLowerCase().includes(word.toLowerCase()));
    if (lines.length) throw new Error(`${name} would show ${JSON.stringify(word)}: ${lines.slice(0, 5).join(' | ')}`);
  }
}

// around is the rectangle of an element and a margin of the page around it, as the Submit Review dialog's.
const around = async (page, sel) => {
  const box = await rectOf(page, sel), x = Math.max(0, Math.floor(box.x - SHOT_MARGIN)), y = Math.max(0, Math.floor(box.y - SHOT_MARGIN));
  return { x, y, width: Math.min(WINDOW.width - x, Math.ceil(box.x + box.width + SHOT_MARGIN) - x), height: Math.min(WINDOW.height - y, Math.ceil(box.y + box.height + SHOT_MARGIN) - y) };
};

// press presses a key as typed; escape presses Esc, which closes the dialog or the lightbox shown.
const press = async (page, key, code = key.length === 1 ? 'Key' + key.toUpperCase() : key, keyCode = key.length === 1 ? key.toUpperCase().charCodeAt(0) : 27) => {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, ...(key.length === 1 ? { text: key } : {}) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  await sleep(300);
};
const escape = page => press(page, 'Escape');

// below is the rectangle of within, down to the lowest of the elements of sel in it and a margin.
const below = async (page, within, sel) => {
  const r = await rectOf(page, within);
  const bottom = await page.eval(`Math.max(...[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.getBoundingClientRect().bottom))`);
  return { ...r, height: Math.min(r.height, Math.ceil(bottom + SHOT_MARGIN - r.y)) };
};
const rectOf = (page, sel) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);

// fontsFor makes the page take its fonts from --fonts, and lets no other request leave Workbench's
// origin.
async function fontsFor(page, o, origin) {
  const faces = o.fonts ? fontFaces(o.fonts) : null;
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  page.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = request.url, local = url.startsWith(origin + '/') || /^(data|blob):/.test(url);
    const fulfill = (type, body) => page.send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: Buffer.from(body).toString('base64'),
      responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Access-Control-Allow-Origin', value: '*' }] });
    try {
      if (local) await page.send('Fetch.continueRequest', { requestId });
      else if (faces && url.startsWith('https://fonts.googleapis.com/css')) await fulfill('text/css', faces.css);
      else if (faces && faces.files.has(url)) await fulfill('font/' + url.slice(url.lastIndexOf('.') + 1), readFileSync(faces.files.get(url)));
      else if (!faces && /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url)) await page.send('Fetch.continueRequest', { requestId });
      else await page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    } catch { /* the page went on */ }
  });
}

// shots takes the screenshots into --docs. A tab's shot is the whole window: the workspace, its
// Workspaces pane folded, with a file in the editor beside the tab. The Plan tab with its comments
// (review-plan.png), then, two more drafts later, the Submit Review dialog opened from the Artifacts
// tab, the code left out of the round (review-round.png); the Rounds tab; the palette; the Artifacts
// tab's gallery and its QA report; the lightbox on a capture, its before beside its after, and on the
// recording at the frame of its comment (capture, compare, video); a file's diff in edit mode beside
// its draft (diff); Pull in latest main; the Env tab, once the sandbox is set (environment); with
// remote.json's answers (REMOTE), the Ticket tab on the hand-off (handoff) and on its Jira issue
// (pane-ticket), and the PRs tab with its feedback; the workspace whole, its project tree and a shell
// terminal (workspace); the walkthrough of tour.json; the Board; Today, its automatic briefing off, as
// the stand-in agent writes none; the ticket's hand-off in its details over the Board; New Ticket
// Session; and Ask a Question. A dialog's shot ends below what it shows.
async function shots(w, o, srv) {
  const out = resolve(o.docs || join(w.dir, 'shots'));
  mkdirSync(out, { recursive: true });
  const chrome = await launch(w, o, !!o.fonts);
  try {
    const page = await tab(chrome, WINDOW);
    const [name, value] = srv.cookie.split('=');
    await page.send('Network.enable');
    await page.send('Network.setCookie', { name, value, url: srv.origin + '/', httpOnly: true, sameSite: 'Strict' });
    await fontsFor(page, o, srv.origin);
    await page.go(srv.origin + '/favicon.svg');
    await page.eval(`(() => { localStorage.clear(); localStorage.setItem('cb.af.view.${KEY}', '"report"'); localStorage.setItem('cb.today.autoBrief', 'false'); })()`);
    await page.go(srv.origin + '/');
    await page.eval(IN_PAGE(w.home));
    await page.waitFor(`!!(window.CB && CB.ws && CB.rp && CB.dash && CB.dash.data() && (CB.dash.data().tickets || []).some(t => t.key === '${KEY}' && t.space && t.space.exists))`, 'the board');
    await page.eval(`CB.ws.open(${JSON.stringify(w.space)}, { activate: true })`);
    await page.waitFor(`!!(CB.ws.active() && CB.ws.active().path === ${JSON.stringify(w.space)} && CB.ws.active().pid && CB.rp.ticket() === '${KEY}')`, 'the space');
    const WHOLE = { x: 0, y: 0, width: WINDOW.width, height: WINDOW.height };
    // setFold folds the Workspaces pane to its rail, or unfolds it, as its own button does
    const setFold = async on => {
      if ((await page.eval(`!!document.querySelector('.folded .wn-rail')`)) === on) return;
      await page.eval(`document.querySelector(${JSON.stringify(on ? '.wn-head [data-act="fold"]' : '.wn-rail [data-act="fold"]')}).click()`);
      await sleep(400);
    };
    // workspace shows the space as one works in it: the sidebar's view, and file of the space in the editor
    const workspace = async (file, view = 'changes') => {
      await page.eval(`CB.views.show(${JSON.stringify(view)}); CB.groups.open(${JSON.stringify(join(w.space, file))}, { focus: false }); true`);
      await page.waitFor(`[...document.querySelectorAll('.monaco-editor .view-line')].some(l => l.offsetWidth)`, `${file} in the editor`);
    };
    await setFold(true);
    await workspace('api/export.go');
    await page.eval(`CB.rp.show('plan')`);
    await page.waitFor(`document.querySelectorAll('#rpPlan .dc-card').length >= 4 && !!document.querySelector('#rpPlan .dc-strip')`, 'the plan and its comments');
    const sent = JSON.parse(readFileSync(join(here, 'comments.json'), 'utf8')).round1.comments[0].body;
    await page.eval(`[...document.querySelectorAll('#rpPlan .dc-thread .cb-cm[data-id]')].find(c => c.textContent.includes(${JSON.stringify(sent)})).click()`);
    await page.eval('document.fonts.ready.then(() => true)');
    await sleep(500);
    const plan = WHOLE;
    await checkShown(page, w, plan, 'review-plan.png');
    await page.shot(join(out, 'review-plan.png'), plan);

    const later = JSON.parse(readFileSync(join(here, 'comments.json'), 'utf8')).later, left = (await review(w, srv)).comments.map(c => c.body);
    for (const c of later) if (!left.includes(c.body)) await comment(w, srv, {}, c);
    await page.eval(`document.querySelector('#toolstrip [data-view="changes"]').click()`);
    await page.eval(`CB.rp.show('artifacts')`);
    await page.waitFor(`!!document.querySelector('#rpArtifacts') && !!CB.reviewMode`, 'the Artifacts tab');
    await page.eval(`CB.reviews && CB.reviews.load(${JSON.stringify(w.space)}, { maxAge: 0 })`);
    await sleep(1500);
    await page.eval(`(CB.reviewMode.submit(${JSON.stringify(w.space)}), true)`);
    await page.waitFor(`!!document.querySelector('.modal.rv-submit .rs-k[data-k="code"] input')`, 'the Submit Review dialog');
    await page.eval(`document.querySelector('.modal.rv-submit .rs-k[data-k="code"] input').click()`);
    await page.eval(`(() => { const s = document.querySelector('.modal.rv-submit .rs-summary'); s.focus(); return true; })()`);
    await page.send('Input.insertText', { text: 'The revision reads well; a few more on the button.' });
    await sleep(500);
    const box = await rectOf(page, '.modal.rv-submit'), x = Math.floor(box.x - SHOT_MARGIN), y = Math.floor(box.y - SHOT_MARGIN);
    const round = { x, y, width: Math.ceil(box.x + box.width + SHOT_MARGIN) - x, height: Math.ceil(box.y + box.height + SHOT_MARGIN) - y };
    await checkShown(page, w, round, 'review-round.png');
    await page.shot(join(out, 'review-round.png'), round);
    await page.eval(`document.querySelector('.modal.rv-submit .cancel').click()`);
    const taken = [['review-plan.png', plan], ['review-round.png', round]];

    const snap = async (file, clip) => { await sleep(600); await checkShown(page, w, clip, file); await page.shot(join(out, file), clip); taken.push([file, clip]); };
    await page.eval(`CB.rp.show('rounds')`);
    await page.waitFor(`document.querySelectorAll('#rpRounds .rd-rb').length > 0`, 'the Rounds tab');
    await snap('rounds.png', WHOLE);

    await page.eval(`CB.palette.open({ query: 'export' })`);
    await page.waitFor(`document.querySelectorAll('.modal.pal [role="option"]').length > 2`, 'the palette');
    await snap('palette.png', await around(page, '.modal.pal'));
    await escape(page);

    await page.eval(`CB.rp.show('artifacts')`);
    await page.waitFor(`!!document.querySelector('#rpArtifacts [data-af-view="gallery"]')`, 'the Artifacts tab');
    await page.eval(`document.querySelector('#rpArtifacts [data-af-view="gallery"]').click()`);
    await page.waitFor(`[...document.querySelectorAll('#rpArtifacts img')].filter(i => i.complete && i.naturalWidth).length >= 3`, 'the gallery');
    await snap('artifacts.png', WHOLE);
    await page.eval(`document.querySelector('#rpArtifacts [data-af-view="report"]').click(); CB.rp.maximize(true)`);
    await page.waitFor(`[...document.querySelectorAll('#rpArtifacts img')].filter(i => i.complete && i.naturalWidth).length >= 2 && /QA 1|PROJ-12 QA/.test(document.querySelector('#rpArtifacts').textContent)`, 'the QA report');
    await snap('qa-report.png', WHOLE);
    await page.eval(`CB.rp.maximize(false)`);
    await page.eval(`CB.artifacts.open('${KEY.toLowerCase()}_after_invoices_overview.png')`);
    await page.waitFor(`[...document.querySelectorAll('.modal.af-lb img')].some(i => i.complete && i.naturalWidth)`, 'the lightbox');
    await snap('capture.png', WHOLE);
    await press(page, 'c');
    await page.waitFor(`document.querySelectorAll('.modal.af-lb img').length >= 2 && [...document.querySelectorAll('.modal.af-lb img')].every(i => i.complete)`, 'the before beside the after');
    await snap('compare.png', WHOLE);
    await escape(page);
    await escape(page);

    await page.eval(`CB.artifacts.open('${VIDEO}')`);
    await page.waitFor(`(() => { const v = document.querySelector('.modal.af-lb video'); return !!v && v.readyState >= 1; })()`, 'the recording');
    // a MediaRecorder's WebM says how long it is only once read through: seek past its end first
    await page.eval(`(() => { document.querySelector('.modal.af-lb video').currentTime = 1e6; return true; })()`);
    await page.waitFor(`Number.isFinite(document.querySelector('.modal.af-lb video').duration)`, 'the recording\'s length');
    await page.eval(`document.querySelector('.modal.af-lb .af-card .cb-cm[data-id]').click()`);
    await page.waitFor(`(() => { const v = document.querySelector('.modal.af-lb video'); return v.paused && v.readyState >= 2 && v.currentTime > 3
      && [...document.querySelectorAll('.modal.af-lb .af-pin[data-id]')].some(p => !p.closest('.af-card') && p.offsetWidth); })()`, 'the frame of the comment');
    await snap('video.png', WHOLE);
    await escape(page);
    await escape(page);

    const button = join(w.space, 'web', 'src', 'invoices', 'ExportButton.tsx');
    await page.eval(`CB.rp.hide(); CB.views.show('changes'); CB.groups.open(${JSON.stringify(button)}, { kind: 'review', preview: true, focus: true })`);
    await page.waitFor(`!!(CB.review.active() && [...document.querySelectorAll('.cb-cm')].some(c => c.offsetWidth && c.textContent.includes('Screen readers need the reason')))`, 'the diff and its comment');
    await page.eval(`document.querySelector('.cb-rv-seg [data-a="unified"]').click()`);
    await sleep(800);
    await page.eval(`CB.review.active().setMode('edit')`);
    await page.waitFor(`!!document.querySelector('.cb-rv-editing')`, 'the diff in edit mode');
    await snap('diff.png', WHOLE);
    await page.eval(`CB.review.active().setMode('review'); CB.review.active().setLayout && CB.review.active().setLayout('side')`);

    await page.eval(`CB.pullMain.open(${JSON.stringify(w.space)})`);
    await page.waitFor(`(() => { const m = document.querySelector('.modal.pm-dialog'); return !!m && /2 behind/.test(m.textContent) && /1 behind/.test(m.textContent); })()`, 'Pull in latest main');
    await snap('pull-main.png', await around(page, '.modal.pm-dialog'));
    await escape(page);

    await environment(w, srv);
    await workspace('api/export.go');
    await page.eval(`CB.rp.show('env')`);
    await page.waitFor(`document.querySelectorAll('#rpEnv .ev-login').length === 2`, 'the Env tab and its logins');
    await snap('env.png', WHOLE);

    await page.eval(REMOTE(remote(w)));
    await workspace('web/src/invoices/ExportButton.tsx');
    await page.eval(`CB.rp.show('ticket')`);
    await page.waitFor(`document.querySelector('#rpTicket').textContent.includes(${JSON.stringify(TITLE)})`, 'the Ticket tab');
    await page.eval(`[...document.querySelectorAll('#rpTicket button, #rpTicket [role="tab"]')].find(b => b.textContent.trim().startsWith('Hand-off')).click()`);
    await page.waitFor(`document.querySelector('#rpTicket').textContent.includes('Acceptance criteria')`, 'the hand-off');
    await snap('handoff.png', WHOLE);

    await page.eval(`[...document.querySelectorAll('#rpTicket button, #rpTicket [role="tab"]')].find(b => b.textContent.trim().startsWith('Details')).click()`);
    await page.waitFor(`document.querySelector('#rpTicket').textContent.includes('Accountants reconcile')`, 'the Jira issue');
    await sleep(800);
    await snap('pane-ticket.png', WHOLE);

    await page.eval(`CB.rp.show('prs')`);
    await page.waitFor(`!!document.querySelector('#rpPRs [data-pp="feedback"]') && /web#58|#58/.test(document.querySelector('#rpPRs').textContent)`, 'the PRs tab');
    await page.eval(`document.querySelector('#rpPRs [data-pp="feedback"]').click()`);
    await page.waitFor(`document.querySelector('#rpPRs').textContent.includes('Name the file after the period')`, 'the PRs\' feedback');
    await sleep(800);
    await snap('prs.png', WHOLE);

    await setFold(false);
    await workspace('api/export.go', 'project');
    await page.eval(`document.querySelector('#tree [data-p="api"]').click()`);
    await page.waitFor(`!!document.querySelector('#tree [data-p="api/export.go"]')`, 'the api worktree in the project tree');
    await page.eval(`CB.rp.show('terminal')`);
    const shell = await page.eval(`CB.term.newSession('shell')`);
    if (!shell) throw new Error('no shell terminal started');
    await sleep(1500);
    await page.eval(`CB.term.input(${JSON.stringify(shell)}, 'clear; cd api && git log --oneline -2 && git fetch -q && git log --oneline -3 origin/main && git status -sb && git diff --stat main\\r')`);
    await page.waitFor(`document.querySelector('#rpTerm').textContent.includes('Document the page size') && document.querySelector('#rpTerm').textContent.includes('## me/')`, 'the shell');
    await snap('workspace.png', WHOLE);

    const link = run(w, o.workbench, ['tour', '-config', join(w.config, 'config.json'), '-base', srv.origin, '-project', w.space, '-no-save'],
      { input: readFileSync(join(here, 'tour.json')), stdio: ['pipe', 'pipe', 'pipe'] }).trim().split('\n').pop();
    if (!link.startsWith(srv.origin)) throw new Error(`workbench tour printed no link: ${link}`);
    // a new document, not the same one at another #: REMOTE's answers and features end here
    await page.go(srv.origin + '/favicon.svg');
    await page.go(link);
    await page.eval(IN_PAGE(w.home));
    await page.waitFor(`!!(window.CB && CB.rp && document.querySelector('#rpanel') && /Export CSV reaches/.test(document.querySelector('#rpanel').textContent))`, 'the walkthrough');
    await page.eval(`CB.views.show('')`);
    await setFold(true);
    await sleep(1500);
    await snap('walkthrough.png', WHOLE);

    await page.eval(`CB.dash.show(); CB.dash.setView('board')`);
    await page.waitFor(`document.querySelectorAll('article.bcard').length >= 11`, 'the Board');
    await snap('board.png', await below(page, 'body', '.lane'));
    await page.eval(`CB.dash.setView('board'); CB.dash.details('${KEY}')`);
    await page.waitFor(`!!document.querySelector('aside.dd:not(.hidden)') && document.querySelector('aside.dd').textContent.includes('${TITLE}')`, 'the ticket\'s details');
    await page.eval(`[...document.querySelectorAll('aside.dd button, aside.dd [role="tab"]')].find(b => b.textContent.trim().startsWith('Hand-off')).click()`);
    await sleep(1500);
    await snap('ticket.png', WHOLE);
    await escape(page);

    await page.eval(`CB.dash.start('')`);
    await page.waitFor(`!!document.querySelector('.modal.dash-new input')`, 'New Ticket Session');
    await page.eval(`document.querySelector('.modal.dash-new input').focus()`);
    await page.send('Input.insertText', { text: 'PROJ-18' });
    await sleep(800);
    await snap('start.png', await around(page, '.modal.dash-new'));
    await escape(page);

    await page.eval(`CB.askSpace.ask({ question: 'How does the invoices list read its filters from the URL?' })`);
    await page.waitFor(`!!document.querySelector('#aqText')`, 'Ask a Question');
    await page.eval(`document.querySelector('#aqText').closest('.modal').classList.add('demo-ask')`);
    await snap('ask.png', await around(page, '.modal.demo-ask'));
    await escape(page);
    console.log(`demo: ${taken.map(([f, c]) => `${join(out, f)} (${c.width}x${c.height})`).join(', ')}`);
  } finally {
    await chrome.close();
  }
}

// ---- the verbs

async function buildWorld(w, o) {
  if (existsSync(w.dir) && readdirSync(w.dir).length) throw new Error(`${w.dir} is not empty: the world goes into a new folder`);
  for (const d of [w.home, w.logs, w.tmp]) mkdirSync(d, { recursive: true });
  tools(w);
  configure(w, o);
  repos(w);
  origins(w);
  ticket(w);
  upstream(w);
  team(w);
  const chrome = await launch(w, o, true);
  let spots;
  try { spots = await captures(w, chrome); } finally { await chrome.close(); }
  const srv = await serve(w, o);
  try {
    await rounds(w, srv, spots);
    await stack(w, srv);
  } finally { await srv.stop(); }
  if (o.github) fakeGitHub(w);
  console.log(`demo: the world of ${KEY} is in ${w.dir}${o.github ? ', its GitHub the made-up one of bin/gh' : ''}`);
}

async function main() {
  const o = options(process.argv.slice(2));
  const w = world(o.out);
  if (o.verb === 'world' || o.verb === 'all') await buildWorld(w, o);
  else if (!existsSync(join(w.config, 'config.json'))) throw new Error(`${w.dir} holds no world: build one with world first`);
  if (o.verb === 'shots' && existsSync(join(w.bin, 'gh'))) throw new Error(`${w.dir} has the made-up GitHub (home/bin/gh): take the screenshots on a world built without --github`);
  if (o.verb === 'serve' && o.github) fakeGitHub(w);
  if (o.verb === 'shots' || o.verb === 'all') {
    const srv = await serve(w, o);
    try { await shots(w, o, srv); } finally { await srv.stop(); }
  }
  if (o.verb === 'serve') {
    const srv = await serve(w, o);
    console.log(`demo: Workbench runs on ${srv.origin}; Ctrl-C stops it`);
    await new Promise(r => process.once('SIGINT', r));
    await srv.stop();
  }
}

main().catch(err => { console.error('demo: ' + err.message); process.exitCode = 1; });
