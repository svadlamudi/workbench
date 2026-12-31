'use strict';
// envcases.js: the browser test of the Env tab, run in env.html (run.mjs). The strip offers the tab
// beside the workspace, its tip each env's status and its dot the worst; shown, the pane is the
// environment itself in the shared pane anatomy: a tab per environment ([ and ] step them), a head
// with its kind, one state word and when it goes, then Links, Logins (the user and the password copy on a
// click, an eye shows or masks the password; a grey Open login) and Deployed as key and value rows, Details and Commands as fold
// lines, who set it at the foot. A row copies on a click or Enter, J / K move, Esc leaves, a right
// click is the row's menu; an env being made shows its progress, rows and loading lines, one in
// trouble the error line, none the empty state; nothing runs off the pane at 380 or 520. Remove (the
// slot head's menu) removes at once, its toast offering Undo; Alt+7 shows and hides the tab. It
// writes {cases: [{label, ok, got, want}], error} into #out.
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
  const strip = () => q('#rstrip [data-rtool="env"]');
  const pane = () => q('#rpEnv');
  const root = () => q('#rpEnv > .en');
  const tabs = () => qa('#rpEnv .tp-tab');
  // headOf is what names the environment shown: with one env the pane head (title, chip, state word, its tone); with more
  // the picked tab, which is the head then (name, no chip, its state, its glyph)
  const tabWord = t => (t.dataset.word || '').replace(/ · \d+[dhm] left$/, '');
  const headOf = () => { const h = q('#rpEnv .tp-head'), t = q('#rpEnv .tp-tab[aria-selected="true"]');
    return h ? [words(h.querySelector('.tp-key')), words(h.querySelector('.tp-chip')), words(h.querySelector('.tp-status')), (h.querySelector('.tp-status') || { dataset: {} }).dataset.tone || '']
      : t ? [words(t.querySelector('.en-tn')), '', tabWord(t), t.querySelector('.pa-g').dataset.st] : null; };
  const nameOf = () => (headOf() || [''])[0];
  // read waits for the read a refresh asked to land, then for cond: the pane draws from what it had
  // while it reads (netsched sends a read made after a quiet spell as background, a frame or more
  // later), so a refresh's outcome is the pane once it is no longer busy
  const read = (cond, ms) => until(() => { const r = q('#rpEnv > .pa'); return !!r && r.dataset.busy == null && cond(); }, ms);
  const goes = () => words(q('#rpEnv .tp-head .pa-age') || q('#rpEnv .en-st'));
  const rows = kind => qa(`#rpEnv .en-row[data-row="${kind}"]`);
  const rowOf = el => [words(el.querySelector('.k')), words(el.querySelector('.v'))];
  const secHeads = () => qa('#rpEnv .en-cols .en-sec > .pa-h').map(words);
  const fold = id => q(`#rpEnv details[data-fold="${id}"]`);
  const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const menuItems = () => qa('.cb-menu .cb-mi').map(words);
  const menuPick = label => qa('.cb-menu .cb-mi').find(m => words(m) === label).click();
  // spill lists what runs past the pane's edge: the things a row is made of, not text cut with an ellipsis
  const spill = () => { const pr = pane().getBoundingClientRect(); return qa('#rpEnv .tp-head > *, #rpEnv .tp-tab, #rpEnv .pa-kv > *, #rpEnv .pa-kv button, #rpEnv .pa-h, #rpEnv summary, #rpEnv .tp-cr > *, #rpEnv .pa-err, #rpEnv .tnote, #rpEnv .pa-empty .tr')
    .filter(el => el.offsetParent).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1); }).map(el => el.className + ':' + words(el).slice(0, 30)); };
  addEventListener('DOMContentLoaded', async () => {
    try {
      if (WIDE) ENVS.logins[1].user = 'a-very-long-admin-address-for-the-sandbox@example.test'; // read with the logins, held whole below
      await until(() => READY && S.pid === 'acme-12' && CB.dash && CB.dash.data());
      await until(() => !strip().classList.contains('hidden') && (strip().dataset.tip || '').includes('Sandbox e1'));
      check('the strip offers the tab beside the workspace', strip().classList.contains('hidden'), false);
      check('the strip has no native title', strip().hasAttribute('title'), false);
      check('its tip names each env and its status', strip().dataset.tip.split('\n').map(l => l.replace(/, expires.*/, '')), [wbutil.keyTip('Env (Alt+7)'), 'Sandbox e1: ready', 'dev: holds the lock', 'local: running']);
      check('its dot is the worst status', strip().dataset.envTone, 'warn');

      CB.rp.show('env');
      await until(() => tabs().length === 3 && rows('login').length === 2);
      if (WIDE) {
        CB.panes.maximize('right', true);
        dispatchEvent(new Event('resize'));
        await sleep(400);
        // long host names, a long command label and a long state: cut only when the pane is full
        for (const f of ENVS.set[0].fields) f.value = f.value.replace('.example.test', '.long-environment-name.env.example.test');
        ENVS.set[0].commands[0].label = 'Extend a week from today';
        ENVS.set.find(e => e.name === 'local').status = 'ran its build and is serving';
        CB.env.refresh();
        await read(() => /long-environment-name/.test(words(q('#rpEnv'))));
        check('a tab says its state whole and how long its env has left', [tabs().map(t => t.dataset.word.replace(/\d+h left/, 'Nh left')), (CB.env.tab('local'), await sleep(300), words(q('#rpEnv .en-st'))), q('#rpEnv .en-st span').scrollWidth <= q('#rpEnv .en-st').clientWidth + 1], [['ready · 1d left', 'holds the lock · Nh left', 'ran its build and is serving'], 'ran its build and is serving', true]);
        for (const name of ['sandbox', 'dev', 'local']) { CB.env.tab(name); await sleep(300); check(wide.label(`Env, ${name}`), wide.cut(q('#rpEnv')), []); }
        CB.env.tab('sandbox');
        await until(() => !!q('#rpEnv .en-login'), 3000);
        check('maximized, a long login address is whole on its row', [...document.querySelectorAll('#rpEnv .en-login > .ev-user')].map(u => [/a-very-long-admin-address/.test(u.textContent), u.scrollWidth <= u.clientWidth + 1]).filter(([long]) => long), [[true, true]]);
        return;
      }
      check('the pane is the shared anatomy: one root, no card, no refresh button', [!!root() && root().classList.contains('tp') && root().classList.contains('pa'), qa('#rpEnv .ev-card').length, qa('#rpEnv [data-act="refresh"], #rpEnv [data-pa="refresh"]').length], [true, 0, 0]);
      check('a tab per environment, the first shown, each with its state glyph and word', tabs().map(t => [words(t.querySelector('.en-tn')), tabWord(t), t.querySelector('.pa-g').dataset.st, t.getAttribute('aria-selected')]),
        [['Sandbox e1', 'ready', 'ok', 'true'], ['dev', 'holds the lock', 'open', 'false'], ['local', 'running', 'ok', 'false']]);
      check('with more than one env the tabs are the head: no title row says the name again; the picked tab says when it goes', [qa('#rpEnv .tp-head').length, headOf(), / · \d+[dh] left$/.test(goes())], [0, ['Sandbox e1', '', 'ready', 'ok'], true]);
      check('its sections: Links, Logins, Deployed with their counts', secHeads(), ['Links2', 'Logins2', 'Deployed1']);
      const opener = rows('link')[0].querySelector('a.pa-ib');
      check('its pages: the main one first, each with an icon that opens it outside', [rows('link').map(rowOf), opener.getAttribute('href'), opener.target],
        [[['Main', 'e1-web.example.test'], ['Mail', 'e1-mail.example.test']], 'https://e1-web.example.test/', '_blank']);
      check('its build and who set it over the ledger\'s', [rowOf(rows('dep')[0]), /ago$/.test(words(rows('dep')[0].querySelector('.pa-age'))), words(q('#rpEnv .en-foot'))],
        [['api', 'abc1234 · main'], true, 'Set by ticket 1h ago (replaces the ticket tool\'s values)']);
      { // W118a: a host, a URL or a build is an identifier: cut where a token ends (after . / - + _ : @), never
        // inside one; a bare token with none is left to CSS (wordclip.js, wclip-id)
        const root = document.getElementById('rpEnv'), link = rows('link')[0].querySelector('.en-v'), dep = rows('dep')[0].querySelector('.en-v');
        check('W118a: a page\'s host and a build too long for their rows are cut where a token ends ("e7-web.example.…", "4c1d9e2 +…"), not inside one',
          [await WORDCUT.fill(root, link, 'e7-web-preview.example.test.internal.acme-invoices.example.com/invoices/export?month=2026-11'),
            await WORDCUT.fill(root, dep, '4c1d9e2 + uncommitted changes to the invoice export and its tests')],
          [{ wclip: true, mid: [], cut: true }, { wclip: true, mid: [], cut: true }]);
        check('w133c: a value cut where a token ends shows the whole of it in the app popover', await tipEach('#rpEnv .en-v'), [true, []]);
        const was = [...link.childNodes];
        link.textContent = '4c1d9e2f0b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0';
        await until(() => wordclip.settled(root), 4000, 'the bare hash fitted');
        check('W118a: a bare token too long for its row (a whole hash) is left to CSS: no mark, cut at its edge', [link.dataset.wclip || '', !!WORDCUT.shown(link), WORDCUT.mid(link)], ['', true, []]);
        link.replaceChildren(...was);
      }
      check('Details and Commands are fold lines, closed, each its name and count', ['Details', 'Commands'].map(id => [fold(id).open, words(fold(id).querySelector('summary'))]),
        [[false, 'Details5'], [false, 'Commands1']]);
      check('the foot says when in the shared format, its tooltip the moment whole', [/^Set by \S+ (now|\d+[mh] ago|[A-Z][a-z]{2} \d\d:\d\d|[A-Z][a-z]{2} \d{1,2})/.test(words(q('#rpEnv .en-foot'))), !!q('#rpEnv .en-foot').title], [true, true]);
      const signs = () => qa('#rpEnv .en-row[data-row="login"] [data-pa="sign-in"]');
      const login = j => rows('login')[j], userOf = j => login(j).querySelector('[data-pa="copy-user"]'), passOf = j => login(j).querySelector('[data-pa="copy-pass"]'), eyeOf = j => login(j).querySelector('[data-pa="reveal"]');
      check('its logins: role, the user, the password masked, an eye and Open login', rows('login').map((r, j) => [words(r.querySelector('.k')), words(userOf(j).querySelector('.ev-v')), words(passOf(j).querySelector('.ev-v')), eyeOf(j).getAttribute('aria-pressed'), !!r.querySelector('[data-pa="sign-in"]')]),
        [['partner', 'p@example.test', envutil.MASK, 'false', true], ['admin', 'a@example.test', envutil.MASK, 'false', true]]);
      const bg = getComputedStyle(signs()[0]).backgroundColor.match(/\d+/g).map(Number);
      check('Open login is the grey button', [signs()[0].classList.contains('tp-btn'), bg[0] === bg[1] && bg[1] === bg[2]], [true, true]);
      check('no password is in the page while masked', [pane().innerHTML.includes('pw-partner-1') || pane().innerHTML.includes('pw-admin-2'), qa('#rpEnv [data-pa="reveal"]').length], [false, 2]);
      check('the logins were read for the sandbox alone', CALLS.filter(c => c.startsWith('GET /api/envs/creds?')).map(c => new URLSearchParams(c.split('?')[1]).get('name')).filter((v, i, a) => a.indexOf(v) === i), ['sandbox']);

      // out of reach with the logins already read: one block says so, the logins stay
      ENVS.down = true;
      CB.env.refresh();
      await read(() => !!q('#rpEnv .pa-down'));
      await sleep(50);
      check('with Workbench out of reach the pane says so once, and keeps the logins it read', [qa('#rpEnv .pa-down').length, qa('#rpEnv .pa-err').length, rows('login').length, !!q('#rpEnv .pa-down [data-pa="refresh"]')], [1, 1, 2, true]);
      ENVS.down = false;
      q('#rpEnv .pa-down [data-pa="refresh"]').click();
      await until(() => !q('#rpEnv .pa-down') && rows('login').length === 2);

      const copies = [];
      const saved = CB.actions && CB.actions.copyText;
      CB.actions = CB.actions || {};
      CB.actions.copyText = (text, what, ed, opts) => { copies.push([text, what, !!(opts && opts.failed)]); return Promise.resolve(true); };
      const opened = [], realOpen = window.open;
      window.open = (u, target) => { opened.push([u, target]); return null; };
      rows('link')[0].querySelector('.v').click();
      check('a copied row is marked for a moment', rows('link')[0].classList.contains('copied'), true);
      rows('link')[1].querySelector('.k').click();
      userOf(0).click();
      check('a click on the user copies it and leaves the check mark', [userOf(0).classList.contains('copied'), !!userOf(0).querySelector('.ev-cp svg')], [true, true]);
      passOf(0).click();
      check('a click on the masked password copies it, still masked', [passOf(0).classList.contains('copied'), words(passOf(0).querySelector('.ev-v')), pane().innerHTML.includes('pw-partner-1')], [true, envutil.MASK, false]);
      signs()[1].click();
      check('the URL, a link, a user and a password copy; a password never shows when its copy fails', copies.slice(), [
        ['https://e1-web.example.test/', 'the URL', false], ['https://e1-mail.example.test/', 'the URL', false], ['p@example.test', 'the partner user', false],
        ['pw-partner-1', 'the partner password', true], ['pw-admin-2', 'the admin password', true]]);
      check('Open login opens its sign-in page, else the env\'s', opened, [['https://e1-web.example.test/', '_blank']]);
      signs()[0].click();
      check('a login\'s own page first', opened[1], ['https://e1-web.example.test/login', '_blank']);
      check('the password still is nowhere in the page', pane().innerHTML.includes('pw-partner-1'), false);
      eyeOf(0).click();
      check('the eye reveals that login\'s password alone, pressed, the focus kept', [words(passOf(0).querySelector('.ev-v')), words(passOf(1).querySelector('.ev-v')), eyeOf(0).getAttribute('aria-pressed'), eyeOf(0).title, document.activeElement === eyeOf(0)],
        ['pw-partner-1', envutil.MASK, 'true', 'Hide the password', true]);
      passOf(0).click();
      check('a click on the revealed password copies it', copies[copies.length - 1], ['pw-partner-1', 'the partner password', true]);
      eyeOf(0).click();
      check('the eye conceals it again', [words(passOf(0).querySelector('.ev-v')), eyeOf(0).getAttribute('aria-pressed'), pane().innerHTML.includes('pw-partner-1')], [envutil.MASK, 'false', false]);
      {
        // MO-panes-11: a value that changes in place cross-fades, already its new words
        CB.motion.reduced(false);
        eyeOf(0).click();
        await upon(() => words(passOf(0).querySelector('.ev-v')) === 'pw-partner-1');
        const v = passOf(0).querySelector('.ev-v');
        check('a value shown anew cross-fades, already its new words', [words(v), v.getAnimations().length >= 1], ['pw-partner-1', true]);
        document.getAnimations().forEach(a => a.finish());
        CB.motion.reduced(true);
        eyeOf(0).click();
        await upon(() => words(passOf(0).querySelector('.ev-v')) === envutil.MASK);
        check('under reduced motion it changes with no animation', [words(passOf(0).querySelector('.ev-v')), passOf(0).querySelector('.ev-v').getAnimations().length], [envutil.MASK, 0]);
        CB.motion.reduced(null);
      }
      CB.menu.close();
      const ctx = el => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 5 })); };
      ctx(rows('login')[1]);
      await until(() => menuItems().length > 0, 2000);
      check('a right click on a login: its actions', menuItems(), ['Copy email', 'Copy password', 'Show password', 'Open login']);
      CB.menu.close();
      ctx(rows('link')[1]);
      await until(() => menuItems().length > 0, 2000);
      check('a right click on a link: copy it or open it', menuItems(), ['Copy URL', 'Open']);
      menuPick('Open');
      check('Open opens the link outside', opened[2], ['https://e1-mail.example.test/', '_blank']);

      // J / K, Enter, Esc
      rows('link')[0].focus();
      key(document.activeElement, 'j');
      check('J moves to the next row', document.activeElement === rows('link')[1], true);
      key(document.activeElement, 'k');
      check('K moves back', document.activeElement === rows('link')[0], true);
      copies.length = 0;
      key(document.activeElement, 'Enter');
      check('Enter is the click: the row copies', copies, [['https://e1-web.example.test/', 'the URL', false]]);
      key(document.activeElement, 'End');
      check('End lands on the last row shown (the folds are closed)', document.activeElement === rows('dep')[0], true);
      key(document.activeElement, 'Escape');
      check('Esc leaves the rows for the pane', document.activeElement === pane(), true);

      // the fold lines
      fold('Details').querySelector('summary').click();
      await until(() => fold('Details').open);
      check('Details holds the facts: the ledger\'s first, fields ending in one word gathered under it, their shared start and end dimmed',
        [rows('field').map(r => words(r.querySelector('.k'))), qa('#rpEnv details[data-fold="Details"] .pa-h').map(words), rows('field').slice(2).map(r => [words(r.querySelector('.ev-mid')), [...r.querySelectorAll('.ev-aff')].map(words)])],
        [['Id', 'Name', 'api', 'web', 'worker'], ['Hosts3'], [['api', ['e1-', '.example.test']], ['web', ['e1-', '.example.test']], ['worker', ['e1-', '.example.test']]]]);
      check('a host\'s SSH command sits on its row', rows('field').slice(2).map(r => [...r.querySelectorAll('.en-cmd')].map(b => [words(b), b.title.replace(/ into.*/, '')])),
        [[['SSH', 'Type tool sandbox ACME-12 ssh api']], [['SSH', 'Type tool sandbox ACME-12 ssh web']], [['SSH', 'Type tool sandbox ACME-12 ssh worker']]]);
      copies.length = 0;
      rows('field')[2].querySelector('.v').click();
      check('a host copies whole', copies[0].slice(0, 2), ['e1-api.example.test', 'api host']);
      const node = rows('field')[2];
      CB.emit('dashboard', { data: CB.dash.data() });
      await sleep(50);
      check('a board poll that changes nothing leaves the pane\'s nodes alone', rows('field')[2] === node, true);
      check('an open fold is kept', JSON.parse(localStorage.getItem('cb.env.pane.open')), ['Details']);
      fold('Commands').querySelector('summary').click();
      await until(() => fold('Commands').open);
      check('the commands left: Status alone', rows('cmd').map(rowOf), [['Status', 'tool sandbox ACME-12']]);
      {
        // TB5: a fold opened by hand shows its labels whole: the label column is measured from the
        // labels' text, a closed fold's too
        const cmd = ENVS.set[0].commands[0], was = cmd.label;
        cmd.label = 'Extend a week from today';
        CB.env.refresh();
        await read(() => rows('cmd').some(r => words(r.querySelector('.k')) === 'Extend a week from today'), 3000);
        // a refresh right after the click (before its toggle event) keeps the fold as it was left
        check('a fold opened just before a refresh comes back open, and is kept', [fold('Commands').open, JSON.parse(localStorage.getItem('cb.env.pane.open'))], [true, ['Details', 'Commands']]);
        await sleep(100);
        const ks = qa('#rpEnv details[data-fold="Commands"] .en-row .k'), kw = parseFloat(getComputedStyle(q('#rpEnv').firstElementChild).getPropertyValue('--en-k'));
        check('a fold opened by hand shows its labels whole, the label column at most 200', [fold('Commands').open, ks.length > 0, ks.filter(k => k.scrollWidth > k.clientWidth).map(words), kw <= 200], [true, true, [], true]);
        cmd.label = was;
        CB.env.refresh();
        await read(() => rows('cmd').some(r => words(r.querySelector('.k')) === was), 3000);
        check('and after a second refresh', fold('Commands').open, true);
      }

      const typed = [];
      const term = { newSession: CB.term.newSession, input: CB.term.input };
      CB.term.newSession = kind => { typed.push(['new', kind]); return Promise.resolve('s9'); };
      CB.term.input = (name, seq) => typed.push([name, seq]);
      rows('field')[4].querySelector('.en-cmd').click();
      await until(() => typed.length === 2, 3000);

      // the tabs
      key(rows('link')[0], ']');
      await until(() => nameOf() === 'dev');
      check('] steps to the next environment: the dev env, from the ledger, its lock running out, why it holds it',
        [headOf(), / · \dh left$/.test(goes()), rows('field').map(rowOf), words(q('#rpEnv .en-foot')), tabs().map(t => t.getAttribute('aria-selected'))],
        [['dev', '', 'holds the lock', 'open'], true, [['Why', 'qa']], 'From the ticket tool', ['false', 'true', 'false']]);
      tabs()[2].click();
      await until(() => nameOf() === 'local');
      check('a click on a tab shows its environment: the local stack, its safe link alone, its field, its commands and its note',
        [headOf(), rows('link').map(rowOf), rows('field').map(rowOf), rows('cmd').map(rowOf), words(q('#rpEnv .ev-md')), !!q('#rpEnv .ev-md strong')],
        [['local', '', 'running', 'ok'], [['Grafana', 'localhost:3000']], [['Port', '8080']], [['Logs', 'docker compose logs -f api'], ['Down', 'docker compose down']], 'Seeded with demo data.', true]);
      copies.length = 0;
      rows('field')[0].click();
      rows('cmd')[0].click();
      check('a field and a command copy', copies.map(c => c.slice(0, 2)), [['8080', 'Port'], ['docker compose logs -f api', 'the command']]);
      rows('cmd')[1].querySelector('[data-pa="type-cmd"]').click();
      await until(() => typed.length === 4, 3000);
      check('a host\'s SSH, and a command, go into a new shell of the workspace, without Enter', typed, [['new', 'shell'], ['s9', 'tool sandbox ACME-12 ssh worker'], ['new', 'shell'], ['s9', 'docker compose down']]);
      Object.assign(CB.term, term);
      key(rows('link')[0], '[');
      key(rows('link')[0] || pane(), '[');
      await until(() => nameOf() === 'Sandbox e1');
      check('[ steps back', nameOf(), 'Sandbox e1');
      window.open = realOpen;
      CB.actions.copyText = saved;

      // widths
      const width = async w => { setRightWidth(w); dispatchEvent(new Event('resize')); await sleep(300); };
      await width(380);
      check('at 380 nothing runs off the pane, and it does not scroll sideways', [spill(), q('#rpEnv .tp-body').scrollWidth <= q('#rpEnv .tp-body').clientWidth + 1], [[], true]);
      await width(520);
      check('at 520 nothing runs off the pane', [spill(), q('#rpEnv .tp-body').scrollWidth <= q('#rpEnv .tp-body').clientWidth + 1], [[], true]);

      const COPIES = [], OPENED = [], open0 = window.open, copy0 = CB.actions.copyText;
      CB.actions.copyText = (text, what) => { COPIES.push([text, what]); return Promise.resolve(true); };
      window.open = (u, target) => { OPENED.push([u, target]); return null; };
      // pa-scale (D43): a tier per size; short and wide lay the sections out as three columns
      const host = q('#rpEnv'), size = async (w, h) => { host.style.cssText = `position:fixed;left:0;top:0;z-index:5;width:${w}px;height:${h}px`; dispatchEvent(new Event('resize')); await sleep(300); };
      const colsNow = () => { const cs = qa('#rpEnv .en-col').filter(c => c.offsetParent).map(c => c.getBoundingClientRect()); return new Set(cs.map(r => Math.round(r.left))).size; };
      const inside = () => { const pr = host.getBoundingClientRect(); return qa('#rpEnv .pa-kv > *, #rpEnv .pa-h, #rpEnv summary, #rpEnv .tp-head > *').filter(el => el.offsetParent && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > pr.right + 1).length; };
      const third = () => { const c = q('#rpEnv .en-col[data-col="more"]'); return [[...c.querySelectorAll('details')].every(d => d.open), [...c.querySelectorAll('.en-row')].filter(r => r.getBoundingClientRect().height > 0).length > 0]; };
      for (const d of qa('#rpEnv .en-col[data-col="more"] details').filter(x => x.open)) d.querySelector('summary').click();
      await sleep(100);
      for (const [name, w, hgt, cols] of [['narrow', 380, 800, 1], ['medium', 520, 800, 1], ['short', 962, 247, 3], ['wide', 1300, 800, 3]]) {
        await size(w, hgt);
        await until(() => (q('#rpEnv .en') || { dataset: {} }).dataset.tier === name, 3000);
        check(`tier ${name} (${w}x${hgt}): the tier, ${cols} column${cols > 1 ? 's' : ''}, nothing past the edge`, [q('#rpEnv .en').dataset.tier, host.dataset.tier, colsNow(), inside()], [name, name, cols, 0]);
        if (name === 'medium') { const lr = q('#rpEnv .en-login'), t = el => Math.round(lr.querySelector(el).getBoundingClientRect().top); check('tier medium: a login is one line', Math.abs(t('[data-pa="copy-pass"]') - t('[data-pa="copy-user"]')) < 8 && Math.abs(t('[data-pa="sign-in"]') - t('[data-pa="copy-user"]')) < 8, true); }
        if (name !== 'short') {
          // a login address is one line at every size: cut in its middle where the row is short, its
          // "@domain" kept, all of it in the tooltip; the copy mark stays in the row
          const lr = q('#rpEnv .en-login'), btn = lr.querySelector('[data-pa="copy-user"]'), v = btn.querySelector('.en-addr'), was = v.dataset.addr;
          const addr = 'a-very-long-admin-address-for-the-sandbox@accounts.sandbox.example.test';
          const titled = btn.title.startsWith(was) && btn.getAttribute('aria-label').includes(was);
          v.dataset.addr = addr; v.classList.remove('cut'); v.textContent = addr;
          dispatchEvent(new Event('resize'));
          await sleep(50);
          const rr = lr.getBoundingClientRect(), br = btn.getBoundingClientRect(), cp = btn.querySelector('.ev-cp').getBoundingClientRect(), shown = v.textContent;
          check(`tier ${name}: a long login address is one line, its domain kept, never past its button; the whole of it in the tooltip`,
            [br.height < 30, shown.endsWith('example.test'), shown === addr || (shown.includes('\u2026') && shown.length < addr.length), v.getBoundingClientRect().right <= br.right + 0.5, cp.right <= rr.right + 1 && cp.left >= rr.left - 1, titled, name === 'narrow' ? shown.includes('\u2026') : true],
            [true, true, true, true, true, true, true]);
          v.dataset.addr = was; v.classList.remove('cut'); v.textContent = was;
          dispatchEvent(new Event('resize'));
        }
        if (name === 'narrow' || name === 'short') {
          const lr = q('#rpEnv .en-login'), u = lr.querySelector('[data-pa="copy-user"]'), p = lr.querySelector('[data-pa="copy-pass"]'), eye = lr.querySelector('[data-pa="reveal"]'), sign = lr.querySelector('[data-pa="sign-in"]');
          const top = el => Math.round(el.getBoundingClientRect().top), rr = lr.getBoundingClientRect(), n0 = COPIES.length, o0 = OPENED.length;
          check(`tier ${name}: a login folds to two lines (role and user, then password, eye, Open login), nothing cut`,
            [top(p) > top(u) + 8, Math.abs(top(eye) - top(p)) < 8 && Math.abs(top(sign) - top(p)) < 8, [u, p, eye, sign].every(el => el.getBoundingClientRect().right <= rr.right + 1 && el.getBoundingClientRect().width > 0)], [true, true, true]);
          u.click(); p.click();
          eye.click();
          const p2 = q('#rpEnv .en-login [data-pa="copy-pass"]');
          const shownPw = p2.textContent.trim();
          p2.click();
          q('#rpEnv .en-login [data-pa="reveal"]').click();
          q('#rpEnv .en-login [data-pa="sign-in"]').click();
          check(`tier ${name}: copy the user, the password masked and revealed, reveal then conceal, Open login copies and opens`,
            [COPIES.slice(n0).map(c => c[0]), shownPw, q('#rpEnv .en-login [data-pa="copy-pass"]').textContent.trim(), OPENED.length - o0],
            [['p@example.test', 'pw-partner-1', 'pw-partner-1', 'pw-partner-1'], 'pw-partner-1', envutil.MASK, 1]);
        }
        if (cols === 3) check(`tier ${name}: the third column shows commands and details open`, third(), [true, true]);
        else check(`tier ${name}: Details and Commands are fold lines, closed`, qa('#rpEnv .en-col[data-col="more"] details').map(d => d.open), [false, false]);
      }
      window.open = open0;
      CB.actions.copyText = copy0;
      check('the collapsed line names the env, its state and in how long it goes', CB.pane.summaryOf('env').replace(/\d+[dh] left$/, 'N left'), 'e1 ready · N left');
      host.style.cssText = '';
      dispatchEvent(new Event('resize'));
      await sleep(300);

      // an env being made, then one in trouble
      const was = ENVS.set;
      ENVS.set = [{ name: 'sandbox', kind: 'sandbox', title: 'Sandbox e2', status: 'creating', url: 'https://e2-web.example.test', author: 'ticket', created: was[0].created, updated: was[0].updated }];
      CB.env.refresh();
      await read(() => nameOf() === 'Sandbox e2');
      const steps = () => qa('#rpEnv .en-steps .pa-row');
      check('an env being made: its tab says so, and the bar has a part per step (the count is the bar\'s, not said again)', [headOf(), qa('#rpEnv .pa-meta .tp-segi').map(i => i.dataset.st)], [['Sandbox e2', '', 'creating', 'run'], ['ok', 'ok', 'run', 'open']]);
      check('its steps are rows, the one at work picked and saying so', steps().map(r => [r.dataset.st, words(r.querySelector('.tp-tx')), words(r.querySelector('.tp-ev')), r.classList.contains('sel')]),
        [['ok', 'Environment', 'Sandbox e2', false], ['ok', 'Links', '', false], ['run', 'Logins', 'creating', true], ['open', 'Builds', '', false]]);
      { // W118a: Env step rows' words cut where a word ends: the pane is watched (wordclip.js)
        const pn = document.querySelector('#rpEnv'), r = pn && [...pn.querySelectorAll('.tp-tx.wclip')].find(e => e.getClientRects().length && e.getBoundingClientRect().width > 0);
        check('W118a: a Env step row too long for it is cut where a word ends ("Name the support…", not "Name the support requ…")',
          r ? await WORDCUT.fill(pn, r, 'Name the support request that asks for the export and the reply it gets when the month has no invoices at all') : 'no row shown', { wclip: true, mid: [], cut: true });
      }
      check('what is still to come shows as loading lines', [qa('#rpEnv .pa-sks').length, rows('link').length], [2, 1]);
      q('#rpEnv .pa-meta .tp-segi[data-pa-seg="logins"]').click();
      check('a part of the bar goes to its step', document.activeElement === steps()[2].querySelector('.tp-cr'), true);
      check('being made at 520: nothing off the pane', spill(), []);
      ENVS.set = [{ ...ENVS.set[0], status: 'deploy failed' }];
      CB.env.refresh();
      await read(() => !!q('#rpEnv .pa-err'));
      check('one in trouble: the red glyph and word on its tab, and the error line with grey actions', [headOf(), words(q('#rpEnv .pa-err b')), qa('#rpEnv .pa-err .tp-btn').map(words), steps().length],
        [['Sandbox e2', '', 'deploy failed', 'fail'], 'Sandbox e2: deploy failed', ['Read again', 'Remove'], 0]);
      ENVS.set = was;
      CB.env.refresh();
      await read(() => nameOf() === 'Sandbox e1');

      // Remove, from the slot head's menu
      CB.env.tab('local');
      await until(() => nameOf() === 'local');
      CB.env.remove();
      await until(() => tabs().length === 2);
      await until(() => !!q('#toast .nb-undo'), 3000);
      const undo = q('#toast .nb-undo');
      check('Remove removes at once, with no question, and says so with Undo', [!!q('[role="alertdialog"]'), words(q('#toast .nb-t')).startsWith('Removed local from the Env tab'), words(undo && undo.firstChild), nameOf()], [false, true, 'Undo', 'Sandbox e1']);
      undo.click();
      await until(() => tabs().length === 3);
      check('Undo puts it back as it was, links, fields and commands with it', [ENVS.restored, tabs().map(t => words(t.querySelector('.en-tn'))), ENVS.set.at(-1).commands.map(c => c.label), ENVS.set.at(-1).fields.length],
        [[['local', true]], ['Sandbox e1', 'dev', 'local'], ['Logs', 'Down'], 1]);
      CB.env.tab('local');
      CB.env.remove();
      await until(() => tabs().length === 2);
      ENVS.removed.length = 1;
      check('then removes the skill\'s env, and its tab goes', [ENVS.removed, tabs().map(t => words(t.querySelector('.en-tn')))], [['local'], ['Sandbox e1', 'dev']]);

      // one environment: the pane head names it; no tab row, and no chip saying its kind again
      const dataAll = CB.dash.data, setAll = ENVS.set;
      CB.dash.data = () => ({ tickets: [] });
      ENVS.set = [setAll[0]];
      CB.env.refresh();
      await read(() => !!q('#rpEnv .tp-head') && tabs().length === 0);
      check('one env: the head names it once, with no tabs and no chip repeating its title', [tabs().length, headOf().slice(0, 3), qa('#rpEnv .tp-head .tp-chip').length], [0, ['Sandbox e1', '', 'Ready'], 0]);
      {
        // the head keeps its words whole at any width (pane.js fitHead): an env with a chip (its kind is
        // not in its title) and a long state, the pane from 240 to 420px in 0.7px steps, each fitted as
        // tabsFit fits it; no part's words past its box by any fraction of a pixel, the head inside the pane
        ENVS.set = [{ ...setAll[0], title: 'Staging copy e1', status: 'ran its build and is serving' }];
        CB.env.refresh();
        await read(() => nameOf() === 'Staging copy e1');
        check('one env with a chip and a long state: its head says them all where it has room', headOf().slice(0, 3), ['Staging copy e1', 'sandbox', 'Ran its build and is serving']);
        await HEADFRAMES.run(check, q('#rpEnv'), 'Env, one env with a chip and a long state');
        const host = q('#rpEnv'), frame = () => new Promise(r => requestAnimationFrame(() => r())), tierWas = q('#rpEnv .en').dataset.tier;
        const cutParts = () => {
          const h = q('#rpEnv .tp-head'), pr = host.getBoundingClientRect();
          return [...h.querySelectorAll('.pa-keyt, .tp-key, .tp-chip, .tp-status')].filter(e => {
            if (!e.getClientRects().length) return false;
            const b = e.getBoundingClientRect(), st = getComputedStyle(e), r = document.createRange();
            r.selectNodeContents(e);
            return r.getBoundingClientRect().right > b.right - parseFloat(st.borderRightWidth) - parseFloat(st.paddingRight) + 0.01 || b.right > pr.right + 0.5;
          }).map(e => e.textContent);
        };
        const bad = [];
        for (let w = 240; w <= 420; w += 0.7) {
          host.style.cssText = `position:fixed;left:0;top:0;z-index:5;width:${w}px;height:800px`;
          CB.pane.fitTabs(host);
          const over = cutParts();
          if (over.length) bad.push(`${w.toFixed(1)}: ${over.join(' | ')}`);
        }
        check('one env: its head from 240 to 420px in 0.7px steps, no word of it cut and none past the pane', bad.length ? [bad.length, bad[0], bad[bad.length - 1]] : [], []);
        // the pane fits its own head (CB.pane.tabsFit): drawn again at 300px with its state changed, the
        // head as the next frame shows it is fitted, its chip and age given way and their words its tooltip
        host.style.cssText = 'position:fixed;left:0;top:0;z-index:5;width:300px;height:800px';
        ENVS.set = [{ ...setAll[0], title: 'Staging copy e1', status: 'ran its build and is up' }];
        CB.env.refresh();
        await read(() => headOf()[2] === 'Ran its build and is up');
        await frame();
        const h = q('#rpEnv .tp-head');
        check('one env at 300px, drawn again: the pane fits its head itself, nothing cut, what gave way in its tooltip',
          [cutParts(), !!h.querySelector('.tp-chip[data-gone]'), h.title.replace(/ \(.*\)$/, '')], [[], true, 'sandbox · expires in 1d']);
        host.style.cssText = '';
        dispatchEvent(new Event('resize'));
        await until(() => !!q('#rpEnv .en') && q('#rpEnv .en').dataset.tier === tierWas, 3000);
        ENVS.set = [setAll[0]];
        CB.env.refresh();
        await read(() => nameOf() === 'Sandbox e1');
      }
      const mark = getComputedStyle(q('#rpEnv .en-login .ev-user .ev-cp')), markPw = getComputedStyle(q('#rpEnv .en-login .ev-pw .ev-cp'));
      check('the copy mark shows on the user and on the password without a hover', [+mark.opacity > 0, +markPw.opacity > 0], [true, true]);
      const det = fold('Details');
      if (det) {
        const shownM = () => getComputedStyle(det.querySelector('summary .m')).display !== 'none';
        det.open = false;
        const closed = shownM();
        det.open = true;
        check('a fold line previews its rows while closed and not while open', [closed, shownM()], [true, false]);
        det.open = false;
      }
      CB.dash.data = dataAll;
      ENVS.set = setAll;
      CB.env.refresh();
      await read(() => tabs().length === 2);

      // none, and a read that failed
      const data = CB.dash.data;
      CB.dash.data = () => ({ tickets: [] });
      ENVS.set = [];
      CB.env.refresh();
      await read(() => !!q('#rpEnv .pa-empty'));
      check('no environment: the empty state is one plain sentence, with no tabs, head or button', [words(q('#rpEnv .pa-empty .eh')), qa('#rpEnv .pa-empty .tr').length, qa('#rpEnv .tp-tab, #rpEnv .tp-head, #rpEnv .pa-empty .tp-btn').length, spill()],
        ['No environment yet', 1, 0, []]);
      CB.dash.data = data;
      ENVS.set = was.slice(0, 1);
      CB.env.refresh();
      await read(() => nameOf() === 'Sandbox e1');

      const alt7 = () => document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit7', key: '7', altKey: true, bubbles: true, cancelable: true }));
      CB.rp.hide();
      alt7();
      await sleep(50);
      check('Alt+7 shows the tab', [CB.rp.visible(), CB.rp.active()], [true, 'env']);
      alt7();
      await sleep(50);
      check('Alt+7 again hides it', CB.rp.visible() && CB.rp.active() === 'env', false);
      // long values at this window's maximized width: a host name or a command's label is cut only
      // once the pane is full (A2-55)
      for (const f of ENVS.set[0].fields) f.value = f.value.replace('.example.test', '.long-environment-name.env.example.test');
      ENVS.set[0].commands[0].label = 'Extend a week from today';
      CB.rp.show('env');
      CB.env.refresh();
      await read(() => /long-environment-name/.test(words(q('#rpEnv'))));
      CB.panes.maximize('right', true);
      dispatchEvent(new Event('resize'));
      await sleep(400);
      check('maximized with long host names and a long command label: nothing is cut beside free space', [root().dataset.tier, wide.cut(q('#rpEnv'))], ['wide', []]);
      CB.panes.maximize('right', false);
      {
        // reach (lens): a value to copy is 24px tall; a 22px button takes clicks a pixel above and below it
        const vals = [...document.querySelectorAll('#rpEnv .ev-val')].filter(v => v.offsetParent), btn = [...document.querySelectorAll('#rpEnv .en .tp-btn')].find(b => b.offsetParent);
        const r = btn ? btn.getBoundingClientRect() : null, short = r && r.height < 24;
        const at = y => { const el = document.elementFromPoint(r.left + r.width / 2, y); return !!el && (el === btn || btn.contains(el)); };
        check('reach: every value to copy is at least 24px tall, and a button under 24px takes the clicks just above and below it',
          [vals.length > 0 && vals.every(v => v.getBoundingClientRect().height >= 24), !btn || !short || (at(r.top - 0.6) && at(r.bottom + 0.6))], [true, true]);
      }
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      q('#out').textContent = JSON.stringify(OUT);
    }
  });
})();
