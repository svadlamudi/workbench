'use strict';
// helpcases.js: the browser test of the Help overlay (help.js) in help.html: it opens on a click
// only, lists every row of the old shortcuts dialog in its groups, filters, renders each section with
// the shell's own marks, and Esc closes it. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // contrastOf is el's text against what it sits on, its own opacity and its ancestors' taken in
  // (WCAG 1.4.3: text people read passes at 4.5:1 even when it is dimmed for "not here" or "later")
  const contrastOf = el => {
    const parse = c => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lum = c => [c.r, c.g, c.b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const stack = []; let op = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n); op *= +cs.opacity; const c = parse(cs.backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } }
    let bg = parse(getComputedStyle(document.body).backgroundColor) || { r: 33, g: 33, b: 33, a: 1 };
    for (const c of stack.reverse()) bg = over(c, bg);
    const fg0 = parse(getComputedStyle(el).color), fg = over({ ...fg0, a: fg0.a * op }, bg);
    const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
    return +((l1 + 0.05) / (l2 + 0.05)).toFixed(2);
  };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const modal = () => $1('.hp-modal');
  const shown = el => !!el && !el.classList.contains('hidden');
  const type = text => { const s = $1('.hp-modal .hp-search'); s.value = text; s.dispatchEvent(new Event('input', { bubbles: true })); };
  const key = (k, target = document.body) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  // closing: the overlay is gone at once and a still copy of it fades out over --motion-fast where
  // it was (motion.js dismiss), then goes; reduced motion is off for this one look
  async function closeFades(label, open, close, liveSel, copySel) {
    CB.motion.reduced(false);
    try {
      await open();
      close();
      const copies = [...document.querySelectorAll('.mo-copy')];
      const c = document.querySelector('.mo-copy' + copySel);
      check(label, [!!document.querySelector(liveSel), !!c, !!c && c.inert, !!document.querySelector('.modal, .modal-back:not(.hidden), .pal-back'), !!c && c.getAnimations().map(a => a.effect.getTiming().duration), copies.every(x => x.inert)],
        [false, true, true, false, [120], true]);
      for (const a of document.getAnimations()) a.finish();
      await sleep(30);
      check(label + ': then the copy goes', document.querySelectorAll('.mo-copy').length, 0);
    } finally { CB.motion.reduced(null); }
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12');
      // Help opens inside the call that asks for it (help.js open), so a key that opened it would have by
      // the time its dispatch returns: looked at then, not after a while
      key('?');
      check('the ? key does not open Help', !!modal(), false);

      const legacy = CB.help.length;
      const btn = $1('#sbHelp') || $1('#tbHelp');
      btn.click();
      await until(() => modal());
      check('the help button opens Help over the app', [!!modal(), shown($1('#modalBack')), !$1('.modal.helpm')], [true, true, true]);
      check('its sections', $all('.hp-modal .hp-nav button').map(b => b.textContent), ['Keyboard', 'Colours & marks', 'Where things live', "What's new"]);
      const box = modal().getBoundingClientRect();
      check('Help sits in the middle of the window, both ways (D-39)', [Math.abs(box.left - (innerWidth - box.right)) <= 1, Math.abs(box.top - (innerHeight - box.bottom)) <= 1], [true, true]);
      check('and grows with it, never past its edges', [Math.round(box.width) === Math.round(Math.min(Math.max(1040, innerWidth * 0.66), 1760, innerWidth - 32)), box.height >= Math.min(640, innerHeight - 48) - 1, box.bottom <= innerHeight], [true, true, true]);
      check('Keyboard lists the keys by the area they work in (G-07)', $all('.hp-modal .hp-group h3').map(h => h.textContent), helputil.GROUPS);
      check('Everywhere stands open, the other areas fold to their name and count', [$all('.hp-modal details.hp-group[open]').map(d => d.dataset.group), /^\d+ keys?$/.test($1('.hp-modal details.hp-group:not([open]) .hp-count').textContent)], [['Everywhere'], true]);
      const rows = $all('.hp-modal .hp-row');
      const mac = /Mac/.test(navigator.platform || ''), wordy = /\b(?:Mod|Cmd|Ctrl|Alt|Shift)\+/;
      const keyCells = rows.map(r => r.querySelector('kbd').textContent), said = rows.map(r => r.querySelector('span[role="cell"]').textContent);
      check('no key is written as the raw Mod+, in a key cell or in a sentence (G-08)', [...keyCells, ...said].filter(t => /\bMod\+/.test(t)), []);
      check('on a Mac every key is in glyphs, never a word joined with + beside them (G-08)', mac ? [...keyCells, ...said].filter(t => wordy.test(t)) : [], []);
      check('every row of the old dialog is there, each key once per area', [rows.length >= legacy + 20, new Set(rows.map(r => r.closest('.hp-group').dataset.group + '|' + r.querySelector('kbd').textContent + '|' + r.querySelector('span').textContent)).size === rows.length], [true, true]);
      check('every row is one line of at most 48 characters, the whole words in its tooltip', rows.map(r => r.querySelector('span').textContent).filter(t => t.length > helputil.MAX_TEXT), []);
      check('every CB.help row is listed', CB.help.every(r => rows.some(x => [x.title, x.querySelector('span').textContent].some(t => !!t && t.endsWith(wbutil.keyText(String(r[1])))))), true);
      {
        // no keyboard row wraps (G-07): every group open, each row one line, a cell cut only with its tooltip
        const shut = $all('.hp-modal details.hp-group:not([open])');
        shut.forEach(d => { d.open = true; });
        await sleep(60);
        const all = $all('.hp-modal .hp-row').filter(r => r.getClientRects().length), h0 = all[0].getBoundingClientRect().height;
        check('no keyboard row wraps: every row as tall as the first, every cut cell with its tooltip',
          [all.length >= rows.length, all.filter(r => Math.abs(r.getBoundingClientRect().height - h0) > 0.5).map(r => r.textContent), all.flatMap(r => [...r.querySelectorAll('[role="cell"]')].filter(c => c.scrollWidth > c.clientWidth + 1 && !r.title).map(c => c.textContent)),
            all.every(r => r.querySelector('kbd').textContent.length <= helputil.MAX_KEYS)],
          [true, [], [], true]);
        shut.forEach(d => { d.open = false; });
      }
      check('the key table: a key cell and a words cell per row', $all('.hp-row', $1('.hp-modal details.hp-group[open]')).every(r => r.querySelectorAll('[role="cell"]').length === 2), true);
      check('the search box has focus', document.activeElement === $1('.hp-modal .hp-search'), true);

      type('declaration');
      check('search filters the rows', $all('.hp-modal .hp-row span').map(s => s.textContent).every(t => /declaration/i.test(t)) && $all('.hp-modal .hp-row').length > 0, true);
      type('merge');
      check('a search shows only what matched, no empty line beside results (G-09)', [!!$1('.hp-modal .hp-empty'), $all('.hp-modal .hp-sub').length > 0], [false, true]);
      type('zzqx');
      check('and one line when nothing matched anywhere', $all('.hp-modal .hp-empty').length, 1);
      key('Escape', $1('.hp-modal .hp-search'));
      check('Esc first clears the search, Help stays', [!!modal(), $1('.hp-modal .hp-search').value], [true, '']);
      type('dashed');
      check('search reaches the colours too', $all('.hp-modal .hp-mark b').map(b => b.textContent), ['Yellow dashed ring']);
      type('');

      $1('.hp-modal .hp-nav [data-sec="colours"]').click();
      check('Colours & marks renders the shell\'s avatars, one per mark', [$all('.hp-modal .hp-mark .av').length, $all('.hp-modal .hp-mark .av').map(a => a.dataset.st)],
        [8, ['you', 'work', 'wait', 'waitYou', 'idle', 'done', 'fail', 'idle']]);
      check('with the badge, the ✓ and the white outline where they belong', [!!$1('.hp-modal .hp-mark[data-state="you"] .av-badge'), !!$1('.hp-modal .hp-mark[data-state="done"] .av-done'), $all('.hp-modal .av[data-cur]').length], [true, true, 1]);
      check('and the one orange button sample', $all('.hp-modal .bp').length, 1);
      $1('.hp-modal .hp-nav [data-sec="places"]').click();
      check('Where things live draws the shell, its regions numbered as the rows are (G-10)', [$all('.hp-modal .hp-map .hp-rg b').map(b => b.textContent), $all('.hp-modal .hp-place .hp-n').map(n => n.textContent).filter(Boolean)],
        [['1', '2', '3', '4', '5', '6', '7'], ['1', '2', '3', '4', '5', '6', '7']]);
      $1('.hp-modal .hp-place[data-rg="status"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      check('pointing at a row lights its region', $1('.hp-modal .hp-map').dataset.hl, 'status');
      $1('.hp-modal .hp-place[data-rg="status"]').click();
      check('a row closes Help and flashes its place on the page', [!!modal(), $1('#statusbar').classList.contains('hp-flash')], [false, true]);
      btn.focus();
      btn.click();
      await until(() => modal());
      $1('.hp-modal .hp-nav [data-sec="places"]').click();
      {
        const away = $all('.hp-modal button.hp-place[aria-disabled="true"]');
        const words = away.flatMap(p => [p.querySelector('b'), p.querySelector('span:last-child'), p.querySelector('.hp-n:not(:empty)')].filter(Boolean));
        const got = [];
        for (const t of ['material-darker', 'new-ui-dark']) { CB.theme.set(t); got.push([t, words.filter(w => contrastOf(w) < 4.5).map(w => `${w.textContent}: ${contrastOf(w)}`)]); }
        CB.theme.set('material-darker');
        check('a place not on screen now reads dimmer but passes 4.5:1, in both themes', [away.length > 0, ...got], [true, ['material-darker', []], ['new-ui-dark', []]]);
      }
      $1('.hp-modal .hp-nav [data-sec="new"]').click();
      check('What\'s new lists the changes', $all('.hp-modal .hp-newlist li').length > 5, true);

      const stops = () => $all('.hp-modal button:not([disabled]), .hp-modal input, .hp-modal summary, .hp-modal [tabindex="0"], .hp-modal a[href]:not([hidden])').filter(el => el.getClientRects().length && el.getAttribute('aria-disabled') !== 'true');
      stops().pop().focus();
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(tab);
      check('Tab from the last stop goes round to the first, never into the page (G-06)', [tab.defaultPrevented, document.activeElement === stops()[0]], [true, true]);
      key('Escape', $1('.hp-modal .hp-search'));
      check('Esc closes Help', [!!modal(), shown($1('#modalBack'))], [false, false]);
      {
        // MO-help-6: Help comes in as the app's dialogs do, there at once (its search has the keys); none under reduced motion
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration) : null);
        const openOnce = r => { CB.motion.reduced(r); try { CB.helpOverlay.open('keyboard'); return [!!modal(), document.activeElement === $1('.hp-modal .hp-search'), durs(modal()).length > 0, durs($1('#modalBack')).length > 0]; } finally { CB.motion.reduced(null); for (const an of document.getAnimations()) an.finish(); CB.helpOverlay.close(); for (const an of document.getAnimations()) an.finish(); } };
        check('MO-help-6: Help fades in with its scrim, open and typing at once; under reduced motion it is just there', [openOnce(false), openOnce(true)], [[true, true, true, true], [true, true, false, false]]);
      }
      {
        // MO-help-6: a section switch fades its content in over --motion-fast, as a view does; the same section again and the first paint do not; none under reduced motion (W65-7)
        const durs = el => el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration);
        const settle = () => { for (const an of document.getAnimations()) an.finish(); };
        const sw = r => {
          CB.motion.reduced(r);
          try {
            CB.helpOverlay.open('keyboard'); settle();
            const body = $1('.hp-modal .hp-body'), first = durs(body);
            $1('.hp-modal .hp-nav [data-sec="places"]').click();
            const switched = durs(body), from = body.getAnimations()[0] ? String(body.getAnimations()[0].effect.getKeyframes()[0].opacity) : null;
            settle();
            $1('.hp-modal .hp-nav [data-sec="places"]').click();
            return [first, switched, from, durs(body)];
          } finally { CB.motion.reduced(null); settle(); CB.helpOverlay.close(); settle(); }
        };
        check('MO-help-6: another section fades in over --motion-fast from nothing, not the first paint or the same section again; under reduced motion it is just there', [sw(false), sw(true)], [[[], [CB.motion.speed('fast')], '0', []], [[], [], null, []]]);
      }
      check('and gives the keyboard back where it was', document.activeElement === btn, true);
      CB.helpOverlay.open('colours');
      check('CB.helpOverlay.open(section) opens on that section', $1('.hp-modal .hp-nav [aria-current="true"]').textContent, 'Colours & marks');
      CB.helpOverlay.close();
      if (typeof openHelp === 'function') openHelp();
      check('openHelp (the old Keyboard Shortcuts path) opens Help', [!!modal(), !$1('.modal.helpm')], [true, true]);
      CB.helpOverlay.close();

      await closeFades('closing Help fades a still copy out; Help is gone at once', () => CB.helpOverlay.open(), () => CB.helpOverlay.close(), '.hp-modal:not(.mo-copy)', '.hp-modal');
      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
