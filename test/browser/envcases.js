'use strict';
// envcases.js: the browser test of the Env tab, run in env.html (run.mjs). The strip offers the tab
// beside the workspace, its tip each env's status and its dot the worst; shown, it lists the skill's
// sandbox laid over the ledger's (its URL in full to open or copy, its logins masked: copy, show, Open &
// Copy Password), the dev env from the ledger, then the local stack, each card with
// its status, links (none but http and https), facts, commands, builds and note; a field copies, a
// command types into a new terminal of the workspace without Enter; Remove asks first and removes
// the skill's env; Alt+7 shows and hides the tab. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const parts = el => (el ? [...el.children].map(words).filter(Boolean).join(' ') : '');
  const strip = () => q('#rstrip [data-rtool="env"]');
  const cards = () => qa('#rpEnv .ev-card');
  const pane = () => q('#rpEnv');
  const U_MASK = envutil.MASK;
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ENVS;
      await until(() => READY && S.pid === 'acme-12' && CB.dash && CB.dash.data());
      await until(() => !strip().classList.contains('hidden') && strip().title.includes('Sandbox e1'));
      check('the strip offers the tab beside the workspace', strip().classList.contains('hidden'), false);
      check('its tip names each env and its status', strip().title.split('\n').map(l => l.replace(/, expires.*/, '')), ['Env (Alt+7)', 'Sandbox e1: ready', 'dev: holds the lock', 'local: running']);
      check('its dot is the worst status', strip().dataset.envTone, 'warn');

      CB.rp.show('env');
      await until(() => cards().length === 3);
      check('the head sums them up', words(q('#rpEnv .ev-sum')), '3 envs · 1 to watch');
      check('the skill\'s sandbox over the ledger\'s, the dev env, then the local stack',
        cards().map(c => [words(c.querySelector('.ev-title')), words(c.querySelector('.ev-kind')), words(c.querySelector('.ev-status')), c.dataset.tone]),
        [['Sandbox e1', '', 'ready', 'ok'], ['dev', 'dev-env', 'holds the lock', 'warn'], ['local', '', 'running', 'ok']]);
      let [sb, dev, local] = cards();
      const url = sb.querySelector('.ev-url-link');
      check('the sandbox: its URL in full, opening in a tab, its other link, its build, who set it over the ledger\'s',
        [[words(url), url.getAttribute('href'), url.target], [...sb.querySelectorAll('.ev-link')].map(words), parts(sb.querySelector('.ev-dep')).replace(/\d+h ago/, 'ago'), words(sb.querySelector('.ev-by'))],
        [['e1-web.example.test', 'https://e1-web.example.test/', '_blank'], ['Mail'], 'api abc1234 main ago', 'Set by ticket, 1h ago, over the ticket tool\'s']);

      await until(() => qa('#rpEnv .ev-card:first-child .ev-login').length === 2);
      [sb, dev, local] = cards();
      const logins = () => qa('#rpEnv .ev-card:first-child .ev-login');
      check('its logins: role, user, a masked password, and Open & Copy Password where it has a page',
        logins().map(l => [words(l.querySelector('.ev-role')), words(l.querySelector('.ev-user')), words(l.querySelector('.ev-pw')), !!l.querySelector('[data-act="sign-in"]')]),
        [['partner', 'p@example.test', U_MASK, true], ['admin', 'a@example.test', U_MASK, true]]);
      check('no password is in the page until shown', pane().innerHTML.includes('pw-partner-1') || pane().innerHTML.includes('pw-admin-2'), false);
      check('the logins were read for the sandbox alone', CALLS.filter(c => c.startsWith('GET /api/envs/creds?')).map(c => new URLSearchParams(c.split('?')[1]).get('name')).filter((v, i, a) => a.indexOf(v) === i), ['sandbox']);

      const copies = [];
      const saved = CB.actions && CB.actions.copyText;
      CB.actions = CB.actions || {};
      CB.actions.copyText = (text, what, ed, opts) => { copies.push([text, what, !!(opts && opts.failed)]); return Promise.resolve(true); };
      const opened = [], realOpen = window.open;
      window.open = (u, target) => { opened.push([u, target]); return null; };
      sb.querySelector('[data-act="copy-url"]').click();
      sb.querySelector('.ev-linkrow [data-act="copy-link"]').click();
      logins()[0].querySelector('.ev-user').click();
      logins()[0].querySelector('[data-act="copy-pass"]').click();
      logins()[1].querySelector('[data-act="sign-in"]').click();
      check('the URL, a link, a user and a password copy; a password never shows when its copy fails', copies.slice(), [
        ['https://e1-web.example.test/', 'the URL', false], ['https://e1-mail.example.test/', 'the URL', false], ['p@example.test', 'the partner user', false],
        ['pw-partner-1', 'the partner password', true], ['pw-admin-2', 'the admin password', true]]);
      check('Open & Copy Password opens its sign-in page, else the env\'s', opened, [['https://e1-web.example.test/', '_blank']]);
      logins()[0].querySelector('[data-act="sign-in"]').click();
      check('a login\'s own page first', opened[1], ['https://e1-web.example.test/login', '_blank']);
      window.open = realOpen;
      CB.actions.copyText = saved;

      logins()[0].querySelector('[data-act="reveal"]').click();
      check('Show reveals that password alone', logins().map(l => words(l.querySelector('.ev-pw'))), ['pw-partner-1', U_MASK]);
      logins()[0].querySelector('[data-act="reveal"]').click();
      check('and Hide masks it again', words(logins()[0].querySelector('.ev-pw')), U_MASK);
      [sb, dev, local] = cards();
      check('the dev env, from the ledger: its lock runs out within the day, why it holds it, no Remove',
        [words(dev.querySelector('.ev-exp')).replace(/in \dh \(.*\)/, 'in Nh'), !!dev.querySelector('.ev-exp.soon'), parts(dev.querySelector('.ev-fields')), words(dev.querySelector('.ev-by')), !!dev.querySelector('[data-act="remove"]')],
        ['expires in Nh', true, 'Why qa', 'From the ticket tool', false]);
      check('the local stack: its safe link alone, its field, its commands and its note',
        [[...local.querySelectorAll('.ev-link')].map(words), parts(local.querySelector('.ev-fields')), [...local.querySelectorAll('.ev-cmd')].map(c => words(c.querySelector('.ev-cmd-text'))), words(local.querySelector('.ev-md')), !!local.querySelector('.ev-md strong')],
        [['Grafana'], 'Port 8080', ['docker compose logs -f api', 'docker compose down'], 'Seeded with demo data.', true]);

      const copied = [];
      const realCopy = CB.actions && CB.actions.copyText;
      CB.actions = CB.actions || {};
      CB.actions.copyText = (text, what) => { copied.push([text, what]); return Promise.resolve(); };
      local.querySelector('[data-act="copy-field"]').click();
      local.querySelector('[data-act="copy-cmd"]').click();
      check('a field and a command copy', copied, [['8080', 'Port'], ['docker compose logs -f api', 'the command']]);
      CB.actions.copyText = realCopy;

      const typed = [];
      const term = { newSession: CB.term.newSession, input: CB.term.input };
      CB.term.newSession = kind => { typed.push(['new', kind]); return Promise.resolve('s9'); };
      CB.term.input = (name, seq) => typed.push([name, seq]);
      cards()[2].querySelectorAll('[data-act="type-cmd"]')[1].click();
      await until(() => typed.length === 2, 3000);
      check('a command goes into a new shell of the workspace, without Enter', typed, [['new', 'shell'], ['s9', 'docker compose down']]);
      Object.assign(CB.term, term);

      cards()[2].querySelector('[data-act="remove"]').click();
      await until(() => !!document.querySelector('.cf-back, [role="alertdialog"]'), 3000);
      const dialog = q('[role="alertdialog"]');
      check('Remove asks first', words(dialog && dialog.querySelector('h2, .cf-title, [id]')).startsWith('Remove local?'), true);
      const okBtn = dialog && [...dialog.querySelectorAll('button')].find(b => words(b) === 'Remove');
      okBtn.click();
      await until(() => cards().length === 2);
      check('then removes the skill\'s env, and the card goes', [ENVS.removed, cards().map(c => words(c.querySelector('.ev-title')))], [['local'], ['Sandbox e1', 'dev']]);

      const alt7 = () => document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit7', key: '7', altKey: true, bubbles: true, cancelable: true }));
      CB.rp.hide();
      alt7();
      await sleep(50);
      check('Alt+7 shows the tab', [CB.rp.visible(), CB.rp.active()], [true, 'env']);
      alt7();
      await sleep(50);
      check('Alt+7 again hides it', CB.rp.visible() && CB.rp.active() === 'env', false);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT);
  });
})();
