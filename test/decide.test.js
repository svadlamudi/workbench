'use strict';
// decide.test.js: no Decide… or Answer maximizes a pane (a3-29, D49): the hand-off's open question
// opens the Ticket pane docked at its size, and the header's Decide… opens the Plan docked or the
// agent's prompt.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const web = f => fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8');

test('the hand-off\'s question and the header\'s Decide… dock what they open, never maximized', () => {
  const handoff = web('handoff.js'), at = handoff.indexOf("id: 'handoff-decide'");
  assert.ok(at > 0, 'handoff-decide is registered');
  const decide = handoff.slice(at, handoff.indexOf('});', at));
  assert.doesNotMatch(decide, /maximize\(/, 'handoff-decide opens the Ticket pane docked');
  const header = web('wsheader.js'), d = header.indexOf('async function decide(');
  assert.ok(d > 0, 'wsheader.js decides where a Decide… lands');
  assert.doesNotMatch(header.slice(d, header.indexOf('\n  }\n', d)), /maximize\(/);
});
