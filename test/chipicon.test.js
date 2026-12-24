// The header chip's last step (w119b ruling A): with no room for even its short form, a segment's
// words give way to its action's icon (chiputil.actIcon), its words its aria-label and tooltip. Every
// primary registered in web/ (CB.shell.primary.register), every action the header's answer-ask picks
// (crewutil.askAction) and every action the chip makes itself has an icon of the set (icons.js), or
// one of the app's own marks (chiputil.MARKS: Clean up's broom, Home's anvil), so no segment is left
// with neither room nor an icon. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const chip = require('../web/chiputil.js');
const icons = require('../web/icons.js');

const WEB = path.join(__dirname, '..', 'web');
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8');
// drawn: an icon of the set, or a mark whose markup the app has (wsheader's glyphHTML draws it)
const MARK_SRC = { broom: ['railpreview.js', /CB\.railPreview = \{[^}]*\bBROOM\b/], anvil: ['anvilutil.js', /markHTML/] };
const drawn = name => icons.has(name) || (chip.MARKS.has(name) && MARK_SRC[name][1].test(read(MARK_SRC[name][0])));

// registered are the ids of the primaries web/ registers (steputil.ANSWER_ASK by its value)
function registered() {
  const ids = [];
  for (const f of fs.readdirSync(WEB).filter(n => n.endsWith('.js'))) {
    const src = read(f);
    for (let at = src.indexOf('primary.register({'); at >= 0; at = src.indexOf('primary.register({', at + 1)) {
      const m = src.slice(at, at + 400).match(/\bid:\s*(?:'([^']+)'|([\w.]+))/);
      ids.push(m[1] || (m[2] === 'steputil.ANSWER_ASK' ? 'answer-ask' : m[2]));
    }
  }
  return ids;
}

// asked are the ids crewutil.askAction picks among
function asked() {
  const src = read('crewutil.js'), from = src.indexOf('function askAction('), body = src.slice(from, src.indexOf('\n  }\n', from));
  return [...new Set([...body.matchAll(/\bid: '([a-z-]+)'/g)].map(m => m[1]))];
}

test('every primary web/ registers has an icon of the set', () => {
  const ids = registered().filter(id => id !== 'answer-ask');
  assert.ok(ids.length >= 20, `the scan found the primaries (${ids.length})`);
  for (const id of ids) assert.ok(drawn(chip.actIcon({ id, label: '' })), `${id}: ${chip.actIcon({ id, label: '' }) || 'no icon'}`);
});

test('every action the header\'s answer-ask picks has an icon of the set', () => {
  const subs = asked();
  assert.deepStrictEqual(subs.slice().sort(), ['act', 'compose', 'handoff', 'needs', 'plan', 'prs', 'rounds']);
  for (const sub of subs) assert.ok(drawn(chip.actIcon({ id: 'answer-ask', label: '' }, sub)), sub);
});

test('the actions the chip makes itself have an icon of the set', () => {
  const src = read('chiputil.js'), own = [...src.matchAll(/\{ id: '([a-z-]+)', label: '/g)].map(m => m[1]);
  assert.deepStrictEqual(own.sort(), ['clean-up', 'open-checks', 'unpark']);
  for (const id of own) assert.ok(drawn(chip.actIcon({ id, label: '' })), id);
  for (const name of Object.values(chip.ACT_ICONS)) assert.ok(drawn(name), name);
});

test('one action saying different things gets the icon of what it says', () => {
  const at = (id, label, sub) => chip.actIcon({ id, label }, sub);
  assert.deepStrictEqual(
    [at('merge-run', 'Merge 2 PRs in order…'), at('merge-run', 'Pause after this PR'), at('merge-run', 'Resume merge'), at('merge-run', 'Merge again'),
      at('answer-ask', 'Reply…', 'compose'), at('answer-ask', 'Decide…', 'compose'), at('answer-ask', 'Decide…', 'plan'), at('handoff-decide', 'Answer the question'),
      at('answer-ask', 'Reply…', 'needs'), at('answer-ask', 'Open on Home', 'needs'), at('review-cleanup', 'Clean up again…'), at('clean-up', 'Clean up…')],
    ['merge', 'pause', 'play', 'merge', 'comment', 'signpost', 'signpost', 'signpost', 'comment', 'anvil', 'broom', 'broom']);
  assert.deepStrictEqual([at('', 'Start'), chip.actIcon(null), at('nobody-registered-this', 'Go')], ['', '', ''], 'no id or no icon: no step 7');
});
