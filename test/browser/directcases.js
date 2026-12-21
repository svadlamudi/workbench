'use strict';
// directcases.js: the browser test of the straight way to an ask (direct.js), run in direct.html on
// directstub.js. A ready hand-off has one action under one label, which opens the hand-off beside the
// change; an ask opens its workspace on the spot it is answered at, the composer holding the
// keyboard for a question; a rail avatar opens its workspace exactly as it was left, and only the
// action controls (the header's primary, ⌘J's ⏎) go to the action. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const text = s => ($1(s) ? $1(s).textContent.replace(/\s+/g, ' ').trim() : '');
  const activeWs = () => (CB.ws.active() || {}).path || '';
  const maximized = () => ['left', 'right', 'bottom'].filter(slot => CB.panes.maximized(slot));
  const paneShown = id => ['left', 'right', 'bottom'].some(slot => CB.panes.active(slot) === id);
  const labelOf = (primary, item) => (typeof primary.label === 'function' ? primary.label(item) : primary.label);
  const composer = () => $1('#wshead .ask-composer');
  const ask = (kind, workspace, over = {}) => ({ id: kind + ':' + workspace, kind, workspace, state: 'open', ...over });

  async function handoff({ a12 }) {
    const primary = CB.shell.primary.currentFor(CB.inventory.get(a12));
    check('the header\'s primary of a ready hand-off is Review hand-off', primary && labelOf(primary, CB.inventory.get(a12)), 'Review hand-off');
    check('the Board words the same action the same way', steputil.REVIEW_HANDOFF.label, 'Review hand-off');
    CB.shell.tabs.show('home', 'test');
    await CB.direct.reviewHandoff(a12);
    await until(() => paneShown('ticket'));
    check('from Home, one call opens the workspace with the hand-off beside the change, nothing maximized over it',
      [activeWs(), paneShown('ticket'), maximized(), CB.views.current()], [a12, true, [], 'changes']);
    // r21 (B): the header's primary is an action control: it goes to the hand-off from wherever the
    // workspace is
    CB.panes.show('comments', 'test');
    await until(() => paneShown('comments') && !paneShown('ticket'));
    const banner = $1('#wshead [data-wh="primary"]');
    check('the header has the hand-off\'s primary', !!banner, true);
    if (banner) banner.click();
    await until(() => paneShown('ticket'));
    check('the header\'s primary goes to the hand-off, beside the change', [activeWs(), paneShown('ticket'), maximized()], [a12, true, []]);
  }

  // r21 (B): a plain switch (the avatar) opens a workspace exactly as it was left, its open ask or
  // hand-off left for the action controls; ⌘J's ⏎ is one of those and goes to the hand-off
  async function asLeft({ a12 }) {
    await Promise.resolve(CB.inventory.activate(a12));
    await until(() => activeWs() === a12 && !CB.shell.tabs.current());
    CB.panes.show('comments', 'test');
    await until(() => paneShown('comments') && !paneShown('ticket'));
    CB.shell.tabs.show('home', 'test');
    await until(() => CB.shell.tabs.current() === 'home');
    const avatar = $1(`.rail-avs .av[data-path="${a12}"]`);
    check('the rail has the hand-off\'s workspace\'s avatar', !!avatar, true);
    if (avatar) avatar.click();
    await until(() => activeWs() === a12 && !CB.shell.tabs.current() && paneShown('comments'));
    await sleep(300);
    const typing = document.activeElement && document.activeElement.closest('.ask-composer, .land-compose');
    check('its avatar opens a workspace with a ready hand-off as it was left: its pane, no Ticket pane, nothing maximized, no ask holding the keyboard',
      [activeWs(), CB.panes.active('right'), paneShown('ticket'), maximized(), !!typing], [a12, 'comments', false, [], false]);
    CB.shell.tabs.show('home', 'test');
    await until(() => CB.shell.tabs.current() === 'home');
    CB.wsJump.open('ACME-12');
    await until(() => CB.wsJump.isOpen() && !!CB.wsJump.selected());
    $1('.wsj-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    await until(() => activeWs() === a12 && !CB.shell.tabs.current() && paneShown('ticket'));
    check('⌘J\'s ⏎ on it goes to the hand-off, beside the change', [activeWs(), paneShown('ticket'), maximized()], [a12, true, []]);
  }

  async function asks({ a12, a14 }) {
    await CB.direct.toAsk(ask('waiting', a14, { title: 'Which bucket?' }));
    await until(() => !!composer());
    check('an agent\'s question opens its workspace with the composer holding the keyboard',
      [activeWs(), !!composer(), document.activeElement === (composer() || document).querySelector('textarea')], [a14, true, true]);
    await CB.direct.toAsk(ask('gate', a12, { questions: [{ id: 'q1', text: 'Which cursor?' }] }));
    await until(() => paneShown('plan'));
    check('a decision opens its workspace on the plan, nothing maximized over the rest', [activeWs(), paneShown('plan'), maximized()], [a12, true, []]);
    check('the decision is answered in the plan: no composer over a terminal', [!!$1('.land-compose'), CB.landing.shown()], [false, '']);
    CB.panes.maximize('plan', false);
    // a decision the agent asks at its own prompt (no question the plan holds) goes to its terminal (D41)
    await CB.direct.toAsk(ask('decision', a14, { title: 'Decide' }));
    await until(() => activeWs() === a14 && !!composer());
    check('a decision asked in the terminal lands there with the keyboard, never on an empty maximized Plan', [activeWs(), !!composer(), paneShown('plan'), maximized()], [a14, true, false, []]);
    await CB.direct.toAsk(ask('round-error', a12));
    await until(() => paneShown('rounds'));
    check('a stuck round opens the Rounds pane', paneShown('rounds'), true);
  }

  async function rail({ a14 }) {
    CB.shell.tabs.show('home', 'test');
    const avatar = $1(`.av[data-path="${a14}"]`);
    check('the rail has the workspace\'s avatar', !!avatar, true);
    if (avatar) avatar.click();
    await until(() => activeWs() === a14 && !CB.shell.tabs.current());
    check('its avatar opens the workspace', activeWs(), a14);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = CREW;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => CB.inventory.get(P.a12) && CB.inventory.get(P.a14));
      for (const phase of [handoff, asLeft, asks, rail]) { OUT.phase = phase.name; await phase(P); }
      delete OUT.phase;
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    check('the page threw no error', ERRORS, []);
    document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1);
  });
})();
