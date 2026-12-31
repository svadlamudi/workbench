'use strict';
// envscases.js: the browser test of the Environments tab, run in envs.html (run.mjs): the tab mounts
// over the dashboard with one table of every workspace's envs (worst first, the ledger's sandbox under
// the skill's), a row opens the drawer with the Env pane's card, whose logins reveal and hide; the dev
// env queue sits below with Park and Resume; Q on the board shows the tab; the Stats tab mounts, a
// ticket's stats naming it. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 20000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const rows = () => qa('#tabview .envs-row:not(.mo-ghost)');
  const cell = (r, c) => words(r.querySelector('.envs-c-' + c));
  const posted = async n => { await until(() => ENVSALL.posts.length >= n, 4000); return ENVSALL.posts.slice(n - 1); };

  // motion (CB.motion): the run asks for reduced motion and draws no frames; motionOn lifts both the
  // helper's reading and the sheets' reduced-motion rules for a case, settle ends what runs, and
  // motionOn(false) puts them back
  const REDUCE = [];
  function motionOn(on) {
    if (!on) { CB.motion.reduced(null); for (const [sheet, i, text] of REDUCE.reverse()) sheet.insertRule(text, i); REDUCE.length = 0; return; }
    CB.motion.reduced(false);
    for (const sheet of document.styleSheets) {
      for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        const r = sheet.cssRules[i];
        if (r.media && /prefers-reduced-motion:\s*reduce/.test(r.media.mediaText)) { REDUCE.push([sheet, i, r.cssText]); sheet.deleteRule(i); }
      }
    }
  }
  const moving = () => q('#tabview').getAnimations({ subtree: true }).filter(a => !['cb-pulse', 'ld-turn', 'st-pulse'].includes(a.animationName));
  const times = el => (el ? el.getAnimations().map(a => Math.round(a.effect.getTiming().duration)).sort((x, y) => x - y) : 'not on the page');
  // frames pauses what runs and steps it from its start to its end, answering fn() at each of n + 1
  // frames, then ends it
  async function frames(fn, n = 10) {
    const anims = document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity);
    anims.forEach(a => a.pause());
    const end = Math.max(0, ...anims.map(a => a.effect.getComputedTiming().endTime));
    const out = [];
    for (let i = 0; i <= n; i++) { anims.forEach(a => { a.currentTime = end * i / n; }); out.push(fn()); }
    anims.forEach(a => a.finish());
    await sleep(40);
    return out;
  }
  // inBox tells the table is no wider than its box and the box does not scroll sideways
  const inBox = () => { const wrap = q('#tabview .envs-tablewrap'); return q('#tabview .envs-table').getBoundingClientRect().width <= wrap.clientWidth + 0.5 && wrap.scrollWidth <= wrap.clientWidth; };
  const headMoves = () => moving().filter(a => a.effect.target.tagName === 'TH');
  const settle = async () => { for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity) a.finish(); await sleep(40); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.dash && CB.dash.data() && CB.shell && CB.shell.tabs);
      // ---- the one answer state (G-02): before its first read answers the table draws nothing for
      // 300ms, then three skeleton rows, at 3s "Still loading…", never "Nothing runs yet." nor the head's
      // spinner; a failed first read says Can't load the environments. with the server's words and Try
      // again, in place of the table, and Try again reads once more
      motionOn(true);
      ENVSALL.held = [];
      CB.shell.tabs.show('envs', 'test');
      const seen = () => ({ sk: qa('#tabview .envs-table .pa-sk').length, still: qa('#tabview .envs-table .pa-still').map(words),
        blank: !q('.envs-blank').classList.contains('hidden'), spin: !q('.envs-spin').classList.contains('hidden') });
      await until(() => ENVSALL.held.length === 1);
      check('G-02: the tab asked, under 300ms: nothing drawn yet', seen(), { sk: 0, still: [], blank: false, spin: false });
      await sleep(400);
      check('G-02: at 400ms, three skeleton rows, not the blank page', seen(), { sk: 3, still: [], blank: false, spin: false });
      check('Z5-01: columns saved at 24px (measured with no size) are dropped on boot: the wait stands in the default columns',
        qa('#tabview .envs-table th').slice(1).map(t => Math.round(t.getBoundingClientRect().width) > 24), Array(6).fill(true));
      // the wait's rows are the table's: a cell under each column, as tall as a row
      const heads = () => qa('#tabview .envs-table th').filter(t => t.getClientRects().length).map(t => [Math.round(t.getBoundingClientRect().left), Math.round(t.getBoundingClientRect().width)]);
      const waitCols = heads(), skRow = q('#tabview .envs-sk'), skH = skRow.getBoundingClientRect().height;
      check('G-02: a skeleton row has a cell under each column the head shows, the table busy',
        [[...skRow.children].filter(c => c.getClientRects().length).length, waitCols.length, q('#tabview .envs-table').getAttribute('aria-busy')], [waitCols.length, 7, '']);
      await sleep(2800);
      check('G-02: at 3.2s, "Still loading…" under them', seen(), { sk: 3, still: ['Still loading…'], blank: false, spin: false });
      ENVSALL.held.shift()('boom');
      await until(() => q('#tabview .envs-err .pa-err'));
      const failed = q('#tabview .envs-err .pa-err'), reads = ENVSALL.reads;
      check('G-02: a first read answered 500 boom: Can\'t load the environments., its words, Try again, in place of the table',
        [words(failed.querySelector('.l1 b')), words(failed.querySelector('.why')), !!failed.querySelector('[data-pa="retry"]'), q('.envs-main').classList.contains('hidden'), seen().sk],
        ["Can't load the environments.", 'boom', true, true, 0]);
      failed.querySelector('[data-pa="retry"]').click();
      await until(() => ENVSALL.held.length === 1);
      check('G-02: Try again reads once more, the table back to its wait', [ENVSALL.reads - reads, q('.envs-err').classList.contains('hidden'), q('.envs-main').classList.contains('hidden')], [1, true, false]);
      ENVSALL.held.shift()('ok');
      ENVSALL.held = null;
      await upon(() => rows().length === 4);
      check('MO-board: the Environments tab\'s first paint, motion on, moves nothing but the heads (next), the live dot and the view\'s own fade in',
        moving().filter(a => a.effect.target.tagName !== 'TH').map(a => a.animationName || a.effect.target.className).filter(n => n !== 'tabview'), []);
      // W63-4: the wait's widths are a guess before any rows (the last rows' on a later opening); the
      // rows' own ease in from them over --motion-size, the table inside its box in every frame
      check('W63-4: the first rows, wider or narrower than the wait guessed, ease the heads to their columns over --motion-size',
        [...new Set(headMoves().map(a => Math.round(a.effect.getTiming().duration)))], [170]);
      const landing = await frames(() => [heads(), inBox()]);
      check('G-02: the first rows find the columns where the wait put them: in the first frame no head moves or changes width, the rows as tall as the wait\'s, the table no longer busy',
        [landing[0][0].map(([x, w], i) => [x - waitCols[i][0], w - waitCols[i][1]]), Math.round(rows()[0].getBoundingClientRect().height) - Math.round(skH), q('#tabview .envs-table').hasAttribute('aria-busy')], [Array(7).fill([0, 0]), 0, false]);
      check('W63-4: and the table stays inside its box in every frame of it', landing.every(([, ok]) => ok), true);
      await settle();
      motionOn(false);
      check('the tab shows over the dashboard', [CB.shell.tabs.current(), q('#tabview').classList.contains('hidden')], ['envs', false]);
      check('one table of every workspace\'s envs, worst first, the ledger\'s sandbox under the skill\'s',
        rows().map(r => [words(r.querySelector('.envs-ws')), cell(r, 'name'), cell(r, 'kind'), cell(r, 'status'), r.querySelector('.envs-status').dataset.tone]),
        [['web', 'staging', 'staging', 'ready', 'bad'], ['ACME-9', 'Sandbox e9', 'sandbox', 'up', 'warn'], ['ACME-12', 'local', 'local', 'running', 'ok'], ['ACME-12', 'Sandbox e1', 'sandbox', 'ready', 'ok']]);
      check('expiry in short words, the URL to open, builds by app and the moment each was deployed', [cell(rows()[0], 'exp'), cell(rows()[1], 'exp'), cell(rows()[1], 'builds'), q('#tabview .envs-url').getAttribute('href')],
        ['ran out 2h ago', 'in 3h', 'web 1h ago', 'https://staging.example.test/']);
      check('no hash in the Builds column', qa('#tabview .envs-c-builds code').length, 0);
      check('the head sums them up with units', words(q('.envs-sum')), '4 environments in 3 workspaces · 1 in trouble · 1 expiring within a day');
      check('a workspace whose space is gone cannot be opened', rows()[1].querySelector('.envs-ws').disabled, true);
      // the table's links are drawn a line high and take a click just outside what is drawn
      const reach = {};
      for (const sel of ['.envs-ws:not([disabled])', 'a.envs-url']) {
        const e = [...document.querySelectorAll('#tabview .envs-table ' + sel)].find(x => x.getClientRects().length);
        if (!e) { reach[sel] = 'not on the page'; continue; }
        const r = e.getBoundingClientRect(), x = r.left + Math.min(r.width / 2, 20), at = y => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === e || e.contains(hit)); };
        reach[sel] = [r.height < 24, at(r.top - 2), at(r.bottom + 1.5)];
      }
      // no build here links to a commit (the page's tickets have no PR), so a build link is held to its class alone
      reach.builds = [...document.querySelectorAll('#tabview a.envs-build')].filter(b => !b.classList.contains('hit')).length;
      check('a workspace or URL link takes a click 2px above and below its text', reach, { '.envs-ws:not([disabled])': [true, true, true], 'a.envs-url': [true, true, true], builds: 0 });

      rows()[3].click();
      await until(() => qa('.envs-drawer .ev-login').length === 2);
      check('a row opens the drawer with the Env card of that env', [words(q('.envs-dtitle')), words(q('.envs-drawer .ev-title')), rows()[3].getAttribute('aria-selected')],
        ['ACME-12 · Sandbox e1', 'Sandbox e1', 'true']);
      const pw = () => words(q('.envs-drawer .ev-login .ev-pw .ev-v'));
      check('its login button reads Open login, as the Env pane\'s does', [...new Set(qa('.envs-drawer .ev-signin').map(words))], ['Open login']);
      check('its passwords start masked', pw(), envutil.MASK);
      check('Z5-28: the sheet\'s Remove is a button 24px tall', qa('.envs-drawer .ev-remove').map(b => [b.tagName, Math.round(b.getBoundingClientRect().height) >= 24]), [['BUTTON', true]]);
      q('.envs-drawer [data-act="reveal"]').click();
      await until(() => pw() === 'pw-partner-1', 3000);
      check('reveal shows the password', pw(), 'pw-partner-1');
      q('.envs-drawer [data-act="reveal"]').click();
      await until(() => pw() === envutil.MASK, 3000);
      check('and hides it again', pw(), envutil.MASK);
      // ---- Esc from anywhere on the page shuts the sheet and nothing else
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc with the focus on the page shuts the sheet, and goes no further', [q('.envs-drawer').classList.contains('hidden'), document.activeElement === rows()[3], CB.shell.tabs.current()], [true, true, 'envs']);
      rows()[3].click();
      await until(() => !q('.envs-drawer').classList.contains('hidden'));
      // ---- the row and its sheet say one expiry and one build; the sheet moves nothing down the page
      const sheet = q('.envs-drawer'), page = q('.envs-page'), queueTop = () => (q('.envs-queue') ? Math.round(q('.envs-queue').getBoundingClientRect().top) : 0);
      check('the row and the sheet say the expiry in the same words', [cell(rows()[3], 'exp'), words(sheet.querySelector('.ev-exp')).includes(cell(rows()[3], 'exp'))], ['in 1d', true]);
      const open = queueTop(), fits = () => { const s = sheet.getBoundingClientRect(), t = q('.envs-main').getBoundingClientRect(); return [Math.round(s.width), s.left >= t.right, page.scrollWidth <= page.clientWidth, [...sheet.querySelectorAll('.ev-v, .envs-dtitle')].filter(e => e.scrollWidth > e.clientWidth + 1).length]; };
      const host = q('#tabview'), was = host.style.width;
      host.style.width = '2500px';
      check('on a wide screen the sheet is wide, beside the table, nothing cut', fits(), [620, true, true, 0]);
      host.style.width = '1380px';
      check('on a laptop it narrows, still beside the table, nothing cut', fits(), [457, true, true, 0]);
      host.style.width = was;
      rows()[1].click();
      await until(() => /ACME-9/.test(words(q('.envs-dtitle'))));
      check('the table\'s build and the sheet\'s are the same commit: the chip\'s tooltip holds the sheet\'s', [words(sheet.querySelector('.ev-commit')), rows()[1].querySelector('.envs-build').title.split('\n')[0],
        rows()[1].querySelector('.envs-build').title.includes(words(sheet.querySelector('.ev-commit')))], ['9999999', 'web: commit 9999999aaaa', true]);
      q('.envs-drawer [data-act="close"]').click();
      await until(() => q('.envs-drawer').classList.contains('hidden'));
      check('shutting the sheet leaves the queue where it was', queueTop(), open);
      rows()[3].click();
      await until(() => !q('.envs-drawer').classList.contains('hidden'));
      q('.envs-drawer [data-act="close"]').click();
      await until(() => q('.envs-drawer').classList.contains('hidden'));
      check('Close shuts the drawer', q('.envs-page').classList.contains('with-drawer'), false);

      await until(() => !!q('.envs-qhost .q-parkedrow'));
      check('the dev env queue sits below with the waiters and the parked', [words(q('.envs-qhead .envs-sec')), qa('.envs-qhost .q-waiter').map(r => r.dataset.key), qa('.envs-qhost .q-parkedrow').map(r => r.dataset.key)],
        ['dev queue', ['ACME-20'], ['ACME-21']]);
      // w133p: the queue here, outside the board, shows its ages, each with its tip, and moves them along
      // at a poll that changed nothing (cb:dashboard-same), as the board does its own
      const qtimes = () => qa('.envs-qhost .dash-time');
      check('w133p: the queue\'s times show in the Environments tab, each with its words and its tip',
        [qtimes().length > 0, qtimes().filter(t => !words(t) || !t.title).map(t => t.closest('[data-key], .q-card').className)], [true, []]);
      for (const t of qtimes()) t.textContent = '';
      CB.emit('dashboard-same', { data: CB.dash.data() });
      check('w133p: a poll that changed nothing writes them again', qtimes().filter(t => !words(t)).length, 0);
      q('.envs-qhost [data-q="park"][data-key="ACME-20"]').click();
      check('Park on a waiter parks it', await posted(1), [{ path: '/api/devenv/queue/park', body: { key: 'ACME-20' } }]);
      await until(() => !q('.envs-qhost .q-parkedrow[aria-busy]'));
      q('.envs-qhost [data-q="resume"][data-key="ACME-21"]').click();
      await until(() => FAKE.records.some(r => r.kind === 'hold' && r.state === 'held'), 4000);
      const resuming = FAKE.records.find(r => r.kind === 'hold' && r.state === 'held');
      check('Resume is a hold, asking nothing, sending nothing until it ends', [resuming.text, !!q('.cf-dialog'), ENVSALL.posts.length], ['Resuming ACME-21 at the back', false, 1]);
      await FAKE.goOutNow(resuming.id);
      check('once the hold ends, it resumes at the back', await posted(2), [{ path: '/api/devenv/queue/resume', body: { key: 'ACME-21', to: 'back' } }]);

      // ---- a new user's page: what it is for, no table of nothing, no command to type
      ENVSALL.none = true;
      q('#tabview [data-q-act="refresh"]').click();
      await until(() => !q('.envs-blank').classList.contains('hidden'));
      check('with no environment the page says what it is for, without the table', [/^Environments lists where your tickets run/.test(words(q('.envs-blank'))), /workbench env/.test(words(q('.envs-page'))), q('.envs-main').classList.contains('hidden')], [true, false, true]);
      check('G-02: an empty answer is the blank page, no skeleton', qa('#tabview .envs-page .pa-sk, #tabview .envs-page .pa-still').length, 0);
      ENVSALL.none = false;
      // ---- Z5-28: every row of one kind, the Kind column goes; two kinds, it is back
      ENVSALL.sandboxesOnly = true;
      q('#tabview [data-q-act="refresh"]').click();
      await until(() => rows().length === 2);
      const kindShown = () => [q('#tabview th.envs-h-kind').getClientRects().length > 0, rows().some(r => r.querySelector('.envs-c-kind').getClientRects().length > 0)];
      const oneKind = kindShown();
      delete ENVSALL.sandboxesOnly;
      q('#tabview [data-q-act="refresh"]').click();
      await until(() => rows().length === 4);
      check('Z5-28: with every row a sandbox the Kind column goes; with two kinds it shows', [oneKind, kindShown()], [[false, false], [true, true]]);
      // ---- Z5-27: a row with the keyboard shows the app's focus ring, and Down and Up move between the rows
      rows()[0].focus();
      const ring = getComputedStyle(rows()[0]);
      rows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      const down = document.activeElement === rows()[1];
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      check('Z5-27: a focused row wears a focus ring; Down and Up move the keyboard between the rows',
        [ring.outlineStyle, parseFloat(ring.outlineWidth) >= 1, down, document.activeElement === rows()[0]], ['solid', true, true, true]);
      // ---- four builds: two chips, then +2 listing the others
      const hourAgo = new Date(Date.now() - 3600e3).toISOString();
      ENVSALL.deployed = ['api', 'web', 'worker', 'jobs'].map((app, i) => ({ app, commit: `${i}abcdef12`, at: hourAgo }));
      q('#tabview [data-q-act="refresh"]').click();
      await until(() => rows().length === 4 && rows()[1].querySelectorAll('.envs-build').length > 1);
      const chips = [...rows()[1].querySelectorAll('.envs-c-builds .envs-build')];
      check('a row of four builds shows two, then +2, its tooltip listing the other two', [chips.map(words), chips[chips.length - 1].title],
        [['api 1h ago', 'web 1h ago', '+2'], 'worker 1h ago\njobs 1h ago']);
      check('W65-3: a deploy is a moment, said as the Env pane says it (paneutil.when)', words(chips[0].querySelector('.envs-age')), paneutil.when(ENVSALL.deployed[0].at));
      // ---- W58-9: two long builds and +N are never cut: the age short, the column taking what it needs
      ENVSALL.deployed = ['scheduler', 'notifier', 'worker', 'jobs'].map((app, i) => ({ app, commit: `${i}abcdef12${i ? '' : ' + uncommitted'}`, at: hourAgo }));
      q('#tabview [data-q-act="refresh"]').click();
      await until(() => rows()[1].querySelectorAll('.envs-build').length === 3 && /scheduler/.test(words(rows()[1].querySelector('.envs-c-builds'))));
      const cellB = rows()[1].querySelector('.envs-c-builds'), cb = cellB.getBoundingClientRect(), pad = parseFloat(getComputedStyle(cellB).paddingRight);
      check('two long builds then +2 fit their cell whole: nothing cut, every chip inside it',
        [[...cellB.querySelectorAll('.envs-build')].map(words), cellB.scrollWidth <= cellB.clientWidth, [...cellB.querySelectorAll('.envs-build')].every(c => c.getBoundingClientRect().right <= cb.right - pad + 0.5)],
        [['scheduler+ 1h ago', 'notifier 1h ago', '+2'], true, true]);
      check('w133c: a build chip with no link, its uncommitted +, the +N and a row\'s no builds show their tooltips in the app popover', [await tipEach('#tabview span.envs-build:not(.envs-more)'), await tipEach('#tabview .envs-dirty'), await tipEach('#tabview .envs-more'), await tipEach('#tabview td .envs-dim')], [[true, []], [true, []], [true, []], [true, []]]);
      {
        const dirty = cellB.querySelector('.envs-dirty'), probe = document.createElement('span');
        probe.style.color = 'var(--text-dim)';
        cellB.appendChild(probe);
        check('Z8-10: an uncommitted build\'s + is neutral grey (--text-dim), not waiting yellow, and says so in a tooltip',
          [getComputedStyle(dirty).color === getComputedStyle(probe).color, dirty.title, /uncommitted/.test(dirty.closest('.envs-build').title)], [true, 'With uncommitted changes', true]);
        probe.remove();
      }
      delete ENVSALL.deployed;
      q('#tabview [data-q-act="refresh"]').click();
      await until(() => rows().length === 4 && rows()[1].querySelectorAll('.envs-build').length === 1);

      // ---- MO-board-6: rows and build chips come, go and move; the drawer slides in and out
      motionOn(true);
      const refresh = async ok => { q('#tabview [data-q-act="refresh"]').click(); return upon(ok); };
      const kept = rows().slice(1);
      ENVSALL.noStaging = true;
      await refresh(() => rows().length === 3);
      const ghost = q('#tabview .envs-row.mo-ghost');
      check('MO-board-6: a row gone leaves as a ghost fading over --motion-fast; the rows under it are the same rows, sliding up over --motion-size',
        [ghost && cell(ghost, 'name'), times(ghost), rows().map(r => kept.includes(r)), rows().map(r => times(r).join())],
        ['staging', [120], [true, true, true], ['170', '170', '170']]);
      await settle();
      delete ENVSALL.noStaging;
      await refresh(() => rows().length === 4);
      check('MO-board-6: a row new is there at once and fades 4px in over --motion-fast, the others sliding down over --motion-size',
        [cell(rows()[0], 'name'), rows().map(r => times(r).join())], ['staging', ['120', '170', '170', '170']]);
      await settle();
      ENVSALL.deployed = ['api', 'web', 'worker', 'jobs'].map((app, i) => ({ app, commit: `${i}abcdef12`, at: hourAgo }));
      await refresh(() => rows()[1].querySelectorAll('.envs-build').length === 3);
      const chipsNow = () => [...rows()[1].querySelectorAll('.envs-c-builds .envs-build:not(.mo-ghost)')];
      check('MO-board-6: builds come: the new chips are there at once and fade in over --motion-fast; the build kept slides to its new place over --motion-size',
        chipsNow().map(c => [words(c).replace(/ .*/, ''), times(c).join()]), [['api', '120'], ['web', '170'], ['+2', '120']]);
      await settle();
      delete ENVSALL.deployed;
      await refresh(() => chipsNow().length === 1);
      check('MO-board-6: and go: as ghosts fading over --motion-fast', [...rows()[1].querySelectorAll('.envs-build.mo-ghost')].map(c => [words(c).replace(/ .*/, ''), times(c).join()]), [['api', '120'], ['+2', '120']]);
      await settle();
      check('MO-board-6: an expiry bar eases its width over --motion-size', getComputedStyle(q('#tabview .envs-left i')).transitionDuration, '0.17s');
      const mainW = q('.envs-main').getBoundingClientRect().width;
      rows()[3].click();
      await upon(() => !q('.envs-drawer').classList.contains('hidden'));
      const dr = q('.envs-drawer:not(.mo-ghost)');
      check('MO-board-6: the drawer is there at once and slides in from 8px to the right, fading over --motion-fast',
        [times(dr), dr.getAnimations().map(a => a.effect.getKeyframes()[0].translate)], [[120], ['8px']]);
      // W59: the table and the queue under it give the drawer its room by easing their width, not in one frame
      const widthFrom = el => el.getAnimations().map(a => [Math.round(a.effect.getTiming().duration), parseFloat(a.effect.getKeyframes()[0].width) > parseFloat(a.effect.getKeyframes()[1].width)]);
      check('MO-board-6: the drawer opened, the table and the queue narrow to give it room, easing their width over --motion-size',
        [widthFrom(q('.envs-main')), widthFrom(q('.envs-queue'))], [[[170, true]], [[170, true]]]);
      check('W59: the table\'s ease starts at the width it had: nothing is taken from it in the first frame',
        q('.envs-main').getAnimations().map(a => Math.round(parseFloat(a.effect.getKeyframes()[0].width) - mainW)), [0]);
      await settle();
      q('.envs-drawer [data-act="close"]').click();
      await upon(() => q('.envs-drawer:not(.mo-ghost)').classList.contains('hidden'));
      const gone = q('.envs-drawer.mo-ghost');
      check('MO-board-6: closed, the drawer is hidden at once and leaves as a ghost no one can click, sliding 8px right and fading over --motion-fast',
        [!!gone && gone.inert, times(gone), gone && gone.getAnimations().map(a => a.effect.getKeyframes()[1].translate)], [true, [120], ['8px']]);
      check('MO-board-6: and closed, they widen back over --motion-size', [widthFrom(q('.envs-main')).map(([t, w]) => [t, !w]), widthFrom(q('.envs-queue')).map(([t, w]) => [t, !w])], [[[170, true]], [[170, true]]]);
      await settle();
      check('MO-board-6: once it ends, no ghost is left', [!!q('.envs-drawer.mo-ghost'), !!q('#tabview .mo-ghost')], [false, false]);
      // reduced motion: the same changes move nothing
      motionOn(false);
      ENVSALL.noStaging = true;
      await refresh(() => rows().length === 3);
      const still = moving().length;
      delete ENVSALL.noStaging;
      await refresh(() => rows().length === 4);
      rows()[3].click();
      await upon(() => !q('.envs-drawer').classList.contains('hidden'));
      const opened = moving().length;
      q('.envs-drawer [data-act="close"]').click();
      await upon(() => q('.envs-drawer').classList.contains('hidden'));
      check('MO-board-6: under reduced motion rows go and come and the drawer opens and shuts, with nothing moving and no ghost',
        [still, opened, moving().length, !!q('#tabview .mo-ghost'), getComputedStyle(q('#tabview .envs-left i')).transitionDuration], [0, 0, 0, false, '0s']);

      // ---- W63-4: live's long words (a long env name, a 40-character URL, three builds): the tab opened
      // anew with its read held stands its wait in the columns the last rows took, the rows land in
      // them, ease to their own, and the next opening stands where they are: nothing moves when they land
      motionOn(true);
      const reopen = async landed => {
        CB.shell.tabs.show('stats', 'test');
        await until(() => q('#tabview .sx-page'));
        ENVSALL.held = [];
        CB.shell.tabs.show('envs', 'test');
        await until(() => ENVSALL.held.length === 1);
        await sleep(400);
        const waited = heads();
        ENVSALL.held.shift()('ok');
        ENVSALL.held = null;
        await upon(() => rows().length === 4 && landed());
        return waited;
      };
      ENVSALL.long = true;
      const longRows = () => rows().some(r => /Staging for the export retry/.test(words(r)));
      let waited = await reopen(longRows);
      const eases = headMoves().map(a => a.effect.target.classList[0]), landed = await frames(() => [heads(), inBox()]);
      check('W63-4: long words land in the columns the table stood in: no head moves in the first frame', landed[0][0].map(([x, w], i) => [x - waited[i][0], w - waited[i][1]]), Array(7).fill([0, 0]));
      check('W63-4: then Name, URL and Builds ease to the long words, the table inside its box in every frame',
        [['envs-h-name', 'envs-h-url', 'envs-h-builds'].every(c => eases.includes(c)), landed.every(([, ok]) => ok)], [true, true]);
      const long = rows().find(r => /Staging for the export retry/.test(words(r))), nine = rows().find(r => /sv-vn9r1xk/.test(words(r)));
      const whole = td => td.scrollWidth <= td.clientWidth;
      check('W63-4: the long name, the 40-character URL and the three builds (two chips and +1) read whole in their cells',
        [whole(long.querySelector('.envs-c-name')), words(long.querySelector('.envs-c-url')), whole(long.querySelector('.envs-c-url')),
          whole(nine.querySelector('.envs-c-name')), [...nine.querySelectorAll('.envs-build:not(.mo-ghost)')].map(c => words(c).replace(/ .*/, '')), whole(nine.querySelector('.envs-c-builds')), inBox()],
        [true, 'review-acme-12-export-retry.example.test', true, true, ['scheduler+', 'exporter', '+1'], true, true]);
      const loaded = heads();
      waited = await reopen(longRows);
      check('W63-4: opened again, the wait stands in the long rows\' columns and their landing moves no head',
        [waited.map(([x, w], i) => [x - loaded[i][0], w - loaded[i][1]]), heads().map(([x, w], i) => [x - waited[i][0], w - waited[i][1]]), headMoves().length], [Array(7).fill([0, 0]), Array(7).fill([0, 0]), 0]);
      // the drawer's close: the columns it hid come back from nothing as the table widens, never past its box
      const drop = rows().find(r => r.querySelector('.envs-c-url a'));
      drop.click();
      await upon(() => !q('.envs-drawer').classList.contains('hidden'));
      check('W63-4: the drawer opens with the table inside its box in every frame', (await frames(inBox)).every(Boolean), true);
      q('.envs-drawer [data-act="close"]').click();
      await upon(() => q('.envs-drawer:not(.mo-ghost)').classList.contains('hidden'));
      const back = ['kind', 'url', 'builds'].map(c => q('#tabview th.envs-h-' + c));
      const grow = back.map(th => th.getAnimations().map(a => Math.round(parseFloat(a.effect.getKeyframes()[0].width))));
      check('W63-4: closed, Kind, URL and Builds come back from nothing (their padding), easing with the table',
        grow, [[0], [0], [0]]);
      const shut = await frames(() => [inBox(), Math.round(q('#tabview .envs-table').getBoundingClientRect().width)]);
      check('W63-4: and the table stays inside its box in every frame, widening all the way', [shut.every(([ok]) => ok), shut.every(([, w], i) => !i || w >= shut[i - 1][1])], [true, true]);
      delete ENVSALL.long;
      await reopen(() => !longRows());
      await settle();
      motionOn(false);

      const wait = document.createElement('div');
      wait.innerHTML = CB.envs.waitHTML({ key: 'ACME-20', path: '/home/me/ws/ACME-20' });
      check('a waiting ticket\'s page: its place in line, who holds the lock, its actions', [words(wait.querySelector('.envs-whead b')), /^Waiting: dev queue #1 · ACME-12 holds it for ~/.test(words(wait.querySelector('.envs-banner'))),
        [...wait.querySelectorAll('.envs-qrow')].map(r => words(r.querySelector('.envs-qpos'))), [...wait.querySelectorAll('.envs-wacts [data-w]')].map(words)],
        ['Waiting for dev', true, ['1', '2'], ['Leave the queue', 'Park workspace']]);
      check('the queue rows are the agents of your workspaces, the holder\'s with Message', [[...wait.querySelectorAll('.envs-qwho')].map(words), words(wait.querySelector('.envs-qrow.holder [data-w="message"]')), /shared by your workspaces' agents/.test(words(wait.querySelector('.envs-whead')))],
        [["ACME-12's agent", 'this workspace'], "Message ACME-12's agent", true]);

      CB.shell.tabs.show('board', 'test');
      await until(() => q('#tabview').classList.contains('hidden'));
      check('another tab gives the queue back to the board', !!q('.envs-qhost .q-page'), false);
      CB.dash.setView('queue');
      await until(() => CB.shell.tabs.current() === 'envs' && rows().length === 4);
      check('Q (the board\'s Queue view) shows the Environments tab', [CB.shell.tabs.current(), !!q('.envs-qhost .q-page')], ['envs', true]);
      await sleep(100);
      const cols = () => qa('#tabview .envs-table th').slice(1).filter(t => t.getClientRects().length).map(t => Math.round(t.getBoundingClientRect().width) > 24);
      const saved = store.get('envs.cols', null);
      check('Z5-01: back from the Board, every column but the workspace is wider than its padding, and what is saved is too',
        [cols(), Object.values(saved || {}).every(w => w > 24)], [Array(cols().length).fill(true), true]);
      const dayOf = back => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
      const served = window.fetch;
      // Z5-24 and Z5-26 on a whole history: a line under a count is the change, then the count before
      // it, its arrow neutral; the Now tiles (one with its prompts' bars) one height
      {
        const full = { day: dayOf(0), days: Array.from({ length: 200 }, (_, k) => ({ day: dayOf(k), shipped: k < 7 || k === 7 ? 1 : 0, merged: 2, reviews: k === 8 ? 3 : 0 })) };
        const today = { dayStart: '04:00', stats: { days: Array.from({ length: 7 }, (_, k) => dayOf(6 - k)), shipped: { n: 7, prev: 1 }, cycleDays: { n: 0 }, prompts: [1, 4, 2, 8, 3, 6, 5] } };
        const json = body => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (url, opts) => (String(url).endsWith('/api/today/history') ? json(full) : String(url).endsWith('/api/today') ? json(today) : served(url, opts));
        CB.shell.tabs.show('envs', 'test');
        CB.shell.tabs.show('stats', 'test');
        await until(() => /↑/.test(words(q('#tabview .sx-period .sx-tile[data-id="shipped"] .sx-d'))) && qa('#tabview .sx-extra .sx-tile').length >= 2, 6000);
        const probe = document.createElement('span');
        probe.style.color = 'var(--text-dim)';
        q('#tabview .sx-page').appendChild(probe);
        const lineOf = id => words(q(`#tabview .sx-period .sx-tile[data-id="${id}"] .sx-d`));
        check('Z5-24, Z8-08: a tile\'s line is the change, then the count before it ("↑6 from 1 the week before"), its arrow neutral grey (--text-dim), not done or fail',
          [lineOf('shipped'), lineOf('reviews'), lineOf('merged'), qa('#tabview :is(.sx-up, .sx-down)').length, qa('#tabview :is(.sx-up, .sx-down)').every(a => getComputedStyle(a).color === getComputedStyle(probe).color)],
          ['↑6 from 1 the week before', '↓3 from 3 the week before', 'the same as the week before', 2, true]);
        probe.remove();
        const nowTall = qa('#tabview .sx-extra .sx-tile').map(t => Math.round(t.getBoundingClientRect().height));
        check('Z5-26: the Now tiles, one with its prompts\' bars, are one height', [nowTall.length >= 2, new Set(nowTall).size], [true, 1]);
        window.fetch = served;
      }
      window.fetch = (url, opts) => (String(url).endsWith('/api/today/history')
        ? Promise.resolve(new Response(JSON.stringify({ day: dayOf(0), days: [{ day: dayOf(0), shipped: 2, merged: 1, reviews: 0, keys: { shipped: ['ACME-12', 'nt-tidy-docs'] } }, { day: dayOf(9), shipped: 1, merged: 0, reviews: 3 }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        : served(url, opts));
      const fullLine = words(q('#tabview .sx-period .sx-tile[data-id="shipped"] .sx-d'));
      CB.shell.tabs.show('envs', 'test');
      CB.shell.tabs.show('stats', 'test');
      await until(() => !!q('#tabview .sx-page .sx-seg button'));
      await until(() => qa('#tabview .sx-period .sx-tile').length === 3 && words(q('#tabview .sx-period .sx-tile[data-id="shipped"] .sx-d')) !== fullLine);
      check('Stats is the history: a labelled bar chart per measure, no table, each bar a button that says its period and count',
        [qa('#tabview .sx-period .sx-tile .sx-l').map(words), !!q('#tabview .sx-table'), qa('#tabview .sx-period .sx-bar').every(b => b.tagName === 'BUTTON' && /: /.test(b.title)), qa('#tabview .sx-axis').length],
        [['Shipped this week', 'PRs merged this week', 'Reviews given this week'], false, true, 3]);
      check('the line under a count names the period before, never one number twice', qa('#tabview .sx-period .sx-d').map(words).every(t => /the week before/.test(t) && !/vs/.test(t)), true);
      q('#tabview .sx-period .sx-tile[data-id="shipped"] [data-open]').click();
      await until(() => !!q('#tabview .sx-behind'));
      check('a click on a tile lists what is behind it, the tickets as buttons to the Board', [/^Shipped · .* 2$/.test(words(q('#tabview .sx-behind .sx-sec'))), qa('#tabview .sx-behind button.sx-key').map(words)], [true, ['ACME-12', 'nt-tidy-docs']]);
      // Z5-25: the list has a close and its tickets a 24px target; Esc closes it, the keyboard back on what opened it
      check('Z5-25: the list behind a tile has a close, and its tickets are 24px tall', [!!q('#tabview .sx-behind [data-close]'), qa('#tabview .sx-behind .sx-key').map(k => Math.round(k.getBoundingClientRect().height))], [true, [24, 24]]);
      const opener = q('#tabview .sx-period .sx-tile[data-id="shipped"] [data-open]');
      opener.focus();
      opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await sleep(50);
      check('Z5-25: Esc closes the list, the keyboard back on the tile that opened it', [!!q('#tabview .sx-behind'), document.activeElement === q('#tabview .sx-period .sx-tile[data-id="shipped"] [data-open]')], [false, true]);
      q('#tabview .sx-period .sx-tile[data-id="merged"] [data-bar]').click();
      await until(() => !!q('#tabview .sx-behind'));
      q('#tabview .sx-behind [data-close]').click();
      await sleep(50);
      check('Z5-25: its close closes it too', !!q('#tabview .sx-behind'), false);
      // the period is a radio group: one Tab stop, the arrows move it
      const seg = () => qa('#tabview .sx-seg [data-p]');
      seg().find(b => b.getAttribute('aria-checked') === 'true').focus();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await until(() => /these 30 days/.test(words(q('#tabview .sx-period .sx-l'))), 4000);
      const moved = [seg().map(b => b.tabIndex), document.activeElement.dataset.p];
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await until(() => /this week/.test(words(q('#tabview .sx-period .sx-l'))), 4000);
      check('Z5-25: the period is one Tab stop; Right picks Month and keeps the keyboard on it, Left goes back to Week',
        [moved, seg().map(b => b.tabIndex), document.activeElement.dataset.p], [[[-1, -1, 0], 'month'], [-1, 0, -1], 'week']);
      // BX-01: the board's data changing (a 'dashboard' event, each poll that brings news) repaints Stats with
      // the keyboard left where it was on the period, and the arrows still move it
      const periodHad = document.activeElement;
      CB.emit('dashboard', { data: CB.dash.data() });
      CB.emit('dashboard', { data: CB.dash.data() });
      const periodKept = [document.activeElement === periodHad, periodHad.isConnected, document.activeElement.dataset.p];
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await until(() => /these 30 days/.test(words(q('#tabview .sx-period .sx-l'))), 4000);
      const periodAfter = document.activeElement.dataset && document.activeElement.dataset.p;
      CB.emit('dashboard', { data: CB.dash.data() });
      check('BX-01: a repaint of Stats by new board data keeps the keyboard on the period, and Right still moves it, kept through the next repaint',
        [periodKept, periodAfter, document.activeElement.dataset && document.activeElement.dataset.p], [[true, true, 'week'], 'month', 'month']);
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await until(() => /this week/.test(words(q('#tabview .sx-period .sx-l'))), 4000);
      // Z5-26: History and Now each under a head of their own, the period in History's
      check('Z5-26: History and Now each have a head, the period control in History\'s; Now says no more than Now',
        [qa('#tabview .sx-page h2').map(words), !!q('#tabview .sx-hist .sx-head .sx-seg'), words(q('#tabview .sx-nowhead'))], [['History', 'Now'], true, 'Now']);
      q('#tabview .sx-period .sx-tile[data-id="shipped"] [data-open]').click();
      await until(() => !!q('#tabview .sx-behind'));
      q('#tabview .sx-seg [data-p="month"]').click();
      await until(() => /these 30 days/.test(words(q('#tabview .sx-period .sx-l'))));
      check('the period changes every period tile and closes the list; the others say the period does not change them',
        [qa('#tabview .sx-period .sx-l').every(l => /these 30 days$/.test(words(l))), !!q('#tabview .sx-behind'), q('#tabview .sx-nowhead').hidden || words(q('#tabview .sx-nowhead')) === 'Now'], [true, false, true]);
      q('#tabview .sx-seg [data-p="week"]').click();
      await until(() => qa('#tabview .sx-extra .sx-tile').length > 0, 4000);
      const prog = q('#tabview .sx-extra .sx-tile[data-id="progress"]');
      check('a history chart with three bars or fewer above zero is marked to stay short', qa('#tabview .sx-period .sx-tile').map(t => t.hasAttribute('data-few') === (t.querySelectorAll('.sx-bar i').length - [...t.querySelectorAll('.sx-bar i')].filter(i => parseFloat(i.style.height) <= 4).length <= statsutil.FEW_BARS)).every(Boolean), true);
      check('Stats says what its count is: tickets in progress, not Home\'s fleet, and a row\'s tiles are as tall as its tallest (Z5-26)',
        [!prog || words(prog.querySelector('.sx-l')), !prog || /Home's Fleet counts workspaces/.test(prog.title), getComputedStyle(q('#tabview .sx-extra')).alignItems], [!prog || 'Tickets in progress', true, 'stretch']);
      check('the Stats tab mounts with its periods', [CB.shell.tabs.current(), qa('#tabview .sx-seg button').map(words)], ['stats', ['Day', 'Week', 'Month']]);
      CB.stats.show('ACME-12');
      await until(() => !!q('#tabview .sx-ticket'));
      check('a ticket\'s stats name it', words(q('#tabview .sx-ticket .sx-sec')), 'ACME-12 · Retry the export uploads');
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT);
  });
})();
