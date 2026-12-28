'use strict';
// chipfitcases.js: the browser test of the workspace header's chip where its room is short (wsheader.js
// fitChip), run in chipfit.html on crewstub.js at the page's width and again in a 412 and a 380 wide
// frame (narrow.js). Never a cut word: a segment's label with no room for the whole of it shows its
// short form (chiputil.verb), a state word with no room is dropped, and the tooltips keep the whole
// of both; with the room back the whole label and word return. It writes {cases: [{label, ok, got,
// want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const $1 = s => document.querySelector(s);
  const where = window.NARROW ? `at ${NARROW}` : 'at the page\'s width';
  // CHIPS are the two the walk found cut at 412 (W116 walk #12): a watch with a long primary, and a
  // primary that opens a dialog
  const CHIPS = [
    { state: 'watch', tone: 'idle', word: 'Watching', detail: 'Waiting on CI and reviewers', tip: 'Watching: waiting on CI and reviewers', action: { label: 'Push fix to api#39', kind: 'primary', tip: 'Pushes the fix; CI runs again', disabled: false } },
    { state: 'idle', tone: 'idle', word: 'Idle', detail: 'No agent here', tip: 'Idle: no agent here', action: { label: 'Start new session…', kind: 'primary', tip: 'Opens the new session dialog', disabled: false } },
  ];
  const SHORT = ['Push', 'Start…'];
  // whole tells an element shows all of its text (or none of it: not drawn)
  const whole = e => !e || !e.getClientRects().length || e.scrollWidth <= e.clientWidth + 1;
  const look = () => {
    const sc = $1('#wshead .wh-right > .sc'), seg = sc.querySelector('.cseg'), cw = sc.querySelector('.cw');
    return { sc, seg, cw, label: seg.textContent, segWhole: whole(seg), wordShown: !!cw && cw.getClientRects().length > 0, wordWhole: whole(cw), segTip: seg.title, tip: sc.title };
  };

  // wordWhole: the state word, where it shows, whole as laid out (a Range against its box, 0.01px)
  const wordWhole = () => { const cw = look().cw; if (!cw || !cw.getClientRects().length) return true; const rg = document.createRange(); rg.selectNodeContents(cw); const cs = getComputedStyle(cw);
    return rg.getBoundingClientRect().width <= cw.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 0.01; };
  // forcedWord: w119b's "Deci…" (hc5/hc8-base412: PROJ-13's state word cut by a fraction of a pixel),
  // forced deterministically at the page's width, where the word has its room
  async function forcedWord(real) {
    // the same, forced: the word's box made 0.4px short of its words (what hc5-base412's layout left
    // PROJ-13's "Decide"), deterministically; dropped, said in the chip's tooltip; its room back, shown
    // (no detail, so the word shows at the window's width: checked first, else the check is vacuous)
    chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), state: 'turn', tone: 'you', word: 'Decide', detail: '', tip: 'Decide',
      action: { id: 'answer-ask', label: 'Open ↗', kind: 'primary', tip: 'Opens it where it is answered', disabled: false }, count: null, why: '', tail: '', long: '', whole: '' });
    CB.wsHeader.render();
    await sleep(150);
    check(`${where}, "Decide" with no detail: shown whole at the window's width`, [look().wordShown, wordWhole()], [true, true]);
    { const cw = look().cw, rg = document.createRange(); rg.selectNodeContents(cw);
      cw.style.maxWidth = `${(rg.getBoundingClientRect().width - 0.4).toFixed(2)}px`;
      CB.wsHeader.fit();
      await new Promise(r => requestAnimationFrame(r));
      const k = look();
      check(`${where}, "Decide" 0.4px short of its words: dropped, not drawn with "…"; the chip's tooltip says it`, [k.wordShown, wordWhole(), k.tip], [false, true, 'Decide']);
      cw.style.maxWidth = '';
      CB.wsHeader.fit();
      await new Promise(r => requestAnimationFrame(r));
      check(`${where}, "Decide" with its room back: shown whole again`, [look().wordShown, wordWhole()], [true, true]); }
  }
  // forcedDetail (W120): the detail's words a fraction of a pixel past its box, forced at the page's
  // width as forcedWord forces the state word's. Its long form 0.4px short: the detail, whole, in its
  // place (fitChip's cut, site 10); a one-word detail 0.4px short: dropped, said in the chip's tooltip,
  // not drawn "Reviewin…" (wordShows, site 9). Each read first shown whole, else the case is vacuous
  async function forcedDetail(real) {
    const cdOf = () => look().sc.querySelector('.cd');
    const cdWhole = () => { const cd = cdOf(); if (!cd || !cd.getClientRects().length) return true; return !wbutil.overflows(cd); };
    const set = c => { chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), state: 'turn', tone: 'you', word: 'Waiting', tip: 'Waiting: a review', action: { id: 'answer-ask', label: 'Open ↗', kind: 'primary', tip: 'Opens it where it is answered', disabled: false }, count: null, why: '', tail: '', ...c }); CB.wsHeader.render(); };
    const frame = () => new Promise(r => requestAnimationFrame(r));
    // shortBy sets cd's box px short of what its words need: from its content box's left (its "·" is
    // drawn there first, a ::before no Range holds) to its words' right, its padding and border added
    // back where its width is its border box's
    const shortBy = async (cd, px) => {
      const rg = document.createRange(); rg.selectNodeContents(cd);
      const b = cd.getBoundingClientRect(), cs = getComputedStyle(cd), f = k => parseFloat(cs[k]) || 0;
      const edges = f('paddingLeft') + f('paddingRight') + f('borderLeftWidth') + f('borderRightWidth');
      const need = rg.getBoundingClientRect().right - (b.left + f('borderLeftWidth') + f('paddingLeft'));
      cd.style.maxWidth = `${(need - px + (cs.boxSizing === 'border-box' ? edges : 0)).toFixed(2)}px`;
      CB.wsHeader.fit();
      await frame();
    };
    set({ detail: '2 PRs', long: '2 PRs open on main', whole: '2 PRs open on main' });
    await sleep(150);
    check(`${where}, a detail's long form: shown whole at the window's width`, [cdOf() && cdOf().textContent, cdWhole()], ['2 PRs open on main', true]);
    { const cd = cdOf();
      await shortBy(cd, 0.4);
      check(`${where}, a detail's long form 0.4px short of its words: its short form shown whole in its place`, [cdOf().textContent, cdWhole()], ['2 PRs', true]);
      check(`${where}, (a detail 0.4px short is one the rounded test reads whole: the case is the fraction)`, (() => { cd.textContent = '2 PRs open on main'; const r = cd.scrollWidth > cd.clientWidth + 1; CB.wsHeader.fit(); return r; })(), false);
      cd.style.maxWidth = '';
      CB.wsHeader.fit();
      await frame();
      check(`${where}, a detail's long form with its room back: shown whole again`, [cdOf().textContent, cdWhole()], ['2 PRs open on main', true]); }
    set({ detail: 'Reviewing', long: '', whole: '' });
    await sleep(150);
    check(`${where}, a one-word detail: shown whole at the window's width`, [!!cdOf() && cdOf().getClientRects().length > 0, cdWhole()], [true, true]);
    { const cd = cdOf();
      await shortBy(cd, 0.4);
      check(`${where}, a one-word detail 0.4px short of its word: dropped, not drawn with "…"; the chip's tooltip says it`, [cdOf().getClientRects().length > 0, cdWhole(), look().tip], [false, true, 'Waiting: a review']);
      cd.style.maxWidth = '';
      CB.wsHeader.fit();
      await frame();
      check(`${where}, a one-word detail with its room back: shown whole again`, [cdOf().getClientRects().length > 0, cdWhole()], [true, true]); }
  }
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = CREW;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready');
      await until(() => CB.inventory.get(P.a12) && !!$1('#wshead .wh-right > .sc'), 20000, 'the header and its chip');
      const real = chiputil.chipOf;
      const head = $1('#wshead');
      for (const [i, c] of CHIPS.entries()) {
        chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), ...c, count: null, why: '', tail: '', long: '', whole: '' });
        CB.wsHeader.render();
        await sleep(120);
        const a = look(), cut = NARROWGUARD.cut(head);
        const shortNow = a.label !== c.action.label;
        check(`${where}, "${c.action.label}": nothing in the header cut off; the segment shows its whole label or its short form "${SHORT[i]}", whole either way`,
          [cut, shortNow ? a.label : SHORT[i], a.segWhole], [[], SHORT[i], true]);
        check(`${where}, "${c.action.label}": a short segment keeps the whole label in its tooltip; the state word "${c.word}" shows whole or not at all, and not shown the chip's tooltip says it`,
          [!shortNow || a.segTip.startsWith(c.action.label + ':'), a.wordWhole, a.wordShown || a.tip === c.tip], [true, true, true]);
        if (!window.NARROW) {
          check(`at the page's width, "${c.action.label}": the whole label and word, no tooltip needed for either`, [a.label, a.wordShown, a.wordWhole], [c.action.label, true, true]);
          // the header squeezed to a phone's room, then given it back
          head.style.width = '330px';
          CB.wsHeader.fit();
          await sleep(120);
          const s = look();
          check(`the header at 330px, "${c.action.label}": the segment on its short form "${SHORT[i]}", whole, nothing cut off; the word not cut`,
            [s.label, s.segWhole, NARROWGUARD.cut(head), s.wordWhole, s.wordShown || s.tip === c.tip], [SHORT[i], true, [], true, true]);
          head.style.width = '';
          CB.wsHeader.fit();
          await sleep(120);
          const b = look();
          check(`the room back, "${c.action.label}": the whole label again, its tooltip as drawn, the word and the state's mark shown, the tool icons and the name back`,
            [b.label, b.seg.hasAttribute('data-short'), b.segTip === a.segTip, b.wordShown, b.sc.querySelector('.ci').getClientRects().length > 0, !!$1('#wshead .wh-right.wh-fold'), !!$1('#wsheadLine1.wh-noname')], [c.action.label, false, true, true, true, false, false]);
        }
      }
      if (!window.NARROW) { await forcedWord(real); await forcedDetail(real); }
      // polish1 P1: a phone's header with the way back to the Board in it (the walk's PROJ-13 at 412):
      // the short form still had no room and read "P…"; now the way back gives its word for its arrow
      if (window.NARROW) {
        chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), ...CHIPS[0], count: null, why: '', tail: '', long: '', whole: '' });
        CB.dash.show();
        await sleep(200);
        CB.ws.open(P.a12);
        await until(() => S.pid === 'acme-12' && !!$1('#wsheadLine1 > .tab-back'), 5000, 'the workspace again, the way back to the Board in its header');
        CB.wsHeader.render();
        await sleep(150);
        const a = look(), back = $1('#wsheadLine1 > .tab-back'), name = back && back.querySelector('span');
        check(`${where}, the way back in the header, "${CHIPS[0].action.label}": the segment on its short form "Push", whole, nothing cut off; the way back its arrow, named in its label`,
          [a.label, a.segWhole, NARROWGUARD.cut(head), !!name && !name.getClientRects().length, back && back.getAttribute('aria-label')], ['Push', true, [], true, 'Back to Home']);
        // K1 (aw2): a label with no shorter form ("Start", "Clean up…", "Unpark…"), the way back in the
        // header: the segment's least width (96px) passed the chip's room and the chip clipped it to an
        // orange block, its own words fitting its own box so nothing counted it cut. Now its box stays
        // inside the chip, by the fewest steps: its least width its words', the way back its arrow, the
        // chip tight, the tool icons folded into ⋯ (named at the top of its menu), the workspace's name
        // gone. The state's mark never gives way (the K1 ruling: the header's one attention signal).
        // Each label is read as its workspace shows it: with no agent working (idle, done, parked:
        // Pause off), and the labels an agent at work shows with it working (Pause on).
        const dot = () => { const ci = $1('#wshead .wh-right > .sc .ci'); return !!ci && ci.getClientRects().length > 0; };
        const folded = () => !!$1('#wshead .wh-right.wh-fold'), nameGone = () => !!$1('#wsheadLine1.wh-noname');
        const segIn = () => { const k = look(), s = k.sc.getBoundingClientRect(), g = k.seg.getBoundingClientRect(), l = $1('#wsheadLine1').getBoundingClientRect();
          const rg = document.createRange(); rg.selectNodeContents(k.seg); const cs = getComputedStyle(k.seg);
          const inner = g.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
          return rg.getBoundingClientRect().width <= inner + 0.01 && g.left >= s.left - 0.5 && g.right <= s.right + 0.5 && s.right <= l.right + 0.5 && k.sc.scrollWidth <= k.sc.clientWidth + 1; };
        // needed: a step taken is one the segment needs (taken back, it is cut)
        const needed = (on, cls, el) => { if (!on()) return true; el().classList.remove(cls); const cutNow = !segIn(); el().classList.add(cls); return cutNow; };
        const leadRows = async () => {
          if (!folded()) return null;
          $1('#wshead [data-wh="more"]').click();
          await until(() => !!document.querySelector('.cb-menu .cb-mi'), 3000, 'the ⋯ menu open');
          const rows = [], menu = document.querySelector('.cb-menu');
          for (const el of menu.children) { if (!el.matches('.cb-mi')) break; const d = el.querySelector('.cb-mdesc'); rows.push(el.textContent.replace(d ? d.textContent : '', '').replace(/\s+/g, ' ').trim()); }
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await until(() => !document.querySelector('.cb-menu .cb-mi'), 3000, 'the ⋯ menu closed');
          return rows;
        };
        const working = async on => {
          if (CREW.working === on) return;
          CREW.working = on;
          await CB.dash.refresh();
          // Pause keeps its place either way (w127b): on while it works, off while idle
          await until(() => !!$1('#wshead [data-wh="pause"]') && $1('#wshead [data-wh="pause"]').disabled === !on, 5000, `the agent ${on ? 'working, Pause on' : 'idle, Pause off'} in the header`);
        };
        const sweep = async () => {
          const bad = [];
          for (let hw = Math.round(head.getBoundingClientRect().width); hw >= 300; hw -= 1.3) {
            head.style.width = `${hw}px`;
            CB.wsHeader.fit();
            await new Promise(r => requestAnimationFrame(r));
            if (!segIn() || !dot() || !wordWhole()) { const m = look(); bad.push(`${hw.toFixed(1)}: ${m.label} ${Math.round(m.seg.getBoundingClientRect().width)}/${m.seg.scrollWidth}${dot() ? '' : ' no mark'}${wordWhole() ? '' : ` word "${m.cw.textContent}" cut`}`); }
          }
          head.style.width = '';
          CB.wsHeader.fit();
          return bad;
        };
        const foldsRead = [];
        const CASES = [[false, 'Start', 'primary'], [false, 'Merge', 'primary'], [false, 'Merge web#58 into main', 'primary', 'Merge'], [false, 'Clean up…', 'quiet'], [false, 'Unpark…', 'quiet'],
          [true, 'Push fix to api#39', 'primary', 'Push'], [true, 'Reply…', 'primary'], [true, 'Merge web#58 into main', 'primary', 'Merge']];
        const read = async (label, kind, shown, at) => {
          chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), ...CHIPS[1], action: { ...CHIPS[1].action, label, kind }, count: null, why: '', tail: '', long: '', whole: '' });
          CB.wsHeader.render();
          await sleep(150);
          const k = look(), pause = !!$1('#wshead [data-wh="pause"]');
          check(`${where}, ${at}, "${label}": the segment whole, inside the chip and the line, its words as they are; the state's mark shown`,
            [k.label, segIn(), dot(), !!$1('#wsheadLine1 > .tab-back')], [shown, true, true, true]);
          check(`${where}, ${at}, "${label}": the fewest steps: its least width its words' once short of room; the icons folded and the name gone only where the segment needs the room`,
            [!(!!$1('#wsheadLine1 > .tab-back.wh-back-short') || k.sc.classList.contains('sc-tight') || folded() || nameGone()) || k.seg.dataset.short === '1', needed(nameGone, 'wh-noname', () => $1('#wsheadLine1')), needed(folded, 'wh-fold', () => $1('#wshead .wh-right'))], [true, true, true]);
          const rows = await leadRows();
          if (rows) foldsRead.push(label);
          check(`${where}, ${at}, "${label}": folded, ⋯'s menu starts with the icons it holds, named: ${pause ? 'Pause, then ' : ''}Message agent`,
            rows && rows.slice(0, pause ? 2 : 1), rows && (pause ? ['Pause', 'Message agent'] : ['Message agent']));
          check(`${where}, ${at}, "${label}", the header from its width down to 300px: the segment whole and inside the chip, the state word whole or gone, the mark shown, at every width`, await sweep(), []);
        };
        for (const [on, label, kind, shown = label] of CASES) {
          await working(on);
          await read(label, kind, shown, on ? 'the agent working' : 'no agent working');
        }
        // the nt- workspaces (o-home's hchip at 380 on W116): a no-ticket workspace's name is its title,
        // long, and it kept its 96px while the chip was squeezed past the line; the title gives way first
        const it = CB.inventory.get(P.a12), was = { key: it.key, title: it.title };
        Object.assign(it, { key: 'nt-make-the-csv-export-page-by-cursor', title: 'Make the CSV export page by cursor instead of offset' });
        for (const [on, label, kind] of [[false, 'Start', 'primary'], [false, 'Reply…', 'primary'], [true, 'Reply…', 'primary']]) {
          if (CREW.working !== on) { CREW.working = on; await CB.dash.refresh(); Object.assign(CB.inventory.get(P.a12), { key: 'nt-make-the-csv-export-page-by-cursor', title: 'Make the CSV export page by cursor instead of offset' }); }
          await read(label, kind, label, `a no-ticket workspace${on ? ', the agent working' : ''}`);
          check(`${where}, a no-ticket workspace, "${label}": its name is its title, and gone the line's tooltip says it`,
            [!!$1('#wsheadLine1 > .wh-name'), !nameGone() || $1('#wsheadLine1').title === 'Make the CSV export page by cursor instead of offset (nt-make-the-csv-export-page-by-cursor)'], [true, true]);
          // the title ruling: a title cut ends at a whole word, never inside one (wordclip)
          check(`${where}, a no-ticket workspace, "${label}": its title cut where a word ends, if cut at all: nothing in the line cut inside a word`,
            [WORDCUT.mid($1('#wsheadLine1')), WORDCUT.shown($1('#wsheadLine1 > .wh-name'))], [[], 'Make the…']);
          // the last step, reached: the header at 300px, the icons folded, the title gone for the chip
          head.style.width = '300px';
          CB.wsHeader.fit();
          // "Start" fits once the icons fold; "Reply…" needs the title's room too
          const gone = label === 'Reply…';
          check(`${where}, a no-ticket workspace, "${label}", the header at 300px: the icons folded${gone ? ', the title gone (its words the line\'s tooltip)' : ', the title kept'}, the segment whole inside the chip, the mark shown`,
            [nameGone(), $1('#wsheadLine1').title, folded(), segIn(), dot()], [gone, gone ? 'Make the CSV export page by cursor instead of offset (nt-make-the-csv-export-page-by-cursor)' : '', true, true, true]);
          head.style.width = '';
          CB.wsHeader.fit();
          check(`${where}, a no-ticket workspace, "${label}", the room back: the title again, no tooltip on the line`, [nameGone(), $1('#wsheadLine1').hasAttribute('title')], [false, false]);
        }
        // the fold is reached at a phone's width, its menu read (the checks above are not vacuous)
        // (Pause keeps its place in a ticket's header, on or off, since w127b: Merge and Unpark… fold too)
        if (NARROW === 380) check('at 380, the labels whose header folds its icons into ⋯ (its menu read each time)', foldsRead,
          ['Merge', 'Merge web#58 into main', 'Clean up…', 'Unpark…', 'Reply…', 'Merge web#58 into main', 'Start', 'Reply…', 'Reply…']);
        // a title whose first word has no room in its least width: no word end to cut at, so it gives
        // way whole, its words the line's tooltip ("<", the chip and ⋯)
        Object.assign(CB.inventory.get(P.a12), { key: 'nt-internationalisation', title: 'Internationalisation of every export' });
        await read('Start', 'primary', 'Start', 'a no-ticket workspace, its first word long');
        check(`${where}, a no-ticket workspace whose first word does not fit: the title gone, its words the line's tooltip; nothing cut inside a word`,
          [!!$1('#wsheadLine1 > .wh-name.wh-gone'), $1('#wsheadLine1').title, WORDCUT.mid($1('#wsheadLine1'))], [true, 'Internationalisation of every export (nt-internationalisation)', []]);
        Object.assign(CB.inventory.get(P.a12), was);
        // w119b (o-panes2's g380-tree: "St…" with the Tree open): the ladder's last two steps. With the
        // Tree open (its Home in view, unfolded or on its rail) the way back gives way once the name
        // has; with it closed the way back stays. Still cut, the segment's words give way to its
        // action's icon, its words its aria-label and tooltip. Each step only where it is needed.
        const navWas = CB.ws.nav(), foldWas = CB.wsTree.folded();
        const treeTo = async mode => {
          CB.ws.setNav(mode === 'closed' ? 'tabs' : 'tree');
          if (mode !== 'closed' && CB.wsTree.folded() !== (mode === 'rail')) CB.wsTree.toggle({ transient: true });
          await until(() => [...document.querySelectorAll('#wsnav [data-anvil-home]')].some(e => e.getClientRects().length) === (mode !== 'closed'), 5000, `the Tree ${mode}`);
          CB.dash.show();
          await sleep(200);
          CB.ws.open(P.a12);
          await until(() => S.pid === 'acme-12' && !!$1('#wsheadLine1 > .tab-back'), 5000, `the workspace again with the Tree ${mode}, the way back in its header`);
        };
        const backEl = () => $1('#wsheadLine1 > .tab-back'), backShown = () => !!backEl() && backEl().getClientRects().length > 0;
        // iconNeeded: the segment on its icon needs it (its short form back in, it is cut)
        const iconNeeded = () => {
          const seg = look().seg, name = seg.dataset.icon;
          if (!name) return true;
          const html = seg.innerHTML;
          delete seg.dataset.icon;
          seg.textContent = chiputil.verb(seg.getAttribute('aria-label'));
          const cutNow = !segIn();
          seg.innerHTML = html;
          seg.dataset.icon = name;
          return cutNow;
        };
        // narrowest sweeps the header from its width down to floor, the narrowest column this window
        // gives (the Tree unfolded takes half of it, at least its 200px: 180px at 380), every width
        // judged; below it, where the chip first runs out of room (said in runsOut, not a check)
        const runsOut = [];
        const narrowest = async (floor, at) => {
          const bad = [];
          let out = null;
          for (let hw = Math.round(head.getBoundingClientRect().width); hw >= 100; hw -= 1.3) {
            head.style.width = `${hw}px`;
            CB.wsHeader.fit();
            await new Promise(r => requestAnimationFrame(r));
            if (segIn() && dot() && wordWhole()) continue;
            const m = look(), said = `${hw.toFixed(1)}: ${m.seg.dataset.icon ? '[' + m.seg.dataset.icon + ']' : m.label} ${Math.round(m.seg.getBoundingClientRect().width)}/${m.seg.scrollWidth}${dot() ? '' : ' no mark'}${wordWhole() ? '' : ` word "${m.cw.textContent}" cut`}`;
            if (hw >= floor) bad.push(said); else if (!out) { const cs = getComputedStyle(m.seg), sv = m.seg.querySelector('svg'); out = said + ` pad ${cs.paddingLeft}/${cs.paddingRight} min ${cs.minWidth} svg ${sv ? Math.round(sv.getBoundingClientRect().width) : '-'} html ${m.seg.innerHTML.length}`; }
          }
          runsOut.push(`${at}: ${out || 'never above 100px'}`);
          head.style.width = '';
          CB.wsHeader.fit();
          return bad;
        };
        const TREE_CASES = [[false, 'start', 'Start', 'primary', 'play'], [false, 'merge-run', 'Merge web#58 into main', 'primary', 'merge'], [false, 'review-cleanup', 'Clean up…', 'quiet', 'broom'],
          [false, 'unpark', 'Unpark…', 'quiet', 'play'], [true, 'push-fix', 'Push fix to api#39', 'primary', 'upload']];
        const treeRead = [];
        let floor = 0;
        for (const mode of ['pane', 'rail', 'closed']) {
          await treeTo(mode);
          if (mode === 'pane') floor = Math.round(head.getBoundingClientRect().width);
          for (const [on, id, label, kind, glyph] of TREE_CASES) {
            await working(on);
            chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), ...CHIPS[1], action: { ...CHIPS[1].action, id, label, kind }, count: null, why: '', tail: '', long: '', whole: '' });
            CB.wsHeader.render();
            await sleep(150);
            // read at the header's own width, then at the narrowest column's
            for (const w of ['', floor]) {
              head.style.width = w ? `${w}px` : '';
              CB.wsHeader.fit();
              await new Promise(r => requestAnimationFrame(r));
              const k = look(), at = `the Tree ${mode}, "${label}"${w ? ` at the narrowest column (${w}px)` : ''}`, icon = k.seg.dataset.icon || '';
              treeRead.push(`${mode}${w ? ' ' + w : ''} ${label}: ${icon ? '[' + icon + ']' : k.label}${backShown() ? '' : ', no way back'}${nameGone() ? '' : ', named'}`);
              check(`${where}, ${at}: whole or gone: the segment's words or its icon inside the chip and the line, the state's mark shown, nothing in the header cut off`,
                [segIn(), dot(), NARROWGUARD.cut(head), WORDCUT.mid($1('#wsheadLine1'))], [true, true, [], []]);
              check(`${where}, ${at}: the way back ${mode === 'closed' ? 'stays (the Tree closed)' : 'gives way only where the segment needs its room, after the name'}`,
                mode === 'closed' ? [backShown(), !!$1('#wsheadLine1 > .tab-back.wh-back-gone')] : [backShown() || (nameGone() && needed(() => !backShown(), 'wh-back-gone', backEl))],
                mode === 'closed' ? [true, false] : [true]);
              check(`${where}, ${at}: on its icon only where its words have no room, the ${glyph} icon, its words its aria-label and tooltip, one click`,
                icon ? [icon, k.seg.getAttribute('aria-label'), k.seg.title.startsWith(label), !!k.seg.querySelector('svg'), iconNeeded(), !backShown() || mode === 'closed'] : [k.seg.hasAttribute('aria-label'), !!k.seg.querySelector('svg')],
                icon ? [glyph, label, true, true, true, true] : [false, false]);
            }
            head.style.width = '';
            CB.wsHeader.fit();
            check(`${where}, the Tree ${mode}, "${label}", the header from its width down to the narrowest column (${floor}px, the Tree unfolded): the segment whole (words or icon) and inside the chip, the state word whole or gone, the mark shown, at every width`, await narrowest(floor, `${mode} ${label}`), []);
          }
        }
        // what each Tree state showed (the steps are reached: the checks above are not vacuous)
        // what each Tree state shows, at the header's width and at the narrowest column (the steps are
        // reached, so the checks above are not vacuous): with the Tree open the way back gives way
        // before any icon; with it closed it stays, and the icon comes instead
        const TREE_READ = {
          412: [
          "pane Start: Start", "pane 206 Start: Start",
          "pane Merge web#58 into main: Merge", "pane 206 Merge web#58 into main: Merge",
          "pane Clean up…: Clean up…, no way back", "pane 206 Clean up…: Clean up…, no way back",
          "pane Unpark…: Unpark…, no way back", "pane 206 Unpark…: Unpark…, no way back",
          "pane Push fix to api#39: Push", "pane 206 Push fix to api#39: Push",
          "rail Start: Start, named", "rail 206 Start: Start",
          "rail Merge web#58 into main: Merge, named", "rail 206 Merge web#58 into main: Merge",
          "rail Clean up…: Clean up…, named", "rail 206 Clean up…: Clean up…, no way back",
          "rail Unpark…: Unpark…, named", "rail 206 Unpark…: Unpark…, no way back",
          "rail Push fix to api#39: Push, named", "rail 206 Push fix to api#39: Push",
          "closed Start: Start, named", "closed 206 Start: Start",
          "closed Merge web#58 into main: Merge, named", "closed 206 Merge web#58 into main: Merge",
          "closed Clean up…: Clean up…, named", "closed 206 Clean up…: [broom]",
          "closed Unpark…: Unpark…, named", "closed 206 Unpark…: [play]",
          "closed Push fix to api#39: Push, named", "closed 206 Push fix to api#39: Push"],
          380: [
          "pane Start: Start, no way back", "pane 180 Start: Start, no way back",
          "pane Merge web#58 into main: Merge, no way back", "pane 180 Merge web#58 into main: Merge, no way back",
          "pane Clean up…: Clean up…, no way back", "pane 180 Clean up…: Clean up…, no way back",
          "pane Unpark…: Unpark…, no way back", "pane 180 Unpark…: Unpark…, no way back",
          "pane Push fix to api#39: Push, no way back", "pane 180 Push fix to api#39: Push, no way back",
          "rail Start: Start, named", "rail 180 Start: Start, no way back",
          "rail Merge web#58 into main: Merge, named", "rail 180 Merge web#58 into main: Merge, no way back",
          "rail Clean up…: Clean up…, named", "rail 180 Clean up…: Clean up…, no way back",
          "rail Unpark…: Unpark…, named", "rail 180 Unpark…: Unpark…, no way back",
          "rail Push fix to api#39: Push, named", "rail 180 Push fix to api#39: Push, no way back",
          "closed Start: Start, named", "closed 180 Start: [play]",
          "closed Merge web#58 into main: Merge, named", "closed 180 Merge web#58 into main: [merge]",
          "closed Clean up…: Clean up…, named", "closed 180 Clean up…: [broom]",
          "closed Unpark…: Unpark…, named", "closed 180 Unpark…: [play]",
          "closed Push fix to api#39: Push, named", "closed 180 Push fix to api#39: [upload]"],
        };
        check(`${where}, what each Tree state shows: the way back gone only with the Tree open, the icon only where the words have no room`, treeRead, TREE_READ[NARROW]);
        // below the narrowest column, where the chip first runs out (said, not checked: no window gives it)
        OUT.runsOut = runsOut;
        await working(false);
        CB.ws.setNav(navWas);
        if (CB.wsTree.folded() !== foldWas && navWas !== 'tabs') CB.wsTree.toggle({ transient: true });
        // w119b (hc5-base412: PROJ-13's "Deci…"): a state word cut by a fraction of a pixel kept its
        // ellipsis, scrollWidth and clientWidth rounding the fraction away; it is dropped as a cut one
        // is, the chip's tooltip saying it. The header from its width down to 300px in steps of a fifth
        // of a pixel: the word whole or gone at every width, and dropped at some (the check reaches it)
        chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), state: 'turn', tone: 'you', word: 'Decide', detail: 'Pick the export format', tip: 'Decide: pick the export format',
          action: { id: 'answer-ask', label: 'Open ↗', kind: 'primary', tip: 'Opens it where it is answered', disabled: false }, count: null, why: '', tail: '', long: '', whole: '' });
        CB.wsHeader.render();
        await sleep(150);
        const wordCut = [];
        let dropped = 0;
        for (let hw = Math.round(head.getBoundingClientRect().width); hw >= 300; hw -= 0.2) {
          head.style.width = `${hw}px`;
          CB.wsHeader.fit();
          await new Promise(r => requestAnimationFrame(r));
          const k = look();
          if (!k.wordShown) dropped++;
          if (!wordWhole()) wordCut.push(`${hw.toFixed(1)}: "${k.cw.textContent}" ${k.cw.getBoundingClientRect().width.toFixed(2)}px`);
          else if (!k.wordShown && k.tip !== 'Decide: pick the export format') wordCut.push(`${hw.toFixed(1)}: dropped, the chip's tooltip "${k.tip}"`);
        }
        head.style.width = '';
        CB.wsHeader.fit();
        check(`${where}, "Decide" with "Open ↗", the header from its width down to 300px by 0.2px: the state word whole or dropped (said in the chip's tooltip), never cut by a fraction`, wordCut.slice(0, 6), []);
        check(`${where}, "Decide" with "Open ↗": the word is dropped at some width on the way down (the check reaches it)`, dropped > 0, true);
      }
      chiputil.chipOf = real;
      CREW.working = true;
      CB.wsHeader.render();
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
