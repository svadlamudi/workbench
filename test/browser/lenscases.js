'use strict';
// lenscases.js: the accessibility lens as a gate (D50), run in lens.html (run.mjs) on the whole app as
// boot.html boots it, with lens.js's lenses. The runner asks for reduced motion, so on the Add project
// dialog a boot with no project opens, Home, the Board, Environments, Stats, Settings, Help, ⌘K and
// ⌘J, in both themes: nothing has a transition or an animation that lasts, nothing is still running,
// and no text or icon drawn in a theme's colour token on a theme's surface token reads under its WCAG
// threshold (text 4.5:1, large text 3:1, icons 3:1; a component's own greys are the audit's, not this
// gate's). The contrast lens skips a disabled control (WCAG exempts it), measures one shown only on
// hover or focus at its shown opacity, and lists, unmeasured, one nothing shows. Then the shared
// links, chips and buttons take a 24px square of clicks without moving (.hit, G-34): a pane's filter
// chip, its section link, a small button and the status bar's key, a control inside one keeping its
// own clicks. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const THEMES = { 'material-darker': 'Material Darker', 'new-ui-dark': 'New UI Dark' };
  // TITLES are the window titles of the screens that are pages (the rest are dialogs over one)
  const TITLES = { Home: 'Home – Workbench', 'the Board': 'Board – Workbench', Environments: 'Environments – Workbench', Stats: 'Stats – Workbench', Settings: 'Settings – Workbench' };
  // SHOWS are what a screen must show for its checks to cover it (Today's list card on Home)
  const SHOWS = { Home: '.hm-tasks', 'the anvil card': '.hovcard.pop-anvil .anv-row', Push: '.modal' };
  // page is what names the page: the main regions and the level-1 headings shown outside a dialog
  // (a heading's level is its aria-level, else its tag's)
  const levelOf = h => h.getAttribute('aria-level') || (/^H[1-6]$/.test(h.tagName) ? h.tagName[1] : '2');
  const page = () => ({ mains: document.querySelectorAll('[role="main"], main').length, h1: [...document.querySelectorAll('h1, h2, [role="heading"]')].filter(h => levelOf(h) === '1' && h.getClientRects().length && !h.closest('.modal, [role="dialog"], #setupWiz')).length });
  const SCREENS = [
    ['Add project', () => { if (!document.querySelector('.modal .cancel')) addProjectDialog(); }, () => { const b = document.querySelector('.modal .cancel'); if (b) b.click(); }],
    ['Home', () => CB.shell.tabs.show('home', 'lens')],
    ['the Board', () => CB.shell.tabs.show('board', 'lens')],
    ['Environments', () => CB.shell.tabs.show('envs', 'lens')],
    ['Stats', () => CB.shell.tabs.show('stats', 'lens')],
    ['Settings', () => CB.settings.open(), () => CB.settings.close()],
    ['Help', () => CB.helpOverlay.open('keyboard'), () => CB.helpOverlay.close()],
    ['⌘K', () => CB.palette.open(), () => CB.palette.close()],
    ['⌘J', () => CB.wsJump.open(), () => CB.wsJump.close()],
    // o-a11y r3 sweep: what landed on 2026-12-19, the anvil's card by the keyboard's way in and the Push question
    ['the anvil card', () => CB.anvilCard.show([...document.querySelectorAll('[data-anvil-home]')].find(a => a.getClientRects().length)), () => CB.hoverCards.closeAll()],
    ['Push', () => { CB.confirm({ ...prsutil.pushConfirm([{ name: 'web', ahead: 7, commits: [{ sha: 'a1b2c3d', subject: 'Tidy the pane heads' }, { sha: 'e4f5a6b', subject: 'Name the strip buttons' }] }, { name: 'api', ahead: 1, commits: [{ sha: 'c7d8e9f', subject: 'Read the day digest once' }] }]), icon: 'pr', start: 'cancel' }); },
      () => { const c = [...document.querySelectorAll('.modal button')].find(b => b.textContent.trim() === 'Cancel'); if (c) c.click(); }],
  ];
  // headingSkips lists the headings shown that skip a level (Z8-16): a dialog's first is an h2 at
  // most, the page's an h1, and each is at most one level under the one before it in its dialog or page
  const headingSkips = () => {
    const out = [], last = new Map();
    for (const h of document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')) {
      if (!h.getClientRects().length || h.closest('[hidden], [aria-hidden="true"], .hidden')) continue;
      const scope = h.closest('[role="dialog"], .modal') || document.body, n = +levelOf(h), was = last.has(scope) ? last.get(scope) : scope === document.body ? 0 : 1;
      if (n > was + 1) out.push(`h${n} after h${was}: ${(h.className || h.tagName.toLowerCase())} "${h.textContent.trim().slice(0, 30)}"`);
      last.set(scope, n);
    }
    return out;
  };
  const tokenised = rule => /var\(--/.test(rule.value) || rule.sel === '(page)';
  // tokenText is the contrast findings of a theme's colour token on its surface token, the token pair
  // itself under the threshold (raw: before a component's own opacity)
  const tokenText = c => c.findings.filter(f => tokenised(f.rule) && tokenised(f.bgRule) && f.raw < f.need)
    .map(f => `${f.rule.file} ${f.rule.sel} (${f.rule.value}) on ${f.bgRule.sel} (${f.bgRule.value}): ${f.raw}`);
  const moving = m => m.findings.map(f => `${f.rule.file} ${f.rule.sel}: ${f.kind} ${f.what} ${f.secs}s`)
    .concat(m.running.filter(a => a.infinite || a.ms > 10).map(a => `${a.el}: ${a.name} running ${a.infinite ? 'forever' : a.ms + 'ms'}`));

  // oneOfSeveral lists the "one of several" controls on screen out of the two patterns (Z8-15): a tab
  // outside a tablist, a radio outside a radiogroup, aria-selected or aria-checked on a role that has
  // neither (the rail's avatars, Home and Settings keep theirs as a styling hook, see a11yguard.test.js)
  const shown = el => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"], .hidden');
  const oneOfSeveral = () => [
    ...[...document.querySelectorAll('[role="tab"]')].filter(e => shown(e) && !e.closest('[role="tablist"]')).map(e => 'tab outside a tablist: ' + (e.className || e.tagName)),
    ...[...document.querySelectorAll('[role="radio"]')].filter(e => shown(e) && !e.closest('[role="radiogroup"]')).map(e => 'radio outside a radiogroup: ' + (e.className || e.tagName)),
    ...[...document.querySelectorAll('button[aria-selected]:not([role]), button[aria-checked]:not([role])')].filter(shown).map(e => 'state on a plain button: ' + (e.className || e.tagName)),
  ];
  // MANUAL are the groups whose arrows move the focus alone, Enter or Space then opening what it is on:
  // the top-level views (shell.js's top tabs), each heavy to open. Every other tablist and radiogroup
  // picks what the arrow lands on (seg.js, or a group's own handler that does the same), the fewest
  // steps. docs/frontend.md › One of each control
  const MANUAL = '#homeTabs';
  // activation presses the arrow along each group on screen from its picked item and tells, for each
  // group that does not follow its rule, what it did; the group's pick is put back after
  const activation = async () => {
    const out = [];
    for (const g of [...document.querySelectorAll('[role="tablist"], [role="radiogroup"]')].filter(shown)) {
      const role = g.getAttribute('role') === 'tablist' ? 'tab' : 'radio', state = role === 'tab' ? 'aria-selected' : 'aria-checked';
      const items = grp => [...grp.querySelectorAll(`[role="${role}"]`)].filter(x => x.closest(`[role="${grp.getAttribute('role')}"]`) === grp && shown(x) && !x.disabled && x.getAttribute('aria-disabled') !== 'true');
      const all = items(g), was = all.find(x => x.getAttribute(state) === 'true');
      if (all.length < 2 || !was) continue;
      const id = x => x.dataset.tab || x.dataset.mode || x.dataset.p || x.dataset.v || x.dataset.view || x.value || x.textContent.trim();
      const name = `${g.id ? '#' + g.id : g.className || g.tagName} (${role})`, from = id(was);
      was.focus();
      if (document.activeElement !== was) continue; // inert: behind a dialog, or on a page not shown
      const key = g.getAttribute('aria-orientation') === 'vertical' ? 'ArrowDown' : 'ArrowRight';
      was.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
      await sleep(80);
      // a pick may draw the group again: read it from where the focus is now
      const on = document.activeElement, at = (on && on.closest(`[role="${g.getAttribute('role')}"]`)) || g;
      const picked = items(at).find(x => x.getAttribute(state) === 'true');
      const moved = !!on && on.getAttribute('role') === role && id(on) !== from, followed = moved && !!picked && id(picked) === id(on), stayed = !!picked && id(picked) === from;
      const manual = g.matches(MANUAL);
      if (!moved) out.push(`${name}: the arrow left the focus where it was`);
      else if (manual && !stayed) out.push(`${name}: a top-level view opened on the arrow (manual: Enter opens)`);
      else if (!manual && !followed) out.push(`${name}: the arrow moved the focus but did not pick (automatic)`);
      const back = items(at).find(x => id(x) === from);
      if (back && !stayed) back.click();
      await sleep(80);
    }
    return out;
  };
  // stops lists the groups on screen (a tablist or a radiogroup) that are not one tab stop: Tab goes
  // to the picked one, the arrows along the rest (walkthrough #5)
  const stops = () => [...document.querySelectorAll('[role="tablist"], [role="radiogroup"]')].filter(shown).flatMap(g => {
    const role = g.getAttribute('role') === 'tablist' ? 'tab' : 'radio';
    const all = [...g.querySelectorAll(`[role="${role}"]`)].filter(x => x.closest(`[role="${g.getAttribute('role')}"]`) === g && shown(x) && !x.disabled);
    const n = all.filter(x => x.tabIndex >= 0).length;
    return all.length > 1 && n !== 1 ? [`${g.getAttribute('aria-label') || g.className} (${role}): ${n} tab stops of ${all.length}`] : [];
  });
  // takes is whether a click at (x, y) lands on el or inside it
  const takes = (el, x, y) => { const at = document.elementFromPoint(x, y); return !!at && (at === el || el.contains(at)); };
  const square = el => {
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    return { h: Math.round(r.height), above: takes(el, cx, cy - 11.5), below: takes(el, cx, cy + 11.5) };
  };

  // inFlight counts the requests out: a screen is read once the ones its opening asked are answered
  // and drawn (a fixture read from disk takes real time; a fixed pause read some screens' skeletons)
  let inFlight = 0;
  const fetchWas = window.fetch;
  window.fetch = (...a) => { inFlight++; const p = fetchWas(...a); p.then(() => {}, () => {}).then(() => { inFlight--; }); return p; };
  // (no frames here: with nothing else scheduled, a headless page's next frame waits on its virtual
  // clock reaching a later timer; the views' draws are flushed instead, which starts their reads now)
  const loadingShown = () => [...document.querySelectorAll('.pa-sks, [data-loading]')].some(e => e.getClientRects().length);
  async function settled(screen) {
    CB.draws.flush();
    await sleep(0);
    await until(() => inFlight === 0 && !loadingShown(), 20000, `${screen} answered and drawn`);
    CB.draws.flush();
    await sleep(0);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => LOG.some(e => e.what === 'cb:ready'));
      const L = window.__lens;
      check('the runner asks for reduced motion', matchMedia('(prefers-reduced-motion: reduce)').matches, true);
      check('a boot with no project opens Add project', !!document.querySelector('.modal .cancel'), true);
      for (const [theme, name] of Object.entries(THEMES)) {
        CB.theme.set(theme);
        for (const [screen, open, close] of SCREENS) {
          open();
          await settled(screen);
          L.reset();
          const c = L.contrast(), m = L.motion();
          check(`${name}, ${screen}: shows its text`, c.texts > 20, true);
          check(`${name}, ${screen}: no theme token reads under its threshold`, tokenText(c), []);
          check(`${name}, ${screen}: no text or icon on screen reads under 3:1, whatever draws it`, c.findings.filter(f => f.ratio < 3).map(f => `${f.el} ${f.fg} on ${f.bg}: ${f.ratio} (${f.rule.file} ${f.rule.sel})`), []);
          check(`${name}, ${screen}: with reduced motion nothing moves`, moving(m), []);
          if (theme === 'material-darker') {
            if (screen === 'Settings') check('Settings opens with the keyboard on its search box, at the top (r5 #4)', [document.activeElement.classList.contains('set-search'), document.activeElement.getBoundingClientRect().bottom <= innerHeight], [true, true]);
            check(`${screen}: one main region, one heading`, page(), { mains: 1, h1: 1 });
            check(`${screen}: no heading skips a level, in a dialog or on the page (Z8-16)`, headingSkips(), []);
            if (TITLES[screen]) check(`${screen}: the window's title names it`, document.title, TITLES[screen]);
            if (SHOWS[screen]) check(`${screen}: shows ${SHOWS[screen]}`, [...document.querySelectorAll(SHOWS[screen])].some(e => e.getClientRects().length), true);
            check(`${screen}: every control has a name`, L.names().findings.map(f => `${f.el} ×${f.n}`), []);
            const sheet = [...document.querySelectorAll('.modal')].find(m => m.getClientRects().length);
            if (sheet) check(`${screen}: the dialog's corner is the sheets' 12px`, getComputedStyle(sheet).borderTopLeftRadius, '12px');
            check(`${screen}: no field is named by its placeholder alone (Z8-16)`, L.names().placeholder.map(f => `${f.el} ×${f.n}`), []);
            check(`${screen}: every tab is in a tablist, every radio in a radiogroup, and no plain button says it is selected or checked (Z8-15)`, oneOfSeveral(), []);
            check(`${screen}: each tablist and radiogroup is one tab stop (r5)`, stops(), []);
            check(`${screen}: the top-level views' tabs activate by hand, every other tablist and radiogroup on the arrow (r4)`, await activation(), []);
            check(`${screen}: nothing to click under 24px reaches another target`, L.targets().findings.map(f => `${f.el} ${f.w}x${f.h} near ${f.near}`), []);
            check(`${screen}: everything to click takes clicks over 24x24 at least, near another target or not (G-34)`, L.targets().small.map(f => `${f.el} ${f.w}x${f.h}`), []);
          }
          if (close) close();
          await sleep(100);
        }
      }

      {
        // o-a11y r3 sweep: the anvil's card is a navigation of the views, not a menu; the keyboard's
        // way in (Space on the anvil) puts the focus on the view shown, ↓ End move along, Esc closes it
        // and gives the focus back to the anvil
        CB.theme.set('material-darker');
        CB.shell.tabs.show('home', 'lens');
        await sleep(200);
        const anvil = [...document.querySelectorAll('[data-anvil-home]')].find(a => a.getClientRects().length);
        const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === ' ' ? 'Space' : k, bubbles: true, cancelable: true }));
        anvil.focus();
        const shut = anvil.getAttribute('aria-expanded');
        key(anvil, ' ');
        await sleep(300);
        const ex = anvil.getAttribute('aria-expanded'), ctl = document.getElementById(anvil.getAttribute('aria-controls') || '-'), holds = !!ctl && !!ctl.querySelector('.anv-card');
        const cardEl = document.querySelector('.hovcard.pop-anvil .anv-card');
        const rowsOf = () => [...document.querySelectorAll('.hovcard.pop-anvil .anv-row')];
        const at = () => rowsOf().indexOf(document.activeElement);
        const first = [at(), rowsOf().findIndex(r => r.getAttribute('aria-current') === 'page')];
        key(document.activeElement, 'ArrowDown');
        const down = at();
        key(document.activeElement, 'End');
        const end = at(), n = rowsOf().length;
        key(document.activeElement, 'Escape');
        await sleep(100);
        check('the anvil says its card is shut, then open and which element it is, then shut again (r4)',
          [shut, ex, holds, anvil.getAttribute('aria-expanded'), anvil.hasAttribute('aria-controls')], ['false', 'true', true, 'false', false]);
        check('the anvil card: a navigation named Views, no menu roles; Space on the anvil focuses the view shown, ↓ and End move along the rows, Esc closes it and the focus is back on the anvil',
          [cardEl && cardEl.getAttribute('role'), cardEl && cardEl.getAttribute('aria-label'), cardEl ? cardEl.querySelectorAll('[role^="menu"]').length : -1, first[0] === first[1] && first[0] >= 0, down === first[0] + 1, n > 2 && end === n - 1, !!document.querySelector('.hovcard.pop-anvil:not(.hidden) .anv-row'), document.activeElement === anvil],
          ['navigation', 'Views', 0, true, true, true, false, true]);
      }

      {
        // the owner's rail: an avatar's words read at 4.5:1 or more on its tile in every state, and the
        // selected one's ring (r16 4b: inside the tile) at 3:1 or more on the rail, in every theme
        const rgb = s => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const cr = (a, b) => { const x = lum(rgb(a)), y = lum(rgb(b)); return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };
        const solid = el => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'transparent' && !/, 0\)$/.test(c)) return c; } return 'rgb(0, 0, 0)'; };
        const host = document.createElement('div');
        host.className = 'rail';
        host.style.cssText = 'position:fixed;left:0;top:200px;width:56px;z-index:60;background:var(--bg-rail, #101010)';
        const STATES = ['idle', 'done', 'work', 'fail', 'you', 'wait'];
        host.innerHTML = STATES.map(st => shellutil.avatarHTML({ path: '/l/' + st, key: 'L-' + st.length, state: st, initials: 'L1' }, { size: 32 })).join('')
          + shellutil.avatarHTML({ path: '/l/sel', key: 'L-9', state: 'you', initials: 'L9' }, { size: 32, sel: true });
        (document.querySelector('#wsnav') || document.body).appendChild(host);
        for (const [theme, name] of Object.entries(THEMES)) {
          CB.theme.set(theme);
          const avs = [...host.querySelectorAll('.av')], sel = host.querySelector('.av[data-cur]');
          check(`${name}, the rail: every avatar's words read at 4.5:1 or more on its tile, the selected one's ring at 3:1 or more on the rail`,
            [avs.filter(a => cr(getComputedStyle(a).color, solid(a)) < 4.5).map(a => a.dataset.st), cr((getComputedStyle(sel).boxShadow.match(/^rgba?\([^)]*\)/) || [''])[0], solid(host)) >= 3], [[], true]);
        }
        host.remove();
      }
      CB.theme.set('material-darker');
      // the Board in Review mode (the fixture profile has GitHub) is the Review board, by the Board's own mode (CB.dash.boardMode)
      CB.shell.tabs.show('board', 'lens');
      CB.dash.setBoardMode('review');
      await sleep(100);
      const inReview = [CB.dash.boardMode(), document.title, document.getElementById('pageName').textContent];
      CB.dash.setBoardMode('implementation');
      await sleep(100);
      check('the Board in Review mode is titled the Review board, and the Board again after', [inReview, document.title], [['review', 'Review board – Workbench', 'Review board'], 'Board – Workbench']);
      {
        // a document a pane renders adds no level-1 heading: its headings read one level down
        const doc = document.createElement('div');
        doc.className = 'md-body';
        doc.append(sanitizeMarkdownHTML(renderMarkdownDoc('# A plan\n\n## Its part\n\n<h1>Raw</h1>')));
        document.body.append(doc);
        check('a rendered document\'s headings read one level down; the page keeps one level-1 heading', [[...doc.querySelectorAll('h1, h2')].map(h => h.tagName + ':' + levelOf(h)), page().h1], [['H1:2', 'H2:3', 'H1:2'], 1]);
        doc.remove();
      }
      CB.shell.tabs.show('home', 'lens');
      const fix = document.createElement('div');
      fix.style.cssText = 'position:fixed;left:40px;top:120px;width:380px;z-index:50;background:var(--bg)';
      fix.innerHTML = '<div class="tp pa"><div class="pa-bar"><button class="pa-fc" aria-pressed="true">All<em>4</em></button><button class="pa-fc" aria-pressed="false">Open<em>2</em></button></div>'
        + '<div class="tp-h pa-h">Checks<button class="tp-link">Open all<svg width="11" height="11" viewBox="0 0 11 11"><path d="M1 5.5h9" stroke="currentColor"/></svg></button></div></div>'
        + '<div style="padding:8px"><button class="tbtn sm">Copy</button></div>';
      document.body.appendChild(fix);
      {
        // TA6: the selected tab's count on its #353535 fill reads at 4.5:1 or more
        const tabs = document.createElement('div');
        tabs.style.cssText = 'position:fixed;left:40px;top:60px;width:380px;z-index:51;background:var(--bg)';
        tabs.innerHTML = '<div class="tp pa"><div class="tp-tabs" role="tablist"><button class="tp-tab" role="tab" aria-selected="true">Open<span class="tp-c">12</span></button><button class="tp-tab" role="tab" aria-selected="false">Resolved<span class="tp-c">3</span></button></div></div>';
        document.body.appendChild(tabs);
        L.reset();
        const low = L.contrast().findings.filter(f => /tp-c/.test(f.el) && f.ratio < 4.5).map(f => `${f.el} ${f.fg} on ${f.bg}: ${f.ratio}`);
        const probe = document.createElement('span');
        probe.style.color = 'var(--text)';
        tabs.appendChild(probe);
        check('the selected tab\'s count reads at 4.5:1 or more on its fill, in the body text colour', [low, getComputedStyle(tabs.querySelector('[aria-selected="true"] .tp-c')).color === getComputedStyle(probe).color], [[], true]);
        tabs.remove();
      }
      const [chip, next] = fix.querySelectorAll('.pa-fc'), link = fix.querySelector('.tp-link'), small = fix.querySelector('.tbtn');
      check('a pane\'s filter chip is drawn 22 high and takes clicks 24 high', square(chip), { h: 22, above: true, below: true });
      check('the chip beside it keeps its own clicks', takes(next, next.getBoundingClientRect().left + 2, next.getBoundingClientRect().top + 11), true);
      const lh = Math.round(link.getBoundingClientRect().height);
      check('a section\'s link keeps its text\'s height and takes clicks 24 high', square(link), { h: lh, above: true, below: true });
      const icon = link.querySelector('svg').getBoundingClientRect();
      const inIcon = document.elementFromPoint(icon.left + icon.width / 2, icon.top + icon.height / 2);
      check('what is drawn inside the link stays on top of its larger area', !!(inIcon && inIcon.closest('svg')), true);
      check('a small button is drawn 24 high (Today and the review board grew theirs) and its area reaches past it', square(small), { h: 24, above: true, below: true });
      const low = document.createElement('div');
      low.innerHTML = '<div id="rpAgent"><span class="af-switch"><button class="af-tab">Feed</button><button class="af-tab">Terminal</button></span></div>'
        + '<div class="md-modes"><button>E</button><button>P</button></div><div><button class="term-add">+</button><button class="term-add term-more">v</button></div>';
      fix.appendChild(low);
      const sizeOf = sel => { const r = low.querySelector(sel).getBoundingClientRect(); return [Math.round(r.width) >= 24, Math.round(r.height)]; };
      check('the bottom pane\'s feed tabs, a markdown file\'s view buttons and the terminals\' menu are 24 by 24 at least',
        ['.af-tab', '.md-modes button', '.term-more'].map(sizeOf), [[true, 24], [true, 24], [true, 24]]);
      const lens = document.createElement('div');
      lens.innerHTML = '<div style="padding:8px"><button class="tbtn bd-cleanup" disabled style="opacity:.4">Clean up</button> <span class="lens-off" aria-disabled="true" style="color:#444">Off and dim</span></div>'
        + '<div class="bcard" style="position:relative;height:40px"><button class="bc-more" aria-label="More"><svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 7h10" stroke="currentColor"/></svg></button></div>'
        + '<div class="bcard" style="position:relative;height:40px"><button class="bc-more" aria-label="Dim" style="color:#555"><svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 7h10" stroke="currentColor"/></svg></button></div>'
        + '<div style="padding:8px"><span class="lens-ghost" style="opacity:0">Ghost text</span></div>';
      fix.appendChild(lens);
      L.reset();
      const lc = L.contrast(lens), about = s => lc.findings.filter(f => f.sample === s);
      check('the contrast lens skips a disabled button (at opacity .4) and an aria-disabled one', [about('Clean up'), about('Off and dim'), lc.disabled >= 2], [[], [], true]);
      check('a control shown on hover or focus (opacity 0 till then) is measured as shown: its own greys pass', [getComputedStyle(lens.querySelector('.bc-more')).opacity, about('More')], ['0', []]);
      check('and a dim one is found at its shown opacity, not at 0', about('Dim').map(f => [f.shown, f.ratio > 1.5, f.ratio < 3]), [[true, true, true]]);
      check('one nothing shows is not measured, and listed with a note', [about('Ghost text'), lc.hidden.map(h => h.el)], [[], ['span.lens-ghost']]);
      lens.remove();
      // the last small targets take the shared 24px area (T7, G-34)
      const tiny = document.createElement('div');
      tiny.style.cssText = 'padding:12px;display:flex;gap:30px;align-items:center';
      tiny.innerHTML = '<button class="tb-icon" style="width:20px;height:24px;padding:0"></button><button class="icon-btn" style="width:22px;height:22px;padding:0"></button><button class="btn" style="height:22px">Ask</button><label class="tk-tick"><input type="checkbox" class="tk-check" aria-label="Done"></label>';
      fix.appendChild(tiny);
      const [tbIcon, iconBtn, smallBtn, tick] = tiny.children;
      check('the toolbar\'s arrow, an icon button, a small button and the tick of today\'s list take a 24px square of clicks', [tbIcon, iconBtn, smallBtn, tick].map(b => { const q = square(b); return [q.above, q.below]; }), [[true, true], [true, true], [true, true], [true, true]]);
      const tr = tbIcon.getBoundingClientRect(), tcx = tr.left + tr.width / 2, tcy = tr.top + tr.height / 2;
      check('the 20-wide arrow takes clicks 11.5px left and right of its middle', [takes(tbIcon, tcx - 11.5, tcy), takes(tbIcon, tcx + 11.5, tcy)], [true, true]);
      tiny.remove();
      {
        // Z8-19: one count badge, one segment, one search box: each kind measures the same wherever it
        // is drawn (a strip icon's count a size down, on purpose), its colours its own
        const one = document.createElement('div');
        one.style.cssText = 'padding:12px;display:flex;flex-wrap:wrap;gap:16px;align-items:center';
        one.innerHTML = '<span class="tabbar"><button class="tab" role="tab">Board <span class="tab-badge">12</span></button></span><span class="bd-tab-badge">4</span>'
          + '<span class="ep-head" style="position:relative;width:auto"><span class="ep-count">7</span></span>'
          + '<span class="tp"><span class="tp-tabs"><button class="tp-tab" role="tab">Open</button></span></span><button class="bd-mode-opt">Review</button><span class="set-seg"><button class="kd set-opt">Compact</button></span>'
          + '<input class="set-search"><input class="hp-search"><span class="bd-search"><input class="bd-search-in"></span>'
          + '<nav class="vstrip"><button class="vs-btn ib" style="position:relative"><span class="vs-count">2</span></button></nav>';
        fix.appendChild(one);
        const look = (q, props) => { const cs = getComputedStyle(one.querySelector(q)); return props.map(p => cs[p]).join(' '); };
        const COUNT = ['height', 'fontSize', 'fontWeight', 'borderTopLeftRadius'], SEG = ['height', 'fontSize', 'borderTopLeftRadius'], FIELD = ['height', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderTopLeftRadius'];
        const kinds = {
          count: ['.tab .tab-badge', '.bd-tab-badge', '.ep-count'].map(q => look(q, COUNT)),
          segment: ['.tab', '.tp-tab', '.bd-mode-opt', '.kd.set-opt'].map(q => look(q, SEG)),
          search: ['.set-search', '.hp-search', '.bd-search'].map(q => look(q, FIELD)),
        };
        check('Z8-19: every count badge, segment and search box looks the one way of its kind', Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, new Set(v).size])), { count: 1, segment: 1, search: 1 });
        check('Z8-19: the one count is a 16px pill of 10px digits, the strip\'s 14px; the segment 24px; the field 26px', [kinds.count[0], look('.vs-count', ['height', 'fontSize']), kinds.segment[0].split(' ')[0], kinds.search[0].split(' ')[0]], ['16px 10px 600 999px', '14px 10px', '24px', '26px']);
        one.remove();
      }
      {
        // Z8-17: the last controls drawn under 24 take a 24px square of clicks, drawn as they were: the
        // hover card's icon, a section's Open, the switcher's order, the review tab's viewer, a dialog's
        // disclosure row, the widgets beside the editor and the Changes view, and a box in its label
        const small = document.createElement('div');
        small.style.cssText = 'padding:12px;display:flex;flex-direction:column;gap:30px;align-items:flex-start';
        small.innerHTML = '<div class="hovcard pop-rpv" style="position:static"><button class="rpv-ico" aria-label="Clean up">x</button></div>'
          + '<div><button class="cm-sec-open">Open</button></div><div><button class="sw-ob">Most recent</button></div>'
          + '<span class="cb-rv-seg"><button role="radio">Side-by-side</button></span>'
          + '<div class="wm" style="padding:8px"><details class="wm-disc"><summary>Options</summary></details></div>'
          + '<div class="cv-nav"><button class="tb-widget">Compare with</button></div><div class="wh-tools"><button class="tb-widget">Ticket</button></div>'
          + '<label class="ds-check"><input type="checkbox" class="nt-start"><span>Start a session now</span></label>';
        fix.appendChild(small);
        const ctl = ['.rpv-ico', '.cm-sec-open', '.sw-ob', '.cb-rv-seg > button', '.wm-disc > summary', '.cv-nav .tb-widget', '.wh-tools .tb-widget'].map(q => small.querySelector(q));
        check('Z8-17: the hover card\'s icon, Open, the switcher\'s order, the viewer, a disclosure row and the two widgets take a 24px square of clicks',
          ctl.map(b => { const q = square(b); return [q.above, q.below]; }), ctl.map(() => [true, true]));
        check('Z8-17: the widgets keep their 22px fill', ['.cv-nav .tb-widget', '.wh-tools .tb-widget'].map(q => { const b = small.querySelector(q), cs = getComputedStyle(b); return Math.round(b.getBoundingClientRect().height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth)); }), [22, 22]);
        L.reset();
        check('Z8-17: none is under 24 by the lens, a box in its label counted with its label', L.targets(small).findings.map(f => `${f.el} ${f.w}x${f.h}`), []);
        small.remove();
      }
      {
        // Z8-17, Z7-13, G-34: as they are drawn where they live, each of these takes 24x24 of clicks by
        // the lens's own rule (every target, near another or not): New ticket's Start a session now in
        // its form, a comment card's Ask the agent, End terminals' Select all · none, a card's
        // walkthrough mark (drawn 18) and the status bar's git widgets
        const live = document.createElement('div');
        live.style.cssText = 'padding:12px;display:flex;flex-direction:column;gap:30px;align-items:flex-start';
        live.innerHTML = '<div class="dash-new"><div class="form"><label class="ds-check"><input type="checkbox" class="nt-start"><span>Start a session now</span></label></div></div>'
          + '<div class="cb-cm"><div class="cb-cm-draftacts"><button class="cb-cm-btn">Ask the agent</button></div></div>'
          + '<div class="tc-sel"><button class="all">Select all</button> · <button class="none">Select none</button></div>'
          + '<div><button class="bf-walk hit" data-state="ready" aria-label="Walkthrough"></button></div>'
          + '<div id="statusbar" style="position:static"><div class="sb-git"><button class="tb-widget"><span>Compare with origin/main</span></button><button class="tb-widget"><span>Pull main…</span></button></div></div>';
        fix.appendChild(live);
        L.reset();
        const t = L.targets(live);
        check('Z8-17, Z7-13, G-34: Start a session now, Ask the agent, Select all · none, the walkthrough mark and the status bar\'s git widgets each take 24x24 of clicks', [t.targets >= 7, t.small.map(f => `${f.el} ${f.w}x${f.h}`)], [true, []]);
        live.remove();
      }
      // the last text under 3:1 (T6, G-22): a parked avatar's digits and the stepper's separators, both themes
      for (const [theme, name] of Object.entries(THEMES)) {
        CB.theme.set(theme);
        const dim = document.createElement('div');
        dim.innerHTML = '<div class="rail"><div class="rail-sec" data-kind="parked"><span class="av" data-st="idle"><span class="av-ini">12</span></span></div></div>'
          + '<div style="padding:8px">' + shellutil.stepperHTML({ steps: shellutil.BUILD_STEPS.slice(0, 2).map((st, i) => ({ label: st.label, done: i === 0, cur: i === 1 })) }) + '</div>';
        fix.appendChild(dim);
        L.reset();
        const dc = L.contrast(dim);
        check(`${name}: a parked avatar's digits read at 4.5:1, its fill and ring stay dimmed`, [dc.findings.filter(f => f.ratio < 4.5 && /av/.test(f.el)).map(f => `${f.el}: ${f.ratio}`), getComputedStyle(dim.querySelector('.av')).opacity], [[], '1']);
        check(`${name}: the stepper's separators read at 3:1 and are not read out`, [dc.findings.filter(f => /step-sep/.test(f.el) && f.ratio < 3).map(f => f.ratio), [...dim.querySelectorAll('.step-sep')].map(x => x.getAttribute('aria-hidden'))], [[], ['true']]);
        dim.remove();
        // Home's open row: its stepper on the row's tint over the panel, the stages to come read as text (W65-7)
        const row = document.createElement('div');
        row.className = 'hm';
        row.innerHTML = '<div class="hm-panel"><div class="hm-detail"><div class="hm-stage">' + shellutil.stepperHTML({ steps: shellutil.BUILD_STEPS.map((st, i) => ({ label: st.label, done: i < 2, cur: i === 2 })) }) + '</div></div></div>';
        fix.appendChild(row);
        L.reset();
        const steps = [...row.querySelectorAll('.step')], rc = L.contrast(row), low = rc.findings.filter(f => f.kind === 'text' && f.ratio < 4.5).map(f => `${f.sample}: ${f.ratio}`);
        const order = ['[data-done]', ':not([data-done]):not([data-cur])'].map(q => L.pair(getComputedStyle(row.querySelector('.step' + q)).color, row.querySelector('.hm-stage')));
        check(`${name}: Home's open row, the stages done and to come read at 4.5:1, the ones to come dimmer`, [steps.length > 3, low, order[0] > order[1]], [true, [], true]);
        row.remove();
      }
      // the rail's state marks (chrome r9), both themes (WCAG 1.4.11, 3:1): a working or your-turn dot
      // on its tile, also at the working pulse's faintest (opacity .5), a stopped one's red badge on its
      // tile, the selected one's ring on the rail and on its tile
      for (const [theme, name] of Object.entries(THEMES)) {
        CB.theme.set(theme);
        const box = document.createElement('div');
        box.style.cssText = 'background:var(--sidebar-bg);padding:8px;width:62px';
        const tile = (st, sel) => { const it = { path: '/lens/' + st, key: 'KEY-' + st, initials: '12', state: st, askCount: 0 }; return shellutil.avatarHTML(it, { sel, size: 32, badge: 0 }).replace(/<\/span>$/, CB.rail.badgeOf(it, sel ? it.path : '') + '</span>'); };
        box.innerHTML = `<div class="rail"><div class="rail-sec">${tile('work') + tile('you') + tile('fail') + tile('idle', true)}</div></div>`;
        fix.appendChild(box);
        const av = st => box.querySelector(`.av[data-st="${st}"]`), cs = (el, p) => getComputedStyle(el)[p];
        const ring = el => (cs(el, 'boxShadow').match(/^rgba?\([^)]*\)/) || [''])[0];
        const fill = el => cs(el, 'backgroundColor'), faint = c => c.replace(/^rgb\(([^)]*)\)$/, 'rgba($1, 0.5)');
        const dot = av('work').querySelector('.av-dot'), you = av('you').querySelector('.av-dot'), stop = av('fail').querySelector('.av-badge'), sel = av('idle');
        const got = {
          work: L.pair(fill(dot), av('work')) >= 3, pulse: L.pair(faint(fill(dot)), av('work')) >= 3, you: L.pair(fill(you), av('you')) >= 3, stop: L.pair(fill(stop), av('fail')) >= 3,
          selOnRail: L.pair(ring(sel), box) >= 3, selOnTile: L.pair(ring(sel), sel, fill(sel)) >= 3,
        };
        check(`${name}: the rail's working and your-turn dots, the stopped badge and the selected ring read at 3:1 on what they sit on`, got, { work: true, pulse: true, you: true, stop: true, selOnRail: true, selOnTile: true });
        box.remove();
      }
      CB.theme.set('material-darker');
      {
        // Z8-14: a menu button says it opens a menu and whether it is open; its menu takes the
        // keyboard and names the highlighted row (aria-activedescendant), a submenu too; Esc gives
        // the keyboard back. A menu over a field leaves the keyboard in the field.
        const press = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
        const box = document.createElement('div');
        box.innerHTML = '<button class="tbtn" id="lensMenuBtn">Actions</button><input id="lensMenuField" aria-label="Filter">';
        fix.appendChild(box);
        const btn = box.querySelector('button'), field = box.querySelector('input');
        const items = [{ label: 'Open', action() {} }, { label: 'More', items: [{ label: 'Inner', action() {} }] }, { label: 'Close', action() {} }];
        btn.focus();
        CB.menu.openAt(btn, items);
        const m = document.querySelector('.cb-menu');
        const active = el => { const id = el.getAttribute('aria-activedescendant'); const r = id && document.getElementById(id); return r ? [r.getAttribute('role'), r.textContent.trim(), el.contains(r)] : null; };
        const opened = [btn.getAttribute('aria-haspopup'), btn.getAttribute('aria-expanded'), btn.getAttribute('aria-controls') === m.id && !!m.id, document.activeElement === m, m.getAttribute('role')];
        press(m, 'ArrowDown');
        const first = active(m);
        press(m, 'ArrowDown');
        press(m, 'ArrowRight');
        const sub = document.querySelectorAll('.cb-menu')[1];
        const inSub = [document.activeElement === sub, sub ? active(sub) : null];
        press(document.activeElement, 'ArrowLeft');
        const backUp = [document.querySelectorAll('.cb-menu').length, document.activeElement === m, active(m)];
        press(document.activeElement, 'Escape');
        const closed = [btn.getAttribute('aria-expanded'), btn.hasAttribute('aria-controls'), document.activeElement === btn];
        check('Z8-14: a menu button is marked as one and expanded while its menu shows; the menu takes the keyboard',
          opened, ['menu', 'true', true, true, 'menu']);
        check('Z8-14: the arrow keys move the highlighted row the menu names, into a submenu and back',
          [first, inSub, backUp], [['menuitem', 'Open', true], [true, ['menuitem', 'Inner', true]], [1, true, ['menuitem', 'More', true]]]);
        check('Z8-14: Esc closes it, the button collapsed and the keyboard back on it', closed, ['false', false, true]);
        field.focus();
        CB.menu.openAt(field, items);
        check('Z8-14: a menu over a field leaves the keyboard in the field, and the field no menu button', [document.activeElement === field, field.hasAttribute('aria-haspopup')], [true, false]);
        CB.menu.close();
        box.remove();
      }
      {
        // Z8-20: one tooltip. A control's title shows in the app's popover after the strip's rest, on
        // top of a dialog too; the title is back once the pointer leaves, and a control it alone
        // names keeps that name meanwhile
        const box = document.createElement('div');
        box.innerHTML = '<button class="tbtn" title="Copy the path (Ctrl+Shift+C)\nOf the file">Copy</button><button class="icon-btn" title="Close (Esc)"><svg width="12" height="12"></svg></button>';
        fix.appendChild(box);
        const [worded, bare] = box.children, pop = document.getElementById('pop');
        const over = el => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
        const out = el => el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
        over(worded);
        const during = [worded.hasAttribute('title'), worded.dataset.tip, worded.hasAttribute('aria-label'), pop.classList.contains('hidden')];
        await sleep(450);
        const shown = [pop.classList.contains('hidden'), pop.innerText, +getComputedStyle(pop).zIndex > +getComputedStyle(document.querySelector('.modal-back') || document.body).zIndex && +getComputedStyle(pop).zIndex > 3001];
        out(worded);
        const after = [worded.getAttribute('title'), 'tip' in worded.dataset, pop.classList.contains('hidden')];
        over(bare);
        const named = [bare.getAttribute('aria-label'), bare.hasAttribute('title')];
        out(bare);
        const unnamed = [bare.hasAttribute('aria-label'), bare.getAttribute('title')];
        check('Z8-20: a control\'s title moves to the popover on hover, not the browser\'s tooltip, and waits the rest', during, [false, 'Copy the path (Ctrl+Shift+C)\nOf the file', false, true]);
        check('Z8-20: after the rest the popover shows it, line by line, over any dialog', shown, [false, 'Copy the path (Ctrl+Shift+C)\nOf the file', true]);
        check('Z8-20: off the control, its title is back and the popover gone', after, ['Copy the path (Ctrl+Shift+C)\nOf the file', false, true]);
        check('Z8-20: a control its title alone names keeps that name while the title is away, and gives it back', [named, unnamed], [['Close', false], [false, 'Close (Esc)']]);
        box.remove();
      }
      const key = document.getElementById('sbSearch');
      check('no dialog is left over the page', document.querySelectorAll('.modal').length, 0);
      check('the status bar\'s key takes clicks 24 high (the bar is the window\'s bottom edge)', key ? square(key).above : 'no #sbSearch', true);
      {
        // a git widget of the status bar (Compare with, Pull) takes 24px of clicks standing on its foot (W65-7)
        const git = document.createElement('div');
        git.className = 'sb-git';
        git.style.display = 'flex';
        git.innerHTML = '<button class="tb-widget">Compare with</button>';
        document.getElementById('statusbar').append(git);
        const w = git.firstChild, r = w.getBoundingClientRect(), x = r.left + r.width / 2, on = y => takes(w, x, y);
        check('a status bar widget is drawn 22 high, its area 24 high on its foot: a click 1px over the foot and 23.5px above it lands on it', [Math.round(r.height), getComputedStyle(w, '::after').height, on(r.bottom - 1), on(r.bottom - 23.5)], [22, '24px', true, true]);
        git.remove();
      }
      fix.remove();
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
