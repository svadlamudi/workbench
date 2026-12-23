// A guard over the whole of web/: every place a CB.notify call gives its record is { view, ref }
// (design CONTRACT section 2), where the record's line is drawn in place, so the bell and the views
// that match on place.view and place.ref find it. A place written as anything else, { workspace }
// say, reaches the server as a place with no view. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const SOURCES = fs.readdirSync(WEB).filter(f => f.endsWith('.js')).sort();
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8');
const lineOf = (src, at) => src.slice(0, at).split('\n').length;

// otherPlaces lists the places src writes out as an object with a first field other than view; a
// comment's words (a line's // and what follows it, kept the same length) are not code
function otherPlaces(src) {
  const code = src.replace(/(^|\s)\/\/.*$/gm, (m, lead) => lead + ' '.repeat(m.length - lead.length));
  return [...code.matchAll(/\bplace:\s*\{\s*(?!view\b)([A-Za-z_$][\w$]*)/g)].map(m => `${m[1]} at line ${lineOf(code, m.index)}`);
}

test('the guard finds a place written another way', () => {
  assert.deepStrictEqual(otherPlaces("CB.notify.fail({ place: { workspace: root }, text });\nCB.notify.undo({ place: { view: 'env', ref: c.name } });\n// in one place: {shape, times}"), ['workspace at line 1']);
});

test('every place written in web/ is { view, ref }', () => {
  const found = SOURCES.flatMap(f => otherPlaces(read(f)).map(p => `${f}: ${p}`));
  assert.deepStrictEqual(found, []);
});
