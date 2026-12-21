'use strict';
// wordsguard.test.js: one word app-wide for a comment answered and left open (N-15): the Comments
// pane and every round say "answered", and no string the web app shows says "replied".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const commentsutil = require('../web/commentsutil.js');
const roundsutil = require('../web/roundsutil.js');

test('a comment answered and left open is "answered" in Comments and in every round (N-15)', () => {
  const life = commentsutil.lifeOf({ id: 'a', status: 'open', round: 1, resolution: { did: 'Moved it.' } });
  assert.deepStrictEqual([life.word, roundsutil.PART_WORDS.ticket.rp, roundsutil.PART_WORDS.review.rp, roundsutil.ANSWERED], ['answered', 'answered', 'answered', commentsutil.ANSWERED]);
});

test('no string the web app shows says "replied": the one word is "answered" (N-15)', () => {
  const web = path.join(__dirname, '..', 'web'), hits = [];
  // a string literal with "replied" as a word in it; the inbox's own key and GitHub's reason code
  // ('replied', 'author-replied') are names, not words shown
  const literal = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
  for (const f of fs.readdirSync(web).filter(n => /\.(js|html)$/.test(n))) {
    fs.readFileSync(path.join(web, f), 'utf8').split('\n').forEach((line, i) => {
      for (const m of line.replace(/\$\{[^}]*\}/g, '').matchAll(literal)) {
        // "Replied on GitHub" is the toast of your own Reply, the button's past tense, not a comment's state
        const s = m[2].replace(/\bReplied on\b/g, '');
        if (/\breplied\b/i.test(s) && s !== 'replied' && !/^[\w-]*-replied$/.test(s)) hits.push(`${f}:${i + 1}: ${m[2]}`);
      }
    });
  }
  assert.deepStrictEqual(hits, []);
});
