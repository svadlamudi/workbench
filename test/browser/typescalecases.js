'use strict';
// typescalecases.js: the browser test of the type scale (D46), run in typescale.html (run.mjs) on the
// whole app as boot.html boots it. Settings › Look › Interface text size resizes the interface live,
// its rows, heads and chips with the text; old stored sizes still read; ⌘+ / ⌘− / ⌘0 step it outside
// an editor or a terminal, with a toast; a real Monaco editor follows "Same as interface" and its own
// size, and so does the size a terminal starts with; at 18 nothing in the header, the rail, a pane 380
// wide, the Settings page or a dialog runs out of its box. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const h = el => Math.round(el.getBoundingClientRect().height);
  const fs = el => parseFloat(getComputedStyle(el).fontSize);
  const key = (k, target = document.body, mods = { metaKey: true }) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
  // spill is the children of a box that run past its right or bottom edge, or the page's own sideways scroll
  const spill = box => {
    if (!box) return ['no box'];
    const r = box.getBoundingClientRect(), out = [];
    for (const c of box.querySelectorAll('*')) {
      const cr = c.getBoundingClientRect(), cs = getComputedStyle(c);
      if (!cr.width || !cr.height || cs.position === 'absolute' || cs.position === 'fixed' || c.closest('[hidden], .hidden, svg')) continue;
      let clipped = false;
      for (let a = c.parentElement; a && a !== box; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') { clipped = true; break; }
      if (!clipped && (cr.right > r.right + 1.5 || cr.left < r.left - 1.5)) out.push((c.className || c.tagName) + ' ' + Math.round(cr.right - r.right));
    }
    return out.slice(0, 5);
  };
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => LOG.some(e => e.what === 'cb:ready'));
      const root = document.documentElement, token = n => getComputedStyle(root).getPropertyValue(n).trim();
      const fix = document.createElement('div');
      fix.id = 'tsFix';
      fix.style.cssText = 'position:fixed;left:0;top:60px;width:380px;z-index:1;container:pane / inline-size';
      fix.innerHTML = '<div class="pane-head"><span class="pane-title">Comments and rounds of this ticket</span></div>'
        + '<div class="pa"><div class="pa-h"><span>Criteria of the hand-off</span><span class="n">4 of 4</span></div>'
        + '<div class="pa-kv"><span class="k">Branch</span><span class="v">me/PROJ-12-export-invoices-as-csv-with-filters</span></div></div>'
        + '<div class="trow"><span>src/invoices/ExportButton.tsx</span></div><span class="sc"><span class="cc">Send round 2 to the agent</span></span><span class="kd">Needs you</span>';
      document.getElementById('app').appendChild(fix);
      const q = s => fix.querySelector(s);
      const measure = () => ({ body: fs(document.body), row: h(q('.trow')), head: h(q('.pane-head')), paneHead: h(q('.pa-h')), chip: h(q('.sc')), key: h(q('.kd')), rowText: fs(q('.trow')), statusbar: h(document.getElementById('statusbar')) });

      CB.prefs.set('ui.textSize', 13);
      check('at 13 the interface is the anatomy\'s: rows 22, a pane head 32, a section head 26, the chip 24', measure(), { body: 13, row: 22, head: 32, paneHead: 26, chip: 24, key: 18, rowText: 13, statusbar: 22 });
      CB.prefs.set('ui.textSize', 18);
      check('at 18 it grew live, heights with the text, no reload', measure(), { body: 18, row: 30, head: 44, paneHead: 36, chip: 33, key: 25, rowText: 18, statusbar: 30 });
      check('the tokens are theme.js\'s for 18', [token('--ui-size'), token('--fs-2xs'), token('--h-row'), token('--h-head')], ['18px', '15px', '30px', '44px']);
      check('at 18 a pane 380 wide keeps everything in its box', spill(fix), []);
      check('at 18 nothing in the Home header runs out of it', spill(document.getElementById('homebar')), []);
      check('at 18 nothing in the rail runs out of it', spill(document.querySelector('.rail')), []);
      check('at 18 the status bar keeps everything in', spill(document.getElementById('statusbar')), []);
      check('at 18 the page does not scroll sideways', root.scrollWidth <= innerWidth, true);
      CB.settings.open('look');
      await until(() => document.querySelector('.set-row[data-key="ui.textSize"]'));
      const page = document.querySelector('.set-page');
      check('Look holds the three sizes', ['ui.textSize', 'ui.editorSize', 'ui.termSize'].map(k => !!page.querySelector(`[data-key="${k}"]`)), [true, true, true]);
      check('Interface text size offers 12 to 18, 18 picked', [[...page.querySelectorAll('[data-key="ui.textSize"] .set-opt')].map(b => b.textContent), page.querySelector('[data-key="ui.textSize"] .set-opt.sel').textContent], [['12', '13', '14', '15', '16', '17', '18'], '18']);
      check('at 18 no Settings row runs out of the page', [...page.querySelectorAll('.set-sec[data-sec="look"] .set-row')].flatMap(r => spill(r)), []);
      document.getElementById('sbHelp').click();
      await until(() => document.querySelector('.hp-modal') && /Interface text size/.test(document.querySelector('.hp-modal').textContent), 3000);
      const modal = document.querySelector('.hp-modal');
      const inside = m => { const r = m.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1; };
      check('at 18 every dialog open stays inside the window', [...document.querySelectorAll('.modal')].map(m => [m.className.split(' ').pop(), inside(m), m.scrollWidth <= m.clientWidth + 1]), [['wm-m', true, true], ['hp-modal', true, true]]);
      check('Help lists the text size keys, the whole words in the row\'s tooltip', !!modal && [...modal.querySelectorAll('.hp-row')].some(r => /Interface text size: larger \/ smaller \/ back to 13/.test(r.title)), true);
      key('Escape', modal, {});
      await sleep(100);

      // the keys
      CB.prefs.set('ui.textSize', 13);
      key('=');
      check('⌘+ makes the interface text larger and says so', [CB.prefs.get('ui.textSize'), fs(document.body), document.getElementById('toast').textContent], [14, 14, 'Text size 14']);
      key('-'); key('-');
      check('⌘− makes it smaller', [CB.prefs.get('ui.textSize'), token('--ui-size')], [12, '12px']);
      key('-');
      check('it stops at 12', CB.prefs.get('ui.textSize'), 12);
      CB.prefs.set('ui.textSize', 18); key('+');
      check('and at 18', CB.prefs.get('ui.textSize'), 18);
      key('0');
      check('⌘0 goes back to 13', [CB.prefs.get('ui.textSize'), document.getElementById('toast').textContent], [13, 'Text size 13']);
      const term = document.createElement('div');
      term.className = 'xterm'; term.tabIndex = 0;
      fix.appendChild(term);
      key('=', term);
      check('in a terminal the keys are the terminal\'s', CB.prefs.get('ui.textSize'), 13);
      term.remove();

      // old stored sizes
      localStorage.setItem('cb.ui.textSize', '15');
      check('a size stored before the range grew still reads', [CB.prefs.get('ui.textSize'), themes.look(() => localStorage).textSize], [15, 15]);
      localStorage.setItem('cb.ui.textSize', '40');
      check('one out of range reads as 13', [CB.prefs.get('ui.textSize'), themes.look(() => localStorage).textSize], [13, 13]);

      // the editor and the terminal
      CB.prefs.set('ui.textSize', 13);
      const monaco = await CB.monaco;
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:400px;top:60px;width:400px;height:200px';
      document.body.appendChild(host);
      const ed = monaco.editor.create(host, { value: 'package main\n', fontSize: CB.editor.fontSize() });
      const size = () => ed.getOption(monaco.editor.EditorOption.fontSize);
      const follow = [size()];
      CB.prefs.set('ui.textSize', 16); follow.push(size());
      check('the editor follows the interface while it is Same as interface, live', [follow, CB.term.fontSize()], [[13, 16], 16]);
      CB.prefs.set('ui.editorSize', 20);
      CB.prefs.set('ui.termSize', 11);
      check('each takes its own size when given one', [size(), ed.getOption(monaco.editor.EditorOption.lineHeight), CB.term.fontSize(), fs(document.body)], [20, 31, 11, 16]);
      CB.prefs.set('ui.textSize', 14);
      check('and no longer follows the interface', [size(), CB.term.fontSize()], [20, 11]);
      key('=', host.querySelector('.monaco-editor') || host);
      check('in an editor ⌘= is the editor\'s zoom, not the interface\'s', CB.prefs.get('ui.textSize'), 14);
      const small = CB.term.size();
      CB.prefs.set('ui.termSize', 22);
      check('a session not yet shown is sized for the terminal\'s font: fewer columns at a larger one', [small.cols > 0, CB.term.size().cols < small.cols], [true, true]);
      CB.prefs.set('ui.editorSize', 'same'); CB.prefs.set('ui.termSize', 'same');
      check('back on Same as interface they follow again', [size(), CB.term.fontSize()], [14, 14]);
      ed.dispose(); host.remove();
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
