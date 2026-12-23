'use strict';
// clampgap.test.js: no stylesheet of the page gives a box it clamps to N lines (-webkit-line-clamp)
// space under its text inside the box. A clamped box hides what passes its padding box, so its own
// bottom padding shows the top of line N+1 as a sliver (bellfix: the bell's caveat showed a third
// line's top under two). Put that space outside the box: a margin, or its row's gap.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// bottomOf is the bottom of a padding shorthand's values (1 to 4 of them, as CSS reads them)
const bottomOf = v => { const p = v.trim().split(/\s+/); return p[p.length >= 3 ? 2 : 0]; };
const zero = v => /^0(px|em|rem)?$/.test(String(v).trim());

// gaps lists the rules of css that clamp lines and pad their bottom, as "selector: declaration"
function gaps(css) {
  const out = [];
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, sel, body] of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decl = Object.fromEntries(body.split(';').map(d => d.split(':')).filter(d => d.length >= 2).map(([k, ...v]) => [k.trim(), v.join(':').trim()]));
    const clamp = decl['-webkit-line-clamp'];
    if (!clamp || clamp === 'none') continue;
    const pad = decl['padding-bottom'] != null ? decl['padding-bottom'] : decl['padding-block-end'] != null ? decl['padding-block-end'] : decl.padding != null ? bottomOf(decl.padding) : '0';
    if (!zero(pad)) out.push(`${sel.trim()}: padding bottom ${pad}`);
  }
  return out;
}

test('gaps finds a clamped box that pads its bottom, and only that', () => {
  assert.deepStrictEqual(gaps('.a { -webkit-line-clamp: 2; padding-bottom: 3px; } .b { -webkit-line-clamp: 2; padding: 5px 0; } .c { -webkit-line-clamp: 2; padding: 4px 0 0; margin-bottom: 4px; } .d { padding-bottom: 3px; }'),
    ['.a: padding bottom 3px', '.b: padding bottom 5px']);
});

test('no clamped box of the page pads its bottom', () => {
  const found = [];
  for (const f of fs.readdirSync(WEB).filter(f => f.endsWith('.css'))) for (const g of gaps(fs.readFileSync(path.join(WEB, f), 'utf8'))) found.push(`${f}: ${g}`);
  assert.deepStrictEqual(found, []);
});
