'use strict';
// cleancases.js: the browser tests of Move to Ready to Ship & Clean Up, run in clean.html (run.mjs).
// A drop of a ticket that keeps a space, a worktree and a session onto Ready to Ship, labelled Move
// & clean up while it is dragged, opens Clean Up as Move to Ready to Ship & Clean Up: the sentence
// saying the move goes first, the dry run's plan, Kill its terminal session, neither Mark done nor
// Archive, and Cancel, Just Move and Move & Clean Up, the last off until the dry run answered, Just
// Move working meanwhile. Move & Clean Up moves (POST /api/tickets/status) and only then cleans
// (POST /api/tickets/clean, the terminal killed), showing the move and the steps; a move Jira refuses
// (a failure saying why, its Move anyway moving it all the same and cleaning nothing), or one that
// fails, cleans nothing and says so, the buttons back; Just Move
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
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };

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

  // moveTo is the Move to… item of a ticket's menu, which opens the Move ticket dialog.
  function moveTo(key) {
    MENUS.length = 0;
    card(key).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
    return MENUS.at(-1).find(i => i !== 'sep' && itemText(i).startsWith('Move to'));
  }
  // moveItem is the lane of Move to whose label starts with name, as the palette lists them.
  const moveItem = (key, name) => moveTo(key).items().find(i => i !== 'sep' && itemText(i).startsWith(name));

  // ---- Move to…: one dialog of the lanes
  async function laneDialog() {
    moveTo('SBX-44').action();
    await until(() => $('.modal.dash-move'));
    const m = $('.modal.dash-move'), rows = [...m.querySelectorAll('.wm-ck')];
    const lanes = rows.map(r => [text($('.wm-ckt', r)).replace(text($('small', r) || { textContent: '' }), ''), $('input', r).disabled, !!$('.wm-pill', r)]);
    check('Move to… opens one dialog of the lanes, the ticket\'s own marked Current and off', [text($('h2', m)), text($('.wm-sub', m)), lanes.filter(l => l[2]).map(l => [l[1], l[2]]), lanes.length > 3],
      ['Move ticket', 'SBX-44 · now in In Review', [[true, true]], true]);
    check('only the lanes with a consequence explain themselves: To Do says why it refuses the ticket, Ready to Ship that Clean up opens first', rows.filter(r => $('small', r)).map(r => text($('small', r))),
      ['Close its open PRs first', 'Clean up opens first, to clean its workspace or keep it']);
    check('it has the one anatomy, S wide: icon tile, ✕, Cancel with esc, and its action off, without its key, until a lane is picked, the footer saying why', [wmAnatomy(m), text($('.wm-fl', m))],
      [{ tile: true, title: true, x: true, red: false, buttons: [['Cancel', 'cancel', 'Esc'], ['Move', 'action', '']], coloured: 1, width: 380, inside: true, centred: true }, 'Pick a lane']);
    const merged = rows.find(r => text($('.wm-ckt', r)).startsWith('Ready to Ship'));
    $('input', merged).click();
    check('picking a lane names it on the action, white not orange on the radio', [text($('.btn.ok', m)), $('.btn.ok', m).disabled, getComputedStyle($('input', merged)).backgroundColor], ['Move to Ready to Ship…', false, 'rgb(230, 230, 230)']);
    $('input', merged).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    await until(() => dialog() && !$('.modal.dash-move'));
    check('⌘↵ takes it: the move to Ready to Ship opens Clean up first, as its menu item does', text($('h2', dialog())), 'Move to Ready to Ship & clean up');
    $('.btn.cancel', dialog()).click();
    await until(() => !dialog());
    moveTo('SBX-44').action();
    await until(() => $('.modal.dash-move'));
    $('.modal.dash-move input:not(:disabled)').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    settleDraws();
    check('Esc closes it, moving nothing', [!!$('.modal.dash-move'), $('#modalBack').classList.contains('hidden')], [false, true]);
  }

  async function board() {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.refresh();
    await until(() => card('SBX-41'));
    // In Review holds more than a cell shows before "+N more": every card of it shown
    for (const more of document.querySelectorAll('.lane-more[data-act="lane-more"]')) if (more.textContent.startsWith('+')) more.click();
    await until(() => card('SBX-41') && card('SBX-42'));
    check('the Board shows the tickets in In Review, every one once "+N more" shows them', ['SBX-41', 'SBX-42'].map(k => card(k).closest('.ep-col').dataset.lane), ['in-review', 'in-review']);
  }

  // ---- a drop on Ready to Ship: the dialog, then Move & Clean Up, the move first
  async function moveAndClean() {
    POSTS.length = 0;
    const label = await drag('SBX-41', 'merged');
    check('dragged, a ticket in In Review says what a drop on Ready to Ship does', label, 'Move & clean up');
    await until(() => dialog());
    const d = dialog();
    check('the drop opens Clean up as Move to Ready to Ship & clean up, saying the move goes first and why', {
      title: text($('h2', d)), first: text($('.dc-first', d)), what: text($('.dc-details .wm-disc-r', d)),
    }, {
      title: 'Move to Ready to Ship & clean up',
      first: 'Move & clean up moves SBX-41 to Ready to Ship first, in Jira too, as Clean up only works on merged or done tickets, then cleans it up; Just move only moves it, keeping its workspace.',
      what: 'what Clean up removes',
    });
    check('it offers Kill its terminal session, checked, and neither Mark done nor Archive', {
      kill: [text($('.kill', d).closest('label')), $('.kill', d).checked], done: !!$('.done', d), archive: !!$('.arch', d),
    }, { kill: ['End sessions: kill 1 terminal session for SBX-41', true], done: false, archive: false });
    check('while the dry run runs, Just move works and Move & clean up waits for it', buttons(), [['Cancel', false], ['Just move', false], ['Move & clean up', true]]);
    check('Move & clean up is the danger button, as Clean up is', $('.btn.ok', d).classList.contains('danger'), true);
    DRY.go();
    await until(() => !$('.btn.ok', d).disabled);
    check('once the dry run answered it shows its plan, and Move & clean up is on', [text($('.dc-out', d)), buttons()],
      ['SBX-41 clean would: web: remove /ws/SBX-41/web (wtg delete) web: keep branch me/SBX-41 (PR OPEN) space: remove /ws/SBX-41/ticket-docs: 2 docs',
        [['Cancel', false], ['Just move', false], ['Move & clean up', false]]]);
    $('.btn.ok', d).click();
    await until(() => $('.btn.cancel', d).textContent === 'Close');
    check('Move & clean up moves the ticket first, then cleans it, its terminal killed', posts(),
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
      ['SBX-43', 'a move Jira refuses', 'Nothing was cleaned: Jira could not move SBX-43 to Ready to Ship: no transition toward Ready to Ship from In Review (it offers Won\'t Do, In Progress); the card stays where it was'],
      ['SBX-45', 'a move that fails', 'Nothing was cleaned: Cannot move SBX-45: tix: the ledger is locked']]) {
      POSTS.length = 0;
      ASKED.length = 0;
      await drag(key, 'merged');
      await until(() => dialog());
      const d = dialog();
      DRY.go();
      await until(() => !$('.btn.ok', d).disabled);
      $('.btn.ok', d).click();
      let refusal = null;
      if (key === 'SBX-43') {
        // no question: the refusal is a failure whose Move anyway moves it all the same (a function of
        // this tab, so the list offers Open, never a stored retry that would force it)
        await until(() => CB.confirm.showing() || NOTES.some(n => n.kind === 'fail' && n.key === key), 3000);
        const asked = !!CB.confirm.showing();
        if (asked) await answer(false);
        refusal = NOTES.filter(n => n.kind === 'fail' && n.key === key).at(-1) || null;
        check('Jira refusing asks nothing: a failure says why, offering Move anyway, and Open on the board',
          [asked, refusal && [refusal.text, refusal.action, typeof refusal.retry, refusal.go]],
          [false, ['Jira could not move SBX-43 to Ready to Ship: no transition toward Ready to Ship from In Review (it offers Won\'t Do, In Progress); the card stays where it was',
            'Move anyway', 'function', { label: 'Open', view: 'board' }]]);
      }
      await until(() => text($('.err', d)).startsWith('Nothing was cleaned'));
      check(`${label} cleans nothing`, posts(), [['tickets/clean', key, 'dry run'], ['tickets/status', key, 'merged']]);
      check(`${label} says so in the dialog, its plan and buttons back`, [text($('.err', d)), text($('.dc-out', d)).startsWith(`${key} clean would:`), buttons()],
        [said, true, [['Cancel', false], ['Just move', false], ['Move & clean up', false]]]);
      check(`${label} leaves the card where it was`, card(key).closest('.ep-col').dataset.lane, 'in-review');
      $('.btn.cancel', d).click();
      check(`Cancel closes it, ${label} changing nothing more`, [!!dialog(), posts().length], [false, 2]);
      if (refusal && refusal.retry) {
        const act = TOAST_ACTS.filter(a => a.text === refusal.text).map(a => a.label);
        refusal.retry();
        await until(() => card(key) && card(key).closest('.ep-col').dataset.lane === 'merged', 3000);
        check('the failure\'s Move anyway moves it, leaving Jira as it is, and nothing is cleaned',
          [act, posts().slice(2), POSTS.at(-1).body.leaveJira, card(key).closest('.ep-col').dataset.lane], [['Open', 'Move anyway'], [['tickets/status', key, 'merged']], true, 'merged']);
      }
    }
  }

  // ---- Assign to me on an issue someone else has: no question; a failure says whose it is, its Take
  // over a hold naming whose it was, sending reassign once it ends
  async function takeOverIssue() {
    POSTS.length = 0;
    const b = document.createElement('button');
    b.dataset.act = 'assign';
    b.dataset.key = 'SBX-99';
    $('#dash').appendChild(b);
    const notes = NOTES.length;
    b.click();
    await until(() => CB.confirm.showing() || NOTES.slice(notes).some(n => n.kind === 'fail'), 3000);
    const asked = !!CB.confirm.showing();
    if (asked) await answer(false);
    const f = NOTES.slice(notes).find(n => n.kind === 'fail');
    check('Assign to me on another\'s issue asks nothing: a failure says whose it is, offering Take over, and Open on the board',
      [asked, f && [f.key, f.text, f.action, typeof f.retry, f.go]], [false, ['SBX-99', 'SBX-99 is assigned to Grace Example in Jira', 'Take over', 'function', { label: 'Open', view: 'board' }]]);
    window.HOLD_MS = 60000;
    if (f && f.retry) f.retry();
    const h = NOTES.at(-1);
    check('its Take over is a hold naming whose it was, nothing sent yet',
      [h.kind, h.text, h.undone, h.failed, POSTS.filter(p => p.path === 'jira/assign').map(p => p.body)],
      ['hold', 'Taking SBX-99 from Grace Example', 'Grace Example keeps SBX-99', 'Not taken over', [{ key: 'SBX-99' }]]);
    TOAST_ACTS.filter(a => a.label === 'Undo').at(-1).run();
    await sleep(0); // a task later, every microtask has run: the take-over let go of the key once its Undo answered
    window.HOLD_MS = 0;
    if (f && f.retry) f.retry();
    await until(() => POSTS.some(p => p.path === 'jira/assign' && p.body.reassign), 3000);
    check('Undo sends nothing; once a hold ends it sends reassign', POSTS.filter(p => p.path === 'jira/assign').map(p => p.body), [{ key: 'SBX-99' }, { key: 'SBX-99', reassign: true }]);
    b.remove();
    POSTS.length = 0;
  }

  // ---- Just Move, while the dry run runs: the move alone
  async function justMove() {
    POSTS.length = 0;
    const item = moveItem('SBX-44', 'Ready to Ship');
    check('Move to ▸ Ready to Ship… opens a dialog for a ticket that keeps something here, and says so', [itemText(item), item.title],
      ['Ready to Ship…', 'Move SBX-44 to Ready to Ship in Jira, then move it to Ready to Ship on the board; Clean up opens first, to clean up its workspace after the move, or keep it']);
    item.action();
    await until(() => dialog());
    check('Move to ▸ Ready to Ship… opens Move to Ready to Ship & clean up', [text($('h2', dialog())), text($('.wm-sub', dialog())).split(' · ')[0]], ['Move to Ready to Ship & clean up', 'SBX-44']);
    $('.btn.move', dialog()).click();
    await until(() => posts().length === 2);
    DRY.go();
    await sleep(100);
    check('Just move, clicked while the dry run runs, closes the dialog and only moves', [!!dialog(), posts()],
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
        [[['tickets/clean', key, 'dry run'], ['tickets/status', key, 'merged']], `${key} moved to Ready to Ship · Jira: In Review → Ready to Ship; nothing was cleaned, as Clean up was closed`]);
    }
  }

  // ---- a dialog left open while the refresh closed its ticket out: Done stays Done
  async function finishedMeanwhile() {
    for (const [key, button] of [['SBX-49', 'Move & clean up'], ['SBX-52', 'Just move']]) {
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
      if (button === 'Just move') {
        check('Just move of a ticket done since the dialog opened leaves it in Done', [!!dialog(), posts(), TOASTS.at(-1)],
          [false, [['tickets/clean', key, 'dry run']], `${key} is in Done already`]);
        continue;
      }
      await until(() => $('.btn.cancel', d).textContent === 'Close');
      check('Move & clean up of a ticket done since the dialog opened leaves it in Done, and cleans', [posts(), text($('.dc-step .dc-cmd', d))],
        [[['tickets/clean', key, 'dry run'], ['tickets/clean', key, 'clean']], `${key} is in Done already`]);
      $('.btn.cancel', d).click();
    }
  }

  // ---- a ticket that keeps nothing here moves at once, from Move to ▸ and from a drop
  async function bare() {
    POSTS.length = 0;
    const item = moveItem('SBX-42', 'Ready to Ship');
    check('Move to ▸ Ready to Ship of a ticket that keeps nothing here just moves, and says so', [itemText(item), item.title],
      ['Ready to Ship', 'Move SBX-42 to Ready to Ship in Jira, then move it to Ready to Ship on the board']);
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
    check('a drop on Done still opens Mark done & clean up, its Mark done and Archive with it', [label, text($('h2', dialog())), text($('.btn.ok', dialog())).replace(/\s*⌘.*$/, ''), !!$('.done', dialog()), !!$('.arch', dialog()), !!$('.btn.move', dialog())],
      ['Mark done & clean up', 'Clean up SBX-46', 'Mark done & clean up', false, true, false]);
    DRY.go();
    await until(() => !$('.btn.ok', dialog()).disabled);
    const boxes = [...dialog().querySelectorAll('.arch, .force')].map(b => b.checked);
    check('for a ticket not merged or done it opens with its one action on, named for all it does, no box to tick first and the destructive ones unticked',
      [text($('h2', dialog())), text($('.btn.ok', dialog())).replace(/\s*⌘.*$/, ''), $('.btn.ok', dialog()).disabled, !!$('.done', dialog()), boxes, /cleaning up marks the ticket done and removes its workspace/.test(text($('.dc-done-note', dialog()))), /tix|Tick /.test(text(dialog()))],
      ['Clean up SBX-46', 'Mark done & clean up', false, false, [false, false], true, false]);
    $('.btn.cancel', dialog()).click();
    DRY.go();
    await park();
  }

  // ---- Park is taken back from its toast (A1-60): Undo moves the ticket to the lane it left
  async function park() {
    await sleep(100);
    POSTS.length = 0;
    const was = CB.dash.data().tickets.find(x => x.key === 'SBX-46').status;
    await CB.dash.move('SBX-46', 'parked');
    const undo = TOAST_ACTS[TOAST_ACTS.length - 1] || {};
    check('Park toasts what it did, with Undo saying what it restores', [/^Parked SBX-46 · Undo moves it back to /.test(undo.text || ''), undo.label, posts()], [true, 'Undo', [['tickets/status', 'SBX-46', 'parked']]]);
    if (undo.run) undo.run();
    await until(() => posts().length === 2);
    check('Undo moves it back to the lane it left', posts()[1], ['tickets/status', 'SBX-46', was]);
    await sleep(100);
    POSTS.length = 0;
  }

  // ---- Archive (notify-core): a hold (CB.notify) with no question; the card leaves the board at once,
  // Undo puts it back and sends nothing; let be, it goes out
  async function archived() {
    await sleep(100);
    POSTS.length = 0;
    const archives = () => POSTS.filter(p => p.path === 'tickets/archive').map(p => p.body);
    const archiveItem = () => {
      MENUS.length = 0;
      card('SBX-41').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      return MENUS.at(-1).filter(i => i !== 'sep').find(i => itemText(i).startsWith('Archive'));
    };
    window.HOLD_MS = 60000;
    const item = archiveItem();
    check('a finished card\'s menu offers Archive, with no ellipsis: it asks nothing', item ? itemText(item) : null, 'Archive');
    item.action();
    await sleep(100);
    const n = NOTES.at(-1);
    check('Archive is a hold of POST /api/tickets/archive, no question, the card off the board at once, nothing sent yet',
      [!!$('.modal'), [n.kind, n.key, n.text, n.done, n.commit.method, n.commit.url, n.commit.body], !!card('SBX-41'), archives()],
      [false, ['hold', 'SBX-41', 'Archiving', 'Archived', 'POST', '/api/tickets/archive', { key: 'SBX-41' }], false, []]);
    TOAST_ACTS.at(-1).run();
    await until(() => !!card('SBX-41'));
    check('its Undo puts the card back and sends nothing', [!!card('SBX-41'), archives()], [true, []]);
    window.HOLD_MS = 0;
    archiveItem().action();
    await until(() => archives().length === 1);
    check('let be, it goes out once', archives(), [{ key: 'SBX-41' }]);
    await sleep(100);
    POSTS.length = 0;
  }

  // ---- blockers (FX06): what blocks the clean up, each with its fix, Clean up off until settled
  async function blockers() {
    POSTS.length = 0;
    BLOCKED['SBX-46'] = '  web: 2 commit(s) in /ws/SBX-46/web that no origin branch has\n  api: uncommitted changes in /ws/SBX-46/api\n';
    CB.dash.clean('SBX-46');
    await until(() => dialog());
    DRY.go();
    await until(() => $('.dc-blocker', dialog()));
    const rows = [...dialog().querySelectorAll('.dc-blocker')].map(r => [r.dataset.kind, text($('span:nth-child(2)', r)), text($('.dc-fix', r))]);
    check('the blockers list each with its fix', rows, [['unpushed', 'web: 2 commits not pushed', 'Push to GitHub…'], ['unpushed', 'api: uncommitted changes', 'Commit…']]);
    check('the note says Clean up waits for them', text($('.dc-blockers-note', dialog())), 'Clean up enables when both are settled · Force clean up (⋯) discards both');
    check('Clean up is off while they block it, the Force box shown unticked, Details open and the footer saying how to unblock',
      [$('.btn.ok', dialog()).disabled, shown($('.dc-force', dialog())), $('.force', dialog()).checked, $('.dc-details', dialog()).open, text($('.wm-fl', dialog()))],
      [true, true, false, true, 'Fix what blocks it, or tick Force']);
    $('.force', dialog()).click();
    check('ticking Force turns the button to Mark done & force clean up, on', [$('.force', dialog()).checked, text($('.btn.ok', dialog()))], [true, 'Mark done & force clean up']);
    delete BLOCKED['SBX-46'];
    $('.btn.cancel', dialog()).click();
    await until(() => !dialog());
  }

  // backBlocked: Back to To Do, blocked by uncommitted changes, shows the Force box unticked; ticking it
  // turns the action on, and the button says Force
  async function backBlocked() {
    BLOCKED['SBX-54'] = '  web: uncommitted changes in /ws/SBX-54/web\n';
    CB.dash.move('SBX-54', 'todo');
    await until(() => dialog() && dialog().classList.contains('dash-todo') && !$('.btn.ok', dialog()).textContent.includes('Force') && shown($('.dc-force', dialog())));
    const back = text($('.btn.ok', dialog()));
    check('a blocked Back to To Do shows the Force box unticked, its action off and Details open', [$('.btn.ok', dialog()).disabled, $('.force', dialog()).checked, $('.dc-details', dialog()).open], [true, false, true]);
    $('.force', dialog()).click();
    check('ticking Force turns the action on, and the button says Force', [$('.force', dialog()).checked, text($('.btn.ok', dialog())), $('.btn.ok', dialog()).disabled], [true, `Force ${back}`, false]);
    check('Back to To Do has the one anatomy, M wide: a red-tinted tile, ✕, Cancel with esc and the one red-tinted action with ⌘↵', wmAnatomy(dialog()),
      { tile: true, title: true, x: true, red: true, buttons: [['Cancel', 'cancel', 'Esc'], [`Force ${back}`, 'danger', '⌘↵']], coloured: 1, width: 480, inside: true, centred: true });
    delete BLOCKED['SBX-54'];
    $('.btn.cancel', dialog()).click();
    await until(() => !dialog());
  }

  // ---- without a ticket tool (the features of profile-off.json): a card's menu has no Move to, Clean
  // Up, Back to To Do, Archive or Commit & open draft PRs, its details neither of the last two, no lane
  // takes its drop, and New Ticket Session has its Jira ticket side alone
  async function noTicketTool() {
    const on = wbprofile.get(), off = JSON.parse(read('../fixtures/profile-off.json'));
    wbprofile.set({ ...on, features: off.features, tool: off.tool });
    setStatus('SBX-47', 'awaiting-review');
    CB.dash.refresh();
    await until(() => card('SBX-47') && card('SBX-47').closest('.ep-col').dataset.lane === 'awaiting-review');
    check('without a ticket tool no workspace offers Clean up', CB.dash.cleanable('/ws/SBX-53'), '');
    const menuOf = key => {
      MENUS.length = 0;
      card(key).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      return MENUS.at(-1).filter(i => i !== 'sep').map(itemText);
    };
    const writes = ['Move to', 'Clean up…', 'Back to To Do…', 'Archive', 'Commit & open draft PRs…'];
    const awaiting = menuOf('SBX-47'), merged = menuOf('SBX-41');
    check('a card\'s menu offers none of the ticket tool\'s writes', [awaiting.filter(t => writes.some(w => t.startsWith(w))), merged.filter(t => writes.some(w => t.startsWith(w)))], [[], []]);
    check('it keeps what needs no ticket tool', ['Details…', 'Start session…'].map(t => awaiting.some(i => i.startsWith(t))), [true, true]);
    POSTS.length = 0;
    const label = await drag('SBX-47', 'in-review');
    await sleep(100);
    check('no lane takes a ticket\'s drop, nor says what one would do', [label, posts(), !!dialog()], ['', [], false]);
    const acts = () => [...$('.dd-acts').querySelectorAll('button')].map(b => [text(b), b.title]);
    CB.dash.details('SBX-47');
    await until(() => $('.dd-acts [data-id="t:SBX-47"]'));
    check('its details offer no Commit & open draft PRs, and More names no Move to', [acts().some(([t]) => t.startsWith('Commit')), acts().find(([t]) => t === 'More ▾')],
      [false, ['More ▾', 'Sessions and more']]);
    CB.dash.details('SBX-41');
    await until(() => $('.dd-acts [data-id="t:SBX-41"]'));
    check('a merged ticket\'s details offer no Clean up', acts().map(([t]) => t).filter(t => t.startsWith('Clean up')), []);
    CB.dash.newTicketSession('', { mode: 'local' });
    await until(() => $('.modal.dash-new'));
    const m = $('.modal.dash-new');
    const hidden = part => [...m.querySelectorAll(`.dn-part[data-part="${part}"]`)].map(p => p.classList.contains('hidden'));
    check('New ticket workspace shows its Jira ticket side alone, though asked for No ticket', [$('.dn-mode', m).classList.contains('hidden'), !!$('[data-mode="local"]', m),
      hidden('jira'), hidden('local')], [true, false, [false, false], [true, true]]);
    $('.btn.cancel', m).click();
    settleDraws();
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

  // ---- Clean Up from a ticket's workspace: the keyboard back to its button, or to the Board once that
  // covers it, what else goes, End sessions for the job at work, what went and what stayed, the Board
  // after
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
    check('a ticket\'s own workspace offers its Clean up, another none', [CB.dash.cleanable('/ws/SBX-53'), CB.dash.cleanable('/ws/elsewhere'), CB.dash.cleanable('')], ['SBX-53', '', '']);
    const button = document.createElement('button');
    button.textContent = 'Clean up…';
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
    // opened from the workspace's header, which the Board covers once it shows (cover)
    const head = document.createElement('div'), opener = document.createElement('button');
    head.id = 'wshead';
    opener.textContent = 'Clean up…';
    head.appendChild(opener);
    document.body.appendChild(head);
    opener.focus();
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
    await until(() => !dialog());
    check('closed, the button that opened it covered by the Board, the Board takes the keyboard', [head.inert, document.activeElement === $('#dash')], [true, true]);
    head.remove();
    delete CB.ws;
  }

  // Clean Up of a workspace that is no ticket's on the Board (D37): offered for a folder of the
  // spaces dir only; its dialog lists the worktrees with their state; unsaved work shows Force, which
  // lets it go; removed, its tab closes and the list of workspaces is read again, with no reload.
  async function localWorkspace() {
    const SP = '/Users/me/code/spaces/', calls = [];
    CB.ws = { askSpace: p => (p === SP + 'pr-web-7' ? { kind: 'pr' } : null), stackOf: () => null, closeRemoved: p => calls.push(['closeRemoved', p]), active: () => null };
    window.loadProjects = async () => { calls.push(['loadProjects']); };
    check('a folder of the spaces dir offers Clean up; an ask space, a project, a worktree inside one and a Board ticket\'s name do not',
      [SP + 'nt-tidy', SP + 'pr-web-7', '/Users/me/src/web', SP + 'nt-tidy/web', SP + 'SBX-41', ''].map(p => CB.dash.localCleanable(p)), [true, false, false, false, false, false]);
    check('cleanOffered covers both kinds', [CB.dash.cleanOffered(SP + 'nt-tidy'), CB.dash.cleanOffered('/ws/SBX-41'), CB.dash.cleanOffered('/Users/me/src/web')], [true, true, false]);
    TOASTS.length = 0;
    CB.dash.cleanWorkspace('/Users/me/src/web');
    check('a project is told it has nothing to clean up, and no dialog opens', [TOASTS.length, !!dialog()], [1, false]);

    const rows = () => [...dialog().querySelectorAll('.wc-rows .dc-end')].map(e => [text(e), e.classList.contains('busy')]);
    const ok = () => $('.btn.ok', dialog()), forceRow = () => $('.dc-force', dialog());
    POSTS.length = 0;
    CB.dash.cleanWorkspace(SP + 'nt-tidy');
    await until(() => dialog() && !ok().disabled);
    const a = wmAnatomy(dialog());
    check('the dialog is the modal system\'s: a red icon tile, the title, the workspace as its context line, centred and inside the window',
      [a.tile, a.red, a.x, text($('.wm-hd h2', dialog())), text($('.wm-sub', dialog())), a.centred, a.inside], [true, true, true, 'Clean up workspace', 'nt-tidy · ~/code/spaces/nt-tidy', true, true]);
    check('it lists the worktree with its state and the terminal that ends', rows(), [['•web nt-tidy nothing unsaved', false], ['•Ends 1 terminal nt-tidy-claude', false]]);
    check('with nothing unsaved there is no Force, and the action names the worktrees', [shown(forceRow()), a.buttons.map(b => b.slice(0, 2)), text($('.dc-goes', dialog()))],
      [false, [['Cancel', 'cancel'], ['Remove 1 worktree', 'danger']], 'Removes 1 worktree and the folder. Branches stay in the clones.']);
    ok().click();
    await until(() => !dialog());
    await until(() => calls.length === 2);
    check('removed: a preview, then the run unforced; its tab closes and the workspaces are read again', [POSTS.map(p => [p.path, p.body.path, !!p.body.dryRun, !!p.body.force]), calls, TOASTS.slice(-1)],
      [[['workspaces/cleanup', SP + 'nt-tidy', true, false], ['workspaces/cleanup', SP + 'nt-tidy', false, false]], [['closeRemoved', SP + 'nt-tidy'], ['loadProjects']], ['Removed nt-tidy; ended nt-tidy-claude']]);

    POSTS.length = 0;
    calls.length = 0;
    CB.dash.cleanWorkspace(SP + 'nt-dirty');
    await until(() => dialog() && shown(forceRow()));
    check('unsaved work blocks it: the context line says what, the worktree is marked, Force shows unticked and the action is off',
      [text($('.dc-goes', dialog())), $('.dc-goes', dialog()).classList.contains('wm-warn'), rows(), $('.force', dialog()).checked, ok().disabled, ok().textContent], [
        'web has 2 uncommitted files and 1 commit no remote branch holds', true,
        [['•web nt-dirty 2 uncommitted files · 1 commit no remote branch holds', true], ['•api nt-dirty nothing unsaved', false]], false, true, 'Remove 2 worktrees']);
    $('.force', dialog()).click();
    check('Force ticked, the action is on', ok().disabled, false);
    ok().click();
    await until(() => !dialog() && calls.length === 2);
    check('forced, it goes', [POSTS.filter(p => !p.body.dryRun).map(p => [p.body.path, p.body.force]), calls[0], TOASTS.slice(-1)], [[[SP + 'nt-dirty', true]], ['closeRemoved', SP + 'nt-dirty'], ['Removed nt-dirty']]);

    CB.dash.cleanWorkspace(SP + 'nt-gone');
    await until(() => dialog() && /no workspace of the spaces folder/.test(text(dialog())));
    check('a folder the server refuses says why in its words, no "Could not check it" (a refusal is no failure, w127f), and the action stays off', [text($('.dc-goes', dialog())), ok().disabled], [`${SP}nt-gone is no workspace of the spaces folder`, true]);
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !dialog());
    delete CB.ws;
    delete window.loadProjects;
  }

  // w127f: a ticket's workspace always opens its ticket's own Clean Up, never Clean up workspace. A
  // done ticket past the Board's days (not in its tickets, its folder marked a ledger ticket's in
  // data.spaces) is read with the full list and opened at once; a folder the client takes for a plain
  // one that the server refuses as a ticket's or an ask space's switches to that one's own Clean Up,
  // with no click; a real failure still says "Could not check it".
  async function ticketWorkspace() {
    const SP = '/Users/me/code/spaces/', calls = [], asked = [];
    CB.ws = { askSpace: () => null, stackOf: () => null, closeRemoved: p => calls.push(['closeRemoved', p]), active: () => null };
    const askWas = CB.askSpace;
    CB.askSpace = { cleanUp: p => calls.push(['cleanUpSpace', p]) };
    window.loadProjects = async () => {};
    const old = key => ticket(key, { status: 'done', column: 'done', completed: '2026-01-05', space: { path: SP + key, exists: true, repos: ['web'] },
      local: { space: true, worktrees: [SP + key + '/web'], branches: ['web:me/' + key] } });
    const apiWas = window.api;
    window.api = async (path, params) => {
      if (path === 'dashboard' && params && params.days) { asked.push(params.days); return { ...JSON.parse(JSON.stringify(DASHBOARD)), tickets: [...DASHBOARD.tickets, old('PROJ-31'), old('PROJ-32')] }; }
      return apiWas(path, params);
    };
    DASHBOARD.spaces = [{ key: 'PROJ-31', path: SP + 'PROJ-31', ticket: true }, { key: 'nt-tidy', path: SP + 'nt-tidy' }];
    try {
      await CB.dash.refresh();
      const h2 = () => text($('h2', dialog())), wsDialog = () => dialog().classList.contains('ws-clean');
      check('the misrouting state: PROJ-31, done in January, is past the Board\'s days, its folder a ledger ticket\'s',
        [DASHBOARD.tickets.some(t => t.key === 'PROJ-31'), CB.dash.localCleanable(SP + 'PROJ-31'), CB.dash.cleanOffered(SP + 'PROJ-31')], [false, false, true]);
      POSTS.length = 0;
      CB.dash.cleanWorkspace(SP + 'PROJ-31');
      await until(() => dialog() && !wsDialog());
      check('its workspace\'s Clean up… opens PROJ-31\'s own Clean Up, read with the full list, never Clean up workspace',
        [h2(), asked.length > 0, POSTS.some(p => p.path === 'workspaces/cleanup'), POSTS.filter(p => p.path === 'tickets/clean').map(p => [p.body.key, !!p.body.dryRun])], ['Clean up PROJ-31', true, false, [['PROJ-31', true]]]);
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dialog());
      DRY.go();

      // the server knows better than the client: its refusal names the ticket, whose Clean Up opens
      WSREFUSE[SP + 'PROJ-32'] = [400, { error: 'PROJ-32 is a ticket on the Board: its own Clean Up removes it', ticket: 'PROJ-32' }];
      check('PROJ-32\'s folder, unmarked, looks like a plain one to the client', CB.dash.localCleanable(SP + 'PROJ-32'), true);
      POSTS.length = 0;
      const seen = [];
      const watch = new MutationObserver(() => { const d = dialog(); if (d) seen.push([d.classList.contains('ws-clean'), text(d)]); });
      watch.observe(document.body, { childList: true, subtree: true, characterData: true });
      CB.dash.cleanWorkspace(SP + 'PROJ-32');
      await until(() => dialog() && !wsDialog());
      watch.disconnect();
      check('the server\'s refusal naming PROJ-32 switches to its own Clean Up with no click, "Could not check it" never shown',
        [h2(), POSTS.map(p => [p.path, p.body.path || p.body.key, !!p.body.dryRun]), seen.some(([, t]) => /Could not check it|is a ticket on the Board/.test(t))],
        ['Clean up PROJ-32', [['workspaces/cleanup', SP + 'PROJ-32', true], ['tickets/clean', 'PROJ-32', true]], false]);
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dialog());
      DRY.go();

      // an ask space the client did not know: the refusal opens its Clean Up Space…
      WSREFUSE[SP + 'main'] = [400, { error: 'main is an ask space: Clean Up Space… removes it', askspace: SP + 'main' }];
      CB.dash.cleanWorkspace(SP + 'main');
      await until(() => calls.some(c => c[0] === 'cleanUpSpace'));
      check('the server\'s refusal naming an ask space opens its Clean Up Space… in place, this dialog gone', [calls.filter(c => c[0] === 'cleanUpSpace'), !!dialog()], [[['cleanUpSpace', SP + 'main']], false]);

      // a real failure is still one
      WSREFUSE[SP + 'nt-broken'] = [500, { error: 'could not read the ledger entry of nt-broken: permission denied' }];
      CB.dash.cleanWorkspace(SP + 'nt-broken');
      await until(() => dialog() && /Could not check it/.test(text(dialog())));
      check('a failure (a 500) still says "Could not check it", the action off', [text($('.dc-goes', dialog())), $('.btn.ok', dialog()).disabled],
        ['Could not check it: could not read the ledger entry of nt-broken: permission denied', true]);
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dialog());
    } finally {
      window.api = apiWas;
      delete DASHBOARD.spaces;
      for (const k of Object.keys(WSREFUSE)) delete WSREFUSE[k];
      CB.askSpace = askWas;
      if (!askWas) delete CB.askSpace;
      delete CB.ws;
      delete window.loadProjects;
      await CB.dash.refresh();
    }
  }

  // w132c (L-1): Clean up of a ticket with no terminal session draws End sessions off, its label the one
  // place the reason is said ("No terminal sessions for SBX-54"): the box stays off and the label reads,
  // 4.5:1 at least on the dialog (lens.js pair), where it was 1.63:1 (--text-disabled)
  async function noSessions() {
    const t = DASHBOARD.tickets.find(x => x.key === 'SBX-54'), was = t.sessions;
    t.sessions = [];
    try {
      await CB.dash.refresh();
      CB.dash.cleanWorkspace('/ws/SBX-54');
      await until(() => dialog() && $('.dc-kill', dialog()), 8000, "SBX-54's Clean up");
      const row = $('.dc-kill', dialog()), label = $('.dc-kill-label', row), box = $('.kill', row);
      check('w132c with no terminal session End sessions is off: its box off and unticked, its label saying why', [row.classList.contains('off'), box.disabled, box.checked, text(label)],
        [true, true, false, 'No terminal sessions for SBX-54']);
      const root = document.documentElement, theme = root.getAttribute('data-theme'), reads = [];
      for (const th of ['material-darker', 'new-ui-dark']) {
        root.setAttribute('data-theme', th);
        __lens.reset();
        const ratio = __lens.pair(getComputedStyle(label).color, label);
        reads.push([th, ratio >= 4.5 ? 'ok' : `${ratio}:1`]);
      }
      if (theme == null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
      __lens.reset();
      check('w132c the off row\'s label reads, 4.5:1 at least on the dialog, in each theme', reads, [['material-darker', 'ok'], ['new-ui-dark', 'ok']]);
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !dialog());
    } finally {
      t.sessions = was;
      await CB.dash.refresh();
    }
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [noSessions, takeOverIssue, board, laneDialog, moveAndClean, notMoved, justMove, cancel, closedWhileMoving, finishedMeanwhile, bare, done, archived, blockers, backBlocked, fromWorkspace, localWorkspace, ticketWorkspace, noTicketTool]) {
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
