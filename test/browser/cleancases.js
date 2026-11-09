'use strict';
// cleancases.js: the browser tests of Move to Ready to Ship & Clean Up, run in clean.html (run.mjs).
// A drop of a ticket that keeps a space, a worktree and a session onto Ready to Ship, labelled Move
// & clean up while it is dragged, opens Clean Up as Move to Ready to Ship & Clean Up: the sentence
// saying the move goes first, the dry run's plan, Kill its terminal session, neither Mark done nor
// Archive, and Cancel, Just Move and Move & Clean Up, the last off until the dry run answered, Just
// Move working meanwhile. Move & Clean Up moves (POST /api/tickets/status) and only then cleans
// (POST /api/tickets/clean, the terminal killed), showing the move and the steps; a move Jira refuses
// and the confirm declines (the confirmation dialog, over Clean Up, which it leaves as it was), or one
// that fails, cleans nothing and says so, the buttons back; Just Move
// moves alone; Cancel does nothing, and the dialog closed while the move runs, by Cancel, Escape or a
// click beside it, cleans nothing; a ticket the refresh closed out while the dialog was open stays in
// Done. Move to ▸ Ready to Ship… opens the same dialog, a ticket that keeps nothing here moves at
// once from Move to ▸ Ready to Ship and from a drop, and a drop on Done still opens Mark Done &
// Clean Up. Clean Up from a ticket's workspace (CB.dash.cleanWorkspace) gives the keyboard back to
// what opened it when closed, lists what else of the ticket goes, End sessions naming what it ends,
// unticked while its job is at work, and once it cleaned says what went and what stayed, and shows the
// Board before it closes the workspace's tab, which the strip would replace by the tab beside it. Without a ticket tool a card's menu, its details and its drops offer none of
// the tool's writes, and New Ticket Session has its Jira ticket side alone. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const card = key => $(`.bcard[data-id="t:${key}"]`);
  const dialog = () => $('.modal.dash-clean');
  const shown = e => !!e && e.getClientRects().length > 0 && !e.classList.contains('hidden');
  const text = e => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
  const itemText = item => { const d = document.createElement('div'); d.innerHTML = item.html; return text(d); };
  const posts = () => POSTS.map(p => [p.path, p.body.key, p.body.dryRun ? 'dry run' : p.body.status || 'clean']);
  // laneOf is the column of a lane in the section of a ticket's card.
  const laneOf = (key, lane) => $(`.ep-col[data-sec="${CSS.escape(card(key).closest('.ep-col').dataset.sec)}"][data-lane="${lane}"]`);
  // buttons are the dialog's buttons shown, with whether each is off.
  const buttons = () => [...dialog().querySelectorAll('.row-btns .btn')].filter(shown).map(b => [b.textContent, b.disabled]);
  // answer waits for the confirmation dialog (CB.confirm) and takes its action, or Cancel, answering
  // the question it showed.
  async function answer(yes) {
    await until(() => CB.confirm.showing());
    const q = CB.confirm.showing();
    $(yes ? '.cf-dialog .cf-ok' : '.cf-dialog .cf-cancel').click();
    await until(() => !CB.confirm.showing());
    return q;
  }

  // drag drags a ticket's card onto a lane: dragstart, what the lane's head says the drop does, then
  // the drop.
  async function drag(key, lane) {
    const dt = new DataTransfer(), to = laneOf(key, lane);
    card(key).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await sleep(30);
    const label = $('.lane-head', to).dataset.drop || '';
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    card(key)?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    return label;
  }

  // moveItem is the item of a ticket's Move to ▸ submenu whose label starts with name.
  function moveItem(key, name) {
    MENUS.length = 0;
    card(key).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
    const to = MENUS.at(-1).find(i => i !== 'sep' && itemText(i).startsWith('Move to'));
    to.action();
    return MENUS.at(-1).find(i => i !== 'sep' && itemText(i).startsWith(name));
  }

  async function board() {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.refresh();
    await until(() => card('SBX-41') && card('SBX-42'));
    check('the Board shows the tickets in In Review', ['SBX-41', 'SBX-42'].map(k => card(k).closest('.ep-col').dataset.lane), ['in-review', 'in-review']);
  }

  // ---- a drop on Ready to Ship: the dialog, then Move & Clean Up, the move first
  async function moveAndClean() {
    POSTS.length = 0;
    const label = await drag('SBX-41', 'merged');
    check('dragged, a ticket in In Review says what a drop on Ready to Ship does', label, 'Move & clean up');
    await until(() => dialog());
    const d = dialog();
    check('the drop opens Clean Up as Move to Ready to Ship & Clean Up, saying the move goes first and why', {
      title: text($('h2', d)), first: text($('.dc-first', d)), what: text($('label', d)),
    }, {
      title: 'Move to Ready to Ship & Clean Up SBX-41',
      first: 'Move & Clean Up moves SBX-41 to Ready to Ship first, in Jira too, as tix clean cleans only merged tickets, then cleans it up; Just Move only moves it, keeping its workspace.',
      what: 'What tix clean SBX-41 removes',
    });
    check('it offers Kill its terminal session, checked, and neither Mark done nor Archive', {
      kill: [text($('.kill', d).closest('label')), $('.kill', d).checked], done: !!$('.done', d), archive: !!$('.arch', d),
    }, { kill: ['End sessions: kill 1 terminal session for SBX-41', true], done: false, archive: false });
    check('while the dry run runs, Just Move works and Move & Clean Up waits for it', buttons(), [['Cancel', false], ['Just Move', false], ['Move & Clean Up', true]]);
    check('Move & Clean Up is the danger button, as Clean Up is', $('.btn.ok', d).classList.contains('danger'), true);
    DRY.go();
    await until(() => !$('.btn.ok', d).disabled);
    check('once the dry run answered it shows its plan, and Move & Clean Up is on', [text($('.dc-out', d)), buttons()],
      ['SBX-41 clean would: web: remove /ws/SBX-41/web (wtg delete) web: keep branch me/SBX-41 (PR OPEN) space: remove /ws/SBX-41/ticket-docs: 2 docs',
        [['Cancel', false], ['Just Move', false], ['Move & Clean Up', false]]]);
    $('.btn.ok', d).click();
    await until(() => $('.btn.cancel', d).textContent === 'Close');
    check('Move & Clean Up moves the ticket first, then cleans it, its terminal killed', posts(),
      [['tickets/clean', 'SBX-41', 'dry run'], ['tickets/status', 'SBX-41', 'merged'], ['tickets/clean', 'SBX-41', 'clean']]);
    check('the clean goes with the choices made: kill sessions, no mark done, no archive, no force', POSTS[2].body,
      { key: 'SBX-41', dryRun: false, killSessions: true, markDone: false, archive: false, force: false });
    check('the dialog shows the move, then the steps, and Close', [[...d.querySelectorAll('.dc-step .dc-cmd')].map(c => [...c.children].map(text).join(' ')), buttons()],
      [['SBX-41 moved to Ready to Ship · Jira: In Review → Ready to Ship', '$ tmux -L dtk kill-session -t SBX-41-claude exit 0', 'Killed SBX-41-claude', '$ tix clean SBX-41 exit 0'],
        [['Close', false]]]);
    check('no confirm was asked', ASKED, []);
    $('.btn.cancel', d).click();
    await until(() => card('SBX-41') && card('SBX-41').closest('.ep-col').dataset.lane === 'merged');
    check('the card is in Ready to Ship', card('SBX-41').closest('.ep-col').dataset.lane, 'merged');
  }

  // ---- Jira refuses and the confirm is declined, or the move fails: nothing is cleaned
  async function notMoved() {
    for (const [key, label, said] of [
      ['SBX-43', 'a move Jira refuses, the confirm declined,', 'Nothing was cleaned: Jira could not move SBX-43 to Ready to Ship: no transition toward Ready to Ship from In Review (it offers Won\'t Do, In Progress); the card stays where it was'],
      ['SBX-45', 'a move that fails', 'Nothing was cleaned: Cannot move SBX-45: tix: the ledger is locked']]) {
      POSTS.length = 0;
      ASKED.length = 0;
      await drag(key, 'merged');
      await until(() => dialog());
      const d = dialog();
      DRY.go();
      await until(() => !$('.btn.ok', d).disabled);
      $('.btn.ok', d).click();
      if (key === 'SBX-43') {
        await until(() => CB.confirm.showing());
        const over = $('.cf-dialog'), back = $('.cf-back');
        check('the confirm shows over Clean Up, on a backdrop of its own, Clean Up and its backdrop as they were',
          [+getComputedStyle(over).zIndex > +getComputedStyle(d).zIndex, +getComputedStyle(back).zIndex > +getComputedStyle(d).zIndex, !!dialog(),
            $('#modalBack').classList.contains('hidden'), document.elementFromPoint(d.getBoundingClientRect().left + 4, d.getBoundingClientRect().top + 4) === back],
          [true, true, true, false, true]);
        check('the confirm asked whether to move it anyway', await answer(false), { title: 'Move the card to Ready to Ship anyway and leave Jira as it is?',
          text: 'Jira could not move SBX-43 to Ready to Ship: no transition toward Ready to Ship from In Review (it offers Won\'t Do, In Progress).', ok: 'Move Anyway', cancel: 'Cancel', danger: false });
      }
      await until(() => text($('.err', d)).startsWith('Nothing was cleaned'));
      check(`${label} cleans nothing`, posts(), [['tickets/clean', key, 'dry run'], ['tickets/status', key, 'merged']]);
      check(`${label} says so in the dialog, its plan and buttons back`, [text($('.err', d)), text($('.dc-out', d)).startsWith(`${key} clean would:`), buttons()],
        [said, true, [['Cancel', false], ['Just Move', false], ['Move & Clean Up', false]]]);
      check(`${label} leaves the card where it was`, card(key).closest('.ep-col').dataset.lane, 'in-review');
      $('.btn.cancel', d).click();
      check(`Cancel closes it, ${label} changing nothing more`, [!!dialog(), posts().length], [false, 2]);
    }
  }

  // ---- Just Move, while the dry run runs: the move alone
  async function justMove() {
    POSTS.length = 0;
    const item = moveItem('SBX-44', 'Ready to Ship');
    check('Move to ▸ Ready to Ship… opens a dialog for a ticket that keeps something here, and says so', [itemText(item), item.title],
      ['Ready to Ship…', 'Move SBX-44 to Ready to Ship in Jira, then tix set SBX-44 status merged; Clean Up opens first, to clean up its workspace after the move, or keep it']);
    item.action();
    await until(() => dialog());
    check('Move to ▸ Ready to Ship… opens Move to Ready to Ship & Clean Up', text($('h2', dialog())), 'Move to Ready to Ship & Clean Up SBX-44');
    $('.btn.move', dialog()).click();
    await until(() => posts().length === 2);
    DRY.go();
    await sleep(100);
    check('Just Move, clicked while the dry run runs, closes the dialog and only moves', [!!dialog(), posts()],
      [false, [['tickets/clean', 'SBX-44', 'dry run'], ['tickets/status', 'SBX-44', 'merged']]]);
  }

  // ---- Cancel: nothing
  async function cancel() {
    POSTS.length = 0;
    await drag('SBX-47', 'merged');
    await until(() => dialog());
    DRY.go();
    await until(() => !$('.btn.ok', dialog()).disabled);
    $('.btn.cancel', dialog()).click();
    await sleep(100);
    check('Cancel moves nothing and cleans nothing', [!!dialog(), posts(), card('SBX-47').closest('.ep-col').dataset.lane], [false, [['tickets/clean', 'SBX-47', 'dry run']], 'in-review']);
  }

  // ---- the dialog closed while the move runs, by Cancel, Escape or a click beside it: the move goes
  // through, and nothing is cleaned
  async function closedWhileMoving() {
    for (const [key, how, close] of [
      ['SBX-48', 'Cancel', d => $('.btn.cancel', d).click()],
      ['SBX-50', 'Escape', d => d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
      ['SBX-51', 'a click beside the dialog', () => $('#modalBack').click()]]) {
      POSTS.length = 0;
      TOASTS.length = 0;
      MOVES[key] = 'held';
      await drag(key, 'merged');
      await until(() => dialog());
      const d = dialog();
      DRY.go();
      await until(() => !$('.btn.ok', d).disabled);
      $('.btn.ok', d).click();
      await until(() => posts().length === 2);
      close(d);
      check(`${how} while the move runs closes the dialog`, !!dialog(), false);
      HELD.go();
      await until(() => TOASTS.some(m => / clean/.test(m)));
      await sleep(100);
      check(`${how} while the move runs: the move goes through and nothing is cleaned`, [posts(), TOASTS.at(-1)],
        [[['tickets/clean', key, 'dry run'], ['tickets/status', key, 'merged']], `${key} moved to Ready to Ship · Jira: In Review → Ready to Ship; nothing was cleaned, as Clean Up was closed`]);
    }
  }

  // ---- a dialog left open while the refresh closed its ticket out: Done stays Done
  async function finishedMeanwhile() {
    for (const [key, button] of [['SBX-49', 'Move & Clean Up'], ['SBX-52', 'Just Move']]) {
      POSTS.length = 0;
      TOASTS.length = 0;
      await drag(key, 'merged');
      await until(() => dialog());
      const d = dialog();
      DRY.go();
      await until(() => !$('.btn.ok', d).disabled);
      setStatus(key, 'done');
      CB.dash.refresh();
      await until(() => CB.dash.data().tickets.find(t => t.key === key).status === 'done');
      [...d.querySelectorAll('.row-btns .btn')].find(b => b.textContent === button).click();
      await sleep(200);
      if (button === 'Just Move') {
        check('Just Move of a ticket done since the dialog opened leaves it in Done', [!!dialog(), posts(), TOASTS.at(-1)],
          [false, [['tickets/clean', key, 'dry run']], `${key} is in Done already`]);
        continue;
      }
      await until(() => $('.btn.cancel', d).textContent === 'Close');
      check('Move & Clean Up of a ticket done since the dialog opened leaves it in Done, and cleans', [posts(), text($('.dc-step .dc-cmd', d))],
        [[['tickets/clean', key, 'dry run'], ['tickets/clean', key, 'clean']], `${key} is in Done already`]);
      $('.btn.cancel', d).click();
    }
  }

  // ---- a ticket that keeps nothing here moves at once, from Move to ▸ and from a drop
  async function bare() {
    POSTS.length = 0;
    const item = moveItem('SBX-42', 'Ready to Ship');
    check('Move to ▸ Ready to Ship of a ticket that keeps nothing here just moves, and says so', [itemText(item), item.title],
      ['Ready to Ship', 'Move SBX-42 to Ready to Ship in Jira, then tix set SBX-42 status merged']);
    item.action();
    await until(() => posts().length);
    await sleep(100);
    check('it moves at once, with no dialog and no clean', [!!dialog(), posts()], [false, [['tickets/status', 'SBX-42', 'merged']]]);
  }

  // ---- a drop on Done still opens Mark Done & Clean Up
  async function done() {
    POSTS.length = 0;
    const label = await drag('SBX-46', 'done');
    await until(() => dialog());
    check('a drop on Done still opens Mark Done & Clean Up, its Mark done and Archive with it', [label, text($('h2', dialog())), !!$('.done', dialog()), !!$('.arch', dialog()), !!$('.btn.move', dialog())],
      ['Mark done & clean up', 'Mark Done & Clean Up SBX-46', true, true, false]);
    $('.btn.cancel', dialog()).click();
    DRY.go();
  }

  // ---- without a ticket tool (the features of profile-off.json): a card's menu has no Move to, Clean
  // Up, Back to To Do, Archive or Commit & Open Draft PRs, its details neither of the last two, no lane
  // takes its drop, and New Ticket Session has its Jira ticket side alone
  async function noTicketTool() {
    const on = wbprofile.get(), off = JSON.parse(read('../fixtures/profile-off.json'));
    wbprofile.set({ ...on, features: off.features, tool: off.tool });
    setStatus('SBX-47', 'awaiting-review');
    CB.dash.refresh();
    await until(() => card('SBX-47') && card('SBX-47').closest('.ep-col').dataset.lane === 'awaiting-review');
    check('without a ticket tool no workspace offers Clean Up', CB.dash.cleanable('/ws/SBX-53'), '');
    const menuOf = key => {
      MENUS.length = 0;
      card(key).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      return MENUS.at(-1).filter(i => i !== 'sep').map(itemText);
    };
    const writes = ['Move to', 'Clean Up…', 'Back to To Do…', 'Archive…', 'Commit & Open Draft PRs…'];
    const awaiting = menuOf('SBX-47'), merged = menuOf('SBX-41');
    check('a card\'s menu offers none of the ticket tool\'s writes', [awaiting.filter(t => writes.some(w => t.startsWith(w))), merged.filter(t => writes.some(w => t.startsWith(w)))], [[], []]);
    check('it keeps what needs no ticket tool', ['Details…', 'Start Session…'].map(t => awaiting.some(i => i.startsWith(t))), [true, true]);
    POSTS.length = 0;
    const label = await drag('SBX-47', 'in-review');
    await sleep(100);
    check('no lane takes a ticket\'s drop, nor says what one would do', [label, posts(), !!dialog()], ['', [], false]);
    const acts = () => [...$('.dd-acts').querySelectorAll('button')].map(b => [text(b), b.title]);
    CB.dash.details('SBX-47');
    await until(() => $('.dd-acts [data-id="t:SBX-47"]'));
    check('its details offer no Commit & Open Draft PRs, and More names no Move to', [acts().some(([t]) => t.startsWith('Commit')), acts().find(([t]) => t === 'More ▾')],
      [false, ['More ▾', 'Sessions and more']]);
    CB.dash.details('SBX-41');
    await until(() => $('.dd-acts [data-id="t:SBX-41"]'));
    check('a merged ticket\'s details offer no Clean Up', acts().map(([t]) => t).filter(t => t.startsWith('Clean Up')), []);
    CB.dash.newTicketSession('', { mode: 'local' });
    await until(() => $('.modal.dash-new'));
    const m = $('.modal.dash-new');
    const hidden = part => [...m.querySelectorAll(`.dn-part[data-part="${part}"]`)].map(p => p.classList.contains('hidden'));
    check('New Ticket Session shows its Jira ticket side alone, though asked for No ticket', [$('.dn-mode', m).classList.contains('hidden'), !!$('[data-mode="local"]', m),
      hidden('jira'), hidden('local')], [true, false, [false, false], [true, true]]);
    $('.btn.cancel', m).click();
    check('Refresh says it only reads the board again, with neither a ticket tool nor Jira', $('.bd-refresh').title.split('\n')[0], 'Read the board again');
    wbprofile.set({ ...on, features: { ...off.features, jira: true }, tool: off.tool });
    window.DASHBOARD.epics = null;
    CB.dash.refresh();
    await until(() => $('.bd-refresh') && $('.bd-refresh').title.startsWith('Pull'));
    check('with Jira and no ticket tool it pulls the to-do lane\'s issues alone', $('.bd-refresh').title.split('\n')[0], 'Pull the Jira issues of To Do');
    check('the epics not read yet are said while Jira is on', !!$('.ep-note'), true);
    wbprofile.set({ ...on, features: off.features, tool: off.tool });
    CB.dash.show(); // drawn again whole, as on a page that loaded this profile
    check('while Jira is off no section waits for epics it never reads', !!$('.ep-note'), false);
    window.DASHBOARD.epics = [];
    wbprofile.set(on);
  }

  // ---- Clean Up from a ticket's workspace: the keyboard back to its button, what else goes, End sessions
  // for the job at work, what went and what stayed, the Board after
  async function fromWorkspace() {
    // the workspace strip as workspaces.js keeps it: closing the tab shown shows the one beside it, and
    // again once that one's project loaded, a moment later, over whatever shows by then
    const calls = [], strip = { shown: '/ws/SBX-53' };
    const neighbour = () => { strip.shown = '/ws/web'; CB.dash.hide(); };
    CB.ws = {
      close: p => { calls.push(['close', p]); if (strip.shown === p) { neighbour(); setTimeout(neighbour, 30); } },
      showDashboard: () => { calls.push(['dashboard']); strip.shown = 'dash'; CB.dash.show(); },
      active: () => ({ path: '/ws/SBX-53', key: 'SBX-53' }),
    };
    CB.dash.hide();
    check('a ticket\'s own workspace offers its Clean Up, another none', [CB.dash.cleanable('/ws/SBX-53'), CB.dash.cleanable('/ws/elsewhere'), CB.dash.cleanable('')], ['SBX-53', '', '']);
    const button = document.createElement('button');
    button.textContent = 'Clean Up…';
    document.body.appendChild(button);
    button.focus();
    CB.dash.cleanWorkspace('/ws/SBX-53');
    await until(() => dialog());
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !dialog());
    check('closed by Escape, it gives the keyboard back to the button that opened it', document.activeElement === button, true);
    button.remove();
    DRY.go();
    POSTS.length = 0;
    CB.dash.cleanWorkspace('/ws/SBX-53');
    await until(() => dialog());
    DRY.go();
    await until(() => dialog().querySelectorAll('.dc-end').length === ENDS.length);
    const rows = () => [...dialog().querySelectorAll('.dc-end')].map(e => [e.classList.contains('goes') ? 'goes' : 'stays', text(e)]);
    const kill = $('.kill', dialog());
    check('with a job at work End sessions starts unticked, naming the terminal it kills and the job it stops', [kill.checked, kill.disabled, text($('.dc-kill-label', dialog()))],
      [false, false, 'End sessions: kill 1 terminal session and stop 1 running job for SBX-53 1 Agent tab answer being written in its workspace: ending stops what it does']);
    check('unticked, the live work, the dev lock and the conversation being answered stay, saying why; the rest goes', rows(), [
      ['stays', '◦1 terminal: SBX-53-claude stays: End sessions is off, so it runs on'],
      ['stays', '◦1 running job: Agent tab: Why does the worker retry? stays: End sessions is off, so it runs on'],
      ['stays', '◦its hold on the dev lock stays: its sessions run on, and may still use it'],
      ['goes', '•a review of 2 comments (1 draft) set aside in the ticket tool\'s backups first'],
      ['goes', '•1 Agent tab conversation: Plan the worker change'],
      ['stays', '◦1 Agent tab conversation being answered: Why does the worker retry? stays: End sessions is off, so its answer is written on'],
    ]);
    kill.click();
    check('ticked, they go too, the job marked at work', rows().map(([state]) => state).concat([dialog().querySelectorAll('.dc-end.busy').length]), ['goes', 'goes', 'goes', 'goes', 'goes', 'goes', 1]);
    $('.btn.ok', dialog()).click();
    await until(() => /What else of SBX-53 ended/.test(text(dialog())));
    check('the clean ends its sessions and jobs, as asked', POSTS.filter(p => p.path === 'tickets/clean' && !p.body.dryRun).map(p => [p.body.key, p.body.killSessions]), [['SBX-53', true]]);
    check('its outcome says of each kind what became of it, or that it stayed and why', [...dialog().querySelectorAll('.dc-out .dc-end')].map(text), [
      '•1 terminal: SBX-53-claude killed',
      '•1 running job: Agent tab: Why does the worker retry? stopped',
      '◦its hold on the dev lock stayed: tix lock revoke SBX-53 --to none failed: the queue is busy',
      '•a review of 2 comments (1 draft) set aside in ~/tickets/.backups/SBX-53-review-20261030-120000.json',
      '•1 Agent tab conversation: Plan the worker change deleted',
      '•1 Agent tab conversation being answered: Why does the worker retry? its answer stopped, then deleted',
    ]);
    await sleep(80);
    check('the Board shows, then the workspace\'s tab closes, and the Board stays shown with another tab beside it', [calls, CB.dash.visible(), CB.dash.view(), strip.shown],
      [[['dashboard'], ['close', '/ws/SBX-53']], true, 'board', 'dash']);
    $('.btn.cancel', dialog()).click();
    delete CB.ws;
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [board, moveAndClean, notMoved, justMove, cancel, closedWhileMoving, finishedMeanwhile, bare, done, fromWorkspace, noTicketTool]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
