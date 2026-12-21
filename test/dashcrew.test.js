// Tests for web/dashutil.js's start options and clean up blockers (CREW).
const test = require('node:test');
const assert = require('node:assert');
const { startOptions, startFields, startLines, cleanBlockers, cleanBlockersText } = require('../web/dashutil.js');

test('ticketOptions past the efforts: start fields and lines', () => {
  const opts = { repos: ['api', ' web', 'api', ''], qaEnv: 'sandbox', permissionMode: 'auto', stopAfter: 'research' };
  assert.deepStrictEqual(startOptions(opts), { repos: ['api', 'web'], qaEnv: 'sandbox', permissionMode: 'auto', stopAfter: 'research' });
  assert.deepStrictEqual(startFields(opts), { repos: 'api,web', qaEnv: 'sandbox', permissionMode: 'auto', stopAfter: 'research' });
  assert.deepStrictEqual(startLines(opts), ['Repos: api, web', 'QA env: sandbox', 'Stop after: research']);
  assert.deepStrictEqual(startFields({ qaEnv: 'prod', permissionMode: 'yolo', stopAfter: 'plan' }), {}, 'unknown values go as none');
  assert.deepStrictEqual(startLines({}), []);
});

test('cleanBlockers: unpushed work, running terminals and queued drafts, each with its fix', () => {
  const out = 'PROJ-12 clean would:\n  remove 2 worktrees\nbut is blocked by:\n  web: 2 commit(s) in /ws/PROJ-12/web that no origin branch has\n  api: uncommitted changes in /ws/PROJ-12/api\n  api: 1 commit(s) on alex/PROJ-12 that no origin branch has\n';
  const got = cleanBlockers(out, { busy: [{ name: 'PROJ-12-vite', state: 'working' }], queued: { round: 11, n: 3 } });
  assert.deepStrictEqual(got.map(b => [b.kind, b.detail, b.fix]), [
    ['unpushed', 'web: 2 commits not pushed', 'Push to GitHub…'],
    ['unpushed', 'api: uncommitted changes', 'Commit…'],
    ['unpushed', 'api: 1 commit not pushed', 'Push to GitHub…'],
    ['terminal', 'terminal “PROJ-12-vite” is running', 'Stop vite'],
    ['queued', 'round 11: 3 drafts queued', 'Send or drop'],
  ]);
  assert.deepStrictEqual(cleanBlockers('PROJ-12 clean would:\n  remove\n'), []);
  assert.strictEqual(cleanBlockersText(got.slice(2)), 'Clean up enables when all three are settled · Force clean up (⋯) discards all three');
  assert.strictEqual(cleanBlockersText([]), '');
});
