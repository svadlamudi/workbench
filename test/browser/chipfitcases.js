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
        // Each label is read as its workspace shows it: with no agent working (idle, done, parked: no
        // Pause), and the labels an agent at work shows with it working (Pause in the header).
        const dot = () => { const ci = $1('#wshead .wh-right > .sc .ci'); return !!ci && ci.getClientRects().length > 0; };
        const folded = () => !!$1('#wshead .wh-right.wh-fold'), nameGone = () => !!$1('#wsheadLine1.wh-noname');
        const segIn = () => { const k = look(), s = k.sc.getBoundingClientRect(), g = k.seg.getBoundingClientRect(), l = $1('#wsheadLine1').getBoundingClientRect();
          const rg = document.createRange(); rg.selectNodeContents(k.seg); const cs = getComputedStyle(k.seg);
          const inner = g.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
          return rg.getBoundingClientRect().width <= inner + 0.01 && g.left >= s.left - 1 && g.right <= s.right + 1 && s.right <= l.right + 1 && k.sc.scrollWidth <= k.sc.clientWidth + 1; };
        // needed: a step taken is one the segment needs (taken back, it is cut)
        const needed = (on, cls, el) => { if (!on()) return true; el().classList.remove(cls); const cutNow = !segIn(); el().classList.add(cls); return cutNow; };
        const leadRows = async () => {
          if (!folded()) return null;
          $1('#wshead [data-wh="more"]').click();
          await until(() => !!document.querySelector('.cb-menu .cb-mi'), 3000, 'the ⋯ menu open');
          const rows = [], menu = document.querySelector('.cb-menu');
          for (const el of menu.children) { if (!el.matches('.cb-mi')) break; rows.push(el.textContent.replace(/\s+/g, ' ').trim()); }
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await until(() => !document.querySelector('.cb-menu .cb-mi'), 3000, 'the ⋯ menu closed');
          return rows;
        };
        const working = async on => {
          if (CREW.working === on) return;
          CREW.working = on;
          await CB.dash.refresh();
          await until(() => !!$1('#wshead [data-wh="pause"]') === on, 5000, `the agent ${on ? 'working, Pause' : 'idle, no Pause'} in the header`);
        };
        const sweep = async () => {
          const bad = [];
          for (let hw = Math.round(head.getBoundingClientRect().width); hw >= 300; hw -= 1.3) {
            head.style.width = `${hw}px`;
            CB.wsHeader.fit();
            await new Promise(r => requestAnimationFrame(r));
            if (!segIn() || !dot()) { const m = look(); bad.push(`${hw.toFixed(1)}: ${m.label} ${Math.round(m.seg.getBoundingClientRect().width)}/${m.seg.scrollWidth}${dot() ? '' : ' no mark'}`); }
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
          check(`${where}, ${at}, "${label}", the header from its width down to 300px: the segment whole and inside the chip, the mark shown, at every width`, await sweep(), []);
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
        if (NARROW === 380) check('at 380, the labels whose header folds its icons into ⋯ (its menu read each time)', foldsRead,
          ['Clean up…', 'Reply…', 'Merge web#58 into main', 'Start', 'Reply…', 'Reply…']);
        // a title whose first word has no room in its least width: no word end to cut at, so it gives
        // way whole, its words the line's tooltip ("<", the chip and ⋯)
        Object.assign(CB.inventory.get(P.a12), { key: 'nt-internationalisation', title: 'Internationalisation of every export' });
        await read('Start', 'primary', 'Start', 'a no-ticket workspace, its first word long');
        check(`${where}, a no-ticket workspace whose first word does not fit: the title gone, its words the line's tooltip; nothing cut inside a word`,
          [!!$1('#wsheadLine1 > .wh-name.wh-gone'), $1('#wsheadLine1').title, WORDCUT.mid($1('#wsheadLine1'))], [true, 'Internationalisation of every export (nt-internationalisation)', []]);
        Object.assign(CB.inventory.get(P.a12), was);
      }
      chiputil.chipOf = real;
      CREW.working = true;
      CB.wsHeader.render();
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
