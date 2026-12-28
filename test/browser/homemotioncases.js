'use strict';
// homemotioncases.js: the browser test of how Home and Stats move (CB.motion), on
// overviewstub.js's workspaces and homestub.js's asks: nothing on a first paint; a row picked, a
// ticket merging, the out-of-reach band and Stats' period switch each animate
// through the helper with the page already in its final state, and not at all under reduced motion.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 6000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const home = s => $1('#tabview section[data-tab="home"] ' + s);
  const homes = s => $$('#tabview section[data-tab="home"] ' + s);
  const seg = id => home(`.hm-seg[data-seg="${id}"]`);
  const segN = id => +seg(id).querySelector('.hm-seg-n').textContent;
  const nOf = id => (seg(id) ? segN(id) : 0);
  const showHome = async () => { CB.shell.tabs.show('home'); await until(() => CB.shell.tabs.current() === 'home' && !!home('.hm-row')); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000);
      await until(() => CB.inventory.askCount() >= 5 && !!CB.today.inbox(), 20000);
      await showHome();

      // ---- motion (CB.motion). run.mjs asks for reduced motion: motionOn lifts the helper's reading and
      // the sheets' reduced-motion rules for a case, and motionOn(false) puts both back. Every animation
      // is noted as it is made, by what it moves; settle ends them.
      const REDUCE = [];
      const motionOn = on => {
        if (!on) { CB.motion.reduced(null); for (const [sheet, i, rule] of REDUCE.reverse()) sheet.insertRule(rule, i); REDUCE.length = 0; return; }
        CB.motion.reduced(false);
        for (const sheet of document.styleSheets) {
          for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
            const r = sheet.cssRules[i];
            if (r.media && /prefers-reduced-motion:\s*reduce/.test(r.media.mediaText)) { REDUCE.push([sheet, i, r.cssText]); sheet.deleteRule(i); }
          }
        }
      };
      const made = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        const a = animate.apply(this, args), d = this.dataset || {};
        made.push({ a, cls: String(this.getAttribute('class') || ''), key: d.key || d.for || d.id || d.count || d.path || '', inert: !!this.inert,
          where: this.closest('.hm') ? 'home' : this.closest('.sx-page') ? 'stats' : 'other' });
        return a;
      };
      const settle = async () => { for (const m of made) m.a.finish(); made.length = 0; await sleep(40); };
      const madeIn = where => made.filter(m => m.where === where);
      const pulses = el => el.getAnimations({ subtree: true }).filter(a => !/pulse|spin/.test(a.animationName || ''));

      // r15fable-4: the board read but the projects not yet (a reload before boot is done): Home
      // waits, its numbers unsaid, and says them once boot is done
      const segWords = () => homes('.hm-seg-n').map(n => n.textContent).join(' ');
      const shownWas = segWords();
      CB.boot.done = false;
      CB.home.render();
      const waiting = [home('.hm').hasAttribute('data-loading'), (homes('.hm-seg').every(b => b.disabled && b.querySelector('.hm-seg-n').textContent === '–') ? 'unsaid' : 'said')];
      // W63-3: every /api GET held, the board answers first and the projects not yet: Home still
      // waits, saying neither 'No workspaces yet' nor a Fleet of 0
      const allItems = CB.inventory.all;
      CB.inventory.all = () => [];
      CB.home.render();
      const held = [home('.hm').hasAttribute('data-loading'), home('.hm').dataset.empty || '', /No workspaces yet/.test(home('.hm').textContent), (homes('.hm-seg').every(b => b.disabled && b.querySelector('.hm-seg-n').textContent === '–') ? 'unsaid' : 'said')];
      CB.inventory.all = allItems;
      check('W63-3: the board read before the projects, boot not done: Home waits, no empty Fleet, no zeros shown (its segments stand off, no number said: w127d2)', held, [true, '', false, 'unsaid']);
      CB.boot.done = true;
      CB.emit('booted');
      await until(() => !home('.hm').hasAttribute('data-loading'));
      check('r15fable-4: before boot is done Home waits with its numbers unsaid; after it, they are the same numbers', [...waiting, home('.hm').hasAttribute('data-loading'), segWords()], [true, 'unsaid', false, shownWas]);

      // W67-4: the board read and boot done, but another read that changes a count or a row not yet
      // answered: Home waits for each, and says its numbers once all have; one that never answers
      // holds it no longer than SETTLE_MAX (6s)
      const flow = CB.reviewFlow;
      const sources = [['the ask spaces', CB.ws, 'askKnown'], ['the review flow', null, 'settled'], ['the asks', CB.asks, 'known'], ['the PR inbox', CB.today, 'inboxKnown']];
      const holds = [];
      for (const [, obj, f] of sources) {
        const o = obj || (CB.reviewFlow = { ...(flow || {}), read() {}, settled: () => true });
        const was = o[f];
        CB.boot.done = false; CB.home.render();
        o[f] = () => false; CB.boot.done = true; CB.home.render();
        const waits = home('.hm').hasAttribute('data-loading') && (homes('.hm-seg').every(b => b.disabled && b.querySelector('.hm-seg-n').textContent === '–') ? 'unsaid' : 'said') === 'unsaid';
        o[f] = was || (() => true); if (!obj) CB.reviewFlow = flow;
        CB.emit(f === 'askKnown' ? 'askspaces' : f === 'settled' ? 'review-flow' : f === 'known' ? 'asks-known' : 'inbox', {});
        const shows = await until(() => !home('.hm').hasAttribute('data-loading'), 2000);
        holds.push([waits, shows, segWords()]);
      }
      check('W67-4: Home waits for the ask spaces, the review flow, the asks and the PR inbox, then shows the same numbers once', holds, sources.map(() => [true, true, shownWas]));
      const askKnown = CB.ws.askKnown;
      CB.boot.done = false; CB.home.render();
      CB.ws.askKnown = () => false; CB.boot.done = true; CB.home.render();
      const neverHeld = home('.hm').hasAttribute('data-loading'), t0 = performance.now();
      const capped = await until(() => !home('.hm').hasAttribute('data-loading'), 9000), took = performance.now() - t0;
      CB.ws.askKnown = askKnown;
      check('W67-4: a read that never answers holds Home no longer than 6s', [neverHeld, capped, took > 5000 && took < 7500], [true, true, true]);

      // first paint: nothing moves but the working pulse
      motionOn(true);
      CB.shell.tabs.show('board');
      await until(() => CB.shell.tabs.current() === 'board');
      const hmWas = home('.hm');
      made.length = 0;
      await showHome();
      await sleep(60);
      check('MO-home: Home drawn anew, motion on, animates nothing on its first paint but the working pulse', [home('.hm') !== hmWas, madeIn('home').map(m => m.cls + '|' + m.key), pulses(home('.hm')).map(a => a.animationName || a.transitionProperty || String(a.effect.target.className))], [true, [], []]);
      { // perf #10: a poll that changes nothing draws nothing; the working ring animates transform and opacity alone
        await settle();
        await sleep(100);
        let muts = 0;
        const mo = new MutationObserver(recs => { muts += recs.length; });
        mo.observe(home('.hm'), { subtree: true, childList: true, attributes: true, characterData: true });
        for (let i = 0; i < 10; i++) { CB.inventory.refresh(); CB.home.render(); await sleep(40); }
        mo.disconnect();
        const ring = document.getAnimations().filter(a => a.animationName === 'hm-pulse');
        const props = [...new Set(ring.flatMap(a => a.effect.getKeyframes().flatMap(k => Object.keys(k))).filter(k => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))].sort();
        check('perf #10: ten polls that change nothing leave Home as it is (no DOM change); the working ring animates transform and opacity only, on the compositor',
          [muts, ring.length > 0, props], [0, true, ['opacity', 'transform']]);
      }

      // MO-home-2, -3: another row picked
      const pick = async to => { made.length = 0; CB.home.select(to); await until(() => !!home(`.hm-detail[data-for="${to}"]:not(.mo-ghost)`)); };
      const order2 = homes('.hm-row:not(.hm-sub)').map(r => r.dataset.key);
      await pick(order2[0]);
      await settle();
      await pick(order2[1]);
      const ghostOf = key => made.find(m => /mo-ghost/.test(m.cls) && m.key === key);
      check('MO-home-2/3: another row picked: its detail comes in, the one left goes as a ghost no one can click, the rows below move; the new detail is the live one at once',
        [made.some(m => /hm-detail/.test(m.cls) && !/mo-ghost/.test(m.cls) && m.key === order2[1]), !!ghostOf(order2[0]) && ghostOf(order2[0]).inert, made.some(m => /hm-row/.test(m.cls) && !/mo-ghost/.test(m.cls)),
          homes('.hm-detail:not(.mo-ghost)').length, !home('.hm-detail:not(.mo-ghost)').closest('[inert]'), homes('.hm-rows > :not(.mo-ghost)').filter(n => n.inert).length],
        [true, true, true, 1, true, 0]);
      await settle();
      check('MO-home-2/3: the ghost goes when it ends', homes('.hm-rows .mo-ghost').length, 0);
      motionOn(false);
      await pick(order2[0]);
      check('MO-home-2/3 under reduced motion: the detail moves at once, nothing animates, no ghost', [madeIn('home').length, homes('.hm-rows .mo-ghost').length, home('.hm-detail').dataset.for], [0, 0, order2[0]]);

      // W59-10: the detail closed and opened again by its caret
      const caret = () => home('.hm-row[aria-selected="true"]:not(.mo-ghost) .hm-caret');
      const liveDetail = () => home('.hm-detail:not(.mo-ghost)');
      motionOn(true);
      await settle();
      const below = homes('.hm-rows > .hm-row:not(.mo-ghost)').filter(r => liveDetail() && (liveDetail().compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING)).length;
      const shut = liveDetail().dataset.for;
      caret().click();
      await until(() => !liveDetail());
      check('W59-10: the caret closes the detail: it is gone from the list at once and leaves as a ghost no one can click, the rows below move up',
        [!liveDetail(), made.some(m => /hm-detail/.test(m.cls) && /mo-ghost/.test(m.cls) && m.inert && m.key === shut), made.filter(m => /hm-row/.test(m.cls) && !/mo-ghost/.test(m.cls)).length], [true, true, below]);
      await settle();
      caret().click();
      await until(() => !!liveDetail());
      check('W59-10: the caret opens it again: it comes in and the rows below move down', [made.some(m => /hm-detail/.test(m.cls) && !/mo-ghost/.test(m.cls) && m.key === shut), made.filter(m => /hm-row/.test(m.cls)).length], [true, below]);
      await settle();
      motionOn(false);
      caret().click();
      await until(() => !liveDetail());
      check('W59-10 under reduced motion: the caret closes it at once', [madeIn('home').length, homes('.mo-ghost').length], [0, 0]);
      caret().click();
      await until(() => !!liveDetail());

      // MO-home-1, -4: a ticket merges
      const acme12 = (CB.inventory.all().find(x => x.key === 'ACME-12') || {}).path;
      const mergeIt = async () => {
        DASH_TWEAKS.push(d => { d.sessions = d.sessions.map(x => (x.id === 's12' ? { ...x, state: 'idle', detail: '', agent: 'claude' } : x)); });
        CB.dash.refresh();
        await until(() => CB.inventory.asks().some(a => a.kind === 'turn' && a.key === 'ACME-12'), 6000);
        await sleep(60);
        await settle();
        const was = nOf('done');
        DASH_TWEAKS.push(d => { d.tickets = d.tickets.map(t => (t.key === 'ACME-12' ? { ...t, status: 'merged', column: 'done' } : t)); });
        CB.dash.refresh();
        await until(() => nOf('done') === was + 1, 6000);
        return was;
      };
      // the filter, on the merged ticket's Done: the rows it leaves out go as ghosts, and come back
      const liveRows = () => homes('.hm-rows > .hm-row:not(.mo-ghost)').map(r => r.dataset.key);
      const filterBy = async id => { const was = liveRows().join(); made.length = 0; seg(id).click(); await until(() => liveRows().join() !== was); return was; };
      const unfilter = async all => { made.length = 0; home('[data-act="unfilter"]').click(); await until(() => liveRows().join() === all); };
      const unmerge = async was => { await settle(); DASH_TWEAKS.pop(); DASH_TWEAKS.pop(); CB.dash.refresh(); await until(() => nOf('done') === was, 6000); await sleep(60); await settle(); };
      motionOn(true);
      let doneAt = await mergeIt();
      check('MO-home-1/4: a ticket merges: the Done number cross-fades and is already the new one, its row and its fleet line leave as ghosts',
        [made.some(m => m.key === 'seg:done'), segN('done'), made.some(m => /mo-ghost/.test(m.cls) && /hm-line|hm-chip/.test(m.cls) && m.key === acme12), made.some(m => /mo-ghost/.test(m.cls) && /hm-row/.test(m.cls))],
        [true, doneAt + 1, true, true]);
      check('MO-home-1/4: a segment eases its width, and a PR pip its colour, on the tokens', [getComputedStyle(seg('done')).transitionDuration, getComputedStyle(home('.hm-pip-c')).transitionDuration], ['0.17s, 0.12s, 0.12s', '0.12s, 0.12s']);
      await settle();
      const allRows = await filterBy('done');
      check('MO-home: Done picked on the bar: Needs you is already the filtered list, and the rows left out leave as ghosts no one can click',
        [liveRows().length, made.filter(m => /mo-ghost/.test(m.cls) && /hm-row/.test(m.cls) && m.inert).length === allRows.split(',').length], [0, true]);
      await settle();
      await unfilter(allRows);
      check('MO-home: the filter cleared: the rows come back in, already in their places', [made.filter(m => /hm-row/.test(m.cls) && !/mo-ghost/.test(m.cls)).length, liveRows().join()], [allRows.split(',').length, allRows]);
      await unmerge(doneAt);
      motionOn(false);
      doneAt = await mergeIt();
      check('MO-home-1/4 under reduced motion: the same merge animates nothing, leaves no ghost, and the segment and the pip have no transition',
        [madeIn('home').length, homes('.mo-ghost').length, getComputedStyle(seg('done')).transitionDuration, getComputedStyle(home('.hm-pip-c')).transitionDuration], [0, 0, '0s', '0s']);
      const allStill = await filterBy('done');
      await unfilter(allStill);
      check('MO-home under reduced motion: the filter and its clearing land at once', [madeIn('home').length, homes('.mo-ghost').length, liveRows().join()], [0, 0, allStill]);
      await unmerge(doneAt);

      // MO-home-5: the band over Home
      const live = window.fetch;
      const band = async () => {
        window.fetch = (url, opts) => (String(url).includes('/api/asks') && !(opts && opts.method) ? Promise.reject(new TypeError('Failed to fetch')) : live(url, opts));
        await CB.home.probe();
        await CB.home.probe();
        await until(() => !!home('.hm-down:not(.mo-ghost)'));
        const came = made.filter(m => /hm-down/.test(m.cls)).length;
        window.fetch = live;
        home('.hm-down:not(.mo-ghost) [data-act="retry"]').click();
        await until(() => !home('.hm-down:not(.mo-ghost)'));
        return [came, made.some(m => /hm-down/.test(m.cls) && /mo-ghost/.test(m.cls) && m.inert)];
      };
      motionOn(true);
      made.length = 0;
      check('MO-home-5: the out-of-reach band comes in by its height and goes as a ghost no one can click', await band(), [2, true]);
      await settle();
      motionOn(false);
      made.length = 0;
      check('MO-home-5 under reduced motion: the band comes and goes at once', [...await band(), homes('.hm-down').length], [0, false, 0]);

      // MO-home-7: Stats' period switch, on 200 days with one of each a day: a week reads 7, a month 30
      const served = window.fetch, today = new Date().toISOString().slice(0, 10);
      const dayOf = k => new Date(Date.parse(today + 'T12:00:00Z') - k * 864e5).toISOString().slice(0, 10);
      const history = { day: today, days: Array.from({ length: 200 }, (_, k) => ({ day: dayOf(k), shipped: 1, merged: 2, reviews: 3 })) };
      window.fetch = (url, opts = {}) => (new URL(String(url), location.href).pathname === '/api/today/history' && String(opts.method || 'GET').toUpperCase() === 'GET'
        ? Promise.resolve(new Response(JSON.stringify(history), { status: 200, headers: { 'Content-Type': 'application/json' } })) : served(url, opts));
      motionOn(true);
      CB.shell.tabs.show('stats', 'home');
      await until(() => $$('.sx-page .sx-tile').length > 0, 6000);
      const tiles = () => $$('.sx-page .sx-period .sx-tile');
      const switchTo = async p => { made.length = 0; $1(`.sx-page .sx-seg [data-p="${p}"]`).click(); await until(() => $1(`.sx-page .sx-seg [data-p="${p}"]`).getAttribute('aria-checked') === 'true'); };
      const tileWas = tiles(), vWas = tiles().map(t => t.querySelector('.sx-v').textContent + ' · ' + t.querySelector('.sx-l').textContent);
      await switchTo('month');
      const words = () => tiles().map(t => t.querySelector('.sx-v').textContent + ' · ' + t.querySelector('.sx-l').textContent);
      const at = words();
      check('MO-home-7: a period switch keeps the tiles, its numbers are already the new ones, and each number and label cross-fades, the bars easing on --motion-size',
        [tiles().every((t, i) => t === tileWas[i]), vWas, at, madeIn('stats').filter(m => /sx-v/.test(m.cls)).length, madeIn('stats').filter(m => /sx-l/.test(m.cls)).length, getComputedStyle($1('.sx-page .sx-bar i')).transitionDuration],
        [true, ['7 · Shipped this week', '14 · PRs merged this week', '21 · Reviews given this week'], ['30 · Shipped these 30 days', '60 · PRs merged these 30 days', '90 · Reviews given these 30 days'], 3, 3, '0.17s, 0.12s']);
      await settle();
      check('MO-home-7: the words shown during the change are the ones it ends on', words(), at);
      motionOn(false);
      await switchTo('week');
      check('MO-home-7 under reduced motion: the switch animates nothing and the bars have no transition', [madeIn('stats').length, getComputedStyle($1('.sx-page .sx-bar i')).transitionDuration], [0, '0s']);
      window.fetch = served;

      Element.prototype.animate = animate;
      await showHome();
      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
