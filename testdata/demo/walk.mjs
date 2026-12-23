// walk.mjs stands in for claude where a demo world's Workbench writes a walkthrough (walkthrough_cmd),
// as testdata/walkthrough/claude.sh does for the Go tests: it answers claude -p --output-format
// stream-json with a short walkthrough of the branch's changes and exits 0. Its root is the folder it
// runs in: a repo, or a ticket's space of worktrees (api/, web/); a step goes to the first changed
// lines of each file the branch changed against main, four files at most, taken a repo at a time in
// turn. Asked to fix a walkthrough
// or to finish one, it writes it again; asked a question about one, it says it reads no questions.
// It notes what it was asked in $DEMO_AGENT_LOG, as bin/agent does.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const STEPS = 4;
const git = (cwd, ...args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const lineCount = text => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

// repos are the root itself when it is a repo, else each folder in it that is.
function repos(root) {
  if (existsSync(join(root, '.git'))) return [{ dir: root, prefix: '' }];
  return readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && existsSync(join(root, d.name, '.git')))
    .sort((a, b) => a.name.localeCompare(b.name)).map(d => ({ dir: join(root, d.name), prefix: d.name + '/' }));
}

// changes are the files a repo's branch changed against main, each with its first changed lines
// as the file has them now, and how many lines it added and removed.
function changes(dir) {
  const base = ['main', 'origin/main'].map(b => git(dir, 'merge-base', 'HEAD', b).trim()).find(Boolean);
  if (!base) return [];
  const out = [];
  for (const row of git(dir, 'diff', '--numstat', base).split('\n').filter(Boolean)) {
    const [add, del, file] = row.split('\t');
    if (add === '-' || !existsSync(join(dir, file))) continue;
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/m.exec(git(dir, 'diff', '-U0', base, '--', file));
    const n = lineCount(readFileSync(join(dir, file), 'utf8'));
    if (!hunk || n === 0) continue;
    const from = Math.min(Math.max(Number(hunk[1]), 1), n), len = hunk[2] === undefined ? 1 : Math.max(Number(hunk[2]), 1);
    out.push({ file, from, to: Math.min(from + len - 1, from + 11, n), add: Number(add), del: Number(del) });
  }
  return out;
}

export function tour(root) {
  const all = repos(root);
  const branch = all.map(r => git(r.dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).find(b => b && b !== 'HEAD') || basename(root);
  const lists = all.map(r => changes(r.dir).map(c => ({ ...c, file: r.prefix + c.file })));
  const turns = lists.flatMap((l, i) => l.map((c, n) => ({ c, n, i }))).sort((a, b) => a.n - b.n || a.i - b.i).map(x => x.c);
  const steps = turns.slice(0, STEPS).map(c => ({
    title: basename(c.file), file: c.file, lines: c.from === c.to ? String(c.from) : `${c.from}-${c.to}`,
    note: `The first change to \`${c.file}\` on ${branch}: ${c.add} line${c.add === 1 ? '' : 's'} added, ${c.del} removed. (The demo's stand-in for Claude wrote this walkthrough.)`,
  }));
  return { title: `The changes on ${branch}`, steps };
}

function args(argv) {
  const a = { session: '', prompt: '', stdinPrompt: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session-id' || argv[i] === '--resume') a.session = argv[++i];
    else if (argv[i] === '--input-format' && argv[i + 1] === 'stream-json') { a.stdinPrompt = true; i++; }
    else if (argv[i] === '--') { a.prompt = argv[i + 1] || ''; break; }
  }
  return a;
}

// promptOf is the text of the user's message on stdin, as claude reads it with --input-format stream-json.
function promptOf(stdin) {
  for (const line of stdin.split('\n')) {
    try {
      const m = JSON.parse(line).message;
      const c = m && m.content;
      if (typeof c === 'string') return c;
      if (Array.isArray(c)) return c.filter(x => x.type === 'text').map(x => x.text).join('\n');
    } catch { /* not a message */ }
  }
  return '';
}

// stream is claude's stream-json for a turn in root of prompt: its init, a line of its own, its result.
export function stream(root, session, prompt) {
  const ask = prompt.startsWith('The reviewer asks');
  let text, error = false;
  if (ask) text = 'The demo\'s stand-in for Claude reads no questions: in a real Workbench, Claude answers here from the code.';
  else {
    const t = tour(root);
    if (t.steps.length) text = 'Here is the walkthrough.\n\n```json\n' + JSON.stringify(t, null, 2) + '\n```';
    else { text = 'The branch changes no file against main: there is nothing to walk through.'; error = true; }
  }
  const at = { session_id: session, parent_tool_use_id: null };
  return [
    { type: 'system', subtype: 'init', cwd: root, session_id: session, tools: ['Bash', 'Glob', 'Grep', 'Read'], mcp_servers: [], model: 'demo-stand-in', permissionMode: 'dontAsk', apiKeySource: 'none' },
    { type: 'assistant', message: { id: 'msg_demo_1', type: 'message', role: 'assistant', model: 'demo-stand-in', content: [{ type: 'text', text: ask ? 'Reading the question.' : 'Reading the branch\'s changes.' }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } }, ...at },
    { type: 'result', subtype: error ? 'error_during_execution' : 'success', is_error: error, duration_ms: 1200, duration_api_ms: 1000, num_turns: 1, result: text, session_id: session, total_cost_usd: 0 },
  ].map(l => JSON.stringify(l)).join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = args(process.argv.slice(2));
  const prompt = a.stdinPrompt ? promptOf(readFileSync(0, 'utf8')) : a.prompt;
  if (process.env.DEMO_AGENT_LOG) appendFileSync(process.env.DEMO_AGENT_LOG, `${new Date().toISOString()} walkthrough in ${process.cwd()}: ${prompt.split('\n')[0]}\n`);
  process.stdout.write(stream(process.cwd(), a.session, prompt));
}
