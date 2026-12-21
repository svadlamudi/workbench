// Tests for web/icons.js, the one icon set and its sprite.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/icons.js');

const REQUIRED = ['settings', 'home', 'folder', 'diff', 'search', 'comment', 'pr', 'ticket', 'plan', 'qa', 'sandbox', 'rounds', 'plus', 'expand', 'closel', 'closer', 'link', 'more', 'branch', 'max', 'min', 'bot', 'terminal', 'help',
  'x', 'check', 'chevron-down', 'chevron-right', 'pause', 'stop', 'play', 'send', 'bell', 'filter', 'grid', 'columns', 'list', 'map', 'refresh', 'external', 'copy', 'trash', 'eye', 'merge', 'users', 'clock', 'alert', 'inbox', 'chart', 'server', 'layers', 'route', 'image', 'sparkle', 'sun', 'pin'];

test('every listed icon exists and renders', () => {
  for (const n of REQUIRED) {
    assert.ok(u.has(n), n);
    assert.match(u.iconHTML(n), new RegExp(`<svg class="ic ic16" aria-hidden="true" data-ic="${n}"><use href="#ic-${n}"/></svg>`));
    assert.match(u.ICONS[n], /^<(path|circle|rect)/, n);
  }
});

test('the sprite has one symbol per icon and no duplicate ids', () => {
  const ids = [...u.spriteHTML().matchAll(/<symbol id="([^"]+)"/g)].map(m => m[1]);
  assert.strictEqual(ids.length, u.names().length);
  assert.strictEqual(new Set(ids).size, ids.length);
});

test('sizes, classes, aliases and added icons', () => {
  assert.match(u.iconHTML('check', 12, 'ok'), /class="ic ic12 ok"/);
  assert.match(u.iconHTML('check', 20), /width="20" height="20"/);
  assert.match(u.iconHTML('square'), /#ic-stop/);
  u.add('spark-test', '<path d="M1 1h2"/>');
  assert.ok(u.names().includes('spark-test'));
  assert.throws(() => u.add('Bad Name', ''));
});
