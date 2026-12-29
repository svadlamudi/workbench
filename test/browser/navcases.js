'use strict';
// navcases.js: the browser test of NAV on nav.html (overviewstub.js and navstub.js: four workspaces,
// ACME-14 parked, the rail folded): the rail's groups folding past what fits, its Parked section, its
// preview (Answer here, Open beside), the peek setting, keys and drags; the Tree's who-acts chips and
// Parked section; Tab groups' two-line tabs; One tree moving the left slot under the current row and
// back; the map's areas, a tile dragged into a group and an area drawn; the New menu and the nav
// choices. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const shown = el => !!el && el.getClientRects().length > 0;
  const name = p => p.split('/').pop();
  const rail = () => $1('#wsnav.folded .rail');
  const avatars = () => $all('#wsnav .rail .rail-sec:not([data-kind="parked"]) .av[data-path]').map(a => name(a.dataset.path));
  // framesOf counts, for each read, the 60fps frames over which it changes while el's animations and
  // transitions run, stepping them by hand (the runner's virtual time draws no frame by frame), then
  // finishes them: 0 for a change made in one go
  const FRAME = 1000 / 60;
  const framesOf = (el, ...reads) => {
    const as = el.getAnimations().filter(a => a.effect.getComputedTiming().endTime > 0);
    if (!as.length) return reads.map(() => 0);
    const end = Math.max(...as.map(a => a.effect.getComputedTiming().endTime));
    for (const a of as) { a.pause(); a.currentTime = 0; }
    const n = reads.map(() => 0);
    let last = reads.map(r => r());
    for (let t = FRAME; t < end + FRAME; t += FRAME) {
      for (const a of as) a.currentTime = Math.min(t, a.effect.getComputedTiming().endTime);
      const now = reads.map(r => r());
      now.forEach((v, i) => { if (v !== last[i]) n[i]++; });
      last = now;
    }
    for (const a of as) a.finish();
    return n;
  };
  const av = p => $1(`#wsnav .rail .av[data-path="${CSS.escape(p)}"]`);
  const pop = () => $1('.hovcard:not(.hidden) .rpv');
  const key = (target, k, extra = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === ' ' ? 'Space' : k, bubbles: true, cancelable: true, ...extra }));
  // dragTo drags from onto to, and tells whether the drag over and the drop were taken (their
  // default prevented): the rail's handlers run inside each dispatch, so a refusal is known at once
  const dragTo = (from, to) => {
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    to.dispatchEvent(over);
    const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    to.dispatchEvent(drop);
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return [over.defaultPrevented, drop.defaultPrevented];
  };
  // cutBadges are the count badges of the workspace bar (the anvil's Needs you, an avatar's, a group
  // chip's, the Tree's, the tab strip's) that do not show whole: a badge, its ring included, passing
  // the box of an ancestor that clips, while what carries it shows whole there (so not one scrolled away).
  const BADGES = '#wsnav .av-badge, #wsnav .ws-badge, #wsbar .av-badge, #wsbar .ws-badge, #wsbar .ws-gbadge';
  const ringOf = el => { const m = /0px 0px 0px (\d+(?:\.\d+)?)px/.exec(getComputedStyle(el).boxShadow); return m ? +m[1] : 0; };
  const within = (b, box, pad = 0) => b.left - pad >= box.left - .5 && b.top - pad >= box.top - .5 && b.right + pad <= box.right + .5 && b.bottom + pad <= box.bottom + .5;
  const cutBy = el => {
    const b = el.getBoundingClientRect(), host = el.parentElement.getBoundingClientRect(), ring = ringOf(el);
    if (!within(b, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, ring)) return 'the window';
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const box = p.getBoundingClientRect();
      if (p !== el.parentElement && !within(host, box)) return '';
      if (!within(b, box, ring)) return `${p.id || p.className} by ${Math.max(box.left - b.left + ring, box.top - b.top + ring, b.right + ring - box.right, b.bottom + ring - box.bottom)}px`;
    }
    return '';
  };
  const cutBadges = () => $all(BADGES).filter(shown).filter(cutBy).map(el => `${el.parentElement.className} "${el.textContent}" is cut by ${cutBy(el)}`);
  const badgesSeen = () => $all(BADGES).filter(shown).length;
  const groupPaths = () => CB.ws.groups.list().map(g => [g.name, g.paths.map(name)]);

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.inventory.all().length >= 4);
      await until(() => !!rail() && avatars().length === 3);

      // ---- the rail
      const parkedSec = () => $1('#wsnav .rail .rail-sec[data-kind="parked"]');
      const parkedAvs = () => $all('#wsnav .rail .rail-sec[data-kind="parked"] .av[data-path]').map(a => name(a.dataset.path));
      check('the rail is the folded Tree: Home, the + tile, an avatar per shown workspace, the Parked section last, and »', [!!rail().querySelector('[data-rail="home"]'), avatars().sort(), parkedAvs(), parkedSec() === $all('#wsnav .rail .rail-sec').pop(), !!rail().querySelector('[data-rail="new"]'), !!rail().querySelector('[data-rail="unfold"]')],
        [true, ['ACME-12', 'nt-tidy-docs', 'web'], ['ACME-14'], true, true, true]);
      // ---- H69: every avatar label is one size, whatever its length (r16: 12px in the 40px tile); four
      // digits (a clash) sit tighter and stay inside the tile
      {
        const LABELS = { 'ACME-12': '204', web: '1204' }, label = n => $1(`#wsnav .rail .av[data-path$="/${n}"]`);
        // the label drawn is the avatar's .av-ini: the avatar's own text has its count badge after it
        const ini = n => { const el = label(n) && label(n).querySelector('.av-ini'); return el ? el.textContent.trim() : ''; };
        CB.inventory.addEnricher('test-labels', it => { if (LABELS[name(it.path)]) it.initials = LABELS[name(it.path)]; });
        CB.inventory.refresh();
        await until(() => ini('web') === '1204' && ini('ACME-12') === '204');
        const fit = n => { const av = label(n), ini = av.querySelector('.av-ini'), a = av.getBoundingClientRect(), r = ini.getBoundingClientRect(); return [parseFloat(getComputedStyle(ini).fontSize), ini.scrollWidth <= ini.clientWidth, r.left >= a.left + 1 && r.right <= a.right - 1]; };
        check('rail avatar labels are one size: three and four digits both 12px, whole and inside the tile', [fit('ACME-12'), fit('web'), label('web').classList.contains('av-4'), label('web').classList.contains('av-long')], [[12, true, true], [12, true, true], true, false]);
        CB.inventory.addEnricher('test-labels', () => {});
        CB.inventory.refresh();
        await until(() => !!ini('web') && ini('web') !== '1204');
      }
      // Z8-14: the rail's + is a menu button that says whether its menu shows: false before it ever
      // opened, true while it shows (through a redraw of the rail), false again once it closes
      {
        const plus = () => $1('#wsnav .rail .rail-new'), menuShown = () => $all('.cb-menu').some(shown);
        const shut = plus().getAttribute('aria-expanded');
        plus().click();
        await until(() => menuShown(), 3000);
        const open = plus().getAttribute('aria-expanded'), was = plus();
        CB.inventory.addEnricher('test-z814', it => { if (name(it.path) === 'web') it.initials = 'Z8'; });
        CB.inventory.refresh();
        await until(() => plus() !== was, 3000);
        const redrawn = [menuShown(), plus().getAttribute('aria-expanded')];
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await until(() => !menuShown(), 3000);
        check('Z8-14: the rail\'s + says its menu is shut, open, open still after the rail redraws, and shut again',
          [shut, open, redrawn, plus().getAttribute('aria-expanded')], ['false', 'true', [true, 'true'], 'false']);
        CB.inventory.addEnricher('test-z814', () => {});
        CB.inventory.refresh();
      }
      // a3-66: the rail keeps its order when a workspace's state or activity changes: state shows on
      // the badge and the ring, never by position
      {
        const before = avatars(), real = window.fetch;
        window.fetch = async (url, opts) => {
          const r = await real(url, opts);
          if (!/\/api\/dashboard(\?|$)/.test(String(url))) return r;
          const j = await r.json(), now = new Date().toISOString();
          for (const x of j.sessions) { x.state = x.state === 'working' ? 'waiting' : x.state === 'waiting' ? 'working' : 'working'; x.lastActive = now; }
          j.tickets.reverse();
          j.tickets.forEach((t, k) => { t.lastActivity = new Date(Date.now() - k * 3600000).toISOString(); });
          return new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };
        const tone = () => { const a = av(P.nt) || av(P.a12); return a ? a.outerHTML : ''; }, was = tone();
        CB.dash.refresh();
        await until(() => tone() !== was, 8000);
        check('the rail order stays as it was across a state change and an activity bump', [before.length, avatars(), tone() !== was], [3, before, true]);
        window.fetch = real;
        await CB.dash.refresh();
        frame();
      }
      // MO-chrome-3: a badge that comes pops in from 0.6, a number that changes cross-fades, a badge that
      // goes shrinks out as an inert ghost; MO-chrome-4: what stayed is where it is at once
      {
        const M = CB.motion, badgeOf = p => av(p) && av(p).querySelector('.av-badge:not(.mo-ghost)');
        const asks = n => CB.inventory.addSource('mo-asks', () => ({ asks: Array.from({ length: n }, (_, k) => ({ id: 'mo-' + k, kind: 'question', key: name(P.nt), workspace: P.nt, state: 'open', title: 'Keep the old flag ' + k + '?' })) }));
        const anims = el => el ? el.getAnimations().map(a => [Math.round(a.effect.getTiming().duration), Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort().join(' ')]) : null;
        const had = badgeOf(P.nt) ? badgeOf(P.nt).textContent : '';
        M.reduced(false);
        asks(1);
        await until(() => badgeOf(P.nt) && badgeOf(P.nt).textContent !== had);
        const one = badgeOf(P.nt);
        check('a badge that comes pops in from 0.6 with its opacity over --motion-fast', [one.textContent, anims(one), one.getAnimations()[0] && one.getAnimations()[0].effect.getKeyframes()[0].scale], [String(+had + 1 || 1), [[120, 'opacity scale translate']], '0.6']);
        document.getAnimations().forEach(a => a.finish());
        asks(3);
        await until(() => badgeOf(P.nt) && badgeOf(P.nt).textContent === String((+had || 0) + 3));
        check('its number cross-fades in tabular figures as it changes, the badge in place at once', [anims(badgeOf(P.nt)), badgeOf(P.nt).classList.contains('mo-n')], [[[100, 'opacity']], true]);
        document.getAnimations().forEach(a => a.finish());
        M.reduced(true);
        asks(2);
        await until(() => badgeOf(P.nt) && badgeOf(P.nt).textContent === String((+had || 0) + 2));
        check('under reduced motion the number changes with no animation, nowhere on the rail', [badgeOf(P.nt).getAnimations().length, $all('#wsnav .rail *').filter(e => e.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)).length], [0, 0]);
        M.reduced(false);
        CB.inventory.addSource('mo-asks', () => ({ asks: [] }));
        await until(() => !had ? !badgeOf(P.nt) : badgeOf(P.nt) && badgeOf(P.nt).textContent === had);
        const ghost = av(P.nt).querySelector('.av-badge.mo-ghost');
        check(had ? 'its number goes back' : 'a badge that goes shrinks out as an inert ghost, the avatar holding no live badge at once', had ? badgeOf(P.nt).textContent : [!!ghost && ghost.inert, ghost && ghost.getAttribute('aria-hidden'), !!badgeOf(P.nt)], had ? had : [true, 'true', false]);
        document.getAnimations().forEach(a => a.finish());
        M.reduced(null);
      }
      // the owner's rail: every avatar carries its state on one badge, picked by urgency, the selected
      // one's too (r16 4b: its ring is inside the tile, under the badge), and says it in words too
      {
        const now = new Date().toISOString(), badge = (st, extra = {}) => {
          const box = document.createElement('span');
          box.innerHTML = CB.rail.badgeOf({ path: '/t/x', key: 'T-1', state: st, since: now, lastActivity: now, ...extra }, extra.sel || '');
          const b = box.firstElementChild;
          return b ? [b.className, b.dataset.dot || '', b.textContent] : null;
        };
        const TABLE = [
          ['asks: the orange count, whatever the state', badge('work', { askCount: 2 }), ['av-badge', '', '2']],
          ['stopped: a red "!", not colour alone', badge('fail'), ['av-badge av-stop', '', '!']],
          ['working: the blue dot', badge('work'), ['av-dot', 'work', '']],
          ['finished: the tick', badge('done'), ['av-done', '', '✓']],
          ['your turn with no ask: the orange dot', badge('you'), ['av-dot', 'you', '']],
          ['idle: none', badge('idle'), null],
          ['blocked: none', badge('wait'), null],
          ['parked (set aside): none, a stopped one\'s too', steputil.isParked({ state: 'fail', parked: true }) && badge('fail', { parked: true }), null],
          ['the selected one (r16 4b): its badge too', badge('you', { askCount: 1, sel: '/t/x' }), ['av-badge', '', '1']],
        ];
        for (const [label, got, want] of TABLE) check('rail badge, ' + label, got, want);
        const shownAvs = $all('#wsnav .rail .rail-sec:not([data-kind="parked"]) .av[data-path]');
        const ring = a => { const s = getComputedStyle(a); return [s.borderTopWidth, s.boxShadow]; };
        check('the selected avatar (r16 4b): no border, a 1.5px ring of the selection\'s bright neutral inside the tile; the rest no border and no ring',
          [ring(av(P.a12)), shownAvs.filter(a => a !== av(P.a12)).map(ring)],
          [['0px', 'rgb(237, 237, 237) 0px 0px 0px 1.5px inset'], shownAvs.filter(a => a !== av(P.a12)).map(() => ['0px', 'none'])]);
        // r16 4b: on the selected tile the badge is whole, opaque and on top of the ring and the fill,
        // with the keyboard's focus ring too, and the tile is no bigger than an unselected one
        {
          const selA = av(P.a12), other = shownAvs.find(a => a !== selA), sb = selA.querySelector('.av-badge, .av-dot, .av-done');
          const onTop = () => { const r = sb.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === sb || sb.contains(hit)); };
          const size = a => { const r = a.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
          check('r16 4b: the selected tile keeps its badge, under the badge\'s centre is the badge, it is fully opaque, and the tile is an unselected one\'s size',
            [!!sb, !!sb && onTop(), sb && getComputedStyle(sb).opacity, size(selA)], [true, true, '1', size(other)]);
          const corner = () => { if (!sb) return null; const t = selA.getBoundingClientRect(), r = sb.getBoundingClientRect(); return [Math.round(t.right - (r.left + r.width / 2)), Math.round(r.top + r.height / 2 - t.top)]; };
          check('r16b: the selected tile\'s ask badge sits on its corner point (2px in from the top right, where the rounded corner turns), as on any tile',
            [sb && sb.className, corner(), !!sb && corner().join() === (() => { const ob = other.querySelector('.av-badge, .av-dot, .av-done'); if (!ob) return sb && corner().join(); const t = other.getBoundingClientRect(), r = ob.getBoundingClientRect(); return [Math.round(t.right - (r.left + r.width / 2)), Math.round(r.top + r.height / 2 - t.top)].join(); })()],
            ['av-badge', [2, 2], true]);
          selA.focus();
          const after = getComputedStyle(selA, '::after');
          check('r16 4b: focused from the keyboard it shows a ring outside the tile, apart from the selection\'s inside, and the badge stays on top of it',
            [selA.matches(':focus-visible'), getComputedStyle(selA).outlineStyle, after.borderTopStyle, parseFloat(after.borderTopWidth) >= 1, after.inset, !!sb && onTop()], [true, 'none', 'solid', true, '-5px', true]);
          selA.blur();
        }
        check('each avatar says its state in words, the selected one too', [/, \S/.test(av(P.a12).getAttribute('aria-label')), shownAvs.every(a => /, \S+/.test(a.getAttribute('aria-label')))], [true, true]);
        CB.motion.reduced(false);
        CB.ws.open(P.web);
        await until(() => av(P.web) && av(P.web).getAttribute('aria-current') === 'page');
        const tints = a => a.getAnimations().filter(x => 'boxShadow' in x.effect.getKeyframes()[0]).map(x => [Math.round(x.effect.getTiming().duration), x.effect.getKeyframes()[0].boxShadow]);
        check('the selection\'s ring goes to a new avatar with a fade over --motion-fast, from none to it and from it to none, not a jump',
          [tints(av(P.web)), tints(av(P.a12))], [[[120, 'none']], [[120, 'rgb(237, 237, 237) 0px 0px 0px 1.5px inset']]]);
        document.getAnimations().forEach(x => { if (x.effect.getTiming().iterations !== Infinity) x.finish(); });
        await sleep(0);
        CB.motion.reduced(null);
        CB.ws.open(P.a12);
        await until(() => av(P.a12) && av(P.a12).getAttribute('aria-current') === 'page');
        await sleep(100);
        const dot = $1('#wsnav .rail .av-dot[data-dot="work"]');
        const pulseRule = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch { return []; } })
          .filter(r => r.media && /no-preference/.test(r.media.mediaText)).flatMap(r => [...r.cssRules]).find(r => /\.av-dot\[data-dot="work"\]/.test(r.selectorText || ''));
        check('the working dot pulses at the one pulse (--motion-pulse, Z8-07) only where motion is allowed: static under reduced motion',
          [pulseRule ? /var\(--motion-pulse\)/.test(pulseRule.cssText) : null, dot ? dot.getAnimations().length : 'no working avatar'], [true, dot ? 0 : 'no working avatar']);
      }
      check('the anvil carries the Needs you count, and no badge of the rail is cut: the anvil\'s at the head, the avatars\'', [!!$1('#wsnav .rail .rail-home .av-badge'), badgesSeen() >= 2, cutBadges()], [true, true, []]);
      // dimmed is a parked avatar's fill at 70%, its digits at full strength (help T6, G-22)
      const dimmed = a => { const m = getComputedStyle(a).backgroundColor.match(/\/\s*([\d.]+)\)|rgba\([^)]*,\s*([\d.]+)\)/); return !!m && +(m[1] || m[2]) < 1 && getComputedStyle(a).opacity === '1'; };
      check('Parked is a section like the others, with its label on a spine and its avatars dimmed; one parked workspace is no fold, and no bare count is left',
        [parkedSec().querySelector('.rail-lab').textContent, parkedSec().classList.contains('spine'), parkedSec().classList.contains('folded'), dimmed(parkedSec().querySelector('.av')), +getComputedStyle(av(P.a12)).opacity, $all('#wsnav .rail-parked, #wsnav .rail-parkedlist').length],
        ['Parked', true, false, true, 1, 0]);

      const g1 = CB.ws.groups.create({ name: 'Exports', color: 'green' }, [P.a12]);
      const g2 = CB.ws.groups.create({ name: 'Docs', color: 'blue' }, [P.nt, P.web]);
      await until(() => $all('#wsnav .rail .rail-lab').length >= 2);
      check('with groups on their spines no badge is cut, the first group\'s at the top of the list either', [badgesSeen() >= 2, cutBadges()], [true, []]);
      check('a group shows its name beside its avatars, on a spine by default, its line no colour of its own (r10)', [$all('#wsnav .rail .rail-lab').map(g => g.textContent).slice(0, 2), rail().dataset.labels, !!$1(`#wsnav .rail-sec[data-grp="${g1}"]`).style.getPropertyValue('--spine')], [['Exports', 'Docs'], 'spine', false]);
      CB.ws.groups.setShort(g2, 'dx');
      await until(() => $all('#wsnav .rail .rail-lab').some(g => g.textContent === 'dx'));
      check('a group keeps the short label set for it', $all('#wsnav .rail .rail-lab').map(g => g.textContent).slice(0, 2), ['Exports', 'dx']);

      CB.prefs.set('ui.railFoldShow', 1);
      CB.rail.fit(1);
      // r16: the fold's tile is an avatar's size, so a group of two folded to one avatar and the tile
      // takes the room it took open: past what fits it stays open, and folds from its label
      check('past what fits, a group of two stays open: folded it would take the same room', !!$1('#wsnav .rail-fold'), false);
      $1(`#wsnav .rail-sec[data-grp="${g2}"] .rail-lab`).click();
      await until(() => !!$1('#wsnav .rail-fold'));
      const chip = $1(`#wsnav .rail-sec[data-grp="${g2}"] .rail-fold`);
      const entries = paths => paths.map(p => ({ path: p, tone: wsjumputil.stepOf(CB.inventory.get(p)).tone, since: CB.inventory.get(p).since }));
      const lead2 = railfoldutil.lead(entries([P.nt, P.web]), P.a12, CB.ws.recentAll()).path, rest2 = lead2 === P.nt ? P.web : P.nt;
      check('folded, the group you are not in shows its lead avatar and a tile with a dot for each workspace it hides, in its tone; the count is in its label only',
        [avatars(), chip && chip.dataset.fold, chip && [...chip.querySelectorAll('i')].map(i => i.dataset.tone), chip && chip.textContent, chip && chip.getAttribute('aria-label'), chip && chip.hasAttribute('title')],
        [['ACME-12', name(lead2)], 'dots', [wsjumputil.stepOf(CB.inventory.get(rest2)).tone], '', '1 more in Docs. Click to unfold', false]);
      settleDraws();
      check('a section of one workspace never folds', [!!$1(`#wsnav .rail-sec[data-grp="${g1}"] .rail-fold`), $1(`#wsnav .rail-sec[data-grp="${g1}"]`).classList.contains('folded')], [false, false]);
      check('nor is a badge cut while a section is folded', cutBadges(), []);
      CB.prefs.set('ui.railLabels', 'two');
      await until(() => rail().dataset.labels === 'two');
      check('nor with two-line labels over the groups', [badgesSeen() >= 2, cutBadges()], [true, []]);
      const offCentre = () => { const r = rail().getBoundingClientRect(), mid = r.left + r.width / 2; return [...new Set($all('#wsnav .rail > .rail-home, #wsnav .rail > .rail-new, #wsnav .rail .av[data-path]').map(n => { const b = n.getBoundingClientRect(); return Math.round(b.left + b.width / 2 - mid); }))]; };
      check('with two-line labels the anvil, the + and the avatars sit centred in the rail (Z4-17)', offCentre(), [0]);
      CB.prefs.set('ui.railLabels', 'spine');
      await until(() => rail().dataset.labels === 'spine' && !!$1('#wsnav .rail-fold'));
      $1(`#wsnav .rail-sec[data-grp="${g2}"] .rail-fold`).click();
      await until(() => avatars().includes('web'));
      check('a click on its tile opens it and folds the others but the one you are in', [avatars().sort(), !!$1(`#wsnav .rail-sec[data-grp="${g1}"] .rail-fold`)], [['ACME-12', 'nt-tidy-docs', 'web'], false]);
      CB.ws.groups.setPinned(g2, true);
      CB.rail.open('');
      await until(() => avatars().length === 3);
      check('a pinned group never folds', avatars().sort(), ['ACME-12', 'nt-tidy-docs', 'web']);
      CB.ws.groups.setPinned(g2, false);
      CB.rail.fit(0);

      dragTo(av(P.web), $1(`#wsnav .rail-sec[data-grp="${g1}"] .rail-lab`));
      await until(() => CB.ws.groups.list()[0].paths.length === 2);
      check('dragging an avatar onto another group moves it there', groupPaths(), [['Exports', ['ACME-12', 'web']], ['Docs', ['nt-tidy-docs']]]);
      // r10b: placing an avatar by hand is a setting, off by default: no Move rows, no drop between avatars
      const handRows = p => CB.shell.menus.items('item', p, av(p)).filter(i => i && /^Move (up|down)$/.test(i.label || '')).length;
      const offPaths = JSON.stringify(groupPaths());
      const refused = dragTo(av(P.web), av(P.a12));
      check('r10b: with Arrange avatars by hand off (the default) a rail avatar has no Move rows, and the rail refuses a drop on its neighbour (drag over and drop not taken), which moves nothing',
        [CB.prefs.get('ui.railByHand', false), handRows(P.web), handRows(P.a12), refused, JSON.stringify(groupPaths()) === offPaths, (settingsutil.ROWS.find(r => r.key === 'ui.railByHand') || {}).def], [false, 0, 0, [false, false], true, false]);
      CB.prefs.set('ui.railByHand', true);
      const taken = dragTo(av(P.web), av(P.a12));
      check('r10b: the same drag with the setting on is taken', taken, [true, true]);
      await until(() => CB.ws.groups.list()[0].paths[0] === P.web);
      check('dropping it on an avatar puts it before that one', groupPaths()[0], ['Exports', ['web', 'ACME-12']]);

      // ---- the selection: the selected avatar's own ring (r16 4b: inside the tile), within its slot; no bar at the rail's edge
      const selAv = $1('#wsnav .rail .av[aria-current="page"]');
      const boxOf = el => el.getBoundingClientRect(), apart = (x, y) => x.right <= y.left || y.right <= x.left || x.bottom <= y.top || y.bottom <= x.top;
      const railAvs = $all('#wsnav .rail .av'), selAt = railAvs.indexOf(selAv), me = boxOf(selAv);
      const raised = { left: me.left - 1, top: me.top - 1, right: me.right + 1, bottom: me.bottom + 1 };
      const nextTo = [railAvs[selAt - 1], railAvs[selAt + 1]].filter(Boolean).map(boxOf);
      const sheetRules = [], walkRules = l => { for (const r of l) { if (r.selectorText) sheetRules.push(r.selectorText); if (r.cssRules) walkRules(r.cssRules); } };
      for (const sh of document.styleSheets) { try { walkRules(sh.cssRules); } catch { /* a sheet of another origin */ } }
      const neutral = ['rgb(255, 152, 0)', 'rgb(245, 81, 81)', 'rgb(76, 175, 80)', 'rgb(79, 195, 247)'];
      const ringColour = el => (getComputedStyle(el).boxShadow.match(/^rgb\([^)]*\)/) || [''])[0];
      check('the selected avatar\'s ring is the one mark: neutral, inside its 40px slot; no bar element on the rail, beside an avatar or a label, and no rule for one',
        [!!selAv, ringColour(selAv), neutral.includes(ringColour(selAv)), nextTo.length > 0 && nextTo.every(o => apart(raised, o)),
          $all('#wsnav .rail .av-sel, #wsnav .rail [data-sel], #wsnav .rail .av-tab').length, sheetRules.filter(t => /\.av-sel\b|rail-fold\[data-sel\]/.test(t)), [...document.styleSheets].some(sh => { try { return [...sh.cssRules].some(r => /--sel-reach/.test(r.cssText)); } catch { return false; } })],
        [true, 'rgb(237, 237, 237)', false, true, 0, [], false]);
      const tileNow = CB.rail.tileHTML({ id: 'g', name: 'G' }, [{ path: 'x', key: 'X-1', asks: [] }], 'count');
      check('a fold tile carries no selection: no bar, no data-sel', [/data-sel/.test(tileNow), /av-sel/.test(tileNow)], [false, false]);

      // ---- the preview
      const answers = [];
      CB.asks.answer = async req => { answers.push(req); return { status: 'delivered' }; };
      av(P.a12).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => !!pop());
      const cardChip = () => { const c = pop().querySelector(':scope > .sc'); return c ? [c.dataset.tone, c.classList.contains('full'), Math.abs(c.getBoundingClientRect().width - pop().clientWidth) <= 2] : []; };
      check('hovering an avatar shows the compact card: key, lane and step word, title, the chip as a full-width row, its actions; no avatar, live line, step pill or second Decide',
        [pop().dataset.card, pop().querySelector('.rpv-key').textContent, $all('.hovcard .rpv-segs i').length > 0, !!pop().querySelector('.rpv-step').textContent, !!pop().querySelector('.rpv-sub').textContent, cardChip(), $all('.hovcard .rpv-live, .hovcard .rpv-answer, .hovcard .rpv-stage, .hovcard .step-pill, .hovcard .av, .hovcard .rpv-acty, .hovcard .rpv-meta').length, !pop().querySelector('.rpv-hint')],
        ['compact', 'ACME-12', true, true, true, ['you', true, true], 0, true]);
      check('the card\'s chip is the header\'s: same state, word and action', [pop().querySelector('.sc').dataset.chip, pop().querySelector('.sc .cw').textContent, (pop().querySelector('.sc .cseg') || { textContent: '' }).textContent], (c => [c.state, c.word, c.action ? c.action.label : ''])(CB.crew.cardChip(P.a12)));
      check('the card of the workspace that already shows: its chip\'s action, Open beside in its place, off, saying why, and Clean up (w127b)', [CB.ws.current() === P.a12, $all('.hovcard .rpv-acts button').map(b => [b.textContent || b.title, b.disabled, b.disabled ? b.title : ''])],
        [true, [['Open beside', true, 'It is the workspace on screen'], ['Clean up…', false, '']]]);
      check('W117b K5: the hover card\'s title, too long for it, is cut where a word ends',
        await WORDCUT.fill(pop(), pop().querySelector('.rpv-sub'), 'Remind customers of overdue invoices by email before the statement closes for the month'), { wclip: true, mid: [], cut: true });
      CB.prefs.set('ui.hoverCard', 'detailed');
      CB.railPreview.hide();
      av(P.a12).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => !!pop() && pop().dataset.card === 'detailed');
      check('Hover card: Detailed adds the recent activity and the PR and CI chips under the same chip row', [$all('.hovcard .rpv-acty .rpv-ev').length > 0, $all('.hovcard .rpv-meta .rpv-m').length, pop().querySelector('.rpv-ci').textContent, cardChip()[0]], [true, 3, 'CI —', 'you']);
      {
        // the card's grey words read at 4.5:1 or more on the card (L-11)
        const rgb = c => { const n = (c.match(/[\d.]+/g) || []).map(Number); return c.startsWith('color(') ? n.map((v, k) => (k < 3 ? v * 255 : v)) : n; };
        const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, k) => t + v * [0.2126, 0.7152, 0.0722][k], 0);
        const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 3 || (c.length === 4 && c[3] > 0.9)) return c; } return [0, 0, 0]; };
        const ratio = el => { const x = lum(rgb(getComputedStyle(el).color)), y = lum(bgOf(el)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
        const low = $all('.hovcard [class^="rpv-"], .hovcard [class*=" rpv-"]').filter(el => el.getClientRects().length && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && ratio(el) < 4.5)
          .map(el => `${el.className} ${ratio(el).toFixed(2)}`);
        check('the hover card\'s grey words read at 4.5:1 or more (L-11)', low, []);
      }
      CB.prefs.set('ui.hoverCard', 'compact');

      av(P.nt).focus();
      key(av(P.nt), ' ');
      await until(() => pop() && pop().dataset.path === P.nt);
      check('Space on a focused avatar shows its preview', pop().querySelector('.rpv-key').textContent, 'nt-tidy-docs');
      key(av(P.nt), 'Escape');
      key(av(P.web), 'Enter');
      await until(() => S.pid === 'web');
      check('Enter on a focused avatar opens it', CB.ws.current(), P.web);

      // ---- cards beside their anchors, the chip's peek, the label's click, the order in a section
      const box = n => n.getBoundingClientRect();
      const over = n => n.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      const pointAt = (x, y) => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
      const beside = (card, anchor) => [Math.round(box(card).left - box(anchor).right), Math.round(box(card).top - box(anchor).top)];
      const lab = id => $1(`#wsnav .rail-sec[data-grp="${id}"] .rail-lab`);
      const chipOf = id => $1(`#wsnav .rail-sec[data-grp="${id}"] .rail-fold`);
      { // ---- Hover: a regular hover (hovercards.js); no group card on a label or a section head
        const frame = () => new Promise(r => requestAnimationFrame(() => r()));
        const mid = n => ({ x: box(n).left + box(n).width / 2, y: box(n).top + box(n).height / 2 });
        const onto = n => { const m = mid(n); over(n); pointAt(m.x, m.y); };
        const openOn = async n => { CB.hoverCards.closeAll(); onto(n); await until(() => !!pop() && pop().dataset.path === n.dataset.path); };
        await openOn(av(P.a12));
        const besideA12 = beside($1('#hov1'), av(P.a12));
        pointAt(box(av(P.a12)).right + 4, box(av(P.a12)).top + 20);
        const onWay = CB.hoverCards.shown();
        pointAt(box($1('#hov1')).left + 40, box($1('#hov1')).bottom - 20);
        check('Hover: the card sits beside its avatar and stays while the pointer goes straight into it and is on it',
          [besideA12, onWay, CB.hoverCards.shown(), av(P.a12).hasAttribute('data-hov-open')], [[8, 0], P.a12, P.a12, true]);

        const a = () => box(av(P.a12)), w = () => box(av(P.web));
        const between = () => (a().bottom <= w().top ? (a().bottom + w().top) / 2 : (w().bottom + a().top) / 2);
        const leaves = [];
        for (const [where, to] of [['empty rail space', () => ({ x: box($1('#wsnav .rail')).left + 2, y: a().top + 16 })], ['the gap to the next avatar', () => ({ x: a().left + 16, y: between() })]]) {
          await openOn(av(P.a12));
          const p = to();
          pointAt(p.x, p.y);
          await frame();
          leaves.push([where, CB.hoverCards.shown(), !!$1('.hovcard:not(.hidden) .rpv')]);
        }
        check('Hover: off the avatar to empty rail space or to the gap to the next avatar, its card closes within a frame',
          leaves, [['empty rail space', '', false], ['the gap to the next avatar', '', false]]);

        const swaps = [];
        for (const via of ['straight', 'through the gap']) {
          await openOn(av(P.a12));
          if (via !== 'straight') pointAt(a().left + 16, between());
          onto(av(P.web));
          swaps.push([via, CB.hoverCards.shown(), !!pop() && pop().dataset.path]);
        }
        check('Hover: on to the next avatar its card shows at once, with no gap, straight or through the gap between them',
          swaps, [['straight', P.web, P.web], ['through the gap', P.web, P.web]]);

        await openOn(av(P.a12));
        key(document.body, 'Escape');
        const afterEsc = CB.hoverCards.shown();
        await openOn(av(P.a12));
        $1('#editor, #tabview, main, body').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        check('Hover: Esc and a press outside close the card', [afterEsc, CB.hoverCards.shown()], ['', '']);

        onto(lab(g1));
        await sleep(1000);
        const tipShown = $1('#pop:not(.hidden)');
        check('Hover: a second on a group label shows no card but the app tooltip, no native title, summing the group up as its aria-label does (Z4-19)',
          [$all('.hovcard:not(.hidden)').length, lab(g1).hasAttribute('title'), tipShown && tipShown.textContent, lab(g1).getAttribute('aria-label')],
          [0, false, 'Exports · 2 workspaces · 2 need you', 'Exports · 2 workspaces · 2 need you. Fold this section']);
        CB.shell.pop.hide();
        CB.ws.setGroupBy('epic');
        const unfold = CB.wsTree.folded();
        if (unfold) CB.wsTree.toggle();
        await until(() => !!$1('#wsnav .wn-shead[draggable="true"]'));
        const head = $1('#wsnav .wn-shead[draggable="true"]');
        onto(head);
        await sleep(1000);
        check('Hover: a second on an epic head in the Tree shows no card, its title and aria-label sum the epic up',
          [$all('.hovcard:not(.hidden)').length, head.title.split('\n')[0], head.getAttribute('aria-label') === head.title, head.hasAttribute('data-epic-card')],
          [0, 'Epic ACME-1: Data portability · 1 workspace · 1 needs you', true, false]);
        if (unfold) CB.wsTree.toggle();
        CB.ws.setGroupBy('groups');
        await until(() => !!lab(g1));
        await openOn(av(P.nt));
        pointAt(box($1('#hov1')).left + 40, box($1('#hov1')).top + 20);
        const open = $1('.hovcard [data-rpv="open"]'), toWas = CB.direct.toWorkspace, went = [];
        CB.direct.toWorkspace = p => { went.push(p); };
        try { if (open) open.click(); } finally { CB.direct.toWorkspace = toWas; }
        check('Hover: the card\'s Open, the pointer moved into the card, opens its workspace and closes the card', [!!open, went, CB.hoverCards.shown()], [true, [P.nt], '']);
      }
      { // W65 (b8deep r23): the card fades and settles in, glides to the next avatar with its height easing, and fades away
        const durs = el => el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration);
        const kf = el => el.getAnimations().map(x => x.effect.getKeyframes()[0]);
        const endAll = () => { for (const x of document.getAnimations()) if (x.effect.getTiming().iterations !== Infinity) x.finish(); };
        const hov = $1('#hov1'), seen = [], copies = [];
        const mo = new MutationObserver(recs => {
          for (const r of recs) {
            if (r.target === hov && r.addedNodes.length) {
              const it = { path: hov.querySelector('.rpv') && hov.querySelector('.rpv').dataset.path, durs: durs(hov), kf: kf(hov), inner: durs(hov.firstElementChild) };
              it.frames = framesOf(hov, () => getComputedStyle(hov).opacity, () => Math.round(hov.getBoundingClientRect().top));
              seen.push(it);
            }
            for (const n of r.addedNodes) if (n.nodeType === 1 && n.classList.contains('mo-copy')) { const c = { inert: n.inert, hov: n.classList.contains('hovcard'), id: n.id, durs: durs(n) }; [c.frames] = framesOf(n, () => getComputedStyle(n).opacity); copies.push(c); }
          }
        });
        endAll();
        CB.motion.reduced(false);
        try {
          mo.observe(hov, { childList: true });
          mo.observe(document.body, { childList: true });
          pointAt(box(av(P.a12)).right - 4, box(av(P.a12)).top + 16);
          over(av(P.a12));
          await until(() => !!pop());
          endAll();
          const at = box(hov);
          over(av(P.web));
          pointAt(box(av(P.web)).right - 4, box(av(P.web)).top + 16);
          await until(() => pop() && pop().dataset.path === P.web);
          const moved = Math.round(box(av(P.web)).top - box(av(P.a12)).top), switchCopies = copies.length;
          endAll();
          pointAt(innerWidth - 5, innerHeight - 5);
          await until(() => !pop());
          endAll();
          const [opened, glided] = seen.filter(x => x.path);
          check('W65: the card opens fading in and settling (--motion-fast, no slide or size of its own)',
            [opened.path, opened.durs, opened.kf.map(k => [String(k.opacity), k.translate])], [P.a12, [120], [['0', '0px -4px']]]);
          check('W65: on to the next avatar it glides from where it was (--motion-size, as far as the avatars are apart), clipped, any change of height easing from the one it had, its content coming in (--motion-fade), and nothing fades out',
            [glided.path, glided.durs, (glided.kf[0] || {}).translate === `0px ${-moved}px` || (glided.kf[0] || {}).translate === `0px ${Math.round(at.top - box(hov).top)}px`, (glided.kf[0] || {}).overflow, !!glided.kf[0] && (!('height' in glided.kf[0]) || Math.abs(parseFloat(glided.kf[0].height) - at.height) < 0.01), glided.inner, switchCopies],
            [P.web, [170], true, 'clip', true, [100], 0]);
          check('W65-6 r26 frames: the card fades in over several frames, glides to the next avatar over several, and fades away over several (one frame each before r23)',
            [opened.frames[0] >= 5, glided.frames[1] >= 6, (copies[0] || {}).frames >= 5], [true, true, true]);
          copies.forEach(c => delete c.frames);
          check('W65: let go, it fades away as a copy no one can click or find as a card (--motion-fast)', [copies.length, copies.map(c => [c.inert, c.hov, c.id, c.durs])], [1, [[true, false, '', [120]]]]);
        } finally { mo.disconnect(); CB.motion.reduced(null); }
      }

      { // W65-6 (r20fable): let go, the card leaves as it came, its enter played backwards: at each
        // moment of the leave it is as far gone as the enter was that long before its end
        const endAll = () => { for (const x of document.getAnimations()) if (x.effect.getTiming().iterations !== Infinity) x.finish(); };
        const hov = $1('#hov1'), opacity = el => Math.round(+getComputedStyle(el).opacity * 100) / 100;
        const own = el => el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition));
        let copy = null, fade = null;
        const mo = new MutationObserver(recs => { for (const r of recs) for (const n of r.addedNodes) if (!copy && n.nodeType === 1 && n.classList.contains('mo-copy')) { copy = n; [fade] = own(n); if (fade) fade.pause(); } });
        endAll();
        CB.motion.reduced(false);
        try {
          mo.observe(document.body, { childList: true });
          pointAt(box(av(P.a12)).right - 4, box(av(P.a12)).top + 16);
          over(av(P.a12));
          await until(() => !!pop());
          const [enter] = own(hov), T = enter.effect.getTiming().duration, at = [0.2, 0.4, 0.6, 0.8].map(f => Math.round(T * f));
          enter.pause();
          const came = at.map(t => { enter.currentTime = t; return opacity(hov); });
          endAll();
          pointAt(innerWidth - 5, innerHeight - 5);
          await until(() => !pop() && !!copy);
          const went = at.map(t => { fade.currentTime = T - t; return opacity(copy); }), long = fade.effect.getTiming().duration;
          const leaveFrames = framesOf(copy, () => getComputedStyle(copy).opacity)[0];
          endAll();
          check('W65-6: let go, the card leaves over as long as it came in, and at each moment as far gone as its enter was that long before the end (0.2 to 0.8 of the way: the same opacities), over several frames',
            [long === T, went, went[0] < came[3], leaveFrames >= 5], [true, came, true, true]);
        } finally { mo.disconnect(); CB.motion.reduced(null); }
      }

      // Exports holds web (the current one) and ACME-12, and both need you: folded, the current one leads
      CB.motion.reduced(false);
      const placesWas = Object.fromEntries($all('#wsnav .rail .av[data-path]').map(a => [a.dataset.path, Math.round(box(a).top)]));
      lab(g1).click();
      await until(() => !!chipOf(g1));
      {
        const ghost = $1(`#wsnav .rail-sec[data-grp="${g1}"] .rail-avs > .av.mo-ghost[data-path="${CSS.escape(P.a12)}"]`);
        const slides = $all('#wsnav .rail .av[data-path]:not(.mo-ghost)').filter(a => a.getAnimations().some(x => 'translate' in x.effect.getKeyframes()[0]));
        // r16: the tile is an avatar's size and takes the hidden one's slot, so a group of two folds in place
        const stay = $all('#wsnav .rail .av[data-path]:not(.mo-ghost)').filter(a => placesWas[a.dataset.path] != null);
        check('folding a section: the avatar it hides fades out as an inert ghost in that section, through every redraw the click makes, and what stays starts from its old place on the screen (MO-chrome-4)',
          [!!ghost && ghost.inert, ghost && ghost.getAnimations().some(x => String(x.effect.getKeyframes()[1].opacity) === '0'), stay.length >= 1, stay.every(a => Math.abs(Math.round(box(a).top) - placesWas[a.dataset.path]) <= 1)], [true, true, true, true]);
      }
      document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
      await sleep(0);
      CB.motion.reduced(null);
      check('a click on a group label folds it to its lead avatar and tile, kept for the next page; of the ones that need you the current one leads (selected, with its own badge: r16 4b), and the hidden ask is an orange dot',
        [avatars().filter(n => n !== 'nt-tidy-docs'), !!av(P.web).querySelector('.av-badge, .av-dot'), [...chipOf(g1).querySelectorAll('i')].map(i => [i.dataset.tone, getComputedStyle(i).backgroundColor]), chipOf(g1).getAttribute('aria-label'), CB.prefs.get('ui.railShut'), lab(g1).getAttribute('aria-expanded')],
        [['web'], true, [['you', 'rgb(255, 152, 0)']], '1 more in Exports, 1 needs you. Click to unfold', [g1], 'false']);
      { // hov2: the fold's tile shows the workspaces it hides in the one hover card (foldcard.js)
        const foldCard = () => $1('#hov1:not(.hidden) .fold-card');
        const midOf = n => ({ x: box(n).left + box(n).width / 2, y: box(n).top + box(n).height / 2 });
        const ontoTile = async () => {
          CB.hoverCards.closeAll();
          await sleep(500); // past hoverutil.WARM: a cold open
          const m = midOf(chipOf(g1)), t0 = performance.now();
          over(chipOf(g1)); pointAt(m.x, m.y);
          while (!foldCard() && performance.now() - t0 < 2000) await sleep(5);
          return performance.now() - t0;
        };
        const took = await ontoTile();
        const it = CB.inventory.get(P.a12), row = $1('#hov1 .fold-row');
        check('hov2: resting on a fold\'s tile shows its card within 200ms beside it: the count and section in its head, a row per hidden workspace with its dot, key, title and step pill',
          [took <= 200, $1('#hov1 .fold-head').textContent, $all('#hov1 .fold-row').map(r => [!!r.querySelector('.st[data-st]'), r.querySelector('.fold-name').textContent, r.querySelector('.fold-title').textContent, !!r.querySelector('.step-pill[data-tone]')]), beside($1('#hov1'), chipOf(g1)), CB.hoverCards.shown()],
          [true, '1 more in Exports', [[true, 'ACME-12', it.title, true]], [8, 0], 'fold ' + g1]);
        check('hov2: a row wears the clean-up broom when its workspace offers Clean Up… (D37)', !!row.parentElement.querySelector('.fold-clean'), !!CB.railPreview.cleanOf(P.a12));
        pointAt(box($1('#wsnav .rail')).left + 2, midOf(chipOf(g1)).y);
        await new Promise(r => requestAnimationFrame(() => r()));
        check('hov2: off the tile to empty rail space, its card closes within a frame', [CB.hoverCards.shown(), !!foldCard()], ['', false]);
        await ontoTile();
        pointAt(midOf($1('#hov1 .fold-row')).x, midOf($1('#hov1 .fold-row')).y);
        const toWas = CB.direct.toWorkspace, went = [];
        CB.direct.toWorkspace = p => { went.push(p); };
        try { $1('#hov1 .fold-row').click(); } finally { CB.direct.toWorkspace = toWas; }
        check('hov2: a click on a row, the pointer moved into the card, opens that workspace and closes the card', [went, CB.hoverCards.shown()], [[P.a12], '']);
        const many = Array.from({ length: 11 }, (_, i) => ({ ...it, path: '/fx/many-' + i, key: 'KEY-' + (i + 1) }));
        const box8 = document.createElement('div');
        box8.innerHTML = CB.foldCard.html({ name: 'Exports', items: many, how: 'dots' });
        check('hov2: a fold of 11 shows 8 rows, then +3 more', [box8.querySelectorAll('.fold-row').length, box8.querySelector('.fold-more').textContent], [8, '+3 more']);
      }

      // Settings › Layout › Folded sections, each applied live
      const tile = () => chipOf(g1);
      CB.prefs.set('ui.railFold', 'count');
      await until(() => tile() && tile().dataset.fold === 'count');
      check('Count shows the lead avatar and +N under it, an orange count beside it for the hidden asks', [avatars().filter(n => n !== 'nt-tidy-docs'), tile().firstChild.textContent, (tile().querySelector('.rail-fold-asks') || {}).textContent, getComputedStyle(tile().querySelector('.rail-fold-asks')).backgroundColor], [['web'], '+1', '1', 'rgb(255, 152, 0)']);
      CB.prefs.set('ui.railFold', 'pill');
      await until(() => tile() && tile().dataset.fold === 'pill');
      check('Pill shows one avatar and the +N pill, badged for the hidden asks', [avatars().filter(n => n !== 'nt-tidy-docs'), tile().firstChild.textContent, tile().classList.contains('rail-chip'), (tile().querySelector('.av-badge') || {}).textContent], [['web'], '+1', true, '1']);
      CB.prefs.set('ui.railFold', 'idle');
      await until(() => !tile());
      check('Idle only never hides one that needs you: both stay out and nothing is left to fold', [avatars().filter(n => n !== 'nt-tidy-docs').sort(), !!tile(), $1(`#wsnav .rail-sec[data-grp="${g1}"]`).classList.contains('folded')], [['ACME-12', 'web'], false, true]);
      const quiet = railfoldutil.split([{ path: 'a', tone: 'you' }, { path: 'b', tone: 'idle' }, { path: 'c', tone: 'work' }, { path: 'd', tone: 'done' }], CB.prefs.get('ui.railFold'));
      check('Idle only folds the idle and done ones', [quiet.shown.map(e => e.path), quiet.hidden.map(e => e.path)], [['a', 'c'], ['b', 'd']]);
      CB.prefs.set('ui.railFold', 'dots');
      await until(() => tile() && tile().dataset.fold === 'dots');
      check('the Layout page lists Folded sections with its four choices', [settingsutil.ROWS.filter(r => r.key === 'ui.railFold').map(r => [r.section, r.def, r.choices.map(c => c[1])])], [[['layout', 'dots', ['Dots', 'Count', 'Pill', 'Idle only']]]]);

      // every list of the cards: the status a pill in one right-hand column
      const edges = sel => $all(sel).map(n => [Math.round(box(n).right * 2) / 2, Math.round(box(n).height)]);
      const aligned = list => list.length > 0 && list.every(e => Math.abs(e[0] - list[0][0]) <= 1 && e[1] === list[0][1]);
      CB.hoverCards.closeAll();
      CB.railPreview.show(av(P.web), P.web, { pinned: true });
      check('the workspace card shows its status once, as the chip row, with no pill', [$all('#hov1 .rpv > .sc').map(n => n.dataset.tone), $all('#hov1 .rpv .step-pill').length], [['you'], 0]);
      CB.hoverCards.closeAll();

      await sleep(500);
      over(chipOf(g1));
      pointAt(box(chipOf(g1)).left + 4, box(chipOf(g1)).top + 4);
      await until(() => !!$1('#hov1:not(.hidden) .fold-card'));
      const foldShown = CB.hoverCards.shown();
      chipOf(g1).click();
      await until(() => avatars().includes('web') && !chipOf(g1));
      check('a click on the tile, its card open, unfolds the section and closes its card', [foldShown, CB.prefs.get('ui.railShut'), lab(g1).getAttribute('aria-expanded'), CB.hoverCards.shown()], ['fold ' + g1, [], 'true', '']);
      lab(g1).click();
      await until(() => !!chipOf(g1));
      lab(g1).click();
      await until(() => !chipOf(g1));
      check('a click on the label opens it again too', [avatars().filter(n => n !== 'nt-tidy-docs').sort(), CB.prefs.get('ui.railShut')], [['ACME-12', 'web'], []]);
      CB.prefs.set('ui.railFoldShow', 3);
      CB.rail.open('');

      const moves = p => CB.shell.menus.items('item', p, av(p)).filter(i => i && /^Move (up|down)$/.test(i.label || '')).map(i => [i.label, !!i.disabled]);
      check('the item menu of a rail avatar has Move up and Move down, off at the ends', [moves(P.web), moves(P.a12), moves(P.nt)], [[['Move up', true], ['Move down', false]], [['Move up', false], ['Move down', true]], []]);
      CB.rail.move(P.a12, -1);
      await until(() => CB.ws.groups.list()[0].paths[0] === P.a12);
      check('Move up puts it one place up in its group', groupPaths()[0], ['Exports', ['ACME-12', 'web']]);
      const dropLow = (from, to) => {
        const dt = new DataTransfer(), y = box(to).bottom - 2;
        from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
        const mark = to.classList.contains('drop-after');
        to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
        from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return mark;
      };
      const marked = dropLow(av(P.a12), av(P.web));
      await until(() => CB.ws.groups.list()[0].paths[0] === P.web);
      check('dropping it on the lower half of an avatar of its section puts it after that one, a line showing where', [marked, groupPaths()[0]], [true, ['Exports', ['web', 'ACME-12']]]);

      // ---- a real press inside a card: mousedown, mouseup, then the click
      const press = el => {
        for (const type of ['mousedown', 'mouseup']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
        const still = shown(el);
        if (still) el.click();
        return still;
      };
      over(av(P.a12));
      await until(() => !!pop() && pop().dataset.path === P.a12);
      CB.ws.open(P.nt);
      await until(() => CB.ws.current() === P.nt);
      over(av(P.a12));
      await until(() => !!pop() && pop().dataset.path === P.a12);
      const idStays = press($1('.hovcard [data-rpv="go"]'));
      await until(() => S.pid === 'acme-12');
      check('a press on the card\'s identity opens that workspace and closes the card', [idStays, CB.ws.current(), (CB.hoverCards.shown() ? 1 : 0)], [true, P.a12, 0]);
      CB.ws.open(P.nt);
      await until(() => CB.ws.current() === P.nt);
      over(av(P.a12));
      await until(() => !!pop() && pop().dataset.path === P.a12);
      const chipStays = press($1('.hovcard .sc'));
      await until(() => S.pid === 'acme-12');
      check('a press on the card\'s chip goes straight to that workspace and closes the card', [chipStays, CB.ws.current(), (CB.hoverCards.shown() ? 1 : 0)], [true, P.a12, 0]);
      over(av(P.a12));
      await until(() => !!pop());
      press(document.body);
      check('a press outside the card closes it', (CB.hoverCards.shown() ? 1 : 0), 0);
      const tipBtn = document.createElement('button');
      tipBtn.textContent = 'inside';
      CB.shell.pop.show(av(P.a12), tipBtn, { side: 'right', interactive: true });
      const popStays = press(tipBtn);
      press(document.body);
      check('an interactive popover keeps a press inside it and hides on a press outside', [popStays, shown($1('#pop'))], [true, false]);
      CB.inventory.activate(P.web);
      await until(() => S.pid === 'web');

      CB.prefs.set('rail.hover', 'peek');
      av(P.a12).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => $1('#wsnav').classList.contains('peek'));
      check('with rail.hover peek, hovering shows the Tree as an overlay instead', [$1('#wsnav').classList.contains('folded'), !!pop(), CB.railPreview.peeking()], [false, false, true]);
      $1('#wsnav').dispatchEvent(new MouseEvent('mouseleave'));
      await until(() => $1('#wsnav').classList.contains('folded'));
      check('leaving the overlay folds it back, the setting kept', [$1('#wsnav').classList.contains('peek'), localStorage.getItem('cb.ws.navShut'), CB.prefs.get('rail.hover')], [false, 'true', 'peek']);
      CB.prefs.set('rail.hover', 'preview');

      // ---- the Tree
      rail().querySelector('[data-rail="unfold"]').click();
      await until(() => !$1('#wsnav').classList.contains('folded') && $all('#wsnav .wn-row').length >= 3);
      check('the Tree cuts no badge either', [badgesSeen() >= 1, cutBadges()], [true, []]);
      check('» unfolds the rail into the Tree, its chips the Map\'s, Parked among them (W57-3)', [shown($1('#wsnav .wn-pane')), $all('#wsnav .wn-chip:not(:disabled)').map(c => c.dataset.chip)], [true, ['you', 'agents', 'parked']]);
      // the Tree's rows are the live ones: a row that leaves fades as a ghost (.mo-ghost) while motion is on
      const rows = () => $all('#wsnav .wn-row:not(.mo-ghost)').map(r => name(r.dataset.path));
      { // r13fable-1: chips past the pane's width wrap inside it, never drawn outside nor scrolled sideways
        const row = $1('#wsnav .wn-ctl .wn-chips'), pane = $1('#wsnav .wn-pane').getBoundingClientRect(), was = row.innerHTML;
        row.insertAdjacentHTML('beforeend', ['Stopped30', 'Blocked12', 'Idle2', 'Done4', 'Quiet17', 'Reviews9'].map(t => `<button class="wn-chip" data-probe>${t.replace(/\d+/, '')}<span>${t.replace(/\D+/, '')}</span></button>`).join(''));
        const chipsR = $all('#wsnav .wn-ctl .wn-chip').map(c => c.getBoundingClientRect());
        check('the Tree\'s chips wrap inside its pane: none past its edge, more than one line, nothing to scroll (r13fable-1)',
          [chipsR.every(r => r.left >= pane.left && r.right <= pane.right + 0.5), new Set(chipsR.map(r => Math.round(r.top))).size > 1, row.scrollWidth <= row.clientWidth + 1], [true, true, true]);
        row.innerHTML = was; }
      check('the Tree folds Parked into its own section with its keys', [rows().includes('ACME-14'), $1('#wsnav .wn-sec.parked .wn-sname').textContent, $1('#wsnav .wn-sec.parked .wn-stitle').textContent], [false, 'Parked 1', 'ACME-14']);
      const treeAll = () => +$1('#wsnav .wn-scopes .ws-scope[data-scope="all"] .ws-scount').textContent;
      check('the Tree\'s All counts its rows and its Parked fold, as the Map\'s All does (planner, r12)', [treeAll(), rows().length + 1], [4, 4]);
      $1('#wsnav .wn-chip[data-chip="agents"]').click();
      await until(() => rows().length === 1);
      check('the Agents chip keeps the workspaces an agent works in', [rows(), $1('#wsnav .wn-chip.on').dataset.chip], [['nt-tidy-docs'], 'agents']);
      $1('#wsnav .wn-chip[data-chip="agents"]').click();
      await until(() => rows().length > 1);
      check('the chip pressed again shows every workspace: there is no All chip, and one control row before the rows (G-28)', [CB.wsTree.chip(), $all('#wsnav .wn-chip.on').length, $all('#wsnav .wn-pane > *').filter(e => shown(e) && e.getBoundingClientRect().bottom <= $1('#wsnav .wn-body').getBoundingClientRect().top + 1).map(e => e.className)], ['all', 0, ['wn-head', 'wn-ctl']]);
      { // W65 (b8deep r23): a chip pressed or let go eases its colours over --motion-fade, drawn anew or toggled in place
        const durs = el => el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration);
        // the page runs under reduced motion, whose transitions are 0s: the chips' as they are otherwise
        const fades = c => c.getAnimations().filter(x => x instanceof CSSTransition && x.transitionProperty === 'background-color').map(x => x.effect.getTiming().duration);
        for (const x of document.getAnimations()) x.finish();
        CB.motion.reduced(false);
        const lift = document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '#wsnav .wn-chips > .wn-chip { transition-duration: 100ms !important; }' }));
        const seen = [], counted = [];
        const mo = new MutationObserver(() => { const c = $1('#wsnav .wn-chip[data-chip="agents"]'); if (c) { seen.push([c.classList.contains('on'), fades(c)]); counted.push(...framesOf(c, () => getComputedStyle(c).backgroundColor)); } });
        try {
          mo.observe($1('#wsnav .wn-chips'), { childList: true });
          $1('#wsnav .wn-chip[data-chip="agents"]').click();
          await until(() => rows().length === 1);
          $1('#wsnav .wn-chip[data-chip="agents"]').click();
          await until(() => rows().length > 1);
          for (const x of document.getAnimations()) x.finish();
        } finally { mo.disconnect(); CB.motion.reduced(null); lift.remove(); }
        const cs = getComputedStyle($1('#wsnav .wn-chip'));
        check('W65: the Tree\'s chip pressed and let go eases its background (--motion-fade, a transition, which the pressed look\'s !important does not override) as the row is drawn anew; one toggled in place has the same transition',
          [seen.slice(0, 2), ['background-color', 'color'].every(k => cs.transitionProperty.includes(k))], [[[true, [100]], [false, [100]]], true]);
        check('W65-6 r26 frames: the chip\'s background changes over several frames, pressed and let go (one frame before r23)', counted.slice(0, 2).map(n => n >= 5), [true, true]);
      }
      { // AX-02: a row focused, as after a dialog opened from its menu closes, shows its ✕ in room the
        // row keeps for it: its step left of the ✕ and whole, never drawn under it
        const r = $all('#wsnav .wn-row:not(.mo-ghost)').find(x => x.querySelector('.wn-step') && x.querySelector('.wn-step').textContent.trim());
        r.focus();
        frame();
        const step = r.querySelector('.wn-step'), x = r.querySelector('.wn-close'), s = step.getBoundingClientRect(), b = x.getBoundingClientRect();
        check('AX-02: a focused Tree row shows its ✕ beside its step, the step whole, not under the ✕',
          [document.activeElement === r, getComputedStyle(x).display, getComputedStyle(step).visibility, s.right <= b.left + 0.5, step.scrollWidth <= step.clientWidth + 1], [true, 'grid', 'visible', true, true]);
        // G-34: drawn 20px, the ✕ takes a 24px square of clicks: 11px left, right, above and below its middle are its own
        const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2, mine = (px, py) => { const el = document.elementFromPoint(px, py); return !!el && (el === x || x.contains(el)); };
        check('G-34: a Tree row\'s ✕, drawn 20px, takes clicks 11px left, right, above and below its middle',
          [Math.round(b.width), Math.round(b.height), mine(cx - 11, cy), mine(cx + 11, cy), mine(cx, cy - 11), mine(cx, cy + 11)], [20, 20, true, true, true, true]);
        r.blur();
      }
      $1('#wsnav .wn-sec.parked .wn-shead').click();
      await until(() => rows().includes('ACME-14'));
      check('a click on Parked unfolds its rows', rows().includes('ACME-14'), true);
      $1('#wsnav .wn-sec.parked .wn-shead').click();
      CB.ws.setScope('all');
      CB.inventory.hide(P.nt, true);
      await until(() => !!$1('#wsnav .wn-sec.hidden-sec'));
      check('under All, a workspace closed from the rail is listed under Hidden, out of its section', [$1('#wsnav .wn-sec.hidden-sec .wn-sname').textContent, $1('#wsnav .wn-sec.hidden-sec .wn-stitle').textContent, rows().includes('nt-tidy-docs')], ['Hidden 1', 'nt-tidy-docs', false]);
      CB.inventory.hide(P.nt, false);
      await until(() => !$1('#wsnav .wn-sec.hidden-sec'));
      CB.shell.tabs.show('board');
      await until(() => CB.shell.tabs.current() === 'board' && $1('#wsnav .wn-dash').classList.contains('active'));
      check('on a top tab the Tree stays, its Home row selected with the Needs you badge', [shown($1('#wsnav .wn-pane')), $1('#wsnav .wn-dash .ws-badge').textContent, $1('#dash').getBoundingClientRect().left >= $1('#wsnav').getBoundingClientRect().right - 1],
        [true, String(CB.shell.home.badge().n), true]);
      $1(`#wsnav .wn-row[data-path="${CSS.escape(P.web)}"]`).click();
      await until(() => S.pid === 'web' && !CB.dash.visible());
      check('one click on a Tree row leaves the top tab for its workspace', [CB.shell.tabs.current(), $1('#wsnav .wn-dash').classList.contains('active'), $all('#homeTabs .tab').length], ['', false, 0]);
      $1('#wsnav .wn-dash').click();
      await until(() => CB.shell.tabs.current() === 'board');
      check('the Tree\'s Home row brings back the top tab used last', CB.shell.tabs.current(), 'board');
      CB.ws.open(P.web);
      await until(() => S.pid === 'web' && !CB.dash.visible());
      CB.wsTree.toggle();
      await until(() => !!rail());

      // ---- Tab groups
      CB.ws.setNav('tabs');
      await until(() => shown($1('#wsbar')) && !!$1('#wsbar .ws-tab .ws-next'));
      const tab = p => $1(`#wsbar .ws-tab[data-ws="${CSS.escape(p)}"]`);
      const tabBox = p => tab(p).getBoundingClientRect(), barBox = $1('#wsbar').getBoundingClientRect();
      check('Tab groups cut no badge either', [badgesSeen() >= 1, cutBadges()], [true, []]);
      check('Tab groups: one-line tabs, the key then its step pill as the one badge, the sentence in its tooltip',
        [tab(P.a12).querySelector('.ws-name').textContent, tab(P.a12).querySelectorAll('.ws-ask-n, .ws-count').length, tab(P.a12).querySelector('.ws-next').textContent.replace(/\s+\d+\+?$/, ''), !!tab(P.a12).querySelector('.ws-next').title],
        ['ACME-12', 0, wsjumputil.stepOf(CB.inventory.get(P.a12)).word, true]);
      settleDraws();
      check('every tab has one height and sits inside the bar', [new Set([...document.querySelectorAll('#wsbar .ws-tabs .ws-tab')].map(t => Math.round(t.getBoundingClientRect().height))).size, tabBox(P.a12).top > barBox.top, tabBox(P.a12).bottom < barBox.bottom, getComputedStyle(tab(P.web)).borderRadius],
        [1, true, true, '6px']);
      {
        // a tab shows its ticket's title when it has no step pill (its step Idle): as ACME-12's would, its pill set aside
        const t = tab(P.a12), pill = t.querySelector('.ws-next'), after = pill.nextSibling;
        pill.remove();
        check('W117b K5: a tab\'s title, too long for it, is cut where a word ends',
          await WORDCUT.fill($1('#wsbar'), t.querySelector('.ws-title'), 'Remind customers of overdue invoices by email before the statement closes for the month'), { wclip: true, mid: [], cut: true });
        t.insertBefore(pill, after);
      }
      check('the strip has the parked count and the + ▾ New menu, no rail', [$1('#wsbar .ws-parked').textContent, shown($1('#wsnav'))], ['+1 parked', false]);
      const stripEl = $1('#wsbar .ws-tabs'), plus = $1('#wsbar .ws-more');
      stripEl.style.maxWidth = '150px'; stripEl.scrollLeft = 0;
      stripEl.dispatchEvent(new Event('scroll'));
      const hidTabs = $all('#wsbar .ws-tab[data-path]').filter(t => t.getBoundingClientRect().right > stripEl.getBoundingClientRect().right + 1);
      const hidAsks = hidTabs.reduce((n, t) => n + ((CB.inventory.get(t.dataset.path) || {}).askCount || 0), 0);
      check('Tab groups: the tabs the strip hides fold into a "+N" tab at its end, badged with their asks', [hidTabs.length > 0, shown(plus), plus.classList.contains('ws-plus'), plus.firstChild.textContent, (plus.querySelector('.ws-plus-n') || { textContent: '' }).textContent, plus.getBoundingClientRect().left >= stripEl.getBoundingClientRect().right - 1],
        [true, true, true, `+${hidTabs.length}`, hidAsks ? String(hidAsks) : '', true]);
      plus.click();
      await until(() => CB.wsJump.isOpen());
      check('and it opens the workspace jump', CB.wsJump.isOpen(), true);
      CB.wsJump.close();
      stripEl.style.maxWidth = ''; stripEl.dispatchEvent(new Event('scroll'));
      check('with room for every tab the "+N" tab goes', plus.classList.contains('ws-plus') && shown(plus), false);
      tab(P.a12).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => pop() && pop().dataset.path === P.a12);
      check('hovering a tab shows the same preview', pop().querySelector('.rpv-key').textContent, 'ACME-12');
      CB.railPreview.hide();
      const homeTab = () => $1('#wsbar .ws-dash');
      CB.shell.tabs.show('envs');
      await until(() => CB.shell.tabs.current() === 'envs' && homeTab().classList.contains('active'));
      check('Tab groups on a top tab: the strip stays, its Home tab selected with the Needs you badge', [shown($1('#wsbar')), homeTab().querySelector('.ws-badge').textContent, tab(P.a12).classList.contains('active')],
        [true, String(CB.shell.home.badge().n), false]);
      tab(P.a12).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      await until(() => S.pid === 'acme-12' && !CB.dash.visible());
      check('one click on a tab leaves the top tab for it, the top tabs hidden', [CB.shell.tabs.current(), homeTab().classList.contains('active'), $all('#homeTabs .tab').length], ['', false, 0]);
      homeTab().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await until(() => CB.shell.tabs.current() === 'envs');
      check('the strip\'s Home tab brings back the top tab used last', CB.shell.tabs.current(), 'envs');
      CB.ws.open(P.web);
      await until(() => S.pid === 'web' && !CB.dash.visible());

      // ---- One tree
      CB.ws.setNav('one');
      await until(() => !!CB.oneTree.placed() && shown($1('#wsnav')));
      const slot = $1('#wsnav .one-slot');
      check('One tree: the Tree unfolded, the current row unfolding its Project | Changes tabs and the left slot', [$1('#wsnav').classList.contains('folded'), slot.previousElementSibling.dataset.path, $all('.one-slot .one-tab').map(b => b.textContent), slot.contains($1('#sidebar')), shown($1('#wsbar'))],
        [false, P.web, ['Project', 'Changes'], true, false]);
      check('the left strip\'s Project and Changes hide; the inner tree is capped', [shown($1('#toolstrip [data-view="project"]')), $1('#sidebar').getBoundingClientRect().height <= innerHeight * 0.46], [false, true]);
      check('one row of Project | Changes tabs: the left pane head keeps none of its own', shown($1('#lpTabs')), false);
      check('the Tree\'s row is the root: no Files head, no project button and no root row under it', [shown($1('#lpHead')), shown($1('#projBtn')), $all('#tree .trow.root.open').filter(shown).length], [false, false, 0]);
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12' && CB.oneTree.placed() && $1('.one-slot').previousElementSibling.dataset.path === P.a12);
      check('switching workspaces moves the left slot under the new row', $1('.one-slot').previousElementSibling.dataset.path, P.a12);
      CB.shell.tabs.show('stats');
      await until(() => CB.shell.tabs.current() === 'stats');
      check('One tree on a top tab: the tree stays, no row unfolds its left slot', [shown($1('#wsnav .wn-body')), shown($1('.one-slot')), $1('#wsnav .wn-dash').classList.contains('active')], [true, false, true]);
      CB.ws.open(P.a12);
      await until(() => !CB.dash.visible() && shown($1('.one-slot')));
      CB.ws.setNav('tree');
      await until(() => $1('#sidebar').parentNode.id === 'main');
      check('leaving One tree puts the left slot back and the strip\'s buttons', [$1('#sidebar').parentNode.id, !!$1('.one-slot'), shown($1('#toolstrip [data-view="project"]'))], ['main', false, true]);

      // ---- the map
      CB.ws.setNav('grid');
      CB.overview.show();
      await until(() => $all('#overview .mv-tile').length >= 3);
      const area = id => $1(`#overview .mv-area[data-area="${id}"]`);
      check('the map: an area per group (Ungrouped only when some are), Parked, a tile per shown workspace, a minimap dot each', [$all('#overview .mv-area').map(a => a.dataset.area), $all('#overview .mv-tile').length, $all('#overview .mv-dot').length],
        [[g1, g2, CB.mapView.PARKED], 4, 4]);
      check('its chips count the inventory\'s buckets, one each, Parked its own, and no All chip beside the All tab (N-U2, N-U3)', [$all('#overview .ov-chip').some(c => c.dataset.filter === 'all'), $all('#overview .ov-chip').every(c => overviewutil.MAP_CHIPS.some(x => x.id === c.dataset.filter)),
        $all('#overview .ov-chip > span').reduce((n, x) => n + +x.textContent, 0) === +$1('#overview .ws-scope[aria-selected="true"] .ws-scount').textContent], [false, true, true]);
      const inArea = (t, a) => { const q = t.getBoundingClientRect(), b = a.getBoundingClientRect(); return q.left >= b.left && q.right <= b.right && q.top >= b.top && q.bottom <= b.bottom; };
      check('every tile sits inside its area\'s border', $all('#overview .mv-tile').every(t => inArea(t, t.closest('.mv-area'))), true);
      check('the Map\'s All is the Tree\'s', +$1('#overview .ws-scope[data-scope="all"] .ws-scount').textContent, 4);
      { // M1: a place a workspace (steputil.placeOf): ACME-14 parked by hand, nt-tidy-docs quiet 9 days,
        // ACME-12 as old but blocked on others, web finished and merged
        const was = { all: CB.inventory.all, get: CB.inventory.get }, since = new Date(Date.now() - 9 * 864e5).toISOString();
        const as = {
          [P.nt]: { step: { word: 'Quiet', tone: 'idle', actor: 'none' }, parked: true, lane: 'implementing' },
          [P.a12]: { step: { word: 'Blocked', tone: 'wait', actor: 'others' }, parked: true, lane: 'in-review' },
          [P.web]: { step: { word: 'Done', tone: 'done', actor: 'none' }, parked: false, lane: 'merged' },
        };
        const patch = i => { const a = i && as[i.path]; return a ? { ...i, step: { ...a.step, next: '', count: 0 }, parked: a.parked, since, asks: [], agentWorking: false, state: 'idle', card: { ...(i.card || {}), lane: a.lane } } : i; };
        CB.inventory.all = (...x) => was.all(...x).map(patch);
        CB.inventory.get = p => patch(was.get(p));
        CB.emit('inventory');
        await until(() => !!area(CB.mapView.QUIET));
        const chipN = id => { const c = $1(`#overview .ov-chip[data-filter="${id}"] > span`); return c ? +c.textContent : 0; };
        const areaOf = p => $1(`#overview .mv-tile[data-path="${CSS.escape(p)}"]`).closest('.mv-area').dataset.area;
        // web is a plain project folder: Home counts it nowhere (homeutil.placesOf), so no chip does (N-15)
        check('an area\'s count is its chip\'s: Parked the one parked by hand, Quiet the one resting on its own; one as old but blocked on others stays in its group under Blocked, and the finished project in its group under no chip (M1, N-15)',
          [$all('#overview .ov-chip:not(:disabled)').map(c => c.textContent), area(CB.mapView.PARKED).querySelector('.mv-n').textContent, area(CB.mapView.QUIET).querySelector('.mv-n').textContent, areaOf(P.a14), areaOf(P.nt), areaOf(P.a12), areaOf(P.web)],
          [['Blocked1', 'Parked1', 'Quiet1'], '1', '1', CB.mapView.PARKED, CB.mapView.QUIET, ...[P.a12, P.web].map(p => CB.ws.groups.list().find(g => g.paths.includes(p)).id)]);
        $1('#overview .ov-chip[data-filter="parked"]').click();
        await until(() => $all('#overview .mv-tile').length === 1);
        check('pressing Parked leaves the one parked by hand', $all('#overview .mv-tile').map(t => name(t.dataset.path)), ['ACME-14']);
        $1('#overview .ov-chip[data-filter="parked"]').click();
        await until(() => $all('#overview .mv-tile').length === 4);
        CB.ws.setNav('tree');
        if (CB.wsTree.folded()) CB.wsTree.toggle();
        await until(() => !!$1('#wsnav .wn-sec[data-sec="~quiet"]'));
        const treeRows = () => $all('#wsnav .wn-row').map(r => name(r.dataset.path));
        check('the Tree: Parked and Quiet folds of one each; the blocked and the finished ones are rows; its chips are the Map\'s and Home\'s, adding up to All but the project Home counts nowhere (M1, W57-3, N-15)',
          [$all('#wsnav .wn-sec.parked .wn-sname').map(n => n.textContent), treeRows().filter(r => r === 'ACME-12' || r === 'web').sort(), $all('#wsnav .wn-chip:not(:disabled)').filter(c => c.dataset.chip !== 'reviews').map(c => c.textContent),
            $all('#wsnav .wn-chip:not(:disabled)').filter(c => c.dataset.chip !== 'reviews').reduce((n, c) => n + +c.querySelector('span').textContent, 0) + 1 === treeAll()],
          [['Parked 1', 'Quiet 1'], ['ACME-12', 'web'], ['Blocked1', 'Parked1', 'Quiet1'], true]);
        $1('#wsnav .wn-chip[data-chip="quiet"]').click();
        await until(() => CB.wsTree.chip() === 'quiet' && treeRows().includes('nt-tidy-docs'));
        check('the Quiet chip shows the Quiet fold alone, open', [$all('#wsnav .wn-sec.parked .wn-sname').map(n => n.textContent), treeRows(), $1('#wsnav .wn-sec[data-sec="~quiet"] .wn-shead').getAttribute('aria-expanded')], [['Quiet 1'], ['nt-tidy-docs'], 'true']);
        $1('#wsnav .wn-chip[data-chip="quiet"]').click();
        await until(() => CB.wsTree.chip() === 'all');
        check('with no chip on, the Quiet fold is folded again', $1('#wsnav .wn-sec[data-sec="~quiet"] .wn-shead').getAttribute('aria-expanded'), 'false');
        const treeStep = p => $1(`#wsnav .wn-row[data-path="${CSS.escape(p)}"] .wn-step`).textContent;
        $1('#wsnav .wn-sec[data-sec="~quiet"] .wn-shead').click();
        await until(() => !!$1(`#wsnav .wn-row[data-path="${CSS.escape(P.nt)}"]`));
        const quietTree = treeStep(P.nt);
        $1('#wsnav .wn-sec[data-sec="~quiet"] .wn-shead').click();
        CB.ws.setNav('grid');
        CB.overview.show();
        await until(() => $all('#overview .mv-tile').length === 4);
        const pill = p => { const t = $1(`#overview .mv-tile[data-path="${CSS.escape(p)}"] .step-pill`); return t && t.textContent; };
        check('a quiet workspace says how long it has rested on its tile and its Tree row, as the rail\'s peek and ⌘J do (W57-2)', [pill(P.nt), quietTree], ['Quiet · 9d', 'Quiet · 9d']);
        CB.ws.setNav('tree');
        if (CB.wsTree.folded()) CB.wsTree.toggle();
        await until(() => !!$1('#wsnav .wn-row'));
        CB.inventory.all = was.all;
        CB.inventory.get = was.get;
        CB.emit('inventory');
        CB.ws.setNav('grid');
        CB.overview.show();
        await until(() => !area(CB.mapView.QUIET) && $all('#overview .mv-tile').length === 4);
      }
      { // r13fable-2: one count for a step that waits on decisions, on the tile, the Tree row and the card
        const was = { all: CB.inventory.all, get: CB.inventory.get };
        const patch = i => (i && i.path === P.a12 ? { ...i, step: { word: 'Decide', tone: 'you', actor: 'you', count: 1, next: '' }, asks: [{ id: 'd1', kind: 'decision', state: 'open', workspace: P.a12, questions: [{ id: 'q1', text: 'One?' }, { id: 'q2', text: 'Two?' }] }] } : i);
        CB.inventory.all = (...x) => was.all(...x).map(patch);
        CB.inventory.get = p => patch(was.get(p));
        CB.emit('inventory');
        const tilePill = () => { const t = $1(`#overview .mv-tile[data-path="${CSS.escape(P.a12)}"] .step-pill`); return t ? t.textContent : ''; };
        await until(() => tilePill().startsWith('Decide'));
        const tile = tilePill();
        $1('#overview .ov-view[data-view="cards"]').click();
        await until(() => !!$1(`#overview .ov-card[data-path="${CSS.escape(P.a12)}"] .step-pill`));
        const card = $1(`#overview .ov-card[data-path="${CSS.escape(P.a12)}"] .step-pill`).textContent;
        $1('#overview .ov-view[data-view="map"]').click();
        await until(() => $all('#overview .mv-tile').length === 4);
        const row = J => J.stepHTML(J.stepOf(CB.inventory.get(P.a12))).replace(/<[^>]+>/g, '');
        check('a step that waits on two decisions in one ask reads Decide 2 on its tile, its card and its Tree row (r13fable-2)', [tile, card, row(wsjumputil)], ['Decide 2', 'Decide 2', 'Decide 2']);
        CB.inventory.all = was.all;
        CB.inventory.get = was.get;
        CB.emit('inventory');
        await until(() => !tilePill().startsWith('Decide'));
      }
      const tileA12 = $1(`#overview .mv-tile[data-path="${CSS.escape(P.a12)}"]`), itA12 = CB.inventory.get(P.a12);
      check('a tile is its real state: key, title, step pill and a stage bar a segment a step; no drawing', [tileA12.querySelector('.mv-key').textContent, (tileA12.querySelector('.mv-title') || {}).textContent, tileA12.querySelector('.step-pill').textContent.startsWith(wsjumputil.stepOf(itA12).word), tileA12.querySelectorAll('.mv-stage i').length, !!tileA12.querySelector('.mv-mini, .mv-side, .mv-ed')],
        ['ACME-12', itA12.title, true, itA12.stage ? itA12.stage.steps.length : 0, false]);
      check('how the map works shows once, then folds behind its ?; the minimap only while some of it is off screen', [$1('#overview .mv-hint').classList.contains('first'), JSON.parse(localStorage.getItem('cb.ws.mapHint')), !!$1('#overview .mv-help'), $1('#overview .mv-minimap').classList.contains('hidden'), !!$1('#overview .mv-mini-tip')],
        [true, true, true, true, false]);
      { const hint = $1('#overview .mv-hint-text').textContent, mac = CB.actions && typeof CB.actions.isMac === 'boolean' ? CB.actions.isMac : /Mac/.test(navigator.platform || '');
        check('its zoom key is written as the other hints write keys: ⌃ scroll on a Mac (A1-42)', [/wheel/.test(hint), hint.endsWith(mac ? '⌃ scroll or pinch zooms' : 'Ctrl+scroll zooms'), $1('#overview .mv-help').title === hint], [false, true, true]); }
      tileA12.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => !!pop());
      check('resting on a tile shows the workspace\'s hover card, as on the rail', [!!pop(), CB.hoverCards.shown()], [true, P.a12]);
      CB.hoverCards.closeAll();
      dragTo($1(`#overview .mv-tile[data-path="${CSS.escape(P.nt)}"]`), area(g1));
      await until(() => CB.ws.groups.list()[0].paths.includes(P.nt));
      check('dragging a tile into an area moves it to that group', groupPaths()[0], ['Exports', ['web', 'ACME-12', 'nt-tidy-docs']]);
      const map = $1('#overview .ov-map'), r = map.getBoundingClientRect();
      const at = (type, x, y, t = map) => t.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + y, button: 0 }));
      const before = CB.ws.groups.list().length;
      at('mousedown', r.width - 200, r.height - 200);
      at('mousemove', r.width - 120, r.height - 120, window);
      at('mouseup', r.width - 60, r.height - 60, window);
      await until(() => CB.ws.groups.list().length === before + 1);
      const made = CB.ws.groups.list().slice(-1)[0];
      check('drawing on the empty canvas makes a group, its area kept', [CB.ws.groups.list().length, !!JSON.parse(localStorage.getItem('cb.ws.map')).areas[made.id]], [before + 1, true]);
      $1(`#overview .mv-tile[data-path="${CSS.escape(P.web)}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
      await until(() => S.pid === 'web' && !CB.overview.view());
      check('one click on a tile opens it and leaves the map', [S.pid, CB.overview.view()], ['web', null]);

      // ---- menus and choices
      const labels = CB.shell.menus.items('new').filter(i => i !== 'sep').map(i => i.label);
      check('the New menu', labels, ['New ticket workspace…', 'Without a ticket…', 'Scratch space…', 'Ask about the code', 'Review PRs…', 'Bring in a running session', 'Open workspace', 'New terminal', 'Add project folder…']);
      {
        // a workspace closed from the rail is in + › Open workspace, and opened (there, or by ⌘K or
        // ⌘J) it is listed in the rail again (Z4-03)
        const cur = CB.ws.current(), other = [P.web, P.a12].find(p => p !== cur);
        CB.inventory.hide(other, true);
        await until(() => CB.inventory.get(other) && CB.inventory.get(other).hidden, 3000);
        const sub = (CB.shell.menus.items('new').find(i => i && i.label === 'Open workspace') || {}).submenu || [];
        const row = sub.find(r => r.hint === 'closed');
        const listed = [!!row, !!row && row.label === (CB.inventory.get(other).key || CB.inventory.get(other).name), sub.every(r => r.label !== 'Every workspace is open')];
        CB.ws.open(other);
        await until(() => CB.ws.current() === other && !CB.inventory.get(other).hidden, 3000);
        CB.rail.refresh();
        check('a workspace closed from the rail is offered under Open workspace, and opened it is in the rail again, selected (Z4-03)',
          [listed, CB.inventory.get(other).hidden, !!$1(`#wsnav .rail .av[data-path="${CSS.escape(other)}"]`)], [[true, true, true], false, true]);
        CB.ws.open(cur);
        await until(() => CB.ws.current() === cur, 3000);
      }
      // a3-52: a row that is off is dimmed and prints why where its sub text goes; a click on it does nothing, and Esc closes the menu
      CB.shell.menus.open('new', document.body);
      const rowsNow = () => $all('.cb-menu .cb-mi');
      const offRow = rowsNow().find(d => /Bring in a running session/.test(d.textContent)), onRow = rowsNow().find(d => /Scratch space/.test(d.textContent));
      const menuWas = rowsNow().length;
      if (offRow) offRow.click();
      check('an off row of the New menu is dimmed, says why in its sub text, and a click on it neither acts nor closes the menu', offRow && [offRow.classList.contains('disabled'), offRow.querySelector('.cb-mdesc').textContent,
        getComputedStyle(offRow).color !== getComputedStyle(onRow).color, rowsNow().length === menuWas, !!document.querySelector('.modal')],
      [true, 'off: no claude runs outside a workspace', true, true, false]);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc closes the whole menu', rowsNow().length, 0);
      check('the item menu adds the group\'s rename and pin', CB.shell.menus.items('item', P.a12).filter(i => i !== 'sep').map(i => i.label).filter(l => /Rename|Pin/.test(l || '')), ['Rename “Exports”…', 'Pin the group']);
      check('CB.nav.choices names every nav mode for Settings', CB.nav.choices().map(c => c.id), ['tree', 'tabs', 'one', 'grid']);

      // ---- D23: one card at a time, Parked as a section, N avatars in a fold, folds only short of room
      CB.ws.setNav('tree');
      if (!CB.wsTree.folded()) CB.wsTree.toggle();
      const ago = m => new Date(Date.now() - m * 60000).toISOString();
      const fx = (key, o = {}) => ({ path: '/fx/' + key, key, name: key, kind: 'nt', title: 'Item ' + key, state: o.state || 'idle', since: ago(o.m || 5), status: '', parked: !!o.parked, ticket: null, repos: [], sessions: [], asks: [], askCount: 0 });
      const extra = [
        ...['pk-a', 'pk-b', 'pk-c', 'pk-d', 'pk-e', 'pk-f'].map((k, i) => fx(k, { parked: true, state: i === 4 ? 'work' : 'idle', m: 100 - i * 10 })),
        // r16: two loose ones (and the parked one at work), so that every section fits open at 1280x900 with the 40px tiles
        ...['lo-a', 'lo-d'].map((k, i) => fx(k, { state: i === 1 ? 'work' : 'idle', m: 50 + i })),
      ];
      CB.inventory.addSource('d23', () => ({ items: extra.map(i => ({ ...i })), asks: [] }));
      CB.inventory.refresh();
      await until(() => !!rail() && parkedAvs().length > 0 && !!av('/fx/lo-a'));
      const secOf = p => av(p) && av(p).closest('.rail-sec');
      const pk = () => parkedSec(), pkTile = () => pk().querySelector('.rail-fold');
      const foldedIds = () => $all('#wsnav .rail .rail-sec.folded').map(s => s.dataset.grp);
      const cards = () => $all('.hovcard:not(.hidden)').map(c => (c.querySelector('.rpv') ? 'preview' : 'other'));
      const scroller = () => $1('#wsnav .rail .rail-scroll');

      check('with room for every section open, none folds but Parked, which is folded until you open it; nothing is cut',
        [foldedIds(), scroller().scrollHeight <= scroller().clientHeight, $all('#wsnav .rail .rail-sec:not([data-kind="parked"]) .rail-fold').length, secOf('/fx/lo-a').querySelectorAll('.av').length >= 3],
        [['parked'], true, 0, true]);
      { const sc = scroller(), was = sc.style.height, flexWas = sc.style.flex;
        sc.style.flex = 'none'; sc.style.height = `${sc.scrollHeight - 12}px`;
        sc.scrollTop = 0; sc.dispatchEvent(new Event('scroll'));
        const near = [sc.classList.contains('more'), sc.style.getPropertyValue('--rail-fade')];
        sc.style.height = `${sc.scrollHeight - 200}px`; sc.scrollTop = 0; sc.dispatchEvent(new Event('scroll'));
        const far = [sc.classList.contains('more'), sc.style.getPropertyValue('--rail-fade')];
        sc.scrollTop = sc.scrollHeight; sc.dispatchEvent(new Event('scroll'));
        check('the rail\'s end fade is no taller than what is left below, and gone at the end, so it never lies over the last avatar', [near, far, sc.classList.contains('more')], [[true, '12px'], [true, '26px'], false]);
        sc.style.height = was; sc.style.flex = flexWas; sc.dispatchEvent(new Event('scroll')); }
      { const tall = e => { const r = e.getBoundingClientRect(); return r.height >= 24; };
        const wide = e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [-11, 11].every(dx => { const at = document.elementFromPoint(x + dx, y); return !!at && (at === e || e.contains(at)); }); };
        const folds = $all('#wsnav .rail .rail-fold'), labs = $all('#wsnav .rail .rail-sec.spine .rail-lab:not(.bare)').filter(e => e.offsetHeight >= 24);
        check('the rail\'s fold tiles are 24px tall and its spine labels take clicks 24px across in the same 18px of the rail (lens)', [folds.length > 0, folds.every(tall), labs.length > 0, labs.every(wide)], [true, true, true, true]); }
      const pkEntries = () => CB.inventory.all().filter(i => (steputil.isParked(i) || steputil.isQuiet(i)) && !i.hidden && !i.archived).map(i => ({ path: i.path, tone: wsjumputil.stepOf(i).tone, since: i.since }));
      check('a parked one whose agent is at work is Working, so it is out of the Parked section, as the chips count it (M1)', [secOf('/fx/pk-e').dataset.grp === pk().dataset.grp, steputil.placeOf(CB.inventory.get('/fx/pk-e'))], [false, 'working']);
      const want3 = railfoldutil.pick(pkEntries(), 3, '').map(e => name(e.path));
      check('folded, Parked keeps its label and spine and shows three avatars in the section\'s order, dimmed, then the dots for the ones it hides only',
        [pk().querySelector('.rail-lab').textContent, pk().classList.contains('spine'), parkedAvs(), pkTile().dataset.fold, pkTile().querySelectorAll('i').length, pkTile().getAttribute('aria-label'), dimmed(pk().querySelector('.av'))],
        ['Parked', true, want3, 'dots', pkEntries().length - 3, `${pkEntries().length - 3} more in Parked. Click to unfold`, true]);

      over(av(P.web));
      await until(() => cards().join() === 'preview');
      over($1('#wsnav .rail [data-rail="new"]'));
      await until(() => !!$1('#pop:not(.hidden)'));
      check('a rail button\'s name takes the card\'s place too, never under it', [cards(), $1('#pop').textContent], [[], 'New: ticket, scratch space, review…']);
      over(av(P.web));
      await until(() => cards().join() === 'preview');
      check('and a card takes the name\'s place', [cards(), !!$1('#pop:not(.hidden)')], [['preview'], false]);
      CB.hoverCards.closeAll();

      pkTile().click();
      await until(() => !pk().classList.contains('folded'));
      check('unfolded, Parked keeps its label and spine and lists every parked workspace, dimmed; the choice is kept',
        [pk().querySelector('.rail-lab').textContent, pk().classList.contains('spine'), parkedAvs().length, dimmed(pk().querySelector('.av')), CB.prefs.get('ui.railOpen'), pk().querySelector('.rail-lab').getAttribute('aria-expanded')],
        ['Parked', true, pkEntries().length, true, ['parked'], 'true']);
      pk().querySelector('.rail-lab').click();
      await until(() => pk().classList.contains('folded'));
      check('a click on its label folds it again', [parkedAvs().length, CB.prefs.get('ui.railOpen'), CB.prefs.get('ui.railShut')], [3, [], []]);

      CB.prefs.set('ui.railFoldShow', 5);
      CB.rail.fit(30); // the room for five, which the harness's window lacks with the 40px tiles (r16)
      await until(() => parkedAvs().length === 5);
      check('Avatars in a folded section: 5 shows five, and the dots stand for the rest only', [parkedAvs(), pkTile().querySelectorAll('i').length], [railfoldutil.pick(pkEntries(), 5, '').map(e => name(e.path)), pkEntries().length - 5]);
      CB.prefs.set('ui.railFoldShow', 1);
      CB.prefs.set('ui.railFold', 'count');
      await until(() => parkedAvs().length === 1 && pkTile().dataset.fold === 'count');
      check('1 shows the lead alone, and Count counts the ones not shown', [parkedAvs(), pkTile().textContent], [[name(railfoldutil.lead(pkEntries(), '').path)], `+${pkEntries().length - 1}`]);
      CB.prefs.set('ui.railFold', 'dots');
      CB.prefs.set('ui.railFoldShow', 3);
      CB.rail.fit(0);
      await until(() => parkedAvs().length === 3);
      check('the Layout page lists Avatars in a folded section, 1 to 5, 3 unless set', settingsutil.ROWS.filter(r => r.key === 'ui.railFoldShow').map(r => [r.section, r.label, r.def, r.choices.map(c => c[0])]), [['layout', 'Avatars in a folded section', 3, [1, 2, 3, 4, 5]]]);

      const loose = secOf('/fx/lo-a').dataset.grp, here = secOf(P.web).dataset.grp;
      const openTall = $all('#wsnav .rail .rail-sec').reduce((sum, s) => sum + s.offsetHeight + 10, 0);
      const SLOT = 50; // an avatar and the gap under it (rail.js's SLOT, r16), the unit of CB.rail.fit
      // r17b: Parked, resting, folds to its tile alone first, so three slots short folds a second one
      CB.rail.fit(Math.floor(openTall / SLOT) - 3);
      await until(() => foldedIds().length > 1);
      const tight = foldedIds();
      check('short of room, sections fold, the least relevant first; the one you are in stays open', [tight.includes('parked'), tight.includes(here), tight.length >= 2], [true, false, true]);
      {
        // r20fable-3: a fold hides only what does not fit: with any section folded for the room, what
        // the room has left is less than one avatar's slot, at every room from 1 to 6 slots short. Eight
        // more idle ones in the loose section give a fold for the room avatars to give back.
        const more = Array.from({ length: 8 }, (_, i) => fx('lb-' + i, { m: 70 + i }));
        CB.inventory.addSource('r15more', () => ({ items: more.map(i => ({ ...i })), asks: [] }));
        CB.inventory.refresh();
        await until(() => !!av('/fx/lb-0') || $all('#wsnav .rail .rail-fold').length > 0);
        CB.rail.fit(40); // r16: every section open but Parked, the height the shorts count from
        await sleep(0);
        const openNow = $all('#wsnav .rail .rail-scroll > .rail-sec').reduce((sum, sec) => sum + sec.offsetHeight + 18, 0);
        const used = () => { const secs = $all('#wsnav .rail .rail-scroll > .rail-sec'); return secs.length ? secs[secs.length - 1].getBoundingClientRect().bottom - secs[0].getBoundingClientRect().top : 0; };
        const slots = Math.floor(openNow / SLOT), rows = [];
        for (let short = 1; short <= 6; short++) {
          CB.rail.fit(slots - short);
          await sleep(0);
          await until(() => $all('#wsnav .rail .rail-sec').length > 0);
          const auto = $all('#wsnav .rail .rail-sec.folded').filter(sec => sec.dataset.kind !== 'parked').length > 0, left = (slots - short) * SLOT - used();
          rows.push([short, auto ? left >= 0 && left < SLOT : left >= 0]);
        }
        check('folded for the room, a section hides only what does not fit: the room left is under one avatar slot, 1 to 6 slots short',
          rows, [1, 2, 3, 4, 5, 6].map(short => [short, true]));
        CB.inventory.addSource('r15more', () => ({ items: [], asks: [] }));
        CB.inventory.refresh();
        CB.rail.fit(Math.floor(openTall / SLOT) - 2);
        await until(() => !av('/fx/lb-0'));
      }
      CB.rail.fit(0);
      await until(() => foldedIds().length === 1);
      check('with the room back, they open again', foldedIds(), ['parked']);
      if (loose !== here) {
        CB.rail.fit(2);
        await until(() => foldedIds().includes(loose));
        $1(`#wsnav .rail-sec[data-grp="${CSS.escape(loose)}"] .rail-fold`).click();
        await until(() => !foldedIds().includes(loose));
        CB.inventory.refresh();
        frame();
        check('a section you unfolded by hand stays unfolded, short of room or not', [foldedIds().includes(loose), CB.prefs.get('ui.railOpen')], [false, [loose]]);
        CB.rail.fit(0);
        CB.rail.open('');
      }
      CB.inventory.addSource('d23', () => ({ items: [], asks: [] }));
      CB.inventory.refresh();

      // ---- r13: the open workspace is never inside its group's fold. The face is chosen by the open
      // one, then asking, then most recently used (CB.ws.recentAll), then at work (r10b), drawn in the
      // group's order; one coming in from the fold puts out the least recently used, and the swap
      // moves (CB.motion).
      {
        const agoF = m => new Date(Date.now() - m * 60000).toISOString();
        const five = ['f5-a', 'f5-b', 'f5-c', 'f5-d', 'f5-e'];
        const fp = k => '/fx/' + k;
        const asking = [];
        const fixF = (k, i) => ({ path: fp(k), key: k, name: k, kind: 'nt', title: 'Item ' + k, state: 'idle', since: agoF(30 + i), status: '', parked: false, ticket: null, repos: [], sessions: [], asks: [], askCount: 0 });
        CB.inventory.addSource('r13five', () => ({ items: five.map(fixF), asks: asking.map(k => ({ id: 'r13-' + k, kind: 'question', title: 'Which way?', workspace: fp(k) })) }));
        CB.inventory.refresh();
        await until(() => five.every(k => CB.inventory.get(fp(k))));
        const gid = CB.ws.groups.create({ name: 'Five' }, five.map(fp));
        const was = CB.ws.current(), showWas = CB.prefs.get('ui.railFoldShow', 3), foldWas = CB.prefs.get('ui.railFold', 'dots');
        CB.prefs.set('ui.railFoldShow', 3);
        CB.prefs.set('ui.railFold', 'dots');
        const sec5 = () => $1(`#wsnav .rail-sec[data-grp="${gid}"]`);
        await until(() => !!sec5());
        if (!sec5().classList.contains('folded')) CB.rail.toggle(gid);
        const openF = async k => { CB.ws.open(fp(k)); await until(() => CB.ws.current() === fp(k) && !!sec5() && sec5().classList.contains('folded') && !!$1(`#wsnav .rail-sec[data-grp="${gid}"] .av[data-path="${CSS.escape(fp(k))}"][aria-current="page"]`)); };
        const face = () => $all(`#wsnav .rail-sec[data-grp="${gid}"] .av[data-path]`).map(a => name(a.dataset.path)).sort();
        const hiddenF = () => (sec5() ? five.filter(k => !face().includes(k)) : []);
        for (const k of ['f5-a', 'f5-c']) await openF(k);
        const before = face();
        await openF('f5-e');
        const fifth = [face(), hiddenF(), !!$1(`#wsnav .rail-sec[data-grp="${gid}"] .av[aria-current="page"]`), $all(`#wsnav .rail-sec[data-grp="${gid}"] .rail-fold`).length, $all('#wsnav .rail [data-sel], #wsnav .rail .av-sel').length];
        await openF('f5-d');
        const fourth = [face(), hiddenF()];
        check('a group of five folded to three: the face is the most recently used, then the latest to move; opening the 5th (in the fold) shows it in the least recently used shown slot, and that one goes into the fold, with no selection mark on the tile; opening another moves the face by use again',
          [before, fifth, fourth, railfoldutil.pick([{ path: 'x', tone: 'idle' }, { path: 'y', tone: 'idle' }, { path: 'z', tone: 'idle' }], 2, 'z', ['x', 'y']).map(e => e.path)],
          [['f5-a', 'f5-b', 'f5-c'], [['f5-a', 'f5-c', 'f5-e'], ['f5-b', 'f5-d'], true, 1, 0], [['f5-c', 'f5-d', 'f5-e'], ['f5-a', 'f5-b']], ['x', 'z']]);
        // the swap moves: the one going into the fold leaves as a ghost and the open one comes in
        CB.motion.reduced(false);
        const ghostsBefore = $all('#wsnav .rail .mo-ghost').length;
        CB.ws.open(fp('f5-a'));
        await until(() => CB.ws.current() === fp('f5-a') && face().includes('f5-a'));
        const animated = document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest(`.rail-sec[data-grp="${gid}"]`));
        const moved = [animated.length > 0, $all(`#wsnav .rail-sec[data-grp="${gid}"] .mo-ghost`).length > ghostsBefore || animated.some(a => a.effect.target.classList.contains('mo-ghost'))];
        for (const a of document.getAnimations()) if (a.effect && a.effect.getTiming().iterations !== Infinity) a.finish();
        await sleep(0);
        CB.motion.reduced(null);
        // reduced motion: the same swap only draws
        CB.ws.open(fp('f5-c'));
        await until(() => CB.ws.current() === fp('f5-c') && face().includes('f5-c'));
        const still = document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest(`.rail-sec[data-grp="${gid}"]`) && a.effect.getTiming().iterations !== Infinity).length;
        check('the swap between the fold and the face moves (one leaves as a ghost, the open one comes in); with reduced motion it only draws, and the open one is still shown',
          [moved, still, face().includes('f5-c')], [[true, true], 0, true]);
        // the owner's case: three asking fill the face, and the idle one opened from the fold still
        // shows, in place of the least recently used of them (f5-b, never opened)
        asking.push('f5-a', 'f5-b', 'f5-c');
        CB.inventory.refresh();
        await until(() => wsjumputil.stepOf(CB.inventory.get(fp('f5-b'))).tone === 'you' && face().includes('f5-b'));
        const askingFace = [five.map(k => wsjumputil.stepOf(CB.inventory.get(fp(k))).tone), face()];
        await openF('f5-e');
        check('asking beats idle for a shown slot (f5-b, never opened, over f5-d, used lately); with three asking in a face of three, opening the idle 5th shows it in place of the least recently used asking one, which goes into the fold',
          [askingFace, face(), hiddenF(), $all(`#wsnav .rail-sec[data-grp="${gid}"] .rail-fold`).length],
          [[['you', 'you', 'you', 'idle', 'idle'], ['f5-a', 'f5-b', 'f5-c']], ['f5-a', 'f5-c', 'f5-e'], ['f5-b', 'f5-d'], 1]);
        for (const k of five) CB.ws.close(fp(k));
        CB.ws.groups.remove(gid);
        CB.prefs.set('ui.railFoldShow', showWas);
        CB.prefs.set('ui.railFold', foldWas);
        CB.prefs.set('ui.railShut', (CB.prefs.get('ui.railShut', []) || []).filter(x => x !== gid));
        CB.inventory.addSource('r13five', () => ({ items: [], asks: [] }));
        CB.inventory.refresh();
        if (was) { CB.ws.open(was); await until(() => CB.ws.current() === was); }
      }

      // ---- the chip row never leaves its card, and a card sends nothing for you (owner-42)
      if (CB.ws.current() === P.a12) { CB.ws.open(P.web); await until(() => CB.ws.current() === P.web); }
      const SEND = 'Send 1 answer · 1 as recommended';
      let sent = 0;
      CB.shell.primary.register({ id: 'plan-answers', order: 1, applies: it => it.path === P.a12, label: () => SEND, consequence: () => 'the agent revises the plan, then implements', run: () => { sent++; } });
      CB.inventory.addSource('f18', () => ({ asks: [{ id: 'f18-gate', kind: 'gate', title: 'on the plan', workspace: P.a12, questions: [{ id: '1', text: 'Scope' }] }] }));
      CB.inventory.refresh();
      await until(() => { const c = CB.crew.chip(P.a12); return !!(c && c.action && c.action.label === SEND); });
      const showCard = async () => { CB.railPreview.hide(); CB.railPreview.show(av(P.a12) || $1('#wsnav'), P.a12, { pinned: true }); await until(() => pop() && pop().dataset.path === P.a12); return pop().closest('.hovcard'); };
      let host = await showCard();
      const cseg = () => pop().querySelector('.sc .cseg');
      check('in the card a segment that would send answers becomes Decide…, the whole of it in the tooltip', [cseg().textContent, cseg().title.includes(SEND), /nothing is sent from here/.test(cseg().title), CB.crew.chip(P.a12).action.label], ['Decide…', true, true, SEND]);
      const inside = (el, box) => { const b = el.getBoundingClientRect(), o = box.getBoundingClientRect(); return b.left >= o.left - .5 && b.right <= o.right + .5 && b.top >= o.top - .5 && b.bottom <= o.bottom + .5; };
      const strays = () => [pop().querySelector('.sc'), ...pop().querySelectorAll('.sc *')].filter(el => el.getClientRects().length && !inside(el, host) || !inside(el, pop().querySelector('.sc'))).map(el => el.className);
      const WIDTHS = [280, 300, 320, 340, 360];
      const long = label => ({ state: 'multi', tone: 'you', icon: 'dot', word: 'Round 12 answered', detail: 'the retry of every export upload that failed over the weekend', count: { at: 1, of: 3 }, action: { label, kind: 'primary', tip: 'what it does' }, tip: 'the whole of it' });
      const LABELS = { aside: 'Send 12 answers · 11 as recommended by the agent', whole: 'Resume watching every pull request of this long stack again' };
      const fits = {};
      for (const [name, label] of Object.entries(LABELS)) {
        pop().querySelector('.sc').outerHTML = chiputil.html(long(label), { full: true, icon: CB.icon });
        fits[name] = WIDTHS.map(w => {
          host.style.width = host.style.maxWidth = `${w}px`;
          const cc = pop().querySelector('.sc .cnav'), cd = pop().querySelector('.sc .cd'), seg = cseg();
          return [strays().length, cc.scrollWidth <= cc.clientWidth && cc.clientWidth > 0, cd.clientWidth < cd.scrollWidth, seg.clientWidth >= 40].join();
        });
      }
      check('the chip row stays inside the card at 280 to 360px: the detail goes first, the count stays whole, the segment keeps a readable width',
        [fits.aside, fits.whole], [WIDTHS.map(() => '0,true,true,true'), WIDTHS.map(() => '0,true,true,true')]);
      pop().querySelector('.sc').outerHTML = chiputil.html(long(LABELS.aside), { full: true, icon: CB.icon });
      check('a label with an aside shows its short form in the card, the whole in the tooltip', [cseg().textContent, cseg().title], ['Send 12 answers', `${LABELS.aside}: what it does`]);
      host.style.width = host.style.maxWidth = '';
      host = await showCard();
      check('the real card of it fits at its own width', strays(), []);
      const answered = answers.length;
      cseg().click();
      await until(() => CB.ws.current() === P.a12 && ['left', 'right', 'bottom'].some(slot => CB.panes.active(slot) === 'plan'));
      check('a click on the card\'s Decide… opens that workspace on its decisions and sends nothing', [CB.ws.current(), ['left', 'right', 'bottom'].some(slot => CB.panes.active(slot) === 'plan'), sent, answers.length - answered], [P.a12, true, 0, 0]);
      await until(() => !!$1('#wshead .sc .cseg') && $1('#wshead .sc .cseg').textContent === SEND);
      check('the header chip of the workspace you are in keeps the action itself', [$1('#wshead .sc .cseg').textContent, sent], [SEND, 0]);
      const headStrays = label => {
        $1('#wshead .sc').outerHTML = chiputil.html(long(label), { icon: CB.icon });
        const sc = $1('#wshead .sc'), head = $1('#wshead'), cc = sc.querySelector('.cnav');
        return [innerWidth, [...sc.querySelectorAll('*')].filter(el => !inside(el, sc)).length, [...head.querySelectorAll('.wh-right, .wh-right > *')].filter(el => el.getClientRects().length && !inside(el, head)).length, sc.offsetWidth > 300 && sc.getBoundingClientRect().right <= $1('#wshead .wh-right').getBoundingClientRect().right, cc.scrollWidth <= cc.clientWidth];
      };
      const realChip = $1('#wshead .sc').outerHTML;
      check('the header chip at 1280 takes the room a long label needs (no 300px cap) and holds it inside its own box and the header', [headStrays(LABELS.aside), headStrays(LABELS.whole)], [[1280, 0, 0, true, true], [1280, 0, 0, true, true]]);
      $1('#wshead .sc').outerHTML = realChip;
      CB.shell.primary.unregister('plan-answers');
      CB.inventory.addSource('f18', () => ({ asks: [] }));
      CB.inventory.refresh();

      // ---- a workspace is all its sessions (D40): the state, the card's rows, a row's click
      if (CB.ws.current() !== P.a12) { CB.ws.open(P.a12); await until(() => CB.ws.current() === P.a12); }
      const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();
      const second = (n, state, over = {}) => ({ id: `f19-${n}`, f19: true, agent: 'claude', state, since: minsAgo(n), lastActive: minsAgo(n), ...over, tmux: { session: `nt-tidy-docs-${n}`, kind: 'claude', role: 'adhoc', workspace: P.nt, ...(over.tmux || {}) } });
      const ACT = { 'nt-tidy-docs-2': { lastLine: 'Bash Run gates' } }, actReads = [];
      let world = { own: {}, added: [] };
      const apply = d => { d.sessions = d.sessions.filter(x => !x.f19).map(x => (x.id === 'snt' ? { ...x, state: 'working', detail: '', tmux: { session: 'nt-tidy-docs-claude', kind: 'claude', role: 'ticket', ticket: 'nt-tidy-docs', workspace: P.nt }, ...world.own } : x)).concat(world.added); return d; };
      const serverFetch = window.fetch;
      const asJSON = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (url, opts = {}) => {
        const u = new URL(String(url), 'http://workbench.test');
        if (u.pathname === '/api/sessions/activity' && u.searchParams.has('s')) {
          actReads.push(u.searchParams.getAll('s'));
          return asJSON({ sessions: u.searchParams.getAll('s').map(spec => { const [id, name] = spec.split('~'); return { id, name, writing: '', subagents: { done: 0, total: 0 }, exitReason: '', lastLine: '', dead: false, ...(ACT[name] || {}) }; }) });
        }
        const res = await serverFetch(url, opts);
        return u.pathname === '/api/dashboard' ? asJSON(apply(await res.json())) : res;
      };
      const setWorld = async w => { world = w; apply(CB.ws.dashData()); CB.inventory.refresh(); await sleep(80); };
      const nt = () => CB.inventory.get(P.nt);
      const ntCard = async () => { CB.railPreview.hide(); CB.railPreview.show(av(P.nt) || $1('#wsnav'), P.nt, { pinned: true }); await until(() => pop() && pop().dataset.path === P.nt); return pop().closest('.hovcard'); };
      const rowsOf = () => [...pop().querySelectorAll('.ssr:not(.ssm)')].map(r => [r.querySelector('.ssn').textContent, r.dataset.state]);
      const told = () => { const it = nt(), c = CB.crew.chip(P.nt); return [it.sess.state, it.state, it.step.word, c.tone, (av(P.nt) || { dataset: {} }).dataset.st || it.state]; };

      await setWorld({ own: {}, added: [] });
      await ntCard();
      check('a workspace of one session lists no rows: its chip already tells of it', [nt().sess.rows.length, pop().querySelectorAll('.ssr').length, told().slice(0, 3)], [1, 0, ['work', 'work', 'Working']]);

      await setWorld({ own: {}, added: [second(2, 'waiting', { waitingFor: 'Allow make test?', detail: 'Allow make test?' })] });
      host = await ntCard();
      check('one session working and one asking: the workspace needs you, in its chip, its ring and its state', [told(), CB.crew.cardChip(P.nt).action.label], [['need', 'you', 'Reply', 'you', 'you'], 'Reply…']);
      check('the card lists a row per session under the chip, the one asking first, each named without the workspace\'s name', [rowsOf(), pop().querySelector('.sc').nextElementSibling.className, pop().querySelector('.sc').dataset.tone], [[['Session 2', 'need'], ['Ticket agent', 'work']], 'ssl', 'you']);
      {
        const colourOf = v => { const p = document.createElement('span'); p.style.color = `var(${v})`; pop().appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
        const orange = [colourOf('--you'), colourOf('--you-text')], ask = pop().querySelector('.ssr[data-tone="you"]');
        check('an asking session\'s row in the card is neutral, its dot and its words: the chip over the rows is the orange mark (Z4-21)',
          [!!ask, orange.includes(getComputedStyle(ask.querySelector('.ssg')).color), orange.includes(getComputedStyle(ask.querySelector('.sst')).color)], [true, false, false]);
      }
      check('over its rows the chip is brief, so each ask is said once: the state word and the action, no detail, no stepper', [pop().querySelector('.sc .cw').textContent !== '', !!pop().querySelector('.sc .cseg'), $all('.hovcard .sc .cd, .hovcard .sc .cnav').length, pop().textContent.split('Allow make test?').length - 1], [true, true, 0, 1]);

      // MO-chrome-5: rows that a read brings while the card is open come in, and the card eases to its
      // new height; under reduced motion they only change
      {
        const realLoad = CB.crew.loadSessions, rowAnims = () => [...pop().querySelectorAll('.ssr')].map(r => r.getAnimations().length);
        const third = second(3, 'working'), two = world.added;
        for (const quiet of [false, true]) {
          CB.motion.reduced(quiet);
          await setWorld({ own: {}, added: two });
          let landed = false;
          CB.crew.loadSessions = async () => { await setWorld({ own: {}, added: [...two, third] }); landed = true; return true; };
          const card = await ntCard();
          const n0 = pop().querySelectorAll('.ssr').length;
          await until(() => landed && pop() && pop().querySelectorAll('.ssr').length > n0);
          const sized = pop().getAnimations().filter(a => Object.keys(a.effect.getKeyframes()[0]).includes('height')).map(a => Math.round(a.effect.getTiming().duration));
          check(quiet ? 'under reduced motion the card\'s rows only change' : 'a session row that comes while the card is open comes in and the card eases to its new height over --motion-size (MO-chrome-5)',
            [pop().querySelectorAll('.ssr').length - n0, rowAnims().filter(Boolean).length > 0, sized], quiet ? [1, false, []] : [1, true, [170]]);
          document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
          await sleep(0);
          void card;
        }
        CB.crew.loadSessions = realLoad;
        CB.motion.reduced(null);
        await setWorld({ own: {}, added: two });
      }

      // ---- Open beside: that workspace's live agent terminal, in the right slot beside the editor
      const guests = [], realGuest = CB.term.guest;
      CB.term.guest = (el, name) => { const g = { name, el, shut: false, focus() {}, attached: () => true, close() { g.shut = true; } }; guests.push(g); return g; };
      await ntCard();
      const slots = () => ['bottom', 'right'].map(sl => [CB.panes.visible(sl), CB.panes.active(sl)]);
      const slotsBefore = slots(), bottomBox = () => { const r = $1('#bpanel').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(); };
      const bottomBefore = bottomBox();
      check('a workspace with a live agent terminal that is not the one shown offers Open beside', [...pop().querySelectorAll('.rpv-acts button')].map(b => b.textContent || b.title).includes('Open beside'), true);
      const closes = {
        '✕': () => $1('.rp-beside [data-beside="close"]').click(),
        Esc: () => $1('.rp-beside').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })),
      };
      for (const [how, shut] of Object.entries(closes)) {
        if (!pop()) await ntCard();
        pop().querySelector('[data-rpv="beside"]').click();
        await until(() => shown($1('.rp-beside')));
        const paneBox = $1('#rpanel').getBoundingClientRect(), mainBox = $1('#center').getBoundingClientRect(), g = guests[guests.length - 1];
        check(`Open beside puts ${how === 'Esc' ? 'it' : 'that session\'s terminal'} beside the editor: same top, to its right, the bottom slot as it was, staying where you are`,
          [CB.railPreview.beside(), CB.panes.active('right'), mainBox.width > 0 && Math.abs(paneBox.top - mainBox.top) <= 1, paneBox.left >= mainBox.right - 6 && paneBox.right > mainBox.right, bottomBox() === bottomBefore || slots()[0].join() === slotsBefore[0].join(), CB.ws.current(), g.name, $1('.rp-beside .rpb-term') === g.el],
          [P.nt, 'beside', true, true, true, P.a12, 'nt-tidy-docs-2', true]);
        if (how === Object.keys(closes)[0]) check('W117b K5: the beside panel\'s name, too long for its head, is cut where a word ends',
          await WORDCUT.fill($1('.rp-beside .rpb-head'), $1('.rp-beside .rpb-name'), 'Remind customers of overdue invoices by email before the statement closes for the month'), { wclip: true, mid: [], cut: true });
        check('its head names the workspace and the session, with its chip, Switch to it and a close', [$1('.rp-beside .rpb-name').textContent, !!$1('.rp-beside .rpb-head .sc'), $1('.rp-beside [data-beside="switch"]').textContent, shown($1('.rp-beside [data-beside="close"]')), $1('.rp-beside').contains(document.activeElement)], ['nt-tidy-docs · Session 2', true, 'Switch to it', true, true]);
        shut();
        await until(() => !shown($1('.rp-beside')));
        check(`${how} closes it: the terminal detaches and the layout is back as it was`, [CB.railPreview.beside(), g.shut, slots()], ['', true, slotsBefore]);
      }
      CB.shell.tabs.show('home', 'api');
      await until(() => CB.shell.tabs.current() === 'home' && !$1('#wsnav .rail .av[aria-current="page"]'));
      check('on Home no workspace avatar is selected or marked, the anvil is, and no card offers Open beside (no editor to be beside)', [$all('#wsnav .rail .av[aria-current="page"], #wsnav .rail .av-sel, #wsnav .rail .av[data-last]').length, String($1('#wsnav .rail .rail-home').getAttribute('aria-current') === 'page'), CB.railPreview.canBeside(P.nt)], [0, 'true', false]);
      // a3-25: beside the tab row the anvil's card would repeat the tabs: resting on it shows none there;
      // in a workspace (no tab row) it is the one-click way to a view
      const anvil = () => $1('#wsnav .wn-rail [data-anvil-home]'), anvilCard = () => $1('.hovcard.pop-anvil:not(.hidden)');
      const restOn = el => { document.dispatchEvent(new MouseEvent('mousemove', { clientX: el.getBoundingClientRect().left + 4, clientY: el.getBoundingClientRect().top + 4, bubbles: true })); el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); };
      restOn(anvil());
      await sleep(900);
      const onHome = !!anvilCard();
      anvil().dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      CB.ws.open(P.a12);
      await until(() => CB.ws.current() === P.a12 && !CB.shell.tabs.current());
      restOn(anvil());
      await until(() => !!anvilCard(), 3000);
      check('on Home resting on the anvil opens no card (the tabs beside it are those views); in a workspace it opens the card with five rows',
        [onHome, anvilCard() ? [...anvilCard().querySelectorAll('.anv-row .anv-name')].map(r => r.textContent) : []], [false, ['Home', 'Board', 'Environments', 'Stats', 'Settings']]);
      CB.hoverCards.closeAll();
      check('no Open beside for the workspace that shows, nor for one with no live agent terminal', [CB.railPreview.canBeside(P.a12), CB.railPreview.canBeside(P.web), CB.railPreview.canBeside(P.nt)], [false, false, true]);
      CB.term.guest = realGuest;
      await until(() => actReads.length > 0);
      await ntCard();
      check('what every session does is read in one request for the card, and not again while fresh', [actReads.length, actReads[0].length], [1, 2]);
      const shows = [], realShow = CB.term.show;
      CB.term.show = (name, o) => { shows.push([name, o && o.workspace]); };
      pop().querySelector('.ssr[data-sess="nt-tidy-docs-2"]').click();
      await until(() => CB.ws.current() === P.nt && shows.length > 0);
      check('a click on a row opens that workspace on that session\'s terminal tab and closes the card', [CB.ws.current(), shows, ['left', 'right', 'bottom'].some(slot => CB.panes.active(slot) === 'terminal'), (CB.hoverCards.shown() ? 1 : 0)], [P.nt, [['nt-tidy-docs-2', P.nt]], true, 0]);
      await until(() => !!$1('#wshead .sc'));
      check('the header chip of that workspace is the aggregate too', $1('#wshead .sc').dataset.tone, 'you');
      const jp = document.createElement('div');
      jp.innerHTML = CB.jumpPreview.html(nt());
      const look = wspreview.model(nt(), { chip: CB.crew.chip(P.nt), activity: null });
      check('the ⌘J preview and the ⌥Tab quick look list the same sessions', [[...jp.querySelectorAll('.ssr')].map(r => r.dataset.sess), look.sessions.map(r => r.name), /Sessions · 2/.test(wspreview.html(look, { icon: CB.icon }))], [['nt-tidy-docs-2', 'nt-tidy-docs-claude'], ['nt-tidy-docs-2', 'nt-tidy-docs-claude'], true]);
      CB.ws.open(P.a12);
      await until(() => CB.ws.current() === P.a12);

      await setWorld({ own: { state: 'idle', detail: 'interrupted' }, added: [second(2, 'exited', { tmux: { dead: true, deadStatus: 1 } })] });
      await ntCard();
      check('one session stopped mid-work and one idle: the workspace is stopped', [told(), rowsOf(), pop().querySelector('.sc .cw').textContent], [['stop', 'fail', 'Stopped', 'fail', 'fail'], [['Session 2', 'stop']], 'Agent stopped']);
      await setWorld({ own: {}, added: [second(2, 'exited', { tmux: { dead: true, deadStatus: 1 } }), second(3, 'waiting', { waitingFor: 'Pick a repo' })] });
      await ntCard();
      check('a session asking comes before one that stopped, and that before one working', [told().slice(0, 2), rowsOf()], [['need', 'you'], [['Session 3', 'need'], ['Session 2', 'stop'], ['Ticket agent', 'work']]]);
      await setWorld({ own: { state: 'idle', detail: 'interrupted' }, added: [second(2, 'exited', { tmux: { dead: true, deadStatus: 0 } }), second(3, 'idle', { detail: 'interrupted' })] });
      check('sessions that exited cleanly or sit idle stop nothing', [nt().sess.state, nt().step.tone === 'fail'], ['idle', false]);

      await setWorld({ own: {}, added: [2, 3, 4, 5, 6, 7].map(n => second(n, 'working', { transcript: { title: 'Rework the retry of every export upload that failed over the weekend' } })) });
      host = await ntCard();
      check('four rows at most, then "+N more"', [rowsOf().length, pop().querySelector('.ssm').textContent, nt().sess.rows.length], [4, '+3 more', 7]);
      const rowStrays = () => [...pop().querySelectorAll('.ssl, .ssl *')].filter(el => el.getClientRects().length && (!inside(el, host) || !inside(el, el.closest('.ssr') || pop().querySelector('.ssl')))).map(el => el.className);
      const longRow = { key: 'k', name: 'n', label: 'ACME-12345-a-very-long-session-name-of-a-terminal-tab', state: 'work', tone: 'work', glyph: 'dot', pulse: true, text: 'Bash Run the gates of every repository of the stack, then the browser suite again', age: '12m', tip: 'all of it', asks: [] };
      pop().querySelector('.ssl').outerHTML = sessutil.html([longRow, { ...longRow, state: 'stop', tone: 'fail', glyph: 'x', age: '3d' }, longRow, longRow, longRow], { icon: CB.icon });
      const rowFits = WIDTHS.map(w => {
        host.style.width = host.style.maxWidth = `${w}px`;
        const r = pop().querySelector('.ssr'), a = r.querySelector('.ssa'), n = r.querySelector('.ssn'), t = r.querySelector('.sst');
        return [rowStrays().length, a.scrollWidth <= a.clientWidth, n.clientWidth >= 24, t.scrollWidth > t.clientWidth, r.offsetHeight].join();
      });
      check('the rows stay inside the card at 280 to 360px on one line each: the activity gives way first, the age stays whole', rowFits, WIDTHS.map(() => '0,true,true,true,22'));
      host.style.width = host.style.maxWidth = '';
      CB.railPreview.hide();
      CB.term.show = realShow;
      window.fetch = serverFetch;
      await setWorld({ own: {}, added: [] });

      // ---- r9: the rail's menus, its keyboard focus after one, and a click's hover card
      {
        if (CB.ws.current() !== P.web) CB.inventory.activate(P.web);
        await until(() => CB.ws.current() === P.web && S.pid === 'web');
        const labelsOf = path => CB.shell.menus.items('item', path).filter(m => m && m !== 'sep' && !m.sep).map(m => m.label || String(m.html || '').replace(/<[^>]+>/g, ''));
        const rc = $1('#sbRemote'), rcWas = rc ? rc.classList.contains('hidden') : true;
        if (rc) rc.classList.add('hidden');
        const hiddenRc = labelsOf(P.a12).includes('Remote Control…');
        if (rc) rc.classList.remove('hidden');
        const shownRc = rc ? labelsOf(P.a12).includes('Remote Control…') : true;
        if (rc) rc.classList.toggle('hidden', rcWas);
        const other = labelsOf(P.a12);
        // read while web is on screen: Walkthrough… below switches to ACME-12
        const offOf = l => (m => m && [m.disabled, m.desc])(CB.shell.menus.items('item', P.a12).find(m => m && m.label === l));
        const otherOff = ['Break up changes…', 'Stacks…'].map(offOf);
        const walkWas = CB.walk, walked = [];
        CB.walk = { ...(walkWas || {}), open: () => walked.push(CB.ws.current()) };
        const walk = CB.shell.menus.items('item', P.a12).find(m => m && m.label === 'Walkthrough…');
        if (walk) await walk.run();
        await until(() => walked.length > 0, 3000);
        CB.walk = walkWas;
        check('another workspace\'s menu keeps Break Up and Stacks off, "Only for the workspace on screen" (w127b), Remote Control… only while it is there, and Walkthrough… opens that workspace first (Z4-02)',
          [otherOff, hiddenRc, shownRc, walked], [[[ 'Only for the workspace on screen', 'Only for the workspace on screen'], ['Only for the workspace on screen', 'Only for the workspace on screen']], false, !!rc, [P.a12]]);

        // a group's rail label has the group's menu; Delete Group takes an Undo
        const gid = CB.ws.groups.list()[0].id, gname = CB.ws.groups.list()[0].name, before = JSON.stringify(CB.ws.groups.list());
        CB.prefs.set('ui.railLabels', 'spine');
        await until(() => !!$1(`#wsnav .rail-sec[data-group][data-grp="${gid}"] > [data-rail-label]`));
        const glab = $1(`#wsnav .rail-sec[data-group][data-grp="${gid}"] > [data-rail-label]`);
        glab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const MI = '.cb-menu .mi, #menu:not(.hidden) .mi';
        const gRows = $all(MI).map(m => m.textContent);
        const del = $all(MI).find(m => m.textContent === 'Delete group');
        if (del) del.click();
        const gone = !CB.ws.groups.list().some(g => g.id === gid);
        const told = $all('#toast > .nb:not(.mo-ghost)').reverse().find(x => /Deleted group/.test(x.textContent));
        const undo = told && told.querySelector('.nb-undo'), said = told ? told.querySelector('.nb-t').textContent : '';
        if (undo) undo.click();
        check('a right-click on a group\'s rail label opens the group\'s menu; Delete Group deletes it with an Undo that puts it back as it was (Z4-12)',
          [['Rename…', 'Colour', 'Open all', 'Close all', 'Delete group'].filter(l => !gRows.includes(l)), gone, said.includes(`Deleted group ${gname}`), !!undo, JSON.stringify(CB.ws.groups.list()) === before], [[], true, true, true, true]);

        // after a menu the pointer opened, the avatar has the keyboard but no ring until a key is pressed on it
        const t = av(P.a12);
        t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2, pointerType: 'mouse' }));
        t.focus();
        t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        await until(() => $all(MI).length > 0, 2000);
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const ringOf = el => getComputedStyle(el, '::after').content !== 'none' && getComputedStyle(el, '::after').borderTopStyle !== 'none';
        const kb = () => !!document.querySelector('#wsnav .rail-kb, #wsnav.rail-kb');
        const quiet = [document.activeElement === av(P.a12), av(P.a12).matches(':focus-visible') ? ringOf(av(P.a12)) : false];
        const markQuiet = kb();
        av(P.a12).dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
        const markBack = kb();
        av(P.a12).removeAttribute('data-quiet-focus');
        av(P.a12).setAttribute('data-quiet-focus', '');
        CB.rail.syncKbFocus();
        const markSet = kb();
        av(P.a12).removeAttribute('data-quiet-focus');
        CB.rail.syncKbFocus();
        check('r24b: the rail\'s keyboard mark follows the quiet focus: off as a menu gives the avatar back quietly, on with the next key, off again as one is set (CB.rail.syncKbFocus)',
          [markQuiet, markBack === av(P.a12).matches(':focus-visible'), markSet, kb() === av(P.a12).matches(':focus-visible')], [false, true, false, true]);
        check('Esc on a menu a right-click opened gives the avatar back the keyboard with no focus ring, a key on it brings the ring back (Z4-20)',
          [...quiet, av(P.a12).hasAttribute('data-quiet-focus')], [true, false, false]);
        av(P.a12).blur();

        // r22: the keyboard's ring on an avatar is the rail's strongest mark, stronger than the line of
        // the one selected: wider and brighter, in --focus; the selected one keeps its fill
        {
          const cur = $1('#wsnav .rail .av[data-cur]'), other = $all('#wsnav .rail .av[data-path]').find(a => a !== cur);
          other.removeAttribute('data-quiet-focus');
          other.focus();
          other.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
          const alpha = c => { const m = /\/\s*([\d.]+)\)|rgba\([^)]*,\s*([\d.]+)\)/.exec(c); return m ? +(m[1] || m[2]) : 1; };
          const probe = document.body.appendChild(document.createElement('i'));
          probe.style.color = 'var(--focus)';
          const focusColor = getComputedStyle(probe).color;
          probe.remove();
          const ring = getComputedStyle(other, '::after'), sh = getComputedStyle(cur).boxShadow, line = /([\d.]+)px inset/.exec(sh);
          check('r22: with the keyboard on an avatar, its ring (in --focus) is wider and brighter than the selected avatar\'s line, which keeps its fill',
            [!!cur && other.matches(':focus-visible'), ring.borderTopColor === focusColor, parseFloat(ring.borderTopWidth) > (line ? +line[1] : 0), alpha(ring.borderTopColor) > alpha(sh), getComputedStyle(cur).backgroundColor !== getComputedStyle(other).backgroundColor],
            [true, true, true, true, true]);
          other.blur();
          const back = getComputedStyle(cur).boxShadow;
          other.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2, pointerType: 'mouse' }));
          other.setAttribute('data-quiet-focus', '');
          other.focus();
          const quietSh = getComputedStyle(cur).boxShadow;
          other.removeAttribute('data-quiet-focus');
          other.blur();
          check('r24: the selected avatar has its bright line back once the keyboard leaves the rail, and keeps it under a quiet focus (no ring shown): no :has(), a class rail.js keeps',
            [back === sh, /1\.5px inset/.test(back), quietSh === back], [false, true, true]);
        }

        // a click to switch drops the avatar's card about to open, and it opens none until the pointer leaves and comes back
        CB.hoverCards.closeAll();
        await sleep(hoverutil.WARM + 50);
        const pt = n => { const b = n.getBoundingClientRect(); return { clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }; };
        const to = av(P.nt), m = pt(to);
        to.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...m }));
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ...m }));
        to.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...m }));
        to.click();
        await until(() => CB.ws.current() === P.nt);
        await sleep(hoverutil.OPEN_DELAY * 3);
        av(P.nt).dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...pt(av(P.nt)) }));
        await sleep(hoverutil.OPEN_DELAY * 3);
        const afterClick = CB.hoverCards.shown();
        av(P.nt).dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: $1('#wsnav .rail') }));
        av(P.nt).dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...pt(av(P.nt)) }));
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ...pt(av(P.nt)) }));
        await until(() => CB.hoverCards.shown() === P.nt, 2000);
        check('a click on an avatar to switch opens no hover card under the resting pointer; leaving and coming back does (Z8-03)', [afterClick, CB.hoverCards.shown()], ['', P.nt]);
        CB.hoverCards.closeAll();
      }

      // ---- r10: one line beside every section of the rail; on a top view the workspace left keeps a
      // quiet ring on its avatar, the way back by a click, Esc or ⌘[, and the tab row has no pill
      {
        CB.hoverCards.closeAll();
        CB.rail.fit(0);
        // lineOf is a section's line as drawn: its paint and weight, and its top and bottom against
        // the section's tiles, the fold tile included
        const lineOf = sec => {
          const lab = sec.querySelector(':scope > .rail-lab'), cs = getComputedStyle(lab), b = lab.getBoundingClientRect();
          const tiles = [...sec.querySelectorAll(':scope > .rail-avs > *')].map(t => t.getBoundingClientRect());
          const img = cs.backgroundImage, grey = /^linear-gradient\(rgb\(90, 90, 90\)/.test(img) && !/rgba?\((?!90, 90, 90\))/.test(img);
          return [sec.dataset.kind, grey, cs.backgroundSize, Math.round(b.top) === Math.round(Math.min(...tiles.map(t => t.top))) && Math.round(b.bottom) === Math.round(Math.max(...tiles.map(t => t.bottom)))];
        };
        const lines = () => $all('#wsnav .rail .rail-sec').map(lineOf);
        const drawn = kinds => kinds.map(k => [k, true, '1px 100%', true]);
        await until(() => !!$1('#wsnav .rail .rail-sec[data-kind="group"]'));
        const kinds = () => $all('#wsnav .rail .rail-sec').map(x => x.dataset.kind);
        check('r10: every section of your groups and Parked draws the one line: the same neutral, 1px, exactly its tiles\' height (a group\'s own colour no longer)',
          [kinds().includes('group') && kinds().includes('parked'), lines()], [true, drawn(kinds())]);
        CB.ws.setGroupBy('epic');
        await until(() => !!$1('#wsnav .rail .rail-sec[data-kind="epic"]'));
        check('r10: and so does every section by epic: the epic, Other and Parked alike', lines(), drawn(['epic', 'loose', 'parked']));
        const other = $1('#wsnav .rail .rail-sec[data-kind="loose"]') || { dataset: { grp: '' } }, showWas = CB.prefs.get('ui.railFoldShow', 3);
        CB.prefs.set('ui.railFoldShow', 1);
        CB.rail.toggle(other.dataset.grp);
        await until(() => !!$1('#wsnav .rail .rail-sec[data-kind="loose"] .rail-fold'));
        check('r10: a folded section\'s line runs to the bottom of its fold tile', [!!$1('#wsnav .rail .rail-sec[data-kind="loose"] .rail-fold'), lineOf($1('#wsnav .rail .rail-sec[data-kind="loose"]'))], [true, ['loose', true, '1px 100%', true]]);
        CB.rail.toggle(other.dataset.grp);
        CB.prefs.set('ui.railFoldShow', showWas);
        await until(() => !$1('#wsnav .rail .rail-fold'));
        CB.ws.setGroupBy('groups');
        const had = CB.ws.groups.list().map(g => ({ ...g, paths: [...g.paths] }));
        for (const g of had) CB.ws.groups.remove(g.id);
        await until(() => !!$1('#wsnav .rail .rail-lab.bare'));
        check('r10: the lone section of a rail with no groups has no words but the same line', lines(), drawn(['loose', 'parked']));
        // a word as long as one tile allows (railLabel's 7 characters) is wider than the tile in this font
        const wide = CB.ws.groups.create({ name: 'Webhook' }, [P.web]);
        await until(() => !!$1(`#wsnav .rail .rail-sec[data-grp="${wide}"]`));
        const wsec = $1(`#wsnav .rail .rail-sec[data-grp="${wide}"]`);
        check('r10: a word longer than its one tile is cut at the tile: the section and its line no taller than the tile',
          [wsec.querySelectorAll('.av').length, wsec.querySelector('.rail-lab').textContent, lineOf(wsec), Math.round(wsec.getBoundingClientRect().height) === Math.round(wsec.querySelector('.av').getBoundingClientRect().height)],
          [1, 'Webhook', ['group', true, '1px 100%', true], true]);
        CB.ws.groups.restore(had);
        const groupSecs = () => $all('#wsnav .rail .rail-sec[data-kind="group"]').map(s => s.dataset.grp);
        // with no group left the new one took the first id again (wsgrouputil.nextId: w1), which the
        // group put back has too: the one-tile group is gone when its name is
        const groupLabs = () => $all('#wsnav .rail .rail-sec[data-kind="group"] .rail-lab').map(l => l.textContent);
        const restored = await until(() => groupSecs().length > 0 && !groupLabs().includes('Webhook'), 3000, false);
        check('r10: the groups put back are the rail\'s sections again, the one-tile group gone',
          [restored, had.some(g => g.id === wide), CB.ws.groups.list().map(g => g.id), groupSecs().every(id => had.some(g => g.id === id)), groupLabs().includes('Webhook')],
          [true, true, had.map(g => g.id), true, false]);

        const here = CB.ws.current(), fromAvs = () => $all('#wsnav .rail .av[data-from="true"]');
        const shadow = el => (el ? getComputedStyle(el).boxShadow : '');
        CB.shell.tabs.show('home', 'test');
        await until(() => CB.shell.tabs.current() === 'home' && fromAvs().length > 0, 5000);
        const from = fromAvs()[0];
        check('r10: on a top view no pill in the tab row; the workspace left keeps a quiet neutral ring (--g-66, 1.5px inside), never the selection\'s white one or its fill',
          [$all('#homeTabs [data-back], #homebar [data-back]').length, fromAvs().map(a => a.dataset.path === here), from && from.hasAttribute('aria-current'), from && from.hasAttribute('data-cur'), shadow(from), $all('#wsnav .rail .av[data-cur]').length],
          [0, [true], false, false, 'rgb(102, 102, 102) 0px 0px 0px 1.5px inset', 0]);
        if (from) {
          from.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
          from.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
          from.click();
        }
        await until(() => !CB.shell.tabs.current() && CB.ws.current() === here, 5000);
        await until(() => !fromAvs().length);
        check('r10: one click on it goes back as ⌘[ does: the workspace, its avatar selected, the ring gone, and the workspace offering Home back',
          [CB.shell.tabs.current(), CB.ws.current() === here, CB.shell.tabs.backView(), fromAvs().length, !!$1(`#wsnav .rail .av[aria-current="page"][data-path="${CSS.escape(here)}"]`)], ['', true, 'home', 0, true]);
        const esc = (target = document.body) => { const e = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }); target.dispatchEvent(e); return e; };
        const went = [];
        for (const id of ['home', 'stats', 'envs']) {
          CB.shell.tabs.show(id, 'test');
          await until(() => CB.shell.tabs.current() === id && fromAvs().length > 0, 5000);
          const e = esc();
          await until(() => !CB.shell.tabs.current(), 3000);
          went.push([id, e.defaultPrevented, CB.shell.tabs.current(), CB.ws.current() === here]);
        }
        check('r10: Esc on a top view, nothing of its own open, goes back to the workspace left', went, [['home', true, '', true], ['stats', true, '', true], ['envs', true, '', true]]);
        CB.shell.tabs.show('home', 'test');
        await until(() => CB.shell.tabs.current() === 'home' && !!$1('#tabview input:not([type="hidden"])'), 5000);
        const field = $all('#tabview input:not([type="hidden"]), #tabview textarea').find(shown);
        if (field) field.focus();
        esc(field || document.body);
        check('r10: Esc in a field of the view stays on the view, the way back not taken', [!!field, CB.shell.tabs.current(), CB.shell.tabs.backTarget() === here], [true, 'home', true]);
        if (field) field.blur();
        const br = new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true });
        document.body.dispatchEvent(br);
        await until(() => !CB.shell.tabs.current(), 3000);
        check('r10: ⌘[ goes back to it too', [br.defaultPrevented, CB.shell.tabs.current(), CB.ws.current() === here], [true, '', true]);
      }

      {
        // o-a11y r5 walkthrough #10: B on Home shows the Board with the keyboard on it (its shown view's
        // tab), not on the page; and ⌘[ back gives the workspace the keyboard again (focusback.js)
        CB.shell.tabs.show('home', 'test');
        await until(() => CB.shell.tabs.current() === 'home', 3000);
        await sleep(150);
        document.activeElement && document.activeElement.blur();
        const bk = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, cancelable: true });
        document.body.dispatchEvent(bk);
        await until(() => CB.shell.tabs.current() === 'board' && document.activeElement !== document.body, 3000);
        const on = document.activeElement, onBoard = on !== document.body && shown(on) && !!on.closest('#dash, #homeTabs');
        const bb = new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true });
        document.body.dispatchEvent(bb);
        await until(() => !CB.shell.tabs.current() && document.activeElement !== document.body, 3000);
        const back = document.activeElement;
        check('r5 #10: B on Home shows the Board with the keyboard on it; back in the workspace the keyboard is on a shown control of it',
          [bk.defaultPrevented, CB.shell.tabs.current(), onBoard, back !== document.body && shown(back)], [true, '', true, true]);
      }

      // ---- r9b (Z4-22): a card of a workspace not shown reads its ticket's hand-off once, and its chip
      // turns to the hand-off's open question (Decide R-04) as the header's would, with no second read
      {
        CB.hoverCards.closeAll();
        const sync = rel => { const x = new XMLHttpRequest(); x.open('GET', rel, false); x.send(); return x.responseText; };
        const markdown = sync('../test/fixtures/handoff-proj-12.md').replace(/PROJ-12/g, 'ACME-14');
        const before = window.fetch, reads = [];
        window.fetch = async (url, opts = {}) => {
          const u = new URL(String(url), 'http://workbench.test');
          if (u.pathname === '/api/tickets/docs') {
            reads.push(u.searchParams.get('key'));
            const key = u.searchParams.get('key');
            return new Response(JSON.stringify({ handoff: key === 'ACME-14' ? { name: 'ACME-14-review.md', path: '/home/me/ws/ACME-14/docs/ACME-14-review.md', markdown, modified: new Date(Date.now() - 1800000).toISOString() } : null, brief: null, feedback: [], qa: [], plans: [], research: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return before(url, opts);
        };
        try {
          window.NAV_PARK = false;
          await CB.dash.refresh();
          await until(() => CB.inventory.get(P.a14) && !CB.inventory.get(P.a14).parked && !!av(P.a14), 5000);
          if (CB.ws.current() === P.a14) { CB.inventory.activate(P.web); await until(() => CB.ws.current() === P.web); }
          const chipNow = () => { const sc = pop() && pop().querySelector(':scope > .sc'); return sc ? [sc.querySelector('.cw') ? sc.querySelector('.cw').textContent : '', (sc.querySelector('.cseg') || { textContent: '' }).textContent] : null; };
          CB.railPreview.show(av(P.a14), P.a14, { pinned: true });
          await until(() => pop() && pop().dataset.path === P.a14);
          const first = chipNow();
          await until(() => reads.includes('ACME-14'), 3000);
          await until(() => /Decide/.test((chipNow() || [])[1] || ''), 3000);
          const header = CB.crew.cardChip(P.a14);
          check('r9b: a card of a ticket not shown reads its hand-off and its chip turns to the question it left open, the header\'s own (Z4-22)',
            [first, chipNow(), header.action ? header.action.label : '', reads.filter(k => k === 'ACME-14').length, !!pop().querySelector('[data-rpv="open"]')],
            [['Hand-off ready', 'Review hand-off'], ['Hand-off ready', 'Decide R-04'], 'Decide R-04', 1, false]);
          CB.railPreview.hide();
          CB.railPreview.show(av(P.a14), P.a14, { pinned: true });
          check('r9b: opened again within the poll it reads nothing more and draws the question at once', [chipNow()[1], reads.filter(k => k === 'ACME-14').length], ['Decide R-04', 1]);
          CB.railPreview.hide();
        } finally {
          window.fetch = before;
          window.NAV_PARK = true;
        }
      }

      // ---- r10b: a folded face is drawn in its section's order, so switching between two it shows
      // moves nothing; Move rows only in an open section and with the setting on; a section's hand
      // order is used only with the setting on, and kept while it is off
      {
        CB.hoverCards.closeAll();
        const ago4 = m => new Date(Date.now() - m * 60000).toISOString();
        const four = ['f4-a', 'f4-b', 'f4-c', 'f4-d'], fp4 = k => '/fx4/' + k;
        const fix4 = (k, i) => ({ path: fp4(k), key: k, name: k, kind: 'nt', title: 'Item ' + k, state: 'idle', since: ago4(30 + i), status: '', parked: false, ticket: null, repos: [], sessions: [], asks: [], askCount: 0 });
        CB.inventory.addSource('r10b4', () => ({ items: four.map(fix4), asks: [] }));
        CB.inventory.refresh();
        await until(() => four.every(k => CB.inventory.get(fp4(k))));
        CB.ws.setGroupBy('groups');
        const gid = CB.ws.groups.create({ name: 'Four' }, four.map(fp4));
        const was = CB.ws.current(), showWas = CB.prefs.get('ui.railFoldShow', 3), handWas = CB.prefs.get('ui.railByHand', false);
        CB.prefs.set('ui.railFoldShow', 3);
        CB.prefs.set('ui.railByHand', true);
        const sec4 = () => $1(`#wsnav .rail-sec[data-grp="${gid}"]`);
        await until(() => !!sec4());
        const drawn = () => $all(`#wsnav .rail-sec[data-grp="${gid}"] .av[data-path]`).map(a => name(a.dataset.path));
        const open4 = async k => { CB.ws.open(fp4(k)); await until(() => CB.ws.current() === fp4(k) && !!sec4() && sec4().classList.contains('folded') && !!$1(`#wsnav .rail-sec[data-grp="${gid}"] .av[data-path="${CSS.escape(fp4(k))}"][aria-current="page"]`)); };
        if (!sec4().classList.contains('folded')) CB.rail.toggle(gid);
        await open4('f4-c');
        await open4('f4-b');
        const faces = [drawn()];
        for (const k of ['f4-c', 'f4-b', 'f4-c']) { await open4(k); faces.push(drawn()); }
        check('r10b: a section of four folded to three draws its face in the section\'s order, and switching between two shown ones moves nothing',
          faces, [['f4-a', 'f4-b', 'f4-c'], ['f4-a', 'f4-b', 'f4-c'], ['f4-a', 'f4-b', 'f4-c'], ['f4-a', 'f4-b', 'f4-c']]);
        await open4('f4-d');
        check('r10b: opening the hidden one brings it in at its own place, the least recently used going into the fold', drawn(), ['f4-b', 'f4-c', 'f4-d']);
        const rowsOf4 = k => CB.shell.menus.items('item', fp4(k), $1(`#wsnav .av[data-path="${CSS.escape(fp4(k))}"]`)).filter(i => i && /^Move (up|down)$/.test(i.label || '')).length;
        const folded = rowsOf4('f4-c');
        CB.rail.toggle(gid);
        await until(() => !sec4().classList.contains('folded'));
        const opened = rowsOf4('f4-c');
        CB.prefs.set('ui.railByHand', false);
        check('r10b: Move up and Move down only in an open section with the setting on', [folded, opened, rowsOf4('f4-c')], [0, 2, 0]);

        // a section that is not a group of yours: its hand order (ui.railOrder) draws only while the setting is on, and is kept while it is off
        CB.ws.groups.remove(gid);
        CB.ws.setGroupBy('epic');
        const other = () => $1('#wsnav .rail .rail-sec[data-kind="loose"]');
        await until(() => !!other() && other().querySelectorAll('.av[data-path]').length >= 2);
        if (other().classList.contains('folded')) CB.rail.toggle(other().dataset.grp);
        await until(() => !other().classList.contains('folded'));
        const otherOrder = () => [...other().querySelectorAll('.av[data-path]')].map(a => a.dataset.path);
        // each order is one the rail is seen to draw: on, the hand order; off, the steady one again
        const steady = otherOrder(), reversed = [...steady].reverse(), orderWas = CB.prefs.get('ui.railOrder', []);
        CB.prefs.set('ui.railOrder', reversed);
        CB.prefs.set('ui.railByHand', true);
        const onDrawn = await until(() => JSON.stringify(otherOrder()) === JSON.stringify(reversed), 3000);
        CB.prefs.set('ui.railByHand', false);
        const offDrawn = await until(() => JSON.stringify(otherOrder()) === JSON.stringify(steady), 3000);
        check('r10b: on, a section draws in the hand order; off, in its steady order again, ui.railOrder kept for the next time it is on',
          [onDrawn, offDrawn, otherOrder().map(name), JSON.stringify(CB.prefs.get('ui.railOrder', [])) === JSON.stringify(reversed)], [true, true, steady.map(name), true]);
        CB.prefs.set('ui.railOrder', orderWas);
        CB.ws.setGroupBy('groups');
        for (const k of four) CB.ws.close(fp4(k));
        CB.prefs.set('ui.railFoldShow', showWas);
        CB.prefs.set('ui.railByHand', handWas);
        CB.prefs.set('ui.railShut', (CB.prefs.get('ui.railShut', []) || []).filter(x => x !== gid));
        CB.inventory.addSource('r10b4', () => ({ items: [], asks: [] }));
        CB.inventory.refresh();
        if (was) { CB.ws.open(was); await until(() => CB.ws.current() === was); }
      }

      { // r10b: with the Tree unfolded, the row of the workspace left keeps the same quiet ring, and opening it goes back
        CB.hoverCards.closeAll();
        const here = CB.ws.current(), unfold = CB.wsTree.folded();
        if (unfold) CB.wsTree.toggle();
        await until(() => !!$1(`#wsnav .wn-row[data-path="${CSS.escape(here)}"]`));
        CB.shell.tabs.show('home', 'test');
        const fromRow = () => $1('#wsnav .wn-row[data-from="true"]');
        await until(() => CB.shell.tabs.current() === 'home' && !!fromRow(), 5000);
        const r = fromRow();
        check('r10b: with the Tree unfolded the row of the workspace left keeps the quiet ring (--g-66, 1.5px inside), the only one',
          [$all('#wsnav .wn-row[data-from="true"]').length, !!r && r.dataset.path === here, r ? getComputedStyle(r).boxShadow : ''], [1, true, 'rgb(102, 102, 102) 0px 0px 0px 1.5px inset']);
        if (r) r.click();
        await until(() => !CB.shell.tabs.current(), 3000);
        check('r10b: a click on that row goes back as ⌘[ does', [CB.shell.tabs.current(), CB.ws.current() === here, CB.shell.tabs.backView(), $all('#wsnav .wn-row[data-from]').length], ['', true, 'home', 0]);
        if (unfold) CB.wsTree.toggle();
        await until(() => CB.wsTree.folded() === unfold);
      }

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
