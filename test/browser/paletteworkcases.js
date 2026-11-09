'use strict';
// paletteworkcases.js: the browser tests of the ⌘K palette's work, run in palettework.html (run.mjs)
// on the real Board (dashboard.js): opened over the Board, Waiting for you lists the tickets at their
// turn and no write is the active row, Enter attaching the very session that waits as its card's
// Attach does, and for one that runs outside Workbench's tmux showing its workspace, resuming
// nothing; a key typed makes its ticket the top hit, whose Enter shows its workspace; Tab lists its
// card's own menu, Move to its lanes with the Board's writes marked, none active until typed for, the
// lane picked moving it through the Board's route; Comment in Jira… hands its text to the agent
// beside the Board, shown first, and from beside a workspace to that workspace's agent, the Dashboard
// left hidden; Jira is searched once the typing stops, a key typed at typing speed
// once, its hit's actions the Board's; nothing found makes Ask the agent the active row, ⌘Enter asking
// in a new chat of the Board; a chip typed for presses the Board's chip; "re", "boa" and "boar" never
// make Refresh the row Enter runs, "refr" does; a To Do issue's Enter brings the Dashboard up with its
// details. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const pal = CB.palette;
  const MOD = pal.mac ? { metaKey: true } : { ctrlKey: true };
  function key(k, opts = {}, target = document.activeElement) {
    const e = new KeyboardEvent(opts.type || 'keydown', { key: k, code: opts.code || (k.length === 1 ? 'Key' + k.toUpperCase() : k), bubbles: true, cancelable: true, metaKey: !!opts.metaKey, ctrlKey: !!opts.ctrlKey, shiftKey: !!opts.shiftKey, altKey: !!opts.altKey, repeat: !!opts.repeat });
    target.dispatchEvent(e);
    return e;
  }
  const cmdK = target => key('k', { code: 'KeyK', ...MOD }, target);
  const q = () => document.querySelector('.pal-q');
  function type(text) { const i = q(); i.value = text; i.setSelectionRange(text.length, text.length); i.dispatchEvent(new Event('input', { bubbles: true })); }
  const state = () => pal.state();
  const rowEl = id => [...document.querySelectorAll('.pal-row')].find(e => e.dataset.id === id);
  const titled = t => [...document.querySelectorAll('.pal-row')].find(e => e.querySelector('.pal-t') && e.querySelector('.pal-t').textContent === t);
  const titles = () => [...document.querySelectorAll('.pal-row .pal-t')].map(e => e.textContent);
  const moveTo = id => { for (let i = 0; i < 40 && state().active !== id; i++) key('ArrowDown'); return state().active === id; };
  const calls = name => CALLS.filter(c => c[0] === name);
  const reset = () => { CALLS.length = 0; };

  async function main() {
    CB.dash.show();
    CB.dash.setView('board');
    await until(() => CB.dash.data() && document.querySelector('.bcard[data-id="t:PROJ-123"]'));
    const card = () => document.querySelector('.bcard[data-id="t:PROJ-123"]');
    card().focus();

    // the empty state over the Board
    cmdK(card());
    check('over the Board, Waiting for you lists PROJ-123 at its turn', { listed: state().rows.includes('wait:PROJ-123'), sub: rowEl('wait:PROJ-123') && rowEl('wait:PROJ-123').querySelector('.pal-s').textContent.startsWith('your turn') }, { listed: true, sub: true });
    check('Refresh the Board is suggested there, never the active row', { listed: state().rows.includes('cmd:board.refresh'), active: state().active !== 'cmd:board.refresh' }, { listed: true, active: true });
    check('Waiting for you, the longest waiting first: the one in a terminal app of its own says where it runs', { rows: state().rows.filter(id => id.startsWith('wait:')), active: state().active, sub: rowEl('wait:PROJ-125').querySelector('.pal-s').textContent.includes('in Terminal') },
      { rows: ['wait:PROJ-125', 'wait:PROJ-127', 'wait:PROJ-123'], active: 'wait:PROJ-125', sub: true });
    reset();
    POSTS.length = 0;
    key('Enter');
    await sleep(300);
    check('⌘K Enter on it shows its workspace and says why it cannot attach, resuming nothing', { posts: POSTS.map(p => p[0]), open: calls('ws.open'), told: TOASTS.some(t => t.startsWith('PROJ-125\'s session waits in Terminal')) },
      { posts: [], open: [['ws.open', '/home/you/code/spaces/PROJ-125', { activate: true }]], told: true });
    card().focus();
    cmdK(card());
    moveTo('wait:PROJ-127');
    reset();
    key('Enter');
    await sleep(300);
    check('Enter attaches the session at its turn, as its card\'s Attach does, not the ticket\'s own working one', calls('term.show').map(c => c[1]), ['claude-PROJ-127-2']);
    card().focus();
    cmdK(card());

    // a key: the top hit, and Enter shows its workspace
    type('proj-123');
    check('a key typed makes its ticket the top hit and the active row', { top: document.querySelector('.pal-sec').textContent, active: state().active }, { top: 'Top hit', active: 't:PROJ-123' });
    check('the footer says Enter opens its workspace and ⌘Enter its details', document.querySelector('.pal-keys').textContent.includes('Open Workspace') && document.querySelector('.pal-keys').textContent.includes('Details'), true);
    reset();
    key('Enter');
    check('Enter shows its workspace, the palette closed first', { open: calls('ws.open'), shown: state().shown }, { open: [['ws.open', '/home/you/code/spaces/PROJ-123', { activate: true }]], shown: false });

    // Tab: the card's own menu, Move to's lanes with the Board's write marks, the lane picked moved
    card().focus();
    cmdK(card());
    type('proj-123');
    key('Tab');
    const acts = titles();
    check('Tab lists its card\'s menu, then the palette\'s own', ['Details…', 'Open Workspace', 'Attach', 'Move to', 'Clean Up…', 'Open in Jira', 'Copy Ticket', 'PRs', 'Copy Key', 'Ask the Agent about PROJ-123…', 'Comment in Jira…', 'Transition in Jira'].filter(t => !acts.includes(t)), []);
    check('the first action that is no write is the active one', document.getElementById(q().getAttribute('aria-activedescendant')).querySelector('.pal-t').textContent, 'Details…');
    type('move');
    key('Enter');
    const lanes = titles();
    const activeEl = () => document.getElementById(q().getAttribute('aria-activedescendant') || 'none');
    const markOf = title => (titled(title) && titled(title).querySelector('.pal-mark') ? titled(title).querySelector('.pal-mark').textContent : '');
    check('Move to lists the Board\'s lanes, its own refused, each move marked with what it writes (Jira only for a lane Jira follows), none active, not even one that asks first, until one is moved to or typed for', {
      levels: state().levels, active: activeEl() ? activeEl().querySelector('.pal-t').textContent : '', here: titled('Implementing') && titled('Implementing').classList.contains('off'),
      mark: markOf('In Review'), ledgerOnly: markOf('Research'), clean: lanes.includes('Ready to Ship…') && !titled('Ready to Ship…').querySelector('.pal-mark'),
    }, { levels: ['top', 'actions', 'choices'], active: '', here: true, mark: 'ledger · Jira', ledgerOnly: 'ledger', clean: true });
    type('in rev');
    check('a lane typed for is the active row, its write said', { active: titled('In Review') && state().active === titled('In Review').dataset.id, live: document.querySelector('.pal [role="status"]').textContent.includes('writes the ledger and Jira') }, { active: true, live: true });
    key('Enter');
    await until(() => POSTS.some(p => p[0] === 'tickets/status'));
    check('the lane picked moves the ticket through the Board\'s own route', POSTS.filter(p => p[0] === 'tickets/status').map(p => [p[1].key, p[1].status]), [['PROJ-123', 'in-review']]);
    check('the recents keep the ticket, never the move', JSON.parse(mem.get('palette.recent') || '[]').map(e => e.id).filter(id => !id.startsWith('t:')), []);

    // a hand-off to the Board's agent
    reset();
    card().focus();
    cmdK(card());
    type('proj-123');
    key('Tab');
    type('comment');
    key('Enter');
    check('Comment in Jira… asks for its text, saying where it goes', { levels: state().levels, says: document.querySelector('.pal-says').textContent.includes('writes to Jira only when you press its Apply') }, { levels: ['top', 'actions', 'arg'], says: true });
    type('The retry backs off now');
    key('Enter');
    await until(() => calls('agent.ask').length);
    check('it goes to the agent beside the Board, as a message its card is drafted from', calls('agent.ask'), [['agent.ask', 'Comment on PROJ-123 in Jira:\n\nThe retry backs off now', 'board', { cards: true }]]);
    await until(() => TOASTS.includes('Asked the agent: its card writes to Jira once you press Apply'));

    // Jira: searched once the typing stops; a hit's actions are the Board's
    card().focus();
    cmdK(card());
    type('#');
    type('aud');
    type('audit');
    type('audit trail');
    check('the # scope: Jira is being searched, a row says so', state().rows.includes('loading:work.jira'), true);
    await until(() => state().rows.includes('j:PROJ-300'));
    check('once the typing stopped Jira was searched once, for what was typed last', SEARCHES, ['audit trail']);
    SEARCHES.length = 0;
    type('');
    for (const k of ['proj-4', 'proj-45', 'proj-456', 'proj-4567']) { type(k); await sleep(120); }
    await until(() => SEARCHES.length, 2000);
    await sleep(500);
    check('a key typed at typing speed is searched once, once the typing stopped, as the Board\'s search box does', SEARCHES, ['PROJ-4567']);
    type('audit trail');
    await until(() => state().rows.includes('j:PROJ-300'));
    moveTo('j:PROJ-300');
    key('Tab');
    const hit = titles();
    check('a hit\'s actions are the Board\'s for a row of Jira\'s, then the palette\'s', hit, ['Assign to me', 'Start…', 'Open in Jira', 'Copy Ticket', 'Copy Key', 'Ask the Agent about PROJ-300…', 'Comment in Jira…', 'Transition in Jira']);
    check('Assign to me is marked as the write to Jira it is', titled('Assign to me').querySelector('.pal-mark').textContent, 'Jira');
    key('Escape');
    key('Escape');
    key('Escape');

    // nothing found: Ask the agent, ⌘Enter in a new chat of the Board
    reset();
    card().focus();
    cmdK(card());
    type('zq why');
    check('nothing found: Ask the agent is the active row, here the Board', { active: state().active, sub: rowEl('ask:agent').querySelector('.pal-s').textContent }, { active: 'ask:agent', sub: 'here: the Board' });
    key('Enter', MOD);
    await until(() => calls('agent.newChat').length);
    check('⌘Enter asks in a new chat of the Board', calls('agent.newChat'), [['agent.newChat', { scope: 'board', ask: 'zq why' }]]);

    // a chip
    card().focus();
    cmdK(card());
    type('>waiting');
    check('a chip typed for is the active row', state().active, 'chip:waiting');
    key('Enter');
    await until(() => document.querySelector('.bd-chip[data-state="waiting"][aria-pressed="true"]'));
    check('Enter presses the Board\'s chip', !!document.querySelector('.bd-chip[data-state="waiting"][aria-pressed="true"]'), true);
    card() && card().focus();
    cmdK(card() || document.body);
    type('>waiting');
    check('pressed, the chip\'s row is checked', rowEl('chip:waiting').getAttribute('aria-label').includes('current'), true);
    key('Enter');
    await until(() => !document.querySelector('.bd-chip[data-state="waiting"][aria-pressed="true"]'));

    // Refresh: "re" never, "refr" does
    const board = document.querySelector('#dash');
    board.focus();
    cmdK(board);
    type('re');
    check('"re" never makes Refresh the Board the row Enter runs', state().active !== 'cmd:board.refresh', true);
    for (const t of ['boa', 'boar']) {
      type(t);
      check(`"${t}", a word of the Board's own name, never makes Refresh the Board, or any write, the row Enter runs over the Board`, { refresh: state().active === 'cmd:board.refresh', write: !!rowEl(state().active) && rowEl(state().active).classList.contains('write') }, { refresh: false, write: false });
    }
    type('refr');
    check('"refr" does, its subtitle the Board\'s Refresh tooltip', { active: state().active, sub: rowEl('cmd:board.refresh').querySelector('.pal-s').textContent.startsWith('Pull the Jira issues of To Do') }, { active: 'cmd:board.refresh', sub: true });
    key('Enter');
    await until(() => POSTS.some(p => p[0] === 'dashboard/refresh'));
    check('Enter refreshes through the Board\'s route', POSTS.filter(p => p[0] === 'dashboard/refresh').length, 1);

    // a To Do issue from beside a workspace: the Dashboard comes up with its details
    reset();
    CB.dash.hide();
    document.activeElement.blur();
    cmdK(document.body);
    type('proj-200');
    check('a To Do issue typed is the top hit, Enter its details', { active: state().active, verb: document.querySelector('.pal-keys').textContent.includes('Details') }, { active: 'j:PROJ-200', verb: true });
    key('Enter');
    await until(() => CB.dash.visible() && document.querySelector('#dash .dd'));
    check('the Dashboard shows, on its Board, with the issue\'s details', { shown: CB.dash.visible(), view: CB.dash.view(), drawer: !!document.querySelector('#dash .dd'), dash: calls('ws.showDashboard').length > 0 }, { shown: true, view: 'board', drawer: true, dash: true });

    // a hand-off from beside a workspace: to that workspace's agent, the Dashboard left hidden
    reset();
    CB.dash.hide();
    window.WORKSPACE = { path: '/home/you/code/spaces/PROJ-123', pid: 'proj-123', key: 'PROJ-123' };
    document.activeElement.blur();
    cmdK(document.body);
    type('proj-123');
    key('Tab');
    type('comment');
    key('Enter');
    check('from beside a workspace, Comment in Jira… says it goes to that workspace\'s agent', { levels: state().levels, says: document.querySelector('.pal-says').textContent },
      { levels: ['top', 'actions', 'arg'], says: 'Enter hands it to the agent beside PROJ-123\'s workspace: it drafts it as a card, which writes to Jira only when you press its Apply.' });
    type('Rebased on main');
    key('Enter');
    await until(() => calls('agent.ask').length);
    check('it goes to the workspace\'s agent, the Dashboard left hidden', [calls('agent.ask'), calls('ws.showDashboard').length, CB.dash.visible()],
      [[['agent.ask', 'Comment on PROJ-123 in Jira:\n\nRebased on main', false, { cards: true }]], 0, false]);
    window.WORKSPACE = null;
    check('the page threw no error', ERRORS, []);
  }

  addEventListener('DOMContentLoaded', async () => {
    try { await main(); } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
