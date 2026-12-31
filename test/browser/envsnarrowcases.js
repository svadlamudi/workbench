'use strict';
// envsnarrowcases.js: the Environments tab's table, sheet and dev env queue and the Stats tab's tiles in a
// narrow window, run in envsnarrow.html at the page's width and again in 412px and 380px frames
// (narrow.js). The table, with its sheet shut and open, scrolls nothing sideways and cuts no cell (it cut
// "ran out 2h ago" and hid its workspaces at 412); the queue, crowded, and each Stats tile keep all they
// hold inside their card or tile and inside the window; none breaks a word across two lines (the
// holder's words squeezed beside its buttons broke "since").
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const nameOf = e => (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/)[0] : e.tagName.toLowerCase()) + (e.textContent.trim() ? ` "${e.textContent.trim().replace(/\s+/g, ' ').slice(0, 24)}"` : '');
  const shown = e => e.getClientRects().length > 0 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  // past: what in box lies outside it or the window, by more than half a pixel; inside its padding too
  // when inner (a Stats tile, whose words keep off its edge)
  const past = (box, inner, across) => {
    const o = box.getBoundingClientRect(), cs = getComputedStyle(box), pad = side => (inner ? parseFloat(cs['padding' + side]) : 0) + parseFloat(cs['border' + side + 'Width']) * !!inner;
    const b = { left: o.left + pad('Left'), right: o.right - pad('Right'), top: o.top + pad('Top'), bottom: o.bottom - pad('Bottom') };
    return [...box.querySelectorAll('*')].filter(shown).flatMap(e => {
      const r = e.getBoundingClientRect();
      if (!r.width && !r.height) return [];
      return r.left < Math.max(b.left, 0) - 0.5 || r.right > Math.min(b.right, innerWidth) + 0.5 || (!across && (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5)) ? [nameOf(e)] : [];
    });
  };
  // folded: the axis labels in root drawn on more than one line (an axis's ends and unit each read on one)
  const folded = root => [...root.querySelectorAll('.sx-axis span')].filter(shown).filter(e => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top))).size > 1;
  }).map(e => e.textContent);
  // broken: the words in root drawn on two lines
  const broken = root => {
    const out = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.parentElement || !shown(n.parentElement)) continue;
      for (const m of n.data.matchAll(/\S+/g)) {
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        const tops = new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top)));
        if (tops.size > 1) out.push(m[0]);
      }
    }
    return out;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      // scrollbars that take no room, as macOS's overlay ones: a table scrolling sideways keeps its box
      const bars = document.createElement('style');
      bars.textContent = '.envs-tablewrap { scrollbar-width: none; }';
      document.head.appendChild(bars);
      const W = window.NARROW || innerWidth;
      await until(() => READY && CB.dash && CB.dash.data() && CB.shell && CB.shell.tabs, 20000, 'the app ready');
      // the tab's first opening, its read held: its wait's rows in a narrow window fold as rows do, each
      // bar showing
      if (window.NARROW) ENVSALL.held = [];
      CB.shell.tabs.show('envs', 'test');
      if (window.NARROW) {
        await until(() => qa('.envs-sk').length > 0, 20000, "the wait's rows");
        await until(() => !document.getAnimations().some(a => a.playState === 'running' && a.effect && a.effect.getTiming().iterations !== Infinity), 20000, 'the motion done');
        for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r));
        const wrap = q('.envs-tablewrap'), bars = qa('.envs-sk td i').filter(shown).map(i => i.getBoundingClientRect().width >= 1);
        check(`at ${W}: the wait's rows fold as the rows do, each bar showing, nothing sideways`,
          [q('.envs-table').classList.contains('envs-fold'), bars.length > 0 && bars.every(Boolean), wrap.scrollWidth - wrap.clientWidth], [true, true, 0]);
        const held = ENVSALL.held;
        ENVSALL.held = null;
        held.forEach(answer => answer('ok'));
      }
      await until(() => qa('.envs-qhost .q-waiter').length === 2 && q('.envs-qhost .q-stale .q-row') && q('.envs-qhost .q-parkedrow') && q('.envs-qhost .q-holding .q-flag'), 20000, 'the crowded queue');
      await sleep(500);
      await until(() => qa('.envs-row').length === 4, 20000, 'the environments');
      // table answers what of the Environments table is wrong: the table or the page scrolling sideways,
      // heads over folded rows, the sheet past the page, a head or cell cut (but a wide row's workspace
      // title, which gives way by design: its key stays whole), what lies past the table's box, and a
      // word broken
      // rgba reads a computed colour (rgb(), rgba() or color(srgb …)) as [r, g, b, a], 0-255 and 0-1;
      // under answers the colour an element's background shows on, its ancestors' laid one over another;
      // ratio is two colours' contrast as WCAG reckons it
      const rgba = c => {
        const n = c.match(/[\d.]+/g).map(Number);
        return c.startsWith('color(') ? [n[0] * 255, n[1] * 255, n[2] * 255, n.length > 3 ? n[3] : 1] : [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
      };
      const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3])).concat(1);
      const under = e => {
        const layers = [];
        for (let a = e.parentElement; a; a = a.parentElement) { const c = rgba(getComputedStyle(a).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
        return layers.reverse().reduce((acc, c) => over(c, acc), [0, 0, 0, 1]);
      };
      const lum = c => c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      // timeBars answers what of each row's time-left bar is wrong: narrower than the widest (its usual
      // width), not on one line with its time, or its track not to be told from the row it is on
      const timeBars = () => {
        const all = qa('.envs-row .envs-left').filter(shown), widest = Math.max(0, ...all.map(b => b.getBoundingClientRect().width)), out = [];
        for (const b of all) {
          const row = b.closest('.envs-row'), name = row.querySelector('.envs-c-name').textContent.trim(), r = b.getBoundingClientRect(), mid = (r.top + r.bottom) / 2;
          const words = document.createRange();
          words.setStartAfter(b);
          words.setEnd(b.parentElement, b.parentElement.childNodes.length);
          const line = [...words.getClientRects()].filter(x => x.width > 0);
          if (r.width < widest - 0.5 || widest < 30) out.push(`${name}: bar ${Math.round(r.width)}px, not ${Math.round(widest)}`);
          if (!line.length || !line.every(x => x.top <= mid && mid <= x.bottom)) out.push(`${name}: bar off its time's line`);
          const track = over(rgba(getComputedStyle(b).backgroundColor), under(b)), behind = under(b);
          if (ratio(track, behind) < 1.15) out.push(`${name}${row.getAttribute('aria-selected') === 'true' ? ' (selected)' : ''}: bar's track ${ratio(track, behind).toFixed(2)}:1 on its row`);
        }
        return out;
      };
      const table = () => {
        const t = q('.envs-table'), wrap = q('.envs-tablewrap'), page = q('.envs-page'), folded = t.classList.contains('envs-fold'), out = [];
        if (wrap.scrollWidth > wrap.clientWidth) out.push(`the table scrolls ${wrap.scrollWidth - wrap.clientWidth}px sideways`);
        if (page.scrollWidth > page.clientWidth) out.push(`the page scrolls ${page.scrollWidth - page.clientWidth}px sideways`);
        if (folded && qa('.envs-table th').some(shown)) out.push('heads shown over folded rows');
        const d = q('.envs-drawer:not(.hidden)'), pr = page.getBoundingClientRect();
        if (d && d.getBoundingClientRect().right > pr.right + 0.5) out.push('the sheet past the page');
        for (const td of qa('.envs-table td').filter(shown)) {
          const key = td.classList.contains('envs-c-ws') && !folded ? td.querySelector('.envs-ws') : null;
          if (key ? key.getBoundingClientRect().right > td.getBoundingClientRect().right + 0.5 : td.scrollWidth > td.clientWidth + 1) out.push(`cut ${td.className.replace('envs-c-', '')}: ${td.textContent.trim().slice(0, 30)}`);
        }
        for (const th of qa('.envs-table th').filter(shown)) if (th.scrollWidth > th.clientWidth + 1) out.push(`cut head: ${th.textContent}`);
        out.push(...past(wrap).map(p => `past the table: ${p}`), ...broken(t).map(w => `broken: ${w}`), ...timeBars());
        return out;
      };
      // drawn answers what of a row's sheet is wrong: what lies past it or past one of its rows, words cut
      // short (an ellipsis) or broken (but a value's, which wraps anywhere by design: in the sheet nothing
      // is cut), a build's commit not on its app's line, and two things in a row (its innermost elements,
      // an icon whole) drawn over each other
      // midToken answers the sheet's values (each .ev-v: a link, login, field or command) broken inside a
      // token, a token being a run of text up to and taking in the . / - @ _ : after it; a token wider
      // than its value's box may break anywhere, there being no other way
      const ENDS = '[./\\-@_:]';
      const midToken = root => {
        const out = [];
        for (const v of [...root.querySelectorAll('.ev-v')].filter(shown)) {
          const box = v.closest('.ev-val'), cs = getComputedStyle(box), room = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          const walk = document.createTreeWalker(v, NodeFilter.SHOW_TEXT);
          for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            for (const m of n.data.matchAll(new RegExp(`[^\\s./\\-@_:]*${ENDS}+|[^\\s./\\-@_:]+`, 'g'))) {
              const r = document.createRange();
              r.setStart(n, m.index);
              r.setEnd(n, m.index + m[0].length);
              if (new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top))).size < 2) continue;
              const probe = document.createElement('span');
              probe.style.whiteSpace = 'pre';
              probe.textContent = m[0];
              n.parentElement.appendChild(probe);
              const natural = probe.getBoundingClientRect().width;
              probe.remove();
              if (natural <= room + 0.5) out.push(`"${m[0]}" of ${v.textContent.trim()} broken in its ${Math.round(room)}px`);
            }
          }
        }
        return out;
      };
      const drawn = () => {
        // a sheet taller than the window it is held in (beside the table, its height capped) scrolls down
        // its body: there, nothing past its sides, nor its body scrolling sideways
        const d = q('.envs-drawer'), body = d.querySelector('.envs-dbody'), down = body.scrollHeight > body.clientHeight + 1;
        const out = past(d, false, down).map(p => `past the sheet: ${p}`).concat(midToken(d).map(w => `mid-token: ${w}`));
        if (body.scrollWidth > body.clientWidth + 1) out.push(`the sheet scrolls ${body.scrollWidth - body.clientWidth}px sideways`);
        if (down && getComputedStyle(body).overflowY !== 'auto') out.push('the sheet runs past its height without scrolling');
        // its values (a login's user and password) all start at one line down the sheet
        const starts = new Set([...d.querySelectorAll('.ev-row > .ev-val')].filter(shown).map(v => Math.round(v.getBoundingClientRect().left)));
        if (starts.size > 1) out.push(`its values start at ${[...starts].join(', ')}`);
        // a sheet 340 wide or less sets each value (a login's user) under its label, its icons on its
        // line; a wider one beside it; a login's password under its user, its sign-in at the row's right
        const narrow = d.clientWidth <= 340;
        for (const row of [...d.querySelectorAll('.ev-row')].filter(shown)) {
          const label = row.querySelector(':scope > .ev-label'), val = row.querySelector(':scope > .ev-val');
          if (!label || !val) continue;
          const l = label.getBoundingClientRect(), v = val.getBoundingClientRect(), under = v.top >= l.bottom - 1;
          if (under !== narrow) out.push(`${label.textContent}: its value ${under ? 'under' : 'beside'} its label in a ${d.clientWidth}px sheet`);
          if (row.classList.contains('ev-login')) {
            const pw = row.querySelector(':scope > .ev-pw'), signin = row.querySelector(':scope > .ev-signin');
            if (pw && pw.getBoundingClientRect().top < v.bottom - 1) out.push(`${label.textContent}: its password not under its user`);
            if (signin && Math.abs(signin.getBoundingClientRect().right - row.getBoundingClientRect().right) > 1) out.push(`${label.textContent}: its sign-in not at its row's right`);
            continue;
          }
          for (const icon of [...row.querySelectorAll(':scope > .ev-icon')].filter(shown)) {
            const r = icon.getBoundingClientRect();
            if (r.top >= v.bottom - 1 || r.bottom <= v.top + 1) out.push(`${label.textContent}: an icon off its value's line`);
          }
        }
        for (const e of [...d.querySelectorAll('*')].filter(shown)) if (getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 1) out.push(`cut: ${e.textContent.trim().slice(0, 30)}`);
        for (const e of [...d.querySelectorAll('.envs-dhead, .ev-title, .ev-label, .ev-sec-head, .ev-commit, .ev-when')].filter(shown)) out.push(...broken(e).map(w => `broken: ${w}`));
        for (const row of [...d.querySelectorAll('.ev-row')].filter(shown)) {
          out.push(...past(row).map(p => `past its row: ${p}`));
          const dep = row.querySelector(':scope > .ev-dep'), app = row.querySelector(':scope > .ev-label');
          if (dep && app && Math.abs(dep.getBoundingClientRect().top - app.getBoundingClientRect().top) > 4) out.push(`a build under its app: ${app.textContent}`);
          const kids = [...row.querySelectorAll('*')].filter(k => shown(k) && !k.parentElement.closest('svg') && (k.tagName === 'svg' || !k.children.length)).map(k => [k, k.getBoundingClientRect()]);
          for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
            const [a, ra] = kids[i], [b, rb] = kids[j];
            if (Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 0.5 && Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 0.5) out.push(`over: ${nameOf(a)} / ${nameOf(b)}`);
          }
        }
        return out;
      };
      // settle runs the motion to its end (frameshim.js animationsEnd: Chrome draws a frame under virtual
      // time only while a fetch is on its way, so an animation left to end on its own may wait for ever),
      // then lets three frames go by
      const settle = async () => {
        if (!(await animationsEnd())) throw new Error('the motion did not end (but a pulse or spinner, which never ends)');
        for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r));
      };
      const sheet = async (open, i = 0) => {
        if (open) qa('.envs-row')[i].click();
        else q('.envs-drawer [data-act="close"]').click();
        await until(() => q('.envs-drawer').classList.contains('hidden') !== open, 20000, `the sheet ${open ? 'open' : 'shut'}`);
        await settle();
      };
      await settle();
      // colourOf answers the colour a variable paints a background
      const colourOf = v => { const p = document.createElement('i'); p.style.background = `var(${v})`; document.body.appendChild(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; };
      const clear = 'rgba(0, 0, 0, 0)', ruleOf = sel => [...document.styleSheets].flatMap(sh => { try { return [...sh.cssRules]; } catch { return []; } }).find(r => r.selectorText === sel);
      if (window.NARROW) {
        const rows = qa('.envs-row'), row = rows[2];
        row.focus({ focusVisible: true });
        const focused = [getComputedStyle(row).backgroundColor === colourOf('--g-26'), [...row.cells].every(td => getComputedStyle(td).backgroundColor === clear)];
        row.blur();
        const top = (r, c) => r.querySelector(c).getBoundingClientRect().top;
        check(`at ${W}: the folded rows are rows: each one's workspace on its own line, a hairline between each, none under the last; one with the keyboard on it fills as a whole, as one with the pointer on it does`,
          [rows.every(r => top(r, '.envs-c-ws') < top(r, '.envs-c-name')), rows.map(r => getComputedStyle(r).borderBottomWidth), focused, !!(ruleOf('.envs-table.envs-fold .envs-row:hover') || { style: {} }).style.background], [true, ['1px', '1px', '1px', '0px'], [true, true], true]);
      }
      check(`at ${W}: the Environments table scrolls nothing sideways and cuts no cell, its workspaces shown, no word broken`,
        [table(), qa('.envs-table .envs-ws').filter(shown).length], [[], 4]);
      for (const i of [0, 1, 2, 3]) {
        await sheet(true, i);
        check(`at ${W}: with row ${i + 1}'s sheet open, the sheet in the page, the table as whole, the sheet whole: nothing past it, cut, broken or drawn over`, [table(), drawn()], [[], []]);
        const sel = qa('.envs-row')[i], hd = q('.envs-dhead'), last = hd.lastElementChild;
        check(`at ${W}: row ${i + 1}'s sheet: the row it is of fills as a whole, folded or not; in a narrow window the sheet under the table, above the queue; its buttons at its head's right`,
          [getComputedStyle(sel.closest('.envs-fold') ? sel : sel.cells[1]).backgroundColor === colourOf('--sel-bg'), !window.NARROW || q('.envs-drawer').getBoundingClientRect().bottom <= q('.envs-queue').getBoundingClientRect().top, !sel.closest('.envs-fold') || [...sel.cells].every(td => getComputedStyle(td).backgroundColor === clear),
            Math.round(hd.getBoundingClientRect().right - parseFloat(getComputedStyle(hd).paddingRight) - last.getBoundingClientRect().right) <= 1], [true, true, true, true]);
        await sheet(false);
      }
      // with motion on, row 2's sheet (no fetch on its way while it eases in, so only settle's
      // animationsEnd gives its motion frames) open and shut: whole once its motion ends
      CB.motion.reduced(false);
      await sheet(true, 1);
      check(`at ${W}: row 2's sheet opened with motion on, its motion run out: the table and the sheet whole`, [table(), drawn()], [[], []]);
      await sheet(false);
      CB.motion.reduced(null);
      // in a narrow window, row 4's sheet (links, logins, hosts and commands) left open while the window
      // narrows from its width to 320 (the narrowest phone's) in steps of 4: the table and the sheet whole at each
      if (window.NARROW) {
        const frame = window.frameElement, bad = [];
        await sheet(true, 3);
        for (let w = W; w >= 320; w -= 4) {
          frame.style.width = `${w}px`;
          await settle();
          bad.push(...table().map(x => `${w}: ${x}`), ...drawn().map(x => `${w}: ${x}`));
        }
        frame.style.width = `${W}px`;
        await settle();
        await sheet(false);
        check(`row 4's sheet open while the ${W} window narrows to 320: the table and the sheet whole, no value broken inside a token`, bad.slice(0, 12), []);
      }
      // in the wide window, the page held at each width from 280 (a 360 window's) to 1200 in steps of 10:
      // the sheet shut, then open, then shut with short words
      if (!window.NARROW) {
        const page = q('.envs-page'), bad = { shut: [], open: [], links: [], short: [] };
        const sweep = async kind => {
          for (let w = 280; w <= 1200; w += 10) {
            page.style.width = `${w}px`;
            await settle();
            bad[kind].push(...table().map(x => `${w}: ${x}`), ...(kind === 'open' || kind === 'links' ? drawn() : []).map(x => `${w}: ${x}`));
          }
          page.style.width = '';
          await settle();
        };
        // live's long words fold the table at every width here with the sheet shut, and at none with
        // it open (its columns gone); the short ones (ENVSALL.long off) fold it below about 800
        await sweep('shut');
        await sheet(true, 1);
        await sweep('open');
        await sheet(false);
        await sheet(true, 3);
        await sweep('links');
        await sheet(false);
        ENVSALL.long = false;
        q('.envs-page [data-q-act="refresh"]').click();
        await until(() => !q('.envs-c-url').textContent.includes('review-'), 20000, 'the short words read');
        await sweep('short');
        check('the Environments page held 280 to 1200 wide, its sheet shut, open (row 2\'s, its builds; row 4\'s, its links, logins, hosts and commands), and with short words: the table and sheet whole, nothing sideways, no value broken inside a token',
          [bad.shut.slice(0, 12), bad.open.slice(0, 12), bad.links.slice(0, 12), bad.short.slice(0, 12)], [[], [], [], []]);
        // held 800 wide, the rows read again with the staging env's URL long (WIDEURL), then short
        // again: the rows' new widths fold the table, then unfold it; with motion off, then on, so its
        // heads ease to them as it decides
        const reread = async wide => {
          window.WIDEURL = wide;
          q('.envs-page [data-q-act="refresh"]').click();
          await until(() => q('.envs-c-url').textContent.includes('review-') === wide, 20000, `the ${wide ? 'long' : 'short'} URL read`);
          await until(() => q('.envs-table').classList.contains('envs-fold') === wide && !table().length, 5000, `the table ${wide ? 'folded' : 'unfolded'} and whole`);
          return [q('.envs-table').classList.contains('envs-fold'), table()];
        };
        page.style.width = '800px';
        await settle();
        const still = [await reread(true), await reread(false)];
        CB.motion.reduced(false);
        const moving = [await reread(true), await reread(false)];
        CB.motion.reduced(null);
        page.style.width = '';
        await settle();
        check('800 wide, the rows read again with a long URL fold the table, with the short one again unfold it, nothing sideways; motion off, then on',
          [still, moving], [[[true, []], [false, []]], [[true, []], [false, []]]]);
      }
      const cards = qa('.envs-qhost .q-card').filter(shown);
      check(`at ${W}: the dev queue's cards (holder, waiters, parked) keep all they hold inside them and the window`,
        [cards.length, cards.flatMap(c => past(c).map(p => `${c.getAttribute('aria-labelledby')}: ${p}`))], [3, []]);
      check(`at ${W}: no word of the dev queue broken across two lines`, broken(q('.envs-qhost .q-page')), []);
      // in the wide window, the queue's host held at each width from 280 to 800 in steps of 20: its cards
      // and words hold at every width between, not only at the frames'
      if (!window.NARROW) {
        const host = q('.envs-qhost'), bad = [];
        for (let w = 280; w <= 800; w += 20) {
          host.style.width = `${w}px`;
          await sleep(30);
          for (const c of qa('.envs-qhost .q-card').filter(shown)) bad.push(...past(c).map(p => `${w}: ${c.getAttribute('aria-labelledby')}: ${p}`));
          bad.push(...broken(q('.envs-qhost .q-page')).map(x => `${w}: ${x}`));
        }
        host.style.width = '';
        check('the dev queue held 280 to 800 wide: nothing past its card, no word broken', bad.slice(0, 12), []);
      }
      CB.shell.tabs.show('stats', 'test');
      await until(() => qa('#tabview .sx-period .sx-tile').length === 3 && qa('#tabview .sx-extra .sx-tile').length >= 3, 20000, 'the Stats tiles');
      await sleep(500);
      const tiles = qa('#tabview .sx-tile').filter(shown);
      check(`at ${W}: each Stats tile keeps all it holds inside its padding and the window, its axis's ends inside the axis`,
        [tiles.length >= 6, tiles.flatMap(t => past(t, true).map(p => `${t.dataset.id}: ${p}`)), qa('#tabview .sx-axis').filter(shown).flatMap(a => past(a).map(p => `${a.closest('.sx-tile').dataset.id} axis: ${p}`))], [true, [], []]);
      check(`at ${W}: no word of a Stats tile broken across two lines, each axis label on one line`, [tiles.flatMap(t => broken(t).map(w => `${t.dataset.id}: ${w}`)), tiles.flatMap(t => folded(t).map(w => `${t.dataset.id}: ${w}`))], [[], []]);
      // in the wide window, the Stats page held at each width from 280 (a 360 window's) to 900 in steps of 20
      if (!window.NARROW) {
        const page = q('#tabview .sx-page'), bad = [];
        for (let w = 280; w <= 900; w += 20) {
          page.style.width = `${w}px`;
          await sleep(30);
          for (const t of qa('#tabview .sx-tile').filter(shown)) bad.push(...past(t, true).map(p => `${w}: ${t.dataset.id}: ${p}`), ...broken(t).map(x => `${w}: ${t.dataset.id}: ${x}`), ...folded(t).map(x => `${w}: ${t.dataset.id} axis: ${x}`));
        }
        page.style.width = '';
        check('the Stats page held 280 to 900 wide: nothing past its tile\'s padding, no word broken, each axis label on one line', bad.slice(0, 40), []);
      }
      // a narrow frame widened to 1600: the table, first measured folded, unfolds with its columns whole
      if (window.NARROW) {
        CB.shell.tabs.show('envs', 'test');
        await until(() => qa('.envs-row').length === 4, 20000, 'the environments again');
        window.frameElement.style.width = '1600px';
        await until(() => innerWidth === 1600 && !q('.envs-table').classList.contains('envs-fold'), 20000, 'the table unfolded at 1600');
        for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r));
        const cut = qa('.envs-table td').filter(shown).filter(td => !td.classList.contains('envs-c-ws') && td.scrollWidth > td.clientWidth + 1).map(td => td.textContent.trim().slice(0, 30));
        check(`at ${W} widened to 1600: the table, first measured folded, unfolds with no column but the workspace's cut`, cut, []);
      }
    } catch (e) { OUT.error = String(e && e.stack || e); }
    check('the page threw no error', window.ERRORS || [], []);
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
