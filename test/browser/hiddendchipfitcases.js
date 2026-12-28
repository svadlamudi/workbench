'use strict';
// hiddendchipfitcases.js: w127m, the workspace header's chip description before its off tools, run in
// hiddend-chipfit.html on crewstub.js with no agent working (the header's Pause drawn off, "Not
// running", w127b): at 2560 (WIDE) the header at a 1440 window's widths (Tree closed 1440, the rail
// 1364, Tree open 1160), at the page's 1280 at its own (the rail, 1204), and in a 412 and a 380 wide
// frame (narrow.js). The 1440 walk found the chip's description cut where live-w126, with no Pause
// drawn, showed it whole: "Start picks repos, efforts and QA env" (PROJ-14, cut to 208px), "Blocked on
// the staging database password" (PROJ-9, 242px), "Reply to the session" (90px). The off tools give
// way before the description is cut and come back with the room (wsheader.js fitChip, .wh-offfit);
// the tools that are on never give way for it. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } return true; }
  const $1 = s => document.querySelector(s);
  const frame = () => new Promise(r => requestAnimationFrame(r));
  // CHIPS carry the left side each walked workspace had: a title as wide as leaves its description a
  // few pixels short with the off Pause drawn, as the walk's were (208px of 213, 242 of 248), per
  // header width (the title flexes with the chip, so each width has its own)
  const CHIPS = [
    { key: 'PROJ-14', state: 'idle', tone: 'idle', word: 'No agent yet', detail: 'Start picks repos, efforts and QA env', tip: 'No agent yet: start picks repos, efforts and QA env',
      action: { id: 'start', label: 'Start', kind: 'primary', tip: 'Opens the new session dialog', disabled: false },
      titles: { 1160: 'Make the CSV export stream rows in small pages', 1204: 'Make the CSV export stream rows instead of one big file' } },
    { key: 'PROJ-9', state: 'blocked', tone: 'wait', word: 'Blocked', detail: 'Blocked on the staging database password', tip: 'Blocked: on the staging database password',
      action: { id: 'home', label: 'Open on Home', kind: 'primary', tip: 'Opens it on Home', disabled: false },
      titles: { 1160: 'Make the CSV export stream rows in pages', 1204: 'Stream the CSV export rows instead of a whole file' } },
    { key: 'reply', state: 'turn', tone: 'you', word: 'Your turn', detail: 'Reply to the session', tip: 'Your turn: reply to the session',
      action: { id: 'answer-ask', label: 'Reply…', kind: 'primary', tip: 'Opens the reply', disabled: false },
      titles: { 1364: 'Make the CSV export stream rows instead of building the file in memory' } },
  ];
  // WIDTHS are the header's widths in each run: a 1440 window's in the 2560 run, a 1280's in the page's own
  const WIDTHS = window.WIDE ? [[1440, '1440, Tree closed'], [1364, '1440, the rail'], [1160, '1440, Tree open']]
    : window.NARROW ? [[0, `${NARROW}`]] : [[0, '1280, the rail (the header\'s own width)']];
  const head = () => $1('#wshead');
  const sc = () => $1('#wshead .wh-right > .sc');
  const cd = () => sc() && sc().querySelector('.cd');
  const titleEl = () => $1('#wshead .wh-title');
  const tool = id => $1(`#wshead .wh-right > [data-wh="${id}"]`);
  const drawnTool = id => !!tool(id) && tool(id).getClientRects().length > 0;
  // descWhole: the description shown, its words inside its box by any part of a pixel (wbutil.overflows)
  const descWhole = () => !!cd() && cd().getClientRects().length > 0 && !cd().classList.contains('cd-gone') && !wbutil.overflows(cd());
  // descCut: the fit cost it words: drawn cut, or dropped (cd-gone); one the header's width hides by its
  // container queries (a narrow header shows no description at all) is neither
  const descCut = () => !!cd() && (cd().classList.contains('cd-gone') || (cd().getClientRects().length > 0 && wbutil.overflows(cd())));
  // leadRows: the ⋯ menu's rows above its first line (the header's tools folded into it), read as
  // label, off, second line; null where the header folds none
  async function leadRows() {
    $1('#wshead [data-wh="more"]').click();
    if (!await until(() => !!document.querySelector('.cb-menu .cb-mi'), 3000, 'the ⋯ menu open')) return null;
    const rows = [];
    for (const el of document.querySelector('.cb-menu').children) {
      if (!el.matches('.cb-mi')) break;
      const d = el.querySelector('.cb-mdesc');
      rows.push([el.querySelector('.cb-ml') ? el.querySelector('.cb-ml').textContent.trim() : el.textContent.replace(d ? d.textContent : '', '').trim(), el.classList.contains('disabled'), d ? d.textContent.trim() : '']);
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !document.querySelector('.cb-menu .cb-mi'), 3000, 'the ⋯ menu closed');
    return rows;
  }
  async function at(w) {
    head().style.width = w ? `${w}px` : '';
    CB.wsHeader.fit();
    await frame();
    await sleep(60);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = CREW;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready');
      await until(() => CB.inventory.get(P.a12) && !!sc(), 20000, 'the header and its chip');
      await until(() => !!tool('pause'), 8000, 'the header\'s Pause');
      const real = chiputil.chipOf, own = titleEl().textContent;
      check(`${WIDTHS[0][1]}: the header's Pause stands off, no agent working (w127b); Message agent and ⋯ are on`,
        [!!tool('pause') && tool('pause').disabled, !!tool('agent') && !tool('agent').disabled, !!tool('more') && !tool('more').disabled], [true, true, true]);
      for (const c of CHIPS) {
        chiputil.chipOf = (it, ctx) => ({ ...real(it, ctx), ...c, count: null, why: '', tail: '', long: '', whole: '' });
        CB.wsHeader.render();
        await sleep(120);
        for (const [w, where] of WIDTHS) {
          const hw = w || Math.round(head().getBoundingClientRect().width);
          titleEl().textContent = c.titles[hw] || own;
          await at(w);
          const pauseShown = drawnTool('pause');
          if (window.NARROW) {
            const seg = sc().querySelector('.cseg');
            check(`at ${where}, ${c.key}: the chip fits, cut nowhere (NARROWGUARD), its segment whole inside it, ⋯ drawn; the off Pause drawn only where the description lost nothing to it`,
              [NARROWGUARD.cut(head()), !wbutil.overflows(seg) && seg.getBoundingClientRect().right <= sc().getBoundingClientRect().right + 0.5, drawnTool('more'), pauseShown && descCut()],
              [[], true, true, false]);
            if (!pauseShown) {
              const rows = await leadRows();
              check(`at ${where}, ${c.key}: the off Pause not drawn is folded into ⋯, first, off, its why its second line`, rows && rows[0], ['Pause', true, 'Not running']);
            }
            continue;
          }
          const walked = c.titles[hw] ? `, the title the walk's had ("${c.titles[hw]}")` : '';
          check(`w127m at ${where}${walked}, ${c.key}: "${c.detail}" whole`, [descWhole(), cd() && cd().textContent], [true, c.detail]);
          check(`w127m at ${where}, ${c.key}: the tools that are on never give way for it (Message agent, ⋯), nor is anything cut (NARROWGUARD)`,
            [drawnTool('agent'), drawnTool('more'), NARROWGUARD.cut(head())], [true, true, []]);
          // the off Pause given way only where it had to: shown again, the description would be cut
          if (!pauseShown) {
            head().querySelector('.wh-right').classList.remove('wh-offfit');
            const would = !descWhole();
            CB.wsHeader.fit();
            await frame();
            check(`w127m at ${where}, ${c.key}: the off Pause gave way only for the description (with it shown the description is cut)`, would, true);
            check(`w127m at ${where}, ${c.key}: the off Pause that gave way is folded into ⋯, alone (the tools that are on keep their places), off, its why its second line`, await leadRows(), [['Pause', true, 'Not running']]);
          }
        }
        titleEl().textContent = own;
        // the rule at every width: from the header's widest down to 700px, 2px at a time, the off Pause
        // is never drawn while the description is cut, nor gone while it is whole with the Pause drawn
        // beside it (it comes back with the room)
        if (!window.NARROW) {
          const top = window.WIDE ? 1440 : Math.round(head().getBoundingClientRect().width), costs = [], held = [];
          for (let w = top; w >= 700; w -= 2) {
            head().style.width = `${w}px`;
            CB.wsHeader.fit();
            const whole = descWhole(), shown = drawnTool('pause');
            if (shown && descCut()) costs.push(w);
            if (!shown && whole) {
              const right = head().querySelector('.wh-right');
              right.classList.remove('wh-offfit');
              if (descWhole()) held.push(w);
              CB.wsHeader.fit();
            }
          }
          check(`w127m ${c.key}, every header width from ${top} down to 700px: the off Pause never drawn while the description is cut or dropped`, costs.length ? `${costs.length} widths, ${costs[0]}–${costs.at(-1)}px` : 'none', 'none');
          check(`w127m ${c.key}, every header width from ${top} down to 700px: the off Pause never gone where it and the whole description both fit`, held.length ? `${held.length} widths, ${held[0]}–${held.at(-1)}px` : 'none', 'none');
          // its room back: the off Pause comes back
          await at(window.WIDE ? 2440 : 0);
          check(`w127m ${c.key}, the header's room back (${window.WIDE ? '2440px' : 'its own width'}, its own title): the off Pause comes back, the description whole`, [drawnTool('pause'), descWhole()], [true, true]);
        }
      }
      chiputil.chipOf = real;
      CB.wsHeader.render();
      await at(0);
      check('the page threw no error', (window.ERRORS || []).slice(), []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
