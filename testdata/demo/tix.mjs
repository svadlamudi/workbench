// tix.mjs is the demo's ticket tool, a stand-in for the ticket_cli of docs/contracts.md that keeps the
// ledger of a demo world and nothing else: no Jira, no GitHub, no dev env. demo.mjs installs it as
// ~/bin/tix of the world, where TIX_TICKETS, TIX_CLONES, TIX_SPACES and TIX_DOCS name the ledger, the
// clones, the spaces and a space's docs folder. Verbs:
//   start KEY [--title T] [--jira REF] [--session ID]   the ticket's ledger entry, status research
//   space KEY REPO...                                   a worktree of each clone on me/KEY, and the docs folder
//   set KEY status|next|review|notes VALUE              one field of the entry
//   repo KEY REPO [--pr URL] [--commit SHA] [--branch B] [--worktree DIR]   (Split off records the last two)
//   board [--json] [--refresh], ls                      what the ledger holds
// Each writes the entry whole through a renamed temporary file and prints one line, "tix: ...". The
// verbs of a dev env (lock, unlock, queue) and the clean-ups (clean, archive) are not the demo's: they
// say so and exit 0, as a tool with nothing to do there would.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = name => {
  const v = process.env[name];
  if (!v) fail(`${name} is not set: run tix as the demo world's ~/bin/tix`);
  return v;
};
const KEY_RE = /^([A-Z][A-Z0-9]+-[0-9]+|nt-[a-z0-9-]+)$/;
const STATUSES = ['todo', 'research', 'implementing', 'verifying', 'awaiting-review', 'pr-open', 'in-review', 'merged', 'done', 'parked'];

function fail(msg) {
  console.log(`tix: ${msg}`);
  process.exit(1);
}

// flags reads --name value pairs after the positional words.
function flags(args) {
  const pos = [], named = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) named[args[i].slice(2)] = args[i + 1] ?? '';
    else { pos.push(args[i]); continue; }
    i++;
  }
  return { pos, named };
}

const ledger = () => env('TIX_TICKETS');
const entryPath = key => join(ledger(), key + '.json');
const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function read(key) {
  if (!KEY_RE.test(key || '')) fail(`bad ticket key ${JSON.stringify(key || '')}`);
  if (!existsSync(entryPath(key))) fail(`${key} is not in the ledger: tix start ${key} first`);
  return JSON.parse(readFileSync(entryPath(key), 'utf8'));
}

function write(t) {
  t.updated = now();
  mkdirSync(ledger(), { recursive: true });
  const tmp = entryPath(t.key) + '.tmp';
  writeFileSync(tmp, JSON.stringify(t, null, 2) + '\n');
  renameSync(tmp, entryPath(t.key));
}

function start(key, { title = '', jira = '', session = '' }) {
  if (!KEY_RE.test(key || '')) fail(`bad ticket key ${JSON.stringify(key || '')}`);
  const t = existsSync(entryPath(key)) ? read(key) : {
    key, title: title || key, jira, status: 'research', started: today(), updated: '', completed: null, next: '', notes: '', review: '',
    repos: {}, sessions: {}, deploy: {}, ci: '', refreshed: '', jira_sync: null,
  };
  if (title) t.title = title;
  if (jira) t.jira = jira;
  if (session) t.sessions[session] = { last_active: now() };
  write(t);
  console.log(`tix: ${key} started: ${t.title}`);
}

function space(key, repos) {
  const t = read(key);
  if (!repos.length) fail('name the repos of the space: tix space KEY REPO...');
  const dir = join(env('TIX_SPACES'), key), branch = 'me/' + key;
  mkdirSync(join(dir, env('TIX_DOCS'), 'qa'), { recursive: true });
  for (const repo of repos) {
    const clone = join(env('TIX_CLONES'), repo), tree = join(dir, repo);
    if (!existsSync(join(clone, '.git'))) fail(`${repo} is no clone under ${env('TIX_CLONES')}`);
    if (!existsSync(tree)) {
      const known = execFileSync('git', ['-C', clone, 'branch', '--list', branch], { encoding: 'utf8' }).trim() !== '';
      execFileSync('git', ['-C', clone, 'worktree', 'add', '-q', ...(known ? [tree, branch] : ['-b', branch, tree, 'main'])], { stdio: 'ignore' });
    }
    t.repos[repo] = { ...(t.repos[repo] || {}), branch, worktree: tree };
  }
  write(t);
  console.log(`tix: ${key} space ${dir}: ${repos.join(', ')} on ${branch}`);
}

function set(key, field, value) {
  const t = read(key);
  switch (field) {
    case 'status':
      if (!STATUSES.includes(value)) fail(`bad status ${JSON.stringify(value)}: ${STATUSES.join(', ')}`);
      t.status = value;
      t.completed = value === 'done' ? today() : null;
      break;
    case 'next':
      t.next = value;
      break;
    case 'review':
      t.review = value;
      break;
    case 'notes':
      t.notes = value;
      break;
    default:
      fail(`bad field ${JSON.stringify(field)}: status, next, review or notes`);
  }
  write(t);
  console.log(`tix: ${key} ${field} ${value}`);
}

function repo(key, name, { pr = '', commit = '', branch = '', worktree = '' }) {
  const t = read(key);
  if (!name) fail('name the repo: tix repo KEY REPO --pr URL');
  const r = t.repos[name] || {};
  if (pr) Object.assign(r, { pr, state: 'OPEN' });
  if (commit) r.commit = commit;
  if (branch) r.branch = branch;
  if (worktree) r.worktree = worktree;
  t.repos[name] = r;
  write(t);
  console.log(`tix: ${key} ${name} recorded`);
}

function board(json) {
  const tickets = existsSync(ledger()) ? readdirSync(ledger()).filter(f => KEY_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(join(ledger(), f), 'utf8'))) : [];
  if (json) { console.log(JSON.stringify(tickets, null, 2)); return; }
  for (const t of tickets) console.log(`${t.key}  ${t.status.padEnd(16)} ${t.title}${t.next ? `  (next: ${t.next})` : ''}`);
}

const [verb, ...rest] = process.argv.slice(2);
const { pos, named } = flags(rest);
switch (verb) {
  case 'start': start(pos[0], named); break;
  case 'space': space(pos[0], pos.slice(1)); break;
  case 'set': set(pos[0], pos[1], pos.slice(2).join(' ')); break;
  case 'repo': repo(pos[0], pos[1], named); break;
  case 'board': if (rest.includes('--refresh')) console.log('tix: the ledger is up to date'); else board(rest.includes('--json')); break;
  case 'ls': board(false); break;
  case 'lock': case 'unlock': case 'queue': case 'clean': case 'archive':
    console.log(`tix: ${verb} is not part of the demo`);
    break;
  default:
    fail(`unknown verb ${JSON.stringify(verb || '')}: start, space, set, repo, board or ls`);
}
