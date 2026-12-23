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
          check(`the room back, "${c.action.label}": the whole label again, its tooltip as drawn, the word shown`,
            [b.label, b.seg.hasAttribute('data-short'), b.segTip === a.segTip, b.wordShown], [c.action.label, false, true, true]);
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
      }
      chiputil.chipOf = real;
      CB.wsHeader.render();
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
