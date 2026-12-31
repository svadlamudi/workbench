'use strict';
// narrowtagcases.js: the project tree's branch tags in a narrow sidebar (o-panes2's W119a find: the
// root row's "ACME-12 […" at 160), run in narrowtag.html, at the page's width and again in 412px and
// 380px frames (narrow.js), and in a 360px frame of its own (NARROWGUARD.inFrame). A branch is an
// identifier: its tag shows whole, or cut where a token ends (after . / - + _ : @, wordclip), or not
// at all, brackets and all; never cut inside a token by CSS, and its "]" right after what it shows
// (w135a: "[me/…   ]" at a 206px sidebar). Its tooltip names the branch whole. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s), $all = s => [...document.querySelectorAll(s)];
  const settle = () => sleep(500);
  // gone: given way (wordclip data-wclip="gone"): nothing of it drawn, and nothing of it to hit (the
  // point at its centre is not in it), its words still in the page for a screen reader
  const gone = n => {
    if (n.dataset.wclip !== 'gone') return false;
    const r = n.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !(at && n.contains(at)) && getComputedStyle(n).clipPath === 'inset(50%)' && n.textContent.trim().length > 0;
  };
  // state: what a tag shows: gone (not drawn), whole, cut at a token's end (wordclip), or cut by CSS
  // (inside a token: what never shows)
  const state = tag => {
    const n = tag.querySelector('.tbn') || tag;
    if (gone(n)) return 'gone';
    if (n.dataset.wclip === 'cut') return 'cut at a token';
    return n.scrollWidth <= n.clientWidth + 1 && tag.scrollWidth <= tag.clientWidth + 1 ? 'whole' : 'cut by CSS';
  };
  const tags = () => $all('#tree .trow .tbranch');
  const bad = () => tags().filter(t => state(t) === 'cut by CSS').map(t => `${t.closest('.trow').querySelector('.tn').textContent}: ${t.textContent}`);
  // named: each tag's branch in its row's tooltip (a gone tag's own cannot be hovered) and its own
  const named = () => tags().every(t => (t.title || '').includes(t.textContent) && (t.closest('.trow').title || '').includes(t.textContent));

  const AS = NARROWGUARD.AS;
  // drawn is what a label draws: its letters up to a "…" where CSS or wordclip cut it, '' gone
  const drawn = n => (gone(n) ? '' : WORDCUT.shown(n) || n.textContent);
  // textW is text's width in n's font
  const textW = (n, text) => {
    const cs = getComputedStyle(n), sp = document.createElement('span');
    sp.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre';
    Object.assign(sp.style, { fontStyle: cs.fontStyle, fontWeight: cs.fontWeight, fontSize: cs.fontSize, fontFamily: cs.fontFamily, letterSpacing: cs.letterSpacing });
    sp.textContent = text;
    document.body.append(sp);
    const w = sp.getBoundingClientRect().width;
    sp.remove();
    return w;
  };
  // atToken: shown, a cut of branch, ends where a token does: after . / - + _ : @, or before a . or :
  // given up for its "…"
  const atToken = (shown, branch) => {
    const head = shown.slice(0, -1);
    return shown.endsWith('…') && !!head && branch.startsWith(head) && (/[./\-+_:@]$/.test(head) || /^[.:]/.test(branch.slice(head.length)));
  };
  async function labelSweep() {
    const W = window.NARROW || innerWidth, BRANCH = 'me/ACME-12-retry-export';
    const was = S.status.branch, side = $1('#sidebar'), sideWas = side.style.width, stub = window.fetch;
    // the repo on BRANCH as the server tells it: the app asks for its status every 8s (pollStatus), and
    // the stub's answer ("main") drew the tree anew mid-sweep
    window.fetch = async (url, opts) => {
      const r = await stub(url, opts);
      if (new URL(String(url), location.href).pathname !== '/api/status') return r;
      return new Response(JSON.stringify({ ...await r.json(), branch: BRANCH }), { headers: { 'Content-Type': 'application/json' } });
    };
    S.status.branch = BRANCH;
    renderTree();
    // in a narrow window the slot is a drawer: opened on the Project view (the Tree part shut it)
    if (window.NARROW) { CB.panes.show('project', 'api'); await settle(); }
    await until(() => side.checkVisibility() && side.getBoundingClientRect().width > 0, 5000, 'the left slot shown');
    await until(() => wordclip.settled($1('#tree')), 3000, false);
    // at sets the slot w wide and reads the root's branch: the slot's width, what the tag shows, and
    // what is wrong with it
    const at = async w => {
      side.style.width = w + 'px';
      await sleep(30);
      await until(() => wordclip.settled($1('#tree')), 2000, false);
      const row = $1('#tree .trow.root'), tag = row.querySelector(':scope > .tbranch'), n = tag.querySelector('.tbn');
      const sw = Math.round(side.getBoundingClientRect().width), shown = drawn(n), out = [];
      if (shown && shown !== BRANCH && !atToken(shown, BRANCH)) out.push(`shows "${shown}"`);
      if (shown) {
        const cs = getComputedStyle(n), box = parseFloat(cs.width) - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
        const gap = box - textW(n, shown);
        if (gap > 1) out.push(`a ${gap.toFixed(1)}px gap before "]" after "${shown}"`);
        if (tag.getBoundingClientRect().right > row.getBoundingClientRect().right + 0.5) out.push('past its row');
      }
      if (!(tag.title || '').includes(BRANCH) || !(row.title || '').includes(BRANCH)) out.push(`tooltips "${tag.title}" / "${row.title}"`);
      return { sw, shown, out };
    };
    // narrowed from 400 to 160, then widened back: a drawer is held narrower than the window (its gap
    // beside it), past which a width is the same one; widened, each width shows what it showed narrowed
    const bad = [], shows = new Set(), down = new Map(), back = [];
    for (let w = 400; w >= 160; w -= 4) {
      const { sw, shown, out } = await at(w);
      if (down.has(sw)) continue;
      down.set(sw, shown);
      shows.add(shown === BRANCH ? 'whole' : shown === '' ? 'gone' : atToken(shown, BRANCH) ? 'cut at a token' : `cut inside a token (${shown})`);
      if (out.length) bad.push(`${sw}: ${out.join(', ')}`);
    }
    for (let w = 160; w <= 400; w += 4) {
      const { sw, shown, out } = await at(w);
      if (out.length) bad.push(`${sw} widened: ${out.join(', ')}`);
      if (down.has(sw) && down.get(sw) !== shown) back.push(`${sw}: "${shown}", narrowed "${down.get(sw)}"`);
    }
    side.style.width = sideWas;
    window.fetch = stub;
    S.status.branch = was;
    renderTree();
    await settle();
    const hi = Math.max(...down.keys()), lo = Math.min(...down.keys());
    check(`at ${W}: the left slot from ${hi} to ${lo} and back, the root row's branch (${BRANCH}) whole, cut where a token ends or gone, its "]" right after what it shows, inside its row, named whole by its tooltips`,
      bad.slice(0, 6), []);
    check(`at ${W}: widened back, each width shows what it showed narrowed`, back.slice(0, 6), []);
    // whole from a slot of 340 (the name, the branch and the path's room); a drawer at 360 is held at 206
    const roomy = hi >= 340;
    check(`at ${W}: the slot from ${hi} to ${lo}, on the way the branch shows cut at a token${roomy ? ', and whole' : ''}`,
      [...shows].filter(s => s === 'whole' || s === 'cut at a token').sort(), roomy ? ['cut at a token', 'whole'] : ['cut at a token']);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const W = window.NARROW || innerWidth;
      if (AS) {
        await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
        await settle();
        CB.panes.show('project', 'api');
        await settle();
        await until(() => $1('#sidebar').checkVisibility() && $1('#tree .trow.root .tbranch'), 5000, 'the left slot shown, its tree drawn with a branch on its root row');
        await part(labelSweep);
      } else {
        await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
        await settle();
        if (window.NARROW) { CB.panes.show('project', 'api'); await settle(); }
        await until(() => !$1('#app').classList.contains('fold-left') && $1('#sidebar').checkVisibility() && $1('#tree .trow.root .tbranch'), 5000, 'the left slot shown, its tree drawn with a branch on its root row');
        await until(() => wordclip.settled($1('#tree')), 3000, false);
        await part(async () => {
          const root = $1('#tree .trow.root .tbranch');
          check(`at ${W}: the left slot at 160, the root row's branch (${root.textContent}) whole, cut where a token ends or gone, never cut inside one; every tag's tooltip names its branch`,
            [Math.round($1('#sidebar').getBoundingClientRect().width), ['whole', 'cut at a token', 'gone'].includes(state(root)) || state(root), bad(), named()], [160, true, [], true]);
          if (!window.NARROW) {
            // the slot dragged from 400 to 160 (its width as the split's drag sets it): at each width
            // every tag whole, cut at a token or gone; at 400 the root's branch whole
            const side = $1('#sidebar'), was = side.style.width, seen = [], states = new Set();
            for (let w = 400; w >= 160; w -= 8) {
              side.style.width = w + 'px';
              await sleep(30);
              await until(() => wordclip.settled($1('#tree')), 2000, false);
              const b = bad();
              if (b.length) seen.push(`${w}: ${b.join(', ')}`);
              states.add(state(root));
              if (w === 400) check('the left slot at 400: the root row\'s branch whole', state(root), 'whole');
            }
            side.style.width = was;
            await settle();
            check('the left slot from 400 to 160: no tag ever cut inside a token', seen.slice(0, 5), []);
            check('the root\'s branch goes from whole to gone on the way, never cut by CSS', [states.has('whole'), states.has('gone'), states.has('cut by CSS')], [true, true, false]);
          }
        });
        await part(async () => {
          // the workspace Tree, unfolded. A row's name says which workspace it is: short of room, its
          // Stack chip folds to its caret, then its step to its mark (a count in its colour; a step with
          // none not drawn, its words in the row's tooltip), and only then does the name give way: a
          // ticket's key whole or not at all ("ACME-…" names nothing), a name of words cut where one ends
          CB.ws.setNav('tree');
          await settle();
          if (CB.wsTree.folded()) { CB.wsTree.toggle(); await settle(); }
          await settle();
          const nav = $1('#wsnav'), fitted = () => until(() => wordclip.settled(nav), 3000, false);
          await fitted();
          const row = $1(`#wsnav .wn-row[data-path="${OV.P.a14}"]`);
          if (!row || !row.querySelector('.wn-stack')) { check(`at ${W}: ACME-14's Tree row with its Stack chip`, [!!row, !!(row && row.querySelector('.wn-stack'))], [true, true]); return; }
          const J = wsjumputil, KEY = /^[A-Z][A-Z0-9]*-\d+(-|$)/;
          const nameOf = r => r.querySelector(':scope > .wn-name');
          const nState = n => gone(n) ? 'gone' : n.dataset.wclip === 'cut' ? 'cut at a word' : n.scrollWidth <= n.clientWidth + 1 ? 'whole' : 'cut by CSS';
          const rows = () => $all('#wsnav .wn-row:not(.wn-mrow)');
          // wrong: a row whose name is cut by CSS, a key cut at all, or a name not whole beside a chip or
          // step not folded; a folded step drawing more than its count, or a row's tooltip missing its step
          const drawnW = n => n.checkVisibility() && getComputedStyle(n).clipPath !== 'inset(50%)' ? Math.round(n.getBoundingClientRect().width) : 0;
          const wrong = () => rows().flatMap(r => {
            const n = nameOf(r), st = nState(n), out = [], step = r.querySelector(':scope > .wn-step > *'), it = CB.inventory.get(r.dataset.path);
            if (st === 'cut by CSS' || (KEY.test(n.textContent) && st === 'cut at a word')) out.push(`${n.textContent}: ${st}`);
            if (st !== 'whole' && r.querySelector('.wn-stack') && !r.classList.contains('stack-fold')) out.push(`${n.textContent}: chip not folded`);
            if (st !== 'whole' && step && !r.classList.contains('step-fold')) out.push(`${n.textContent}: step not folded`);
            if (step && r.classList.contains('step-fold')) {
              const b = step.querySelector('b');
              if (b ? drawnW(step) > drawnW(b) + 12 : drawnW(step) > 1) out.push(`${n.textContent}: folded step drawn ${drawnW(step)}px`);
            }
            if (step && it && !(r.title || '').includes(J.stepTip(J.stepOf(it)))) out.push(`${n.textContent}: step not in its tooltip`);
            return out;
          });
          const named = () => rows().filter(r => nState(nameOf(r)) === 'gone').map(r => nameOf(r).textContent);
          const name = nameOf(row), chipW = row.querySelector('.wn-stack-w');
          check(`at ${W} (the Tree ${Math.round(nav.getBoundingClientRect().width)} wide): every row named (ACME-14's ${nState(name)}, its chip ${row.classList.contains('stack-fold') ? 'folded' : 'whole'}, its step ${row.classList.contains('step-fold') ? 'folded' : 'whole'}); chip, then step folded before a name gives way; keys whole or gone`,
            [named(), wrong(), (row.title || '').includes('ACME-14')], [[], [], true]);
          if (window.NARROW) return;
          check('at 1280 (the Tree at its default width): ACME-14\'s name whole beside its Stack chip, its word shown', [nState(name), !!chipW && chipW.checkVisibility(), row.classList.contains('stack-fold')], ['whole', true, false]);
          // the Tree dragged from 400 to 160 (its width as the split's drag sets it): at each width the
          // rows as above; the names drawn down to the Tree at 412's and 380's (206, 200)
          const was = nav.style.width, bad = [], goneAt = [];
          for (let w = 400; w >= 160; w -= 8) {
            nav.style.width = w + 'px';
            await sleep(30);
            await fitted();
            const tw = Math.round(nav.getBoundingClientRect().width), g = named(), x = wrong();
            if (x.length) bad.push(`${tw}: ${x.join(', ')}`);
            if (g.length) goneAt.push(`${tw}: ${g.join(', ')}`);
          }
          const first = goneAt.length ? +goneAt[0].split(':')[0] : 0;
          check(`the Tree from 400 to 160: chip, then step folded first, no name cut inside a word; the first name gives way at ${goneAt[0] || 'none'}, under 200`,
            [bad.slice(0, 4), first < 200], [[], true]);
          // a step that grows in place (adoptRow eases a pill to its new words) folds again in its next
          // frames, the name kept whole
          nav.style.width = '280px';
          await settle();
          const r12 = $1(`#wsnav .wn-row[data-path="${OV.P.a12}"]`), s12 = r12.querySelector(':scope > .wn-step');
          const before = [nState(nameOf(r12)), r12.classList.contains('step-fold')];
          s12.innerHTML = '<span class="step-pill">Decide what to do with the export <b>3</b></span>';
          await sleep(120);
          await fitted();
          check('a step that grows in place: its row folds it, the name kept whole', [before, nState(nameOf(r12)), r12.classList.contains('step-fold')], [['whole', false], 'whole', true]);
          nav.style.width = was;
          await settle();
        });
        // the root row's branch, an identifier with token ends ("me/…"), in the left slot from 400 to
        // 160 (the grid at 1280, the drawer at 412 and 380, and at 360 in a frame of the page's own):
        // whole, cut where a token ends or gone, and when drawn its "]" right after its last letter or
        // its "…", no gap between; nothing past the row; its tooltip and its row's name it whole
        await part(labelSweep);
        if (!window.NARROW) OUT.cases.push(...await NARROWGUARD.inFrame(360));
      }
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
