'use strict';
// setupcases.js: the browser test of first launch (setup.js) in setup.html, on a server whose setup
// is not done: the wizard's five steps, Connect Jira…, picks that take effect, finish → Home and its
// POST, Skip the rest and the sample workspace. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const wiz = () => $1('#setupWiz');
  const step = () => wiz() && wiz().dataset.step;
  const next = () => $1('#setupWiz .sw-next').click();
  const pickIn = (name, v) => $1(`#setupWiz [data-pick="${name}"] [data-v="${v}"], #setupWiz [data-pick="${name}"][data-v="${v}"]`).click();
  const steps = () => $all('#setupWiz .sw-stepbtn').map(b => b.dataset.st);

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && wiz() && $1('#setupWiz .sw-found[data-id="git"]'));
      check('first launch covers the app when setup is not done', [!!wiz(), $1('#setupWiz .sw-step-n').textContent, steps()], [true, 'Step 1 of 5', ['cur', 'todo', 'todo', 'todo', 'todo']]);
      check('the boot asked without the probe, the wizard with it', [CALLS.includes('GET /api/setup?probe=0'), CALLS.includes('GET /api/setup')], [true, true]);
      check('Connect lists what was found', $all('#setupWiz .sw-found').map(r => [r.dataset.id, r.querySelector('.sw-mark').dataset.mark]),
        [['git', 'ok'], ['gh', 'ok'], ['claude', 'ok'], ['codex', 'optional'], ['ticket', 'ok'], ['jira', 'optional']]);
      check('and the folders, read-only text with the whole path in the tooltip', $all('#setupWiz .sw-folder').map(i => [i.tagName, i.textContent, i.title]), [['SPAN', '~/code', '/home/alex/code'], ['SPAN', '~/code/spaces', '/home/alex/code/spaces']]);
      check('a missing tool offers the command that installs it, to copy (G-11)', [$1('#setupWiz .sw-found[data-id="codex"] .sw-cmd code').textContent, $all('#setupWiz .sw-found[data-id="git"] button').map(b => [b.textContent, b.disabled])], ['npm install -g @openai/codex', [['Installed', true]]]); // found: the fix's place says so, off (w127b)
      const asked = CALLS.filter(c => c === 'GET /api/setup').length;
      $1('#setupWiz .sw-recheck').click();
      await until(() => CALLS.filter(c => c === 'GET /api/setup').length > asked && !$1('#setupWiz .sw-recheck').disabled);
      check('Check again looks again and repaints the rows', [CALLS.filter(c => c === 'GET /api/setup').length > asked, $all('#setupWiz .sw-found').length], [true, 6]);
      check('the side note wraps whole inside the aside (G-13)', (n => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().height > 20)($1('#setupWiz .sw-aside-note')), true);
      check('the footer offers Skip with what it keeps, and Continue; Back keeps its place on the first step, off (w127b)', [$1('#setupWiz .sw-skip').textContent, $1('#setupWiz .sw-skipline').textContent, $1('#setupWiz .sw-next').textContent, $1('#setupWiz .sw-back').hidden, $1('#setupWiz .sw-back').disabled, $1('#setupWiz .sw-back').title],
        ['Skip the rest: use the defaults', 'Claude Code · Rail + Tree · JetBrains keys', 'Continue', false, true, 'This is the first step']);

      $1('#setupWiz [data-act="jira"]').click();
      let form = $1('.modal.sj-dialog');
      check('Connect Jira is a dialog of the modal system, over the wizard, its labels tied to their fields (G-04)',
        [form.classList.contains('wm'), form.getAttribute('aria-modal'), +getComputedStyle(form).zIndex > +getComputedStyle(wiz()).zIndex, $all('label', form).map(l => !!form.querySelector('#' + l.htmlFor)), document.activeElement === $1('.sj-site', form)],
        [true, 'true', true, [true, true, true], true]);
      $1('.sj-ok', form).focus();
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      $1('.sj-ok', form).dispatchEvent(tab);
      check('Tab stays inside it', [tab.defaultPrevented, form.contains(document.activeElement)], [true, true]);
      $1('.sj-site', form).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc closes it and leaves the wizard', [form.isConnected, !!wiz()], [false, true]);
      $1('#setupWiz [data-act="jira"]').click();
      form = $1('.modal.sj-dialog');
      $1('.sj-site', form).value = 'acme.atlassian.net';
      $1('.sj-email', form).value = 'alex@example.com';
      $1('.sj-token', form).value = 'wrong';
      $1('.sj-ok', form).click();
      await until(() => /refused/.test($1('.err', form).textContent));
      check('a refused token says why and keeps the form', [!!form.isConnected, $1('.err', form).textContent], [true, 'Jira refused the email and token']);
      $1('.sj-token', form).value = 'tok';
      $1('.sj-ok', form).click();
      await until(() => !form.isConnected);
      // connected, its Connect Jira… place says so, off (w127b)
      check('Connect Jira… checks and connects', [POSTS['POST /api/setup/jira'][1], $1('#setupWiz .sw-found[data-id="jira"] .sw-mark').dataset.mark, $1('#setupWiz .sw-found[data-id="jira"] > span[title]').textContent,
        (b => b && [b.textContent, b.disabled])($1('#setupWiz .sw-found[data-id="jira"] .sw-done'))],
        [{ site: 'acme.atlassian.net', email: 'alex@example.com', token: 'tok' }, 'ok', 'connected · acme.atlassian.net', ['Connected', true]]);

      next();
      check('How it works: eight stages, you act on four', [step(), $all('#setupWiz .sw-stage').length, $all('#setupWiz .sw-stage[data-actor="you"]').length, steps().slice(0, 2)], ['how', 8, 4, ['done', 'cur']]);
      check('the glossary names the shared dev env from the profile', $all('#setupWiz .sw-gloss dt').map(d => d.textContent), ['Workspace', 'Agent', 'Pass', 'Round', 'QA run', 'Sandbox · dev']);
      check('what reaches the team uses the profile\'s Jira statuses', /In Progress on Start/.test($1('#setupWiz .sw-reach').textContent), true);

      next();
      check('Agents: Claude Code picked, Codex off when not found', [step(), $1('#setupWiz .sw-agent[data-v="claude"]').getAttribute('aria-checked'), $1('#setupWiz .sw-agent[data-v="codex"]').disabled], ['agents', 'true', true]);
      check('QA env offers the shared dev env by name', $all('#setupWiz [data-pick="qaEnv"] .kd').map(b => b.textContent), ['Own sandbox', 'Shared dev']);
      pickIn('plan', 'max');
      pickIn('passes', '6');
      pickIn('permission', 'default');
      check('picks show at once', [$1('#setupWiz [data-pick="plan"] [aria-checked="true"]').textContent, $1('#setupWiz [data-pick="passes"] [aria-checked="true"]').textContent], ['Max', '6']);

      next();
      pickIn('density', 'compact');
      pickIn('textSize', '14');
      const other = themes.LIST.find(t => t.id !== CB.theme.current()).id;
      pickIn('theme', other);
      check('Look & keys apply as picked', [step(), document.documentElement.dataset.density, document.documentElement.style.getPropertyValue('--ui-size'), document.documentElement.dataset.theme], ['look', 'compact', '14px', other]);
      check('the text size goes 12 to 18, as Settings does, and says the keys (D46)', [$all('#setupWiz [data-pick="textSize"] .kd').map(b => b.textContent), /⌘\+|Ctrl\+\+/.test($1('#setupWiz [data-pick="textSize"]').closest('.sw-row').textContent)],
        [['12', '13', '14', '15', '16', '17', '18'], true]);
      check('VS Code keys are shown but later', $all('#setupWiz .set-card[disabled] b').map(b => b.textContent), ['JetBrains keys', 'VS Code keys']);

      next();
      check('Ready sums up the picks and the four places', [step(), $1('#setupWiz .sw-found[data-id="agent"] span:last-child').textContent, $all('#setupWiz .sw-place b').map(b => b.textContent), $1('#setupWiz .sw-next').textContent, $1('#setupWiz .sw-skipbox').hidden, $1('#setupWiz .sw-skip').disabled, $1('#setupWiz .sw-skip').title],
        ['ready', 'Claude Code · planning Max · QA in its own sandbox · permissions Ask every time · 6 passes', ['Home', 'Board', '⌘K · ⌘J', '? bottom right'], 'Save and open Home', false, true, 'This is the last step']); // Skip in its place, off (w127b)
      check('Ready does not say saved before its button (G-12)', [$1('#setupWiz h1').textContent, /saved/i.test($1('#setupWiz .sw-body').textContent)], ['Ready', false]);
      $1('#setupWiz .sw-back').click();
      check('Back returns a step', step(), 'look');
      next();
      next();
      await until(() => !wiz());
      check('only once saved does it say so', /defaults are saved/.test($1('#toast').textContent), true);
      check('Save and open Home writes the picks and opens Home', [POSTS['POST /api/setup/finish'][0], !!wiz(), CB.shell.tabs.current()],
        [{ ticket_defaults: { agent: 'claude', plan: 'max', qa_env: 'sandbox', permission_mode: 'default', max_passes: 6 }, ui: { 'ui.density': 'compact', 'ui.textSize': 14, 'notify.desktop': true, theme: other } }, false, 'home']);
      check('the browser keeps the picks', [localStorage.getItem('cb.ui.density'), localStorage.getItem('cb.ui.textSize')], ['"compact"', '14']);

      // ---- Run setup again, then Skip
      CB.setup.open(null);
      await until(() => wiz() && $1('#setupWiz .sw-found[data-id="git"]'));
      check('Run setup again opens the wizard on Connect', step(), 'connect');
      $1('#setupWiz .sw-skip').click();
      await until(() => !wiz());
      const skipped = POSTS['POST /api/setup/finish'][1];
      check('Skip the rest finishes with the defaults', [skipped.ticket_defaults.agent, skipped.ticket_defaults.max_passes, !!wiz()], ['claude', 9, false]);

      // ---- Run setup again from the palette: on the saved choices, any step a click away, Esc cancels
      const posts = () => (POSTS['POST /api/setup/finish'] || []).length;
      const sent = posts(), themeWas = CB.theme.current(), densityWas = CB.prefs.get('ui.density');
      CB.palette.commands().find(c => c.id === 'setup.again').run({});
      await until(() => wiz() && $1('#setupWiz .sw-found[data-id="git"]'));
      check('Run setup again is Setup: its ✕ and Cancel, no Skip, every step a click away', [$1('#setupWiz .sw-dim').textContent, !!$1('#setupWiz .sw-x'), !!$1('#setupWiz .sw-cancel'), $1('#setupWiz .sw-skipbox').hidden, $all('#setupWiz .sw-stepbtn').filter(b => b.disabled).length],
        ['· setup', true, true, true, 0]);
      $1('#setupWiz .sw-stepbtn[data-step="3"]').click();
      check('it starts from the look the browser keeps', [step(), $1('#setupWiz [data-pick="density"] [aria-checked="true"]').dataset.v], ['look', densityWas]);
      pickIn('density', densityWas === 'compact' ? 'comfortable' : 'compact');
      pickIn('theme', themes.LIST.find(t => t.id !== themeWas).id);
      wiz().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc closes it with nothing saved, the look put back', [!!wiz(), posts(), CB.theme.current(), CB.prefs.get('ui.density')], [false, sent, themeWas, densityWas]);
      CB.palette.commands().find(c => c.id === 'setup.again').run({});
      await until(() => wiz());
      $1('#setupWiz .sw-cancel').click();
      check('so does Cancel', [!!wiz(), posts()], [false, sent]);
      CB.palette.commands().find(c => c.id === 'setup.again').run({});
      await until(() => wiz() && $1('#setupWiz [data-act="jira"]'));
      $1('#setupWiz [data-act="jira"]').click();
      await until(() => $1('.modal.sj-dialog'));
      $1('.modal.sj-dialog .sj-site').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc in Connect Jira closes only it', [!!$1('.modal.sj-dialog'), !!wiz()], [false, true]);
      const behind = document.createElement('button');
      document.body.appendChild(behind);
      behind.focus();
      behind.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      behind.remove();
      check('Esc cancels it with the keyboard on the page behind (one that took it as it drew)', [!!wiz(), posts()], [false, sent]);
      CB.shell.tabs.show('board');
      CB.palette.commands().find(c => c.id === 'setup.again').run({});
      await until(() => wiz());
      $1('#setupWiz .sw-stepbtn[data-step="4"]').click();
      check('its last step saves, and says so', $1('#setupWiz .sw-next').textContent, 'Save');
      next();
      await until(() => !wiz());
      check('Save writes the choices and leaves you where you were', [posts(), CB.shell.tabs.current()], [sent + 1, 'board']);

      // ---- the sample workspace
      CB.setup.openSample();
      await until(() => (POSTS['POST /api/projects'] || []).length);
      check('the sample is built, then added as a project', [CALLS.filter(c => c.startsWith('POST /api/setup/sample')).length, POSTS['POST /api/projects'][0]], [1, { path: '/home/alex/code/spaces/PROJ-12-sample', name: 'PROJ-12 sample' }]);

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
