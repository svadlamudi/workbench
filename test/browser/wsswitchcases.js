'use strict';
// wsswitchcases.js: the browser test of the Alt+Tab workspace switcher (wsswitch.js), run in
// wsswitch.html (run.mjs) on overviewstub.js's four workspaces. The tabs shown are remembered, most
// recent first, the Home tab among them; a quick Alt+Tab switches to the one shown before without
// drawing the row; a held one draws the tiles (the avatar, the key, the title, the state chip), the
// one shown in slot 1; Tab, Shift+Tab, the arrows and 1 to 9 move the pick, the caption and the quick
// look following it, always shown; letting go of Alt and Enter open the pick as it was left;
// Alt+Shift+Tab starts at the least recent; Esc, a blur and a click beside the row cancel; A runs the
// pick's action from here without going there, and is refused where the action is not one of the
// allowed; the order setting puts the ones that need you first; W closes the pick's tab, the tile
// staying; a workspace without a tab is in the row, a parked one is not; a click on a tile opens it;
// a dialog keeps Alt+Tab from starting. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const base = id => (id === '#dashboard' ? 'Dashboard' : id.split('/').pop());
  const drawn = () => !$1('#wsswitch').classList.contains('hidden');
  const names = () => $all('#wsswitch .sw-t .sw-kt').map(n => n.textContent);
  const picked = () => { const n = $1('#wsswitch .sw-t.on .sw-kt'); return n ? n.textContent : null; };
  const tileOf = name => $all('#wsswitch .sw-t').find(n => n.querySelector('.sw-kt').textContent === name);
  const pickName = name => { const i = names().indexOf(name); down('Digit' + (i + 1), { key: String(i + 1) }); };
  const text = sel => { const n = $1(sel); return n ? n.textContent : null; };
  const down = (code, extra = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, altKey: true, ...extra }));
  const altTab = (extra = {}) => down('Tab', { key: 'Tab', ...extra });
  const altUp = () => document.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft', key: 'Alt', bubbles: true, cancelable: true }));

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const shown = () => base(CB.ws.shown());

      check('the tab shown at the start comes first, the rest in strip order', CB.ws.recent().map(base), ['ACME-12', 'Dashboard', 'web', 'nt-tidy-docs', 'ACME-14']);
      CB.ws.open(P.web);
      await until(() => S.pid === 'web');
      CB.ws.open(P.nt);
      await until(() => S.pid === 'nt-tidy-docs');
      check('each tab shown goes first, and is kept', [CB.ws.recent().map(base), JSON.parse(localStorage.getItem('cb.ws.recent')).map(base)],
        [['nt-tidy-docs', 'web', 'ACME-12', 'Dashboard', 'ACME-14'], ['nt-tidy-docs', 'web', 'ACME-12']]);

      // ---- a quick Alt+Tab
      altTab();
      check('Alt+Tab starts a switch on the tab shown before, the row not drawn yet', [CB.wsSwitch.view() && base(CB.wsSwitch.view().ids[CB.wsSwitch.view().pick]), drawn()], ['web', false]);
      altUp();
      await until(() => S.pid === 'web');
      check('letting go at once shows the tab shown before, never drawing the row', [shown(), drawn(), CB.wsSwitch.view()], ['web', false, null]);
      altTab(); altUp();
      await until(() => S.pid === 'nt-tidy-docs');
      check('a second quick Alt+Tab goes back again', shown(), 'nt-tidy-docs');

      // ---- a held Alt+Tab
      altTab();
      await sleep(400);
      check('held, it draws every workspace, the one shown first, the one before picked', [drawn(), names(), picked()], [true, ['nt-tidy-docs', 'web', 'ACME-12', 'Home', 'ACME-14'], 'web']);
      check('a tile is the rail\'s avatar, its digit, the title and the state chip', [!!$1('#wsswitch .sw-t .av[data-path]'), $all('#wsswitch .sw-num').map(n => n.textContent), !!tileOf('ACME-12').querySelector('.sw-a .sc[data-chip]'), tileOf('ACME-12').querySelector('.sw-tt').textContent],
        [true, ['1', '2', '3', '4', '5'], true, 'Retry the export uploads']);
      check('the quick look shows at once, with no key', [!!$1('#wsswitch .sw-look .wp'), text('#wsswitch .sw-look .wp-lbl')], [true, 'Agent · last activity']);
      const legend = () => $all('#wsswitch .sw-foot .sw-k').map(k => k.textContent);
      const orderNow = () => [text('#wsswitch .sw-order .sw-ol'), $all('#wsswitch .sw-order .sw-ob').map(b => b.textContent), text('#wsswitch .sw-order .sw-ob[aria-pressed="true"]')];
      check('the legend names the keys in plain words', legend(), ['⇥next', '⇧⇥back', 'release ⌥open', 'Arun its action', 'Wclose', '1–9select', 'Esccancel']);
      check('the order is a labelled two-way switch, not a hint', orderNow(), ['Order', ['Most recent', 'Needs you'], 'Most recent']);
      const segs = $all('#wsswitch .sw-t').map(n => [n.dataset.id, n.querySelector('.sw-a .cseg')]).filter(x => x[1]);
      check('a tile\'s segment is the short verb of its chip\'s action', segs.map(x => x[1].textContent), segs.map(x => chiputil.verb(CB.crew.chip(x[0]).action.label)));
      check('a stopped tile keeps a neutral segment: red is the state, orange only an ask', $all('#wsswitch .sw-a .sc[data-tone="fail"] .cseg.go').length, 0);
      check('no tile carries the old chip markup', [$all('#wsswitch .cc, #wsswitch [data-chip-next]').length, $all('#wsswitch .sc[title]').length], [0, 0]);
      altTab();
      check('Tab steps forward', picked(), 'ACME-12');
      const pickedChip = () => CB.crew.chip($1('#wsswitch .sw-t.on').dataset.id);
      check('the caption follows: the chip with its action\'s full label, the step and the title, no "from here"',
        [!!$1('#wsswitch .sw-caption > .sc'), text('#wsswitch .sw-caption .cseg'), text('#wsswitch .sw-ctx').includes('Retry the export uploads'), /from here/.test(text('#wsswitch .sw-caption'))],
        [true, pickedChip().action ? pickedChip().action.label : null, true, false]);
      {
        // o-a11y r5 walkthrough #7: the keyboard stays behind the row, so a polite status outside it says
        // the tile picked, its place in the row too
        const st = $1('.sw-said[role="status"]'), n = $all('#wsswitch .sw-t').length, at = $all('#wsswitch .sw-t').indexOf($1('#wsswitch .sw-t.on')) + 1;
        check('r5 #7: a polite status outside the row says the tile picked and where it is in the row',
          [!!st && !$1('#wsswitch').contains(st), !!st && st.textContent.includes('Retry the export uploads'), !!st && st.textContent.endsWith(`, ${at} of ${n}`)], [true, true, true]);
        const state = $1('#wsswitch .sw-caption .sc').getAttribute('aria-label');
        check('r21: the row is a listbox named Workspaces, and the status says the picked tile\'s state as its chip does, before its place in the row',
          [$1('#wsswitch .sw-row').getAttribute('role'), $1('#wsswitch .sw-row').getAttribute('aria-label'), !!state && st.textContent.endsWith(`, ${state}, ${at} of ${n}`)], ['listbox', 'Workspaces', true]);
      }
      const said = $1('#wsswitch .sw-caption').textContent + $1('#wsswitch .sw-look').textContent;
      const asked = CB.inventory.get($1('#wsswitch .sw-t.on').dataset.id).asks.map(a => a.title).filter(Boolean);
      check('the quick look lists an ask once: no second "Needs you" column', [$all('#wsswitch .sw-look .wp-lbl').map(l => l.textContent).includes('Needs you'), asked.map(t => said.split(t).length - 1).filter(n => n > 1)], [false, []]);
      check('the quick look follows the pick: its pull request', [text('#wsswitch .sw-look .wp-pr .wp-nm')], ['api#251']);
      {
        // every grey word in the row and the quick look reads at 4.5:1 or more on what it lies on (L-11)
        const rgb = c => { const n = (c.match(/[\d.]+/g) || []).map(Number); return c.startsWith('color(') ? n.map((v, i) => (i < 3 ? v * 255 : v)) : n; };
        const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        // bgOf is what el's text lies on as drawn: its fills up to the first opaque one, the translucent
        // ones (the picked tile's) laid over it
        const bgOf = el => {
          const layers = [];
          for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor), a = c.length === 4 ? c[3] : 1; if (a > 0) { layers.push([c[0], c[1], c[2], a]); if (a >= 1) break; } }
          return layers.reverse().reduce((under, [r, g, b, a]) => [r, g, b].map((v, i) => v * a + under[i] * (1 - a)), [0, 0, 0]);
        };
        const ratio = el => { const a = lum(rgb(getComputedStyle(el).color)), b = lum(bgOf(el)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
        // every grey word drawn in the switcher, the picked tile's number and state too, and the file icons
        const grey = el => { const [r, g, b] = rgb(getComputedStyle(el).color); return Math.abs(r - g) < 2 && Math.abs(g - b) < 2; };
        const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        const words = $all('#wsswitch *').filter(el => el.getClientRects().length && ownText(el) && grey(el));
        const low = [...words, ...$all('#wsswitch .wp-f svg')].filter(el => el.getClientRects().length && ratio(el) < 4.5)
          .map(el => `${el.className.baseVal != null ? 'svg' : el.className}${el.closest('.sw-t.on') ? ' (picked)' : ''} ${ratio(el).toFixed(2)}`);
        check('the switcher\'s grey words and file icons read at 4.5:1 or more on what they lie on, the picked tile\'s number and state too (L-11)',
          [words.some(el => el.closest('.sw-t.on') && el.classList.contains('sw-num')), low], [true, []]);
      }
      altTab({ shiftKey: true });
      check('Shift+Tab steps back', picked(), 'web');
      down('ArrowRight'); down('ArrowRight');
      check('the arrows step too', picked(), 'Home');
      check('r21: the Home tile\'s status says Home and where it stands, not its place alone', /^Home · /.test($1('.sw-said').textContent), true);
      // the Home look is Home's bar (homeutil.summary): the same numbers, words and order
      const summary = homeutil.summary(CB.inventory.all(), CB.asks.list());
      check('Home has a quick look of its own: the workspaces by state', [!!$1('#wsswitch .sw-look .wp'), text('#wsswitch .sw-look .wp-lbl'), $all('#wsswitch .wp-stat').map(n => n.textContent).join(' ')],
        [true, 'Workspaces by state', summary.segments.filter(x => x.n || x.id === 'you').map(x => x.n + x.label).join(' ')]);
      check('the Home tile says the live summary of the same numbers, and has no chip', [tileOf('Home').querySelector('.sw-tt').textContent, !!tileOf('Home').querySelector('.sc')], [summary.line, false]);
      down('ArrowRight'); down('ArrowRight');
      check('stepping wraps around', picked(), 'nt-tidy-docs');
      down('Digit5', { key: '5' });
      check('a digit moves the pick and opens nothing', [picked(), drawn(), shown()], ['ACME-14', true, 'nt-tidy-docs']);
      down('Digit9', { key: '9' });
      check('a digit past the last tile does nothing', picked(), 'ACME-14');
      down('Digit4', { key: '4' });
      check('the quick look is still there after every move', !!$1('#wsswitch .sw-look .wp'), true);
      altUp();
      await until(() => CB.ws.shown() === '#dashboard');
      check('letting go of Alt shows the pick: the Dashboard', [CB.ws.shown(), drawn(), !$1('#dash').classList.contains('hidden')], ['#dashboard', false, true]);
      check('the Dashboard goes first in turn', CB.ws.recent().map(base).slice(0, 2), ['Dashboard', 'nt-tidy-docs']);

      // ---- Alt+Shift+Tab, cancelling
      altTab({ shiftKey: true });
      await sleep(400);
      check('Alt+Shift+Tab starts at the least recent', picked(), 'ACME-14');
      down('Escape');
      altUp();
      await sleep(200);
      check('Esc cancels: nothing switches, the row goes', [CB.ws.shown(), drawn(), CB.wsSwitch.view()], ['#dashboard', false, null]);
      altTab();
      await sleep(400);
      const pickedThen = picked();
      down('Escape', { altKey: false });
      const closed = [drawn(), CB.wsSwitch.view()];
      altUp();
      await sleep(200);
      check('Esc that does not say Alt is down cancels too: it closes the row and stays put, and letting go of Alt after it does nothing', [!!pickedThen, closed, CB.ws.shown(), CB.wsSwitch.view()], [true, [false, null], '#dashboard', null]);

      altTab(); await sleep(400);
      dispatchEvent(new FocusEvent('blur'));
      settleDraws();
      check('the window losing the keyboard cancels', [CB.ws.shown(), drawn()], ['#dashboard', false]);

      altTab(); await sleep(400);
      $1('#wsswitch').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      settleDraws();
      check('a click beside the row cancels', [CB.ws.shown(), drawn()], ['#dashboard', false]);

      // ---- other keys belong to the switch while it shows
      altTab(); await sleep(400);
      down('KeyB', { key: 'b', ctrlKey: true, altKey: true });
      check('other keys do nothing while it shows', [CB.ws.shown(), drawn(), picked()], ['#dashboard', true, 'nt-tidy-docs']);
      down('Escape'); altUp();

      // ---- Enter opens the pick as it was left
      altTab(); await sleep(400);
      down('Enter', { key: 'Enter' });
      await until(() => S.pid === 'nt-tidy-docs');
      check('Enter opens the pick, as letting go does', [shown(), drawn()], ['nt-tidy-docs', false]);
      altUp();

      // ---- A runs the pick's action from here
      const RAN = [];
      let finish = null;
      CB.shell.primary.register({ id: 'pull', order: 1, applies: it => it.path === P.a14, label: () => 'Pull', consequence: () => 'Pulls in the latest main', run: it => new Promise(r => { RAN.push(base(it.path)); finish = r; }) });
      await until(() => { const c = CB.crew.chip(P.a14); return !!(c && c.action && c.action.label === 'Pull'); });
      altTab(); await sleep(400);
      pickName('ACME-14');
      check('a tile whose action A may run says so in the caption', [picked(), text('#wsswitch .sw-act[data-sw="act"]'), text('.sw-t.on .cseg')], ['ACME-14', 'ARun it', 'Pull']);
      down('KeyA', { key: 'a' });
      check('A runs the action in place: the tile says it runs, nothing switches', [RAN, text('.sw-t.on .sw-run'), shown(), drawn()], [['ACME-14'], 'Pulling…', 'nt-tidy-docs', true]);
      down('KeyA', { key: 'a' });
      check('a second A while it runs starts nothing', RAN, ['ACME-14']);
      altUp();
      await sleep(100);
      check('letting go of Alt after A keeps the row and the workspace you are in', [drawn(), shown(), CB.wsSwitch.view().held], [true, 'nt-tidy-docs', false]);
      finish();
      await until(() => !!$1('#wsswitch .sw-t.ok'));
      check('done, the tile takes a green edge', tileOf('ACME-14').classList.contains('ok'), true);
      pickName('ACME-12');
      check('the pick before a refused A: Run it in its place, off, saying why (w127b)', [picked(), (b => b && [b.getAttribute('aria-disabled'), b.title])($1('#wsswitch .sw-act[data-sw="act"]'))], ['ACME-12', ['true', 'Nothing to run from here: open it']]);
      down('KeyA', { key: 'a' });
      check('A is refused where the action is not one it may run, and says why', [RAN, text('#wsswitch .sw-note'), shown(), drawn()], [['ACME-14'], 'A runs only Resume, Continue, Send round and Pull without opening it', 'nt-tidy-docs', true]);
      pickName('Home');
      down('KeyA', { key: 'a' });
      check('A does nothing on Home', [picked(), RAN, drawn()], ['Home', ['ACME-14'], true]);
      down('Escape');
      check('Esc after A: you never left', [shown(), drawn()], ['nt-tidy-docs', false]);
      CB.shell.primary.unregister('pull');

      // ---- the order setting
      check('Settings has the order, Most recent by default', (r => r && [r.def, r.choices.map(c => c[1])])(settingsutil.ROWS.find(r => r.key === 'ui.switchOrder')), ['recent', ['Most recent', 'Needs you first']]);
      const motionOf = el => el ? el.getAnimations().map(a => [Math.round(a.effect.getTiming().duration), String(a.effect.getKeyframes()[0].opacity), a.effect.getKeyframes()[0].translate]) : null;
      const finishAll = async () => { document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); }); await sleep(0); };
      CB.motion.reduced(false);
      altTab(); await sleep(400);
      check('Most recent: Home, shown before, is second', names(), ['nt-tidy-docs', 'Home', 'web', 'ACME-12', 'ACME-14']);
      check('the row opens as ⌘J does: its scrim fades and its sheet fades and settles 6px over --motion-fast (MO-chrome-7)', [motionOf($1('#wsswitch')), motionOf($1('#wsswitch .sw-sheet'))], [[[120, '0', '0px']], [[120, '0', '0px -6px']]]);
      await finishAll();
      {
        const homeLine = () => text('#wsswitch .sw-ht .sw-tt'), line0 = homeLine();
        const realAsks = CB.asks.list;
        CB.asks.list = () => [...realAsks(), { id: 'mo-1', kind: 'question', key: 'OUT-1', state: 'open', title: 'Keep the old flag?' }];
        CB.emit('inventory');
        await until(() => homeLine() !== line0, 3000);
        const tt = $1('#wsswitch .sw-ht .sw-tt');
        check('a count of the Home tile that changes while the row shows cross-fades, its box in place (MO-chrome-7)', [homeLine() !== line0, motionOf(tt).map(m => m.slice(0, 2))], [true, [[100, '0.35']]]);
        await finishAll();
        CB.asks.list = realAsks;
        CB.emit('inventory');
        await until(() => homeLine() === line0, 3000);
        await finishAll();
      }
      down('Escape'); altUp();
      const copy = $1('.mo-copy');
      check('Esc: the row goes at once, a still inert copy fading out where it was', [CB.wsSwitch.view(), $1('#wsswitch').classList.contains('hidden'), !!copy && copy.inert, motionOf(copy)], [null, true, true, [[120, '1', '0px']]]);
      await finishAll();
      CB.motion.reduced(null);
      altTab(); await sleep(400);
      check('under reduced motion it opens with no animation', [drawn(), motionOf($1('#wsswitch')), motionOf($1('#wsswitch .sw-sheet'))], [true, [], []]);
      down('Escape'); altUp();
      check('nor leaves a copy as it closes', !!$1('.mo-copy'), false);
      CB.prefs.set('ui.switchOrder', 'needs');
      altTab(); await sleep(400);
      check('Needs you first: slot 1 stays, the ones waiting on you come next (ACME-14 is yours to start), Home after', [names(), picked(), text('#wsswitch .sw-order .sw-ob[aria-pressed="true"]')], [['nt-tidy-docs', 'web', 'ACME-12', 'ACME-14', 'Home'], 'web', 'Needs you']);
      check('Needs you first is the one bucketing\'s set', names().filter(n => n !== 'Home').slice(1).filter(n => CB.inventory.bucket(CB.inventory.all().find(i => (i.key || i.name) === n)) === 'you'), CB.inventory.buckets().you.map(i => i.key || i.name).filter(n => n !== names()[0] && names().includes(n)).sort((a, b) => names().indexOf(a) - names().indexOf(b)));
      await finishAll();
      CB.motion.reduced(false);
      const placesWas = Object.fromEntries($all('#wsswitch .sw-t').map(t => [t.dataset.id, Math.round(t.getBoundingClientRect().left)]));
      down('KeyO', { key: 'o' });
      const slid = $all('#wsswitch .sw-t').filter(t => t.getAnimations().some(a => 'transform' in a.effect.getKeyframes()[0]));
      check('the tiles that change place slide from where they were to their new one over --motion-size (MO-chrome-7)',
        [slid.length >= 2, slid.every(t => Math.abs(Math.round(t.getBoundingClientRect().left) - placesWas[t.dataset.id]) <= 1), slid.map(t => Math.round(t.getAnimations()[0].effect.getTiming().duration))], [true, true, slid.map(() => 170)]);
      await finishAll();
      CB.motion.reduced(null);
      check('O switches the order where you are: back to Most recent, the pref kept', [text('#wsswitch .sw-order .sw-ob[aria-pressed="true"]'), CB.prefs.get('ui.switchOrder'), names()[1]], ['Most recent', 'recent', 'Home']);
      CB.prefs.set('ui.switchOrder', 'needs');
      down('Escape'); altUp();
      altTab(); altUp();
      await until(() => CB.ws.shown() === '#dashboard');
      check('a quick tap still goes to the one shown before, whatever the order', CB.ws.shown(), '#dashboard');
      CB.prefs.set('ui.switchOrder', 'recent');
      altTab(); altUp();
      await until(() => S.pid === 'nt-tidy-docs' && CB.ws.shown() !== '#dashboard');

      // ---- W closes the pick's tab
      altTab(); await sleep(400);
      pickName('ACME-14');
      check('the pick before closing', picked(), 'ACME-14');
      down('KeyW', { key: 'w' });
      check('W closes the pick\'s tab, the switch going on; the workspace stays in the row, which holds every one not parked', [CB.ws.list().map(t => base(t.path)), names().includes('ACME-14'), picked(), drawn(), (x => !!x && x.disabled)(tileOf('ACME-14').querySelector('.sw-close'))],
        [['ACME-12', 'web', 'nt-tidy-docs'], true, 'ACME-14', true, true]); // its ✕ in its place, off: not open in a tab (w127b)
      down('KeyW', { key: 'w' });
      check('W on a workspace without a tab does nothing', [CB.ws.list().length, drawn()], [3, true]);
      down('Escape'); altUp();

      // ---- parked workspaces stay out
      CB.inventory.addSource('test-parked', () => ({ items: [{ path: '/home/me/ws/ACME-90', key: 'ACME-90', name: 'ACME-90', kind: 'ticket', parked: true }, { path: '/home/me/ws/ACME-91', key: 'ACME-91', name: 'ACME-91', kind: 'ticket' }] }));
      CB.inventory.refresh();
      CB.wsSwitch.show();
      check('a parked workspace is not in the row, one without a tab is', [names().includes('ACME-90'), names().includes('ACME-91')], [false, true]);
      CB.wsSwitch.hide();

      // ---- the Home tile names what rests by what it is: Quiet with none parked by you (W57-2)
      const restWords = () => { CB.wsSwitch.show(); const t = $1('#wsswitch .sw-look').textContent; CB.wsSwitch.hide(); return [/Parked & quiet/.test(t), /Quiet/.test(t), /Parked/.test(t)]; };
      const OLD = new Date(Date.now() - 20 * 864e5).toISOString();
      CB.inventory.addSource('test-parked', () => ({ items: [{ path: '/home/me/ws/ACME-92', key: 'ACME-92', name: 'ACME-92', kind: 'ticket', parked: true, since: OLD, card: { lane: 'review' } }] }));
      CB.inventory.refresh();
      const quietOnly = restWords();
      CB.inventory.addSource('test-parked', () => ({ items: [{ path: '/home/me/ws/ACME-90', key: 'ACME-90', name: 'ACME-90', kind: 'ticket', parked: true }] }));
      CB.inventory.refresh();
      check('the Home tile says Quiet when only quiet ones rest, Parked when only parked ones do, never "Parked & quiet" for one kind', [quietOnly, restWords()], [[false, true, false], [false, false, true]]);

      // ---- the mouse
      CB.wsSwitch.show();
      check('show draws it at once, the one before picked', [drawn(), picked()], [true, 'Home']);
      altUp();
      check('letting go of Alt leaves a switch shown by command', drawn(), true);
      tileOf('ACME-14').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      await until(() => S.pid === 'acme-14');
      check('a click on a tile opens it, a workspace without a tab too', [shown(), drawn()], ['ACME-14', false]);

      // ---- a dialog keeps it from starting
      const m = document.createElement('div');
      m.className = 'modal';
      document.body.appendChild(m);
      altTab();
      check('Alt+Tab does nothing over a dialog', CB.wsSwitch.view(), null);
      m.remove();

      check('the help lists Alt+Tab', CB.help.some(([k]) => k.startsWith('Alt+Tab')), true);
      check('no errors on the page', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
