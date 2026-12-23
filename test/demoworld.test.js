// The demo kit against this tree's routes: builds Workbench from this tree and a demo world with it
// (node testdata/demo/demo.mjs world, about 25 s), so that a route the kit calls (the review rounds,
// Break Up Changes and its job, the activity list) answering in a new shape fails here and not in the
// next release walk. It checks what each route made in the world: the review's rounds and comments,
// PROJ-14's stack, and every job ended done.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync } = require('node:fs');
const { createServer } = require('node:net');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const ROOT = join(__dirname, '..');

const freePort = () => new Promise((res, rej) => {
  const s = createServer().once('error', rej).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});
const readJSON = path => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
const list = dir => existsSync(dir) ? readdirSync(dir).sort() : null;
const tail = s => s.trim().split('\n').slice(-15).join('\n');

test('demo.mjs world builds a world against this tree\'s routes', { timeout: 600000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'demo-world-')));
  const bin = join(dir, 'workbench'), out = join(dir, 'world');
  const built = spawnSync('go', ['build', '-o', bin, '.'], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  assert.deepStrictEqual([built.status, tail(built.stderr || '')], [0, ''], 'go build');

  const socket = `demo-world-test-${process.pid}`;
  const args = ['testdata/demo/demo.mjs', 'world', '--out', out, '--workbench', bin,
    '--port', String(await freePort()), '--cdp-port', String(await freePort()), '--tmux-socket', socket];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 240000 });
  // the kit's kill-server leaves the socket's file behind, one more on every run
  rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true });

  const home = join(out, 'home');
  const activity = readJSON(join(home, '.local', 'share', 'workbench', 'activity.json'));
  const reviews = list(join(out, 'config', 'reviews')) || [];
  const review = reviews.length === 1 ? readJSON(join(out, 'config', 'reviews', reviews[0])) : null;
  const byStatus = review && review.comments.reduce((n, c) => ({ ...n, [c.status]: (n[c.status] || 0) + 1 }), {});
  const got = {
    code: r.status, out: (r.stdout || '').trim(), err: tail(r.stderr || ''),
    jobs: activity && activity.list.map(e => e.record).filter(x => x.kind === 'job').map(x => [x.key, x.job.name, x.state]).sort(),
    stack: list(join(home, 'code', 'spaces', 'PROJ-14-stack')),
    review: review && { round: review.round, rounds: review.rounds.map(x => [x.n, x.verdict, x.comments.length]), byStatus, handedOff: review.handedOff },
  };
  assert.deepStrictEqual(got, {
    code: 0, out: `demo: the world of PROJ-12 is in ${out}`, err: '',
    jobs: [['PROJ-14', 'breakup.create', 'done'], ['PROJ-14', 'stack.check', 'done']],
    stack: ['G1', 'G2'],
    review: { round: 2, rounds: [[1, 'changes', 8]], byStatus: { submitted: 5, outdated: 3, draft: 7 }, handedOff: true },
  }, `the world, kept in ${dir}`);
  rmSync(dir, { recursive: true, force: true });
});
