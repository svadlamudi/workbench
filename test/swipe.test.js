// Tests that a trackpad's sideways swipe stays a scroll: the app's page and the login page take no
// sideways overscroll, which Chrome would turn into Back or Forward, and no stylesheet gives it back.
// test/browser/swipe.html checks the same of the styles a browser computes. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const webDir = path.join(__dirname, '..', 'web');
const web = f => fs.readFileSync(path.join(webDir, f), 'utf8');
const STYLESHEETS = fs.readdirSync(webDir).filter(f => f.endsWith('.css'));

// rule is the declarations of the first rule whose selector is exactly sel, as property → value.
function rule(css, sel) {
  const m = new RegExp('(?:^|[}\\s])' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css);
  assert.ok(m, 'no rule ' + sel);
  return Object.fromEntries(m[1].split(';').map(d => d.split(':').map(s => s.trim())).filter(d => d[0]));
}

test('the app\'s page takes no sideways overscroll', () => {
  assert.strictEqual(rule(web('app.css'), 'html, body')['overscroll-behavior-x'], 'none');
});

test('nor does the login page, which has a stylesheet of its own', () => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(web('login.html'));
  assert.ok(style, 'login.html has no <style>');
  assert.strictEqual(rule(style[1], 'html, body')['overscroll-behavior-x'], 'none');
});

// #dash, around the Board's sections, scrolls sideways in a window narrower than the Board's head
test('the Board\'s sections pass a sideways swipe past their ends on to #dash', () => {
  const secs = rule(web('dashboard.css'), '.bd-secs');
  assert.deepStrictEqual([secs['overscroll-behavior'], secs['overscroll-behavior-x']], [undefined, undefined]);
});

test('no stylesheet lets a sideways overscroll go on to the page', () => {
  for (const f of [...STYLESHEETS, 'login.html']) {
    const bad = web(f).split('\n').map((line, i) => ({ line, at: i + 1 })).filter(l => /overscroll-behavior(-x)?\s*:\s*auto\b/.test(l.line));
    assert.deepStrictEqual(bad.map(l => `${f}:${l.at}`), []);
  }
});
