'use strict';
// settingscases.js: the browser test of the Settings page (settings.js) in settings.html: its
// sections and source tags, picks that take effect and are kept, a workspace's own layout and its
// reset, search, the server's settings written back, and Esc. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // contrastOf is el's text against what it sits on, its own opacity and its ancestors' taken in
  // (WCAG 1.4.3: text people read passes at 4.5:1 even when it is dimmed for "not here" or "later")
  const contrastOf = el => {
    const parse = c => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lum = c => [c.r, c.g, c.b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const stack = []; let op = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n); op *= +cs.opacity; const c = parse(cs.backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } }
    let bg = parse(getComputedStyle(document.body).backgroundColor) || { r: 33, g: 33, b: 33, a: 1 };
    for (const c of stack.reverse()) bg = over(c, bg);
    const fg0 = parse(getComputedStyle(el).color), fg = over({ ...fg0, a: fg0.a * op }, bg);
    const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
    return +((l1 + 0.05) / (l2 + 0.05)).toFixed(2);
  };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const page = () => $1('.set-page');
  const rowOf = key => $1(`.set-page [data-key="${key}"]`);
  const opt = (key, v) => $1(`.set-page [data-key="${key}"] [data-v="${v}"]`);
  const kept = key => localStorage.getItem('cb.' + key);
  const visibleRows = () => $all('.set-page .set-row[data-key]:not(.mo-ghost), .set-page .set-block[data-key]:not(.mo-ghost)').map(r => r.dataset.key);
  const type = (el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const esc = el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && S.pid === 'acme-12');

      CB.settings.open();
      await until(() => page() && $all('.set-page [data-key="refresh_every"]').length);
      check('Settings is a page over the app, a hidden top tab', [CB.shell.tabs.current(), !!$1('#tabview section[data-tab="settings"] .set-page'), CB.shell.tabs.list().find(t => t.id === 'settings').hidden], ['settings', true, true]);
      check('it has every section, and no Today: Today has its own gear (D-38)', [$all('.set-page .set-sec h2').map(h => h.childNodes[0].textContent.trim()), $all('.set-page .set-navbtn').map(b => b.textContent)],
        [['Look & keys', 'Workspaces', 'Layout', 'Agents', 'Connections', 'Projects', 'Advanced'], ['Look & keys', 'Workspaces', 'Layout', 'Agents', 'Connections', 'Projects', 'Advanced']]);
      check('Layout says "List order" beside its Reset order button', [rowOf('ui.order').querySelector('.set-name').textContent, rowOf('ui.order').querySelector('button').textContent], ['List order', 'Reset order']);
      {
        // a long value is not cut (G-15): a stacked row, its field the column's width, the whole JQL shown
        const row = rowOf('jira_todo_jql'), f = row && row.querySelector('.set-long');
        f.scrollIntoView({ block: 'center' });
        const fw = f.getBoundingClientRect().width;
        check('a long value is not cut: the JQL field under its label, the column\'s width, its whole text in view',
          [row.hasAttribute('data-long'), f.tagName, f.value.length, f.scrollWidth <= f.clientWidth, f.scrollHeight <= f.clientHeight + 1, fw >= 700, row.getBoundingClientRect().width <= 780, f.getBoundingClientRect().top >= row.querySelector('.set-name').getBoundingClientRect().bottom],
          [true, 'TEXTAREA', 126, true, true, true, true, true]);
        const posts = () => CALLS.filter(c => c.startsWith('POST /api/settings')).length, before = posts(), was = f.value;
        // typed as a person does (insertText), so the field's own change-on-blur is what saves
        f.focus();
        f.setSelectionRange(f.value.length, f.value.length);
        document.execCommand('insertText', false, ' x');
        // Esc's blur fires the field's change inside the dispatch, and a save calls fetch there (writeServer):
        // a save would be counted by the time it returns
        f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        check('Esc in it puts the value back and saves nothing; Settings stays', [f.value, posts() - before, !!page()], [was, 0, true]);
        f.focus();
        f.select();
        document.execCommand('insertText', false, 'project = KEY ORDER BY rank');
        f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await until(() => posts() > before);
        check('Enter saves it, no line break', [posts() - before, (rowOf('jira_todo_jql').querySelector('.set-long') || {}).value], [1, 'project = KEY ORDER BY rank']);
        check('a search for "order" finds List order, not the JQL through its ORDER BY', (() => { const q = $1('.set-page .set-search'); type(q, 'order'); const r = visibleRows(); type(q, ''); return [r.includes('ui.order'), r.includes('jira_todo_jql')]; })(), [true, false]);
      }
      const srcOf = key => { const tag = rowOf(key).querySelector('.set-src'); return tag ? tag.textContent : ''; };
      check('a row wears its source only when a file sets it, the file as its title', [srcOf('refresh_every'), rowOf('refresh_every').querySelector('.set-src').title, srcOf('agent_model'), srcOf('clones_dir'), srcOf('ui.density')],
        ['config', 'Set in /home/alex/.config/workbench/config.json; a change here is saved there', 'profile', 'plugin', '']);
      check('a config.json row explains itself in a sentence, its key in the tooltip, not as its words (G-15)',
        [/0 = only when you press Refresh/.test(rowOf('refresh_every').querySelector('.set-sub').textContent), rowOf('refresh_every').querySelector('.set-sub').textContent.includes('refresh_every'), rowOf('refresh_every').querySelector('.set-lbl').title],
        [true, false, 'config.json: refresh_every']);
      check('each setting is one row (G-14)', ['ui.railLabels', 'ui.hoverCard'].map(k => [$all(`.set-page .set-row[data-key="${k}"]`).length, rowOf(k).closest('.set-sec').dataset.sec]), [[1, 'layout'], [1, 'layout']]);
      check('every switch takes a 24px target though drawn 16px high (N-R9): a click 4px above its edge turns it',
        $all('.set-page .set-toggle').map(t => { t.scrollIntoView({ block: 'center' }); const r = t.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top - 3.5); return [Math.round(r.height), !!hit && hit.closest('.set-toggle') === t]; }).filter(([h, ok]) => h >= 24 || !ok).length, 0);
      $1('.set-page').scrollTop = 0;
      check('Jira is one row in Connections, Connect… beside it (G-16)', [$all('.set-page [data-sec="connections"] [data-key="connect.jira"]').length, !!$1('.set-page [data-sec="connections"] .sw-found[data-id="jira"] [data-act="jira"]'), !!$1('.set-page [data-sec="connections"] .sw-recheck')], [0, true, true]);
      check('the settings column stays narrow enough that a label and its control read together (G-16), Today\'s section as every other (D-38)',
        $all('.set-page .set-sec').filter(sec => sec.getBoundingClientRect().width > 780).map(sec => sec.dataset.sec), []);
      {
        // a busy machine: dozens of workspaces found fold under one closed line, the folders added by hand first
        const had = S.projects.slice();
        for (let i = 0; i < 30; i++) S.projects.push({ id: 'busy-' + i, name: 'nt-busy-' + i, path: '/home/me/code/spaces/nt-busy-' + i, auto: true });
        CB.settings.close();
        CB.settings.open('projects');
        await until(() => $1('.set-page .set-found-projects'));
        const fold = $1('.set-page .set-found-projects');
        check('past six found workspaces fold, closed, under "Workspaces"', [fold.open, fold.querySelector('summary').childNodes[0].textContent.trim(), fold.querySelectorAll('.set-row[data-project]').length >= 30,
          $all('.set-page .set-projects > .set-row[data-project]').every(r => !S.projects.find(p => p.id === r.dataset.project).auto), !!$1('.set-page .set-projects > .set-row [data-add-project]')], [false, 'Workspaces', true, true, true]);
        fold.querySelector('summary').click();
        await new Promise(r => setTimeout(r, 50));
        CB.settings.close();
        CB.settings.open('projects');
        await until(() => $1('.set-page .set-found-projects'));
        check('opened, it stays open across a redraw', $1('.set-page .set-found-projects').open, true);
        S.projects.length = 0; S.projects.push(...had);
        CB.settings.close();
        CB.settings.open();
        await until(() => page() && $all('.set-page [data-key="refresh_every"]').length);
        await new Promise(r => setTimeout(r, 50));
      }
      {
        // Remove (notify-core): a hold (CB.notify) with no question; the project's row leaves the list at
        // once, and its Undo brings it back with nothing sent
        const holdWas = notifyutil.LIFE.hold, plain = window.fetch, sent = [];
        notifyutil.LIFE.hold = 60000;
        window.fetch = (u, o = {}) => { if (/\/api\/projects\b/.test(String(u)) && o.method === 'DELETE') sent.push(String(u)); return plain(u, o); };
        CB.settings.close();
        CB.settings.open('projects');
        await until(() => $1('.set-page [data-remove]'));
        const rm = $1('.set-page [data-remove]'), id = rm.dataset.remove, rowOf = () => $1(`.set-page .set-row[data-project="${CSS.escape(id)}"]`);
        rm.click();
        await until(() => !rowOf() && !!$1('#toast > .nb:not(.mo-ghost) .nb-undo'), 3000);
        const pill = $all('#toast > .nb:not(.mo-ghost)').at(-1);
        check('Remove asks nothing: a hold, the project\'s row off the list at once, nothing sent yet',
          [!!$1('.modal:not(.hidden)'), !!rowOf(), /^(Removing|Hiding) the project “/.test(pill.querySelector('.nb-t').textContent), sent], [false, false, true, []]);
        pill.querySelector('.nb-undo').click();
        await until(() => !!rowOf(), 3000);
        check('its Undo brings the row back and sends nothing', [!!rowOf(), sent], [true, []]);
        window.fetch = plain;
        notifyutil.LIFE.hold = holdWas;
        CB.settings.close();
        CB.settings.open();
        await until(() => page() && $all('.set-page [data-key="refresh_every"]').length);
        await new Promise(r => setTimeout(r, 50));
      }
      check('every control is a control\'s height, 24px at least, not a list row\'s 22px (L-17)',
        $all('.set-page .set-seg button, .set-page .set-size .set-step, .set-page .sw-recheck').filter(b => b.getClientRects().length && Math.min(b.getBoundingClientRect().height, b.getBoundingClientRect().width) < 24).map(b => b.className + ':' + b.textContent.trim()), []);
      check('keys nobody edits here fold under Advanced', [!!rowOf('agent_model').closest('[data-sec="advanced"] .set-raw'), !!rowOf('refresh_every').closest('.set-raw')], [true, false]);
      check('the selected style applies to <html> at once and is kept', (() => { opt('ui.selectedStyle', 'raised').click(); const got = [document.documentElement.dataset.selStyle, kept('ui.selectedStyle')]; opt('ui.selectedStyle', 'hairline').click(); return [...got, document.documentElement.dataset.selStyle]; })(), ['raised', '"raised"', 'hairline']);
      check('profile and plugin values are read-only', [!!rowOf('agent_model').querySelector('input'), !!rowOf('clones_dir').querySelector('input'), !!rowOf('refresh_every').querySelector('input')], [false, false, true]);
      check('the navigation cards: Rail + Tree, Tab groups, One tree, Workspace map', $all('.set-page .st-nav .set-card-head b').map(b => b.textContent), ['Rail + Tree', 'Tab groups', 'One tree', 'Workspace map']);

      opt('ws.nav', 'tabs').click();
      check('picking Tab groups takes effect at once and is kept', [CB.ws.nav(), kept('ws.nav'), $1('.set-page .st-nav[data-nav="tabs"]').getAttribute('aria-checked')], ['tabs', '"tabs"', 'true']);
      opt('ws.nav', 'tree').click();
      const navCmd = CB.palette.commands().find(c => c.id === 'ws.nav');
      check('the palette names the ways to navigate as Settings does (G-17)', [navCmd.choices().map(c => c.title), navCmd.subtitle()],
        [$all('.set-page .st-nav .set-card-head b').map(b => b.textContent), 'Rail + Tree']);
      check('and the map is the Workspace map there too', CB.palette.commands().find(c => c.id === 'ws.grid').title, 'Workspace map');
      // the scratch space box is a dialog of the modal system (G-05)
      const made = CB.taskWork.scratch();
      const sc = $1('.modal.tw-scratch');
      check('New scratch space is a small dialog: title, labelled field, Create space off until it says what for (G-05)',
        [sc.classList.contains('wm-s'), $1('h2', sc).textContent, $1('label', sc).textContent, !!sc.querySelector('#' + $1('label', sc).htmlFor), $1('[data-sc="ok"]', sc).textContent, $1('[data-sc="ok"]', sc).disabled, document.activeElement === $1('input', sc)],
        [true, 'New scratch space', 'What is it for?', true, 'Create space', true, true]);
      const scTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
      $1('input', sc).dispatchEvent(scTab);
      check('Tab stays inside it', [sc.contains(document.activeElement)], [true]);
      $1('input', sc).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc cancels it, making nothing', [sc.isConnected, await made], [false, undefined]);
      check('back to Rail + Tree, kept for the next page', [CB.ws.nav(), kept('ws.nav'), $all('.set-page .st-nav[aria-checked="true"]').length], ['tree', '"tree"', 1]);

      opt('ui.stripStyle', 'label').click();
      check('Strip style Icon + label marks #app and is kept', [$1('#app').dataset.stripStyle, kept('ui.stripStyle'), opt('ui.stripStyle', 'label').getAttribute('aria-checked')], ['label', '"label"', 'true']);
      opt('ui.stripHover', 'expand').click();
      check('Expand on hover marks #app', $1('#app').dataset.stripHover, 'expand');
      opt('ui.density', 'compact').click();
      const fromRing = $1('#wsnav [data-from="true"]');
      check('a change says Saved at its row, once, and the page has no exit of its own (r10b): no Done, no "‹ <KEY>" pill; the workspace left keeps its ring in the nav',
        [(rowOf('ui.density').querySelector('.set-saved') || {}).textContent.trim(), document.querySelectorAll('.set-page .set-saved').length, !!$1('.set-page .st-done'), !!$1('[data-back]'), !!fromRing && fromRing.dataset.path === CB.shell.tabs.backTarget()],
        ['Saved', 1, false, false, true]);
      {
        // r10b: Esc in a short field puts its value back and leaves the field, Settings stays
        const f = $all('.set-page input.set-input:not([disabled])').find(x => x.offsetParent);
        const was = f ? f.value : '';
        if (f) { f.focus(); f.value = was + 'x'; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); }
        check('r10b: Esc in a short field puts its value back and leaves the field; Settings stays', [!!f, f && f.value === was, document.activeElement !== f, CB.shell.tabs.current()], [true, true, true, 'settings']);
      }
      {
        // MO-help-5: the Saved tick fades in (--motion-fast) and is there at once; it fades out as a ghost; none under reduced motion
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration) : null);
        const tick = () => rowOf('ui.density').querySelector('.set-saved:not(.mo-ghost)');
        CB.motion.reduced(false);
        let inAnim, outAnim;
        try {
          opt('ui.density', 'comfortable').click();
          inAnim = [!!tick(), durs(tick())];
          for (const an of document.getAnimations()) an.finish();
          await until(() => !tick(), 4000);
          const ghost = rowOf('ui.density').querySelector('.set-saved.mo-ghost');
          outAnim = [!!ghost, durs(ghost)];
        } finally { CB.motion.reduced(null); }
        for (const an of document.getAnimations()) an.finish();
        CB.motion.reduced(true);
        let still;
        try { opt('ui.density', 'compact').click(); still = [!!tick(), durs(tick())]; } finally { CB.motion.reduced(null); }
        check('MO-help-5: the Saved tick fades in over --motion-fast, there at once, and out as a ghost; under reduced motion it is just there',
          [inAnim, outAnim, still], [[true, [CB.motion.speed('fast')]], [true, [CB.motion.speed('fast')]], [true, []]]);
      }
      opt('ui.textSize', '15').click();
      check('density and text size apply to <html> at once', [document.documentElement.dataset.density, document.documentElement.style.getPropertyValue('--ui-size'), kept('ui.textSize')], ['compact', '15px', '15']);
      const other = themes.LIST.find(t => t.id !== CB.theme.current()).id;
      $1(`.set-page .st-theme[data-theme-id="${other}"]`).click();
      check('a theme card switches the theme', [document.documentElement.dataset.theme, kept('theme')], [other, JSON.stringify(other)]);
      check('the VS Code keymap is offered but off, for later', $all('.set-page [data-key="keymap"] .set-card').map(c => [c.querySelector('b').textContent, c.disabled]), [['JetBrains keys', true], ['VS Code keys', true]]);
      {
        const later = $all('.set-page [data-key="keymap"] .set-card:not(.on)')[0];
        const words = later ? ['b', 'em', '.set-card-text'].map(q => later.querySelector(q)) : [];
        const passes = () => words.map(w => contrastOf(w) >= 4.5);
        const before = document.documentElement.dataset.theme;
        const got = [];
        for (const t of ['material-darker', 'new-ui-dark']) { CB.theme.set(t); got.push([t, getComputedStyle(later).opacity, ...passes()]); }
        CB.theme.set(before || 'material-darker');
        check('the card for later reads dimmer but every word of it passes 4.5:1, in both themes', got, [['material-darker', '1', true, true, true], ['new-ui-dark', '1', true, true, true]]);
      }

      // ---- the server's settings
      const p0 = (POSTS['POST /api/settings'] || []).length; // the writes before (the JQL) are not these
      opt('ticket_defaults.plan', 'max').click();
      await until(() => (POSTS['POST /api/settings'] || []).length >= p0 + 1);
      check('a ticket default is written into ticket_defaults, the others kept', POSTS['POST /api/settings'][p0], { ticket_defaults: { plan: 'max', max_passes: 9 } });
      await until(() => opt('ticket_defaults.plan', 'max').getAttribute('aria-checked') === 'true');
      const input = rowOf('refresh_every').querySelector('input');
      input.value = '15m';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => (POSTS['POST /api/settings'] || []).length >= p0 + 2);
      check('an Advanced key is written as typed', POSTS['POST /api/settings'][p0 + 1], { refresh_every: '15m' });
      check('a key that takes a restart says so', rowOf('refresh_every').textContent.includes('applies on restart'), true);
      // r23h: the timed refresh's close-out is a switch, on by default, written at once with no restart
      const closeOut = rowOf('auto_close_out'), closeSw = closeOut && closeOut.querySelector('.set-toggle');
      check('"Close out merged tickets automatically" is an Advanced switch, on, saying Refresh by hand always closes out',
        [!!closeSw && closeSw.getAttribute('aria-checked'), !!closeOut && !!closeOut.closest('[data-sec="advanced"]'), !!closeOut && /Refresh by hand always does/.test(closeOut.textContent)], ['true', true, true]);
      closeSw.click();
      await until(() => (POSTS['POST /api/settings'] || []).length >= p0 + 3);
      check('turning it off writes auto_close_out false, no restart', [POSTS['POST /api/settings'][p0 + 2], rowOf('auto_close_out').textContent.includes('applies on restart')], [{ auto_close_out: false }, false]);

      // ---- search
      {
        // MO-help-5: a search's dropped rows leave as ghosts, the rows it keeps are the final ones at once; none under reduced motion
        const body = $1('.set-page .set-body');
        body.scrollTop = 0;
        CB.motion.reduced(false);
        let moving;
        try {
          type($1('.set-page .set-search'), 'strip');
          moving = [visibleRows(), body.querySelectorAll('.set-row.mo-ghost').length > 0, document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.set-body')).length > 0];
        } finally { CB.motion.reduced(null); }
        for (const an of document.getAnimations()) an.finish();
        await until(() => !body.querySelector('.mo-ghost'), 3000);
        CB.motion.reduced(true);
        let quiet;
        try {
          type($1('.set-page .set-search'), '');
          type($1('.set-page .set-search'), 'strip');
          quiet = [body.querySelectorAll('.mo-ghost').length, document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.set-body')).length];
        } finally { CB.motion.reduced(null); }
        check('MO-help-5: a search\'s dropped rows leave as ghosts while the kept ones are final at once; under reduced motion nothing moves',
          [moving, quiet], [[['ui.selectedStyle', 'ui.stripHover', 'ui.stripStyle'], true, true], [0, 0]]);
      }
      check('search keeps the matching rows only', visibleRows(), ['ui.selectedStyle', 'ui.stripHover', 'ui.stripStyle']);
      type($1('.set-page .set-search'), 'nothing like this');
      check('no match says so', !!$1('.set-page .set-empty'), true);
      esc($1('.set-page .set-search'));
      check('Esc clears the search first', [$1('.set-page .set-search').value, visibleRows().length > 15, !!page()], ['', true, true]);

      // ---- a workspace's own layout
      const items = CB.shell.menus.items('workspace', P.a12).map(i => i && i.label);
      check('the workspace menu offers Workspace settings…', items.includes('Workspace settings…'), true);
      const m = CB.settings.openWorkspace(P.a12);
      check('the workspace modal follows Settings until changed', $all('.set-wsmodal .set-row').map(r => r.dataset.own), ['false', 'false']);
      $1('.set-wsmodal [data-key="ui.stripStyle"] [data-v="rotated"]').click();
      check('an override is kept for that workspace only', [JSON.parse(localStorage.getItem('cb.layoutOverride.' + P.a12)), kept('ui.stripStyle'), $1('.set-wsmodal [data-key="ui.stripStyle"]').dataset.own], [{ 'ui.stripStyle': 'rotated' }, '"label"', 'true']);
      check('the workspace shown wears its own strip style', $1('#app').dataset.stripStyle, 'rotated');
      $1('.set-wsmodal .set-wsdone').click();
      CB.settings.open('layout');
      await until(() => rowOf('ui.stripStyle') && rowOf('ui.stripStyle').textContent.includes('override'));
      check('Settings › Layout counts the overrides', rowOf('ui.stripStyle').querySelector('.set-over').textContent.trim(), '1 workspace override this · Reset all');
      rowOf('ui.stripStyle').querySelector('[data-reset-all]').click();
      const reset = () => rowOf('ui.stripStyle').querySelector('[data-reset-all]');
      check('Reset all clears them; it stays in its place, off, with no override left (w127b)', [JSON.parse(localStorage.getItem('cb.layoutOverride.' + P.a12)), $1('#app').dataset.stripStyle, rowOf('ui.stripStyle').querySelector('.set-over').textContent.trim(), !!reset() && [reset().disabled, reset().title]],
        [{}, 'label', 'Reset all', [true, 'No workspace overrides this']]);
      // a3-42: Reset order's toast has Undo, which puts the kept orders back; with none kept it says so
      {
        const orderKeys = () => Object.keys(localStorage).filter(k => k.startsWith('cb.ui.order.')).sort();
        const pillsNow = () => $all('#toast > .nb:not(.mo-ghost)'), saidNow = () => pillsNow().map(p => p.querySelector('.nb-t').textContent);
        const toastNow = () => { const p = pillsNow().at(-1); return [$1('#toast').classList.contains('hidden'), p ? p.querySelector('.nb-t').textContent : '', p && p.querySelector('.nb-undo') ? p.querySelector('.nb-undo').firstChild.textContent.trim() : '']; };
        CB.prefs.set('ui.order.settings-case', ['b', 'a']);
        const kept = orderKeys(), resetBtn = () => $1('#settingsView [data-act="reset-order"], .set-page [data-act="reset-order"], [data-act="reset-order"]');
        resetBtn().click();
        check('Reset order clears the kept orders and its toast offers Undo', [kept.length > 0, orderKeys(), toastNow()], [true, [], [false, 'Every list is back in its own order', 'Undo']]);
        pillsNow().at(-1).querySelector('.nb-undo').click();
        check('Undo puts them back and says so', [orderKeys(), CB.prefs.get('ui.order.settings-case', null), saidNow().at(-1)], [kept, ['b', 'a'], 'Your order is back']);
        CB.reorder.reset();
        resetBtn().click();
        check('with no order kept, Reset order changes nothing and says so', [orderKeys(), saidNow().at(-1)], [[], 'Nothing to reset: every list is in its own order']);
      }
      const m2 = CB.settings.openWorkspace(P.a12);
      $1('.set-wsmodal [data-key="ui.stripHover"] [data-v="tooltip"]').click();
      $1('.set-wsmodal .set-wsreset').click();
      check('the modal resets one override', JSON.parse(localStorage.getItem('cb.layoutOverride.' + P.a12)), {});
      esc(m2);
      check('Esc closes the workspace modal', [!!m.isConnected, !!m2.isConnected], [false, false]);

      // ---- Esc goes back
      esc(page());
      await until(() => !page());
      check('Esc closes Settings, back to the workspace', [!!page(), CB.shell.tabs.current(), S.pid], [false, '', 'acme-12']);
      CB.settings.open('agents');
      await until(() => page() && rowOf('ticket_defaults.plan'));
      check('it opens again on a section', !!rowOf('ticket_defaults.plan'), true);
      check('Settings has one exit: no Done button, the Back tab and Esc go back', [!!$1('.set-page .st-done'), [...document.querySelectorAll('.set-page button')].some(b => b.textContent.trim() === 'Done')], [false, false]);
      const file = $1('.set-page .set-file');
      check('the footnote\'s path is one line that keeps both ends, and a click copies it',
        [file.tagName, getComputedStyle(file).whiteSpace, $1('.set-file-b', file).textContent.startsWith('/'), file.getBoundingClientRect().height < 24], ['BUTTON', 'nowrap', true, true]);
      { const reaches = el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, pts = [...(r.height < 24 ? [[cx, r.top - 1], [cx, r.bottom + 1]] : []), ...(r.width < 24 ? [[r.left - 1, cy], [r.right + 1, cy]] : [])]; return pts.every(([x, y]) => { const h = document.elementFromPoint(x, y); return !!h && (h === el || el.contains(h)); }); };
        check('drawn under 24px high, it still takes a click 1px above and below it (lens)', reaches(file), true); }

      // ---- Run setup again can be left: ✕, Cancel and Esc close it with nothing saved (r12c-2)
      {
        CB.settings.close();
        CB.settings.open('connections');
        await until(() => page() && $1('.set-page [data-act="setup-again"]'));
        const again = $1('.set-page [data-act="setup-again"]'), themeWas = CB.theme.current(), finishes = () => CALLS.filter(c => c.startsWith('POST /api/setup/finish')).length, posted = finishes();
        again.focus();
        again.click();
        await until(() => $1('#setupWiz .sw-next'));
        const wiz = $1('#setupWiz'), skip = $1('#setupWiz .sw-skipbox');
        check('Run setup again opens Setup with a way out: ✕, Cancel, no Skip, "· setup" on top',
          [$all('#setupWiz .sw-x').length, $all('#setupWiz .sw-cancel').length, !skip || skip.offsetParent === null || getComputedStyle(skip).display === 'none', $1('#setupWiz .sw-top').textContent.includes('· setup'), $1('#setupWiz .sw-top').textContent.includes('first launch')],
          [1, 1, true, true, false]);
        (document.activeElement || wiz).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await until(() => !$1('#setupWiz'));
        check('Esc closes it, nothing saved, back on Settings › Connections with the focus on Run setup again',
          [$all('#setupWiz').length, document.activeElement === $1('.set-page [data-act="setup-again"]'), finishes() - posted, CB.theme.current() === themeWas, !!page() && !!$1('.set-page [data-sec="connections"]')], [0, true, 0, true, true]);
        $1('.set-page [data-act="setup-again"]').click();
        await until(() => $1('#setupWiz .sw-x'));
        $1('#setupWiz .sw-x').click();
        await until(() => !$1('#setupWiz'));
        check('✕ closes it the same way, the focus on Run setup again', [$all('#setupWiz').length, document.activeElement === $1('.set-page [data-act="setup-again"]'), finishes() - posted], [0, true, 0]);
      }
      esc(page());
      await until(() => !page());
      check('Esc goes back again', !!page(), false);

      // a press hides a control's tooltip, and it stays away until the pointer leaves the control
      const tipped = $1('#sbHelp'), pop = () => !$1('#pop').classList.contains('hidden'), r = tipped.getBoundingClientRect();
      const mouse = (type, x, y, to = tipped) => to.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, sleep = ms => new Promise(done => setTimeout(done, ms));
      mouse('mouseover', cx, cy);
      await until(pop);
      const shown = pop();
      mouse('mousedown', cx, cy);
      const afterPress = pop();
      mouse('mouseover', cx, cy);
      await sleep(600);
      const stillAway = pop();
      mouse('mousemove', 5, 5, document.body);
      mouse('mouseover', cx, cy);
      await until(pop);
      check('a tooltip hides on the press and does not come back until the pointer left and re-entered', [shown, afterPress, stillAway, pop()], [true, false, false, true]);
      mouse('mouseout', 5, 5);

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
