// The owner's modal rule (r18j): a modal only where the action cannot be taken back, reaches past
// the owner (others act on it, or work is lost), and the click does not already show what happens.
// Of the primaries (CB.shell.primary.register in web/) those are Merge in order, Approve on GitHub
// and Push: each carries confirm, which shell.js's runAsked asks with the keyboard on Cancel before
// it runs, from the header, a chip, the switcher or a pane alike (or, with asks 'dialog', in a dialog of
// its own that then shows the work: Approve on GitHub). KINDS places every primary, so a
// new one fails here until it is placed. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// KINDS: writes, its run merges, approves or pushes on GitHub, the modal rule's; opens, it opens a
// dialog or composer that is itself the question (nothing posts until you press its button); local,
// what it does stays with the owner or is undone in one click.
const KINDS = {
  'merge-run': 'writes',
  'push-fix': 'writes',
  'approve-gh': 'writes',
  'publish': 'opens',
  'publish-kept': 'opens',
  'reply-pr': 'opens',
  'review-cleanup': 'opens',
  'approve': 'opens',
  'start': 'opens',
  'signin-resume': 'local',
  'resume': 'local',
  'stop-pending': 'local',
  'steputil.ANSWER_ASK': 'local',
  'send-round': 'local',
  'devenv-turn': 'local',
  'handoff-decide': 'local',
  'plan-answers': 'local',
  'start-review': 'local',
  'move-drafts': 'local',
  'rereview': 'local',
  'resume-watch': 'local',
};

// specsOf are the primaries a source registers: {id, body}, body the spec's object literal
function specsOf(src) {
  const out = [];
  for (let at = src.indexOf('primary.register({'); at >= 0; at = src.indexOf('primary.register({', at + 1)) {
    const open = src.indexOf('{', at);
    let depth = 0, end = open;
    for (; end < src.length; end++) {
      if (src[end] === '{') depth++;
      else if (src[end] === '}' && --depth === 0) break;
    }
    const body = src.slice(open, end + 1), m = body.match(/\bid:\s*(?:'([^']+)'|([\w.]+))/);
    out.push({ id: m ? m[1] || m[2] : '', body });
  }
  return out;
}

const carries = body => /(?:^|[{,\s])confirm:\s/.test(body);

const SPECS = fs.readdirSync(WEB).filter(f => f.endsWith('.js'))
  .flatMap(f => specsOf(fs.readFileSync(path.join(WEB, f), 'utf8')).map(s => ({ ...s, file: f })));

test('the reader finds a spec\'s id and whether it carries confirm', () => {
  const cases = [
    ['a plain id, no confirm', "CB.shell.primary.register({ id: 'a', run: it => go(it) });", [['a', false]]],
    ['a confirm prop', "CB.shell.primary.register({\n  id: 'b',\n  confirm: it => ({ title: 'x' }),\n  run: it => go(it),\n});", [['b', true]]],
    ['CB.confirm in run is no confirm prop', "CB.shell.primary.register({ id: 'c', run: async it => { if (await CB.confirm({ title: 'x' })) go(it); } });", [['c', false]]],
    ['an id by expression', 'CB.shell.primary.register({ id: steputil.ANSWER_ASK, run: it => go(it) });', [['steputil.ANSWER_ASK', false]]],
    ['two specs, nested braces', "P.primary.register({ id: 'd', label: it => `${it.n}`, run: it => { if (it) { go(); } } });\nP.primary.register({ id: 'e', confirm: () => null, run: () => {} });", [['d', false], ['e', true]]],
  ];
  for (const [name, src, want] of cases) assert.deepStrictEqual(specsOf(src).map(s => [s.id, carries(s.body)]), want, name);
});

test('every primary is placed: writes, opens or local', () => {
  const found = SPECS.map(s => s.id);
  assert.ok(found.length >= Object.keys(KINDS).length, `read ${found.length} primaries`);
  assert.deepStrictEqual(found.filter(id => !KINDS[id]), [], 'place these in KINDS');
  assert.deepStrictEqual(Object.keys(KINDS).filter(id => !found.includes(id)), [], 'no longer registered');
});

test('a primary that merges, approves or pushes on GitHub carries confirm', () => {
  const writers = SPECS.filter(s => KINDS[s.id] === 'writes');
  assert.deepStrictEqual(writers.map(s => s.id).sort(), ['approve-gh', 'merge-run', 'push-fix']);
  for (const s of writers) assert.ok(carries(s.body), `${s.file}: ${s.id} writes and asks nothing`);
});
