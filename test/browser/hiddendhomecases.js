'use strict';
// hiddendhomecases.js: w127d2, the hidden-buttons sweep, for the Home tab (home.js, homeutil.js) and its
// tasks card (today.js), run in hiddend-home.html on overviewstub.js's workspaces and homestub.js's
// asks. Each case is a row of the survey (qa/o-chrome/w127-hidden-survey.md, section 3): the button
// stands in the state that used to hide it, off, with why as its tooltip or its status as its label,
// and a click on it does nothing and sends nothing. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const one = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const home = s => one('#tabview section[data-tab="home"] ' + s);
  const homes = s => all('#tabview section[data-tab="home"] ' + s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').replace(/\s*[⌘↵]+$/, '').trim() : null);
  // acts reads the open row's actions as [act, words, off, tooltip]
  const acts = () => homes('.hm-detail .hm-acts button').map(b => [b.dataset.act, words(b), b.disabled, b.title]);
  const act = a => home(`.hm-detail .hm-acts [data-act="${a}"]`);
  // st reads an action as [words, off, tooltip], 'not drawn' without it
  const st = a => (act(a) ? [words(act(a)), act(a).disabled, act(a).title] : ['not drawn']);
  const primary = () => homes('.hm-detail .hm-acts .bp').map(b => b.dataset.act);
  // SENT counts what Home sends (any request but a read), OPENED the windows and NAV the tabs shown
  // DAY is the day the tasks card reads its list for
  let SENT = 0, DAY = '';
  const served = window.fetch;
  window.fetch = (url, opts = {}) => {
    if (String(opts.method || 'GET').toUpperCase() !== 'GET') SENT++;
    const u = new URL(String(url), 'http://workbench.test');
    if (u.pathname === '/api/today/tasks' && u.searchParams.get('day')) DAY = DAY || u.searchParams.get('day');
    return served(url, opts);
  };
  const OPENED = [];
  window.open = url => { OPENED.push(String(url)); return null; };
  const quiet = async el => {
    if (!el) return 'not drawn';
    const n = SENT, o = OPENED.length, tab = CB.shell.tabs.current(), ws = (CB.ws.active() || {}).path, answers = ANSWERS.length;
    el.click();
    await sleep(250);
    return SENT === n && OPENED.length === o && CB.shell.tabs.current() === tab && (CB.ws.active() || {}).path === ws && ANSWERS.length === answers && !one('.modal:not(.hidden)');
  };
  const rowOf = k => homes('.hm-row').find(r => r.querySelector('.hm-name').textContent === k);
  const open = async (k, ok = () => true) => {
    await until(() => !!rowOf(k), 20000, `${k}'s row`);
    if (!rowOf(k)) return;
    CB.home.select(rowOf(k).dataset.key, { open: true });
    await until(() => !!home('.hm-detail .hm-acts') && ok(), 8000, `${k} opened`);
  };
  const tweak = async fn => { DASH_TWEAKS.push(fn); CB.dash.refresh(); await sleep(400); };
  const untweak = async () => { DASH_TWEAKS.pop(); CB.dash.refresh(); await sleep(400); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => CB.inventory.askCount() >= 5 && !!CB.today.inbox());
      notifyutil.LIFE.hold = 40;
      CB.shell.tabs.show('home');
      await until(() => !!home('.hm-row') && !home('.hm[data-loading]'));

      // home.js:266 the merge ladder: Merge stands on every PR, on only where it is ready
      const merges = () => homes('.hm-pr').map(p => { const m = p.querySelector('.hm-merge'); return m ? [p.closest('.hm-rung').dataset.rung, m.disabled, m.title] : null; });
      const OFF = 'Not ready to merge: checks or review still pending';
      check('home.js:266 every PR on the ladder has its Merge: on in Ready, off elsewhere, saying why',
        [merges().every(Boolean), merges().filter(m => m && m[0] === 'ready').every(m => !m[1]), merges().filter(m => !m || m[0] !== 'ready').map(m => (m ? [m[1], m[2]] : 'no Merge'))],
        [true, true, merges().filter(m => !m || m[0] !== 'ready').map(() => [true, OFF])]);
      check('home.js:266 there is an off Merge to click', merges().some(m => m && m[1]), true);
      check('home.js:266 a click on an off Merge opens nothing and sends nothing', await quiet(homes('.hm-merge:disabled')[0]), true);

      // home.js:183/186 the reply being written below: Send and Reply stand off, saying so; the
      // composer's own Send the one primary
      await open('ACME-14', () => !!act('send'));
      check('home.js:183 an ask its agent can take: Send and Reply here on', [st('send')[1], st('reply')[1]], [false, false]);
      if (act('reply')) act('reply').click();
      await until(() => !!home('.hm-reply textarea'), 8000, 'the composer');
      const BUSY = 'Replying below: send or cancel first';
      check('home.js:183 (borderline) its reply open: Send and Reply here stand, off, saying send or cancel first',
        [st('send').slice(1), st('reply').slice(1), primary()], [[true, BUSY], [true, BUSY], []]);
      check('home.js:183 a click on that Send sends nothing', await quiet(act('send')), true);
      home('.hm-reply textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !home('.hm-reply textarea') && !!act('send') && !act('send').disabled, 8000, 'the composer closed');

      // home.js:183/186 no agent to answer: Send and Reply here stand off, saying so
      const target = homeutil.targetOf;
      homeutil.targetOf = (a, s) => (a && a.id === 's-gap' ? null : target(a, s));
      CB.home.render();
      await until(() => !!act('send') && act('send').disabled, 8000, 'Send off');
      check('home.js:183 no session to answer: Send stands, off, saying so', st('send'), ['Send ① to the agent', true, 'No agent session running to send your answer to']);
      check('home.js:186 no session to reply to: Reply here stands, off, saying so', st('reply'), ['Reply here…', true, 'No agent session running to reply to']);
      check('home.js:183 a click on that Send, with no session, sends nothing', await quiet(act('send')), true);
      check('home.js:186 a click on that Reply here opens no composer', [await quiet(act('reply')), !!home('.hm-reply')], [true, false]);
      homeutil.targetOf = target;
      CB.home.render();

      // home.js:184 (homeutil.js:226) a gate with no session: Start session… on; with a session running,
      // "Session running", off; the ticket done, off
      await open('ACME-15', () => !!act('start'));
      check('home.js:184 a gate with no session: Start session… on, the one primary', [...st('start').slice(0, 2), primary()], ['Start session…', false, ['start']]);
      await tweak(d => { d.sessions.push({ id: 's15', agent: 'claude', ticket: 'ACME-15', state: 'working', lastActive: new Date().toISOString() }); });
      await open('ACME-15', () => !!act('start') && act('start').disabled);
      check('home.js:184 a session of the ticket running: Start stands as "Session running", off, saying so',
        st('start'), ['Session running', true, 'A session of this ticket is already running']);
      check('home.js:184 a click on "Session running" starts nothing', await quiet(act('start')), true);
      await untweak();
      await tweak(d => { const t = d.tickets.find(x => x.key === 'ACME-15'); if (t) t.status = 'done'; });
      if (rowOf('ACME-15')) {
        await open('ACME-15', () => !!act('start') && act('start').disabled);
        check('home.js:184 the ticket done: Start stands, off, saying so', st('start').slice(1), [true, 'The ticket is done']);
      } else check('home.js:184 the ticket done: its gate leaves Home, so no Start stands (startWhy\'s "The ticket is done" is in homeutil.test.js)', !rowOf('ACME-15'), true);
      await untweak();

      // home.js:615 before the board answers: the bar stands, its segments and environments off
      const dataWas = CB.dash.data;
      CB.dash.data = () => null;
      CB.home.render();
      await sleep(50);
      check('home.js:615 before the board answers: the segments stand, off, no number said, saying why',
        [getComputedStyle(home('.hm-segs')).visibility, homes('.hm-seg').every(b => b.disabled && b.title === 'Loading the workspaces…' && b.querySelector('.hm-seg-n').textContent === '–')], ['visible', true]);
      const env = home('.hm-meta .hm-env');
      check('home.js:615 the environments line stands as "Loading…", off', env && [words(env), env.disabled, env.title, getComputedStyle(home('.hm-meta')).visibility], ['Loading…', true, 'Loading the workspaces…', 'visible']);
      check('home.js:615 a click on it opens nothing', await quiet(env), true);
      check('home.js:615 a click on a segment filters nothing', [await quiet(homes('.hm-seg')[1]), homes('.hm-seg[aria-pressed="true"]').length], [true, 0]);
      CB.dash.data = dataWas;
      CB.home.render();
      await until(() => !home('.hm[data-loading]') && !!home('.hm-meta .hm-env:not(:disabled)'), 8000, 'the bar said');
      check('home.js:615 answered: the environments line on, the segments with a number', [home('.hm-meta .hm-env').disabled, homes('.hm-seg-n').every(n => /^\d+$/.test(n.textContent))], [false, true]);

      // today.js:220 a task's start that still runs: Retry stands, off, saying so
      const row = () => home('.hm-tasks .tk-row[data-id="t2"]');
      await until(() => !!row() && !!DAY, 8000, 'the task t2');
      const job = (state, step) => ({ id: 'jt2', kind: 'job', state, key: '', place: { view: 'today', ref: `task:${DAY} t2` }, text: 'Making the task space', at: Date.now() - 2000,
        changed: Date.now(), ended: state === 'running' ? 0 : Date.now(), seen: false, can: { stop: false, retry: state === 'failed' }, job: { name: 'task.start', step, n: 0, of: 0, usually: 5000 } });
      const put = r => { const i = FAKE.records.findIndex(x => x.id === 'jt2'); if (i >= 0) FAKE.records.splice(i, 1); if (r) FAKE.records.unshift(r); FAKE.changed(); };
      const retry = () => row() && row().querySelector('[data-tk="job-retry"]');
      put(job('running', 'making the task space'));
      CB.activity.refresh();
      await until(() => !!retry(), 6000, 'the job line');
      check('today.js:220 a start still running: Retry stands, off, saying so', retry() && [words(retry()), retry().disabled, retry().title], ['Retry', true, 'Still starting: it can be retried if it fails']);
      const acts0 = FAKE.ACTS.length;
      check('today.js:220 a click on it retries nothing', [await quiet(retry()), FAKE.ACTS.length], [true, acts0]);
      put(job('failed', ''));
      CB.activity.refresh();
      await until(() => !!retry() && !retry().disabled, 6000, 'Retry on');
      check('today.js:220 once it failed: Retry on', retry() && [retry().disabled, retry().title], [false, 'Start it again, as it was asked']);
      put(null);
      CB.activity.refresh();
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    check('the page threw no error', window.ERRORS || [], []);
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    one('#out').textContent = JSON.stringify(OUT);
  });
})();
