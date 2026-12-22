'use strict';
// palettecases.js: the browser tests of the ⌘K palette, run in palette.html (run.mjs): ⌘K opens it
// from the page, from an editor and from a terminal, and again closes it; ⌘⇧P opens it on its
// commands; typing filters and bolds; ↑/↓, Page Up/Down and ⌘↑/⌘↓ move; Enter runs a row once and
// closes first; ⌘Enter runs its second action; Tab drills into a row's actions and Move to's lanes,
// ←, Shift+Tab, Backspace and Esc come back with the query and the row as they were; an argument
// takes its text; ? alone lists the scopes; a write is the active row only when typed for; a server
// search answering after more typing never changes the active row, but a key's issue arriving takes
// over from Ask the agent, unless that was moved to; nothing typed in a scope says no "nothing found";
// one gesture runs one row, its held Enter's repeats and its keyup reaching neither the Board card nor
// a dialog the row opened; the
// keyboard goes back to the opener; ⌘K then ⌘C runs Monaco's chord on the editor; from a terminal ⌘K
// ⌘K only closes (its Clear History is Ctrl+L), and off the Mac Ctrl+K Ctrl+K within 600 ms sends it
// its Ctrl+K; the ARIA roles and the live region's words; the
// ⌘K button; the footer's keys and words and the section heads legible on both themes; the row
// elements' ids reused, not one per row ever drawn; the phone width (a 390 px iframe of this page,
// ?phone); the open and keystroke times, logged, failing only past ten times their budget. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const PHONE = new URLSearchParams(location.search).has('phone');
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // framesOf counts, for each read, the 60fps frames over which it changes while the animations and
  // transitions of el and what is in it run, stepping them by hand (the runner's virtual time draws no frame by frame), then
  // finishes them: 0 for a change made in one go
  const FRAME = 1000 / 60;
  const framesOf = (el, ...reads) => {
    const as = el.getAnimations({ subtree: true }).filter(a => a.effect.getComputedTiming().endTime > 0);
    if (!as.length) return reads.map(() => 0);
    const end = Math.max(...as.map(a => a.effect.getComputedTiming().endTime));
    for (const a of as) { a.pause(); a.currentTime = 0; }
    const n = reads.map(() => 0);
    let last = reads.map(r => r());
    for (let t = FRAME; t < end + FRAME; t += FRAME) {
      for (const a of as) a.currentTime = Math.min(t, a.effect.getComputedTiming().endTime);
      const now = reads.map(r => r());
      now.forEach((v, i) => { if (v !== last[i]) n[i]++; });
      last = now;
    }
    for (const a of as) a.finish();
    return n;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const pal = CB.palette;
  const MOD = pal.mac ? { metaKey: true } : { ctrlKey: true };
  const CODES = { Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', PageDown: 'PageDown', PageUp: 'PageUp', Backspace: 'Backspace' };
  const codeOf = k => CODES[k] || (k.length === 1 ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k);
  // key sends a keydown (and keyup with up) of key k to target, the focused element by default
  function key(k, opts = {}, target = document.activeElement) {
    const init = { key: k, code: opts.code || codeOf(k), bubbles: true, cancelable: true, metaKey: !!opts.metaKey, ctrlKey: !!opts.ctrlKey, shiftKey: !!opts.shiftKey, altKey: !!opts.altKey, repeat: !!opts.repeat };
    const e = new KeyboardEvent(opts.type || 'keydown', init);
    target.dispatchEvent(e);
    return e;
  }
  const cmdK = target => key('k', { code: 'KeyK', ...MOD }, target);
  const q = () => document.querySelector('.pal-q');
  function type(text) { const i = q(); i.value = text; i.setSelectionRange(text.length, text.length); i.dispatchEvent(new Event('input', { bubbles: true })); }
  const state = () => pal.state();
  const rowEl = id => [...document.querySelectorAll('.pal-row')].find(e => e.dataset.id === id);
  const calls = name => CALLS.filter(c => c[0] === name);
  const reset = () => { CALLS.length = 0; };
  // moveTo moves the active row down to a row, 40 rows at most
  const moveTo = id => { for (let i = 0; i < 40 && state().active !== id; i++) key('ArrowDown'); return state().active === id; };

  // ---- what the next builders will register, as they will: a write command, a read one, tickets
  // with their actions, a Jira search that answers when told, the agent's Ask row, many files

  const ran = name => (ctx, text) => { CALLS.push(['ran', name, pal.isOpen(), text]); };
  pal.register({ id: 'test.refresh', title: 'Refresh the Board', subtitle: 'Reads the To Do lane and Jira, records PRs, closes out Done tickets', effect: 'write', writes: ['ledger', 'Jira'], suggest: { workspace: 1, board: 1 }, run: ran('refresh') });
  pal.register({ id: 'test.rename', title: 'Rename Symbol', keys: 'Shift+F6', run: ran('rename') });
  const dialog = () => {
    const m = document.createElement('div');
    m.className = 'modal stub-dialog';
    m.innerHTML = '<button class="btn primary">OK</button>';
    m.querySelector('button').addEventListener('keydown', e => { if (e.key === 'Enter') CALLS.push(['dialog.enter', e.repeat]); });
    m.querySelector('button').addEventListener('click', () => CALLS.push(['dialog.click']));
    document.body.append(m);
    m.querySelector('button').focus();
  };
  const ticket = (k, title, sub) => ({
    id: 't:' + k, kind: 'ticket', icon: 'ticket', key: k, title: `${k}  ${title}`, subtitle: sub, crumb: k, recent: { kind: 'ticket', ref: k },
    run: ran('open ' + k), alt: { title: 'Details', run: ran('details ' + k) },
    actions: () => [
      { id: 'a:open:' + k, title: 'Open workspace', subtitle: '~/code/spaces/' + k, run: ran('workspace ' + k) },
      { id: 'a:move:' + k, title: 'Move to', choices: () => [
        { id: 'l:prog', title: 'In Progress', checked: true, effect: 'write', writes: ['ledger', 'Jira'], off: 'It is there' },
        { id: 'l:review', title: 'In Review', effect: 'write', writes: ['ledger', 'Jira'], run: ran('move review') },
        { id: 'l:ship', title: 'Ready to Ship', effect: 'write', writes: ['ledger', 'Jira'], run: ran('move ship') }] },
      { id: 'a:dialog:' + k, title: 'Clean up…', effect: 'dialog', run: dialog },
      { id: 'a:comment:' + k, title: 'Comment in Jira…', subtitle: 'via the agent', arg: { prompt: 'The comment', says: 'Enter hands it to the agent beside the Board: it drafts the comment as a card, which writes to Jira only when you press its Apply.' }, run: ran('comment ' + k) },
    ],
  });
  const TICKETS = [ticket('PROJ-123', 'Retry the upload worker', 'In Progress · workspace'), ticket('PROJ-124', 'Export as CSV', 'To Do'), ticket('PROJ-129', 'Flaky worker test', 'In Review')];
  pal.provide({ id: 'test.tickets', section: 'Tickets', scope: '#', weight: p => (p.shape === 'key' ? 1.2 : 1), rows: () => TICKETS,
    kinds: ['ticket'], recall: r => TICKETS.find(t => t.key === r.ref) || null });
  // the Jira search: each ask waits for the test to answer it (JIRA.answer(rows) answers the newest)
  window.JIRA = { asks: [] };
  pal.provide({ id: 'test.jira', section: 'Jira', scope: '#', min: 2, loading: 'Searching Jira…',
    rows: (text, ctx, signal) => new Promise((resolve, reject) => { JIRA.asks.push({ text, resolve, reject, signal }); }) });
  pal.provide({ id: 'test.ask', section: 'Ask', scope: '?', fallback: true, rows: text => [{ id: 'ask:agent', icon: 'ask', title: `Ask the agent: “${text}”`, subtitle: 'here: the workspace', run: ran('ask') }] });
  // one ticket two providers offer (its workspace under Places, its card under Tickets), whose title
  // holds the letters of "clean" only scattered, beside a row that "clean" really matches
  const SCATTERED = 'PROJ-131  Call them customers in the API, not clients';
  const gated = rows => text => (/^(clean|proj-131)/i.test(text) ? rows : []);
  pal.provide({ id: 'test.same.places', section: 'Places', scope: '~', rows: gated([{ id: 'ws:/s/PROJ-131', kind: 'workspace', icon: 'folder', title: SCATTERED, same: 'ticket:PROJ-131', run: ran('ws 131') },
    { id: 'p:clean', icon: 'folder', title: 'Clean up finished tickets…', run: ran('clean') }]) });
  pal.provide({ id: 'test.same.tickets', section: 'Tickets', scope: '#', rows: gated([{ id: 't:PROJ-131', kind: 'ticket', icon: 'ticket', key: 'PROJ-131', title: SCATTERED, same: 'ticket:PROJ-131', run: ran('t 131') }]) });
  // rows of their own for every query of the @ scope that starts "zfresh", as a search's are
  pal.provide({ id: 'test.fresh', section: 'Symbols', scope: '@', all: false, rows: text => (/^zfresh/.test(text) ? Array.from({ length: 40 }, (_, i) => ({ id: `fresh:${text}:${i}`, title: `${text} symbol ${i}`, run: ran('fresh') })) : []) });
  let many = false;
  const FILES = Array.from({ length: 5000 }, (_, i) => ({ id: 'file:/w/f' + i, icon: 'file', title: `module${i}/handler${i % 97}.go`, subtitle: 'acme/api', run: ran('file') }));
  pal.provide({ id: 'test.files', section: 'Files', scope: '/', rows: () => (many ? FILES : []) });

  // closing: the overlay is gone at once and a still copy of it fades out over --motion-fast where
  // it was (motion.js dismiss), then goes; reduced motion is off for this one look
  async function closeFades(label, open, close, liveSel, copySel) {
    CB.motion.reduced(false);
    try {
      await open();
      close();
      const copies = [...document.querySelectorAll('.mo-copy')];
      const c = document.querySelector('.mo-copy' + copySel);
      check(label, [!!document.querySelector(liveSel), !!c, !!c && c.inert, !!document.querySelector('.modal, .modal-back:not(.hidden), .pal-back'), !!c && c.getAnimations().map(a => a.effect.getTiming().duration), copies.every(x => x.inert)],
        [false, true, true, false, [120], true]);
      for (const a of document.getAnimations()) a.finish();
      await sleep(30);
      check(label + ': then the copy goes', document.querySelectorAll('.mo-copy').length, 0);
    } finally { CB.motion.reduced(null); }
  }

  // closing: the overlay is gone at once and a still copy of it fades out over --motion-fast where
  // it was (motion.js dismiss), then goes; reduced motion is off for this one look
  async function closeFades(label, open, close, liveSel, copySel) {
    CB.motion.reduced(false);
    try {
      await open();
      close();
      const copies = [...document.querySelectorAll('.mo-copy')];
      const c = document.querySelector('.mo-copy' + copySel);
      check(label, [!!document.querySelector(liveSel), !!c, !!c && c.inert, !!document.querySelector('.modal, .modal-back:not(.hidden), .pal-back'), !!c && c.getAnimations().map(a => a.effect.getTiming().duration), copies.every(x => x.inert)],
        [false, true, true, false, [120], true]);
      for (const a of document.getAnimations()) a.finish();
      await sleep(30);
      check(label + ': then the copy goes', document.querySelectorAll('.mo-copy').length, 0);
    } finally { CB.motion.reduced(null); }
  }

  async function main() {
    // ⌘K from the page
    document.activeElement.blur();
    let t0 = performance.now();
    cmdK(document.body);
    const openMs = performance.now() - t0;
    const root = document.querySelector('.modal.pal');
    check('⌘K opens the palette from the page, its input taking the keyboard', { shown: state().shown, focus: document.activeElement === q() }, { shown: true, focus: true });
    check('the dialog and its combobox and listbox, as a screen reader reads them', {
      dialog: [root.getAttribute('role'), root.getAttribute('aria-modal'), root.getAttribute('aria-label')],
      input: [q().getAttribute('role'), q().getAttribute('aria-expanded'), q().getAttribute('aria-controls'), q().getAttribute('aria-autocomplete')],
      list: document.getElementById('palList').getAttribute('role'),
      live: !!root.querySelector('[role="status"][aria-live="polite"]'),
    }, { dialog: ['dialog', 'true', 'Command palette'], input: ['combobox', 'true', 'palList', 'list'], list: 'listbox', live: true });
    const act = document.getElementById(q().getAttribute('aria-activedescendant'));
    check('the active row is the input\'s active descendant, an option selected', { role: act && act.getAttribute('role'), selected: act && act.getAttribute('aria-selected'), on: act && act.classList.contains('on') }, { role: 'option', selected: 'true', on: true });
    const empty = state();
    check('the empty state never makes a write its active row, though the origin suggests one first', { active: empty.active !== 'cmd:test.refresh', listed: empty.rows.includes('cmd:test.refresh') }, { active: true, listed: true });
    check('the sections have heads, each group labelled by its own', [...document.querySelectorAll('#palList [role="group"]')].map(g => !!document.getElementById(g.getAttribute('aria-labelledby'))).every(Boolean), true);
    check('the footer names the prefixes', [...document.querySelectorAll('.pal-scopes > span')].map(s => s.textContent).join('  '), '> commands  # tickets  / files  % text  @ symbols  : line  ~ places  ? ask');

    // the head and the footer: a magnifier and the field, no key badge; the hints on one line, as glyphs
    const headKids = [...document.querySelector('.pal-head').children].filter(e => !e.classList.contains('hidden')).map(e => e.tagName.toLowerCase() + (e.className && e.className.baseVal === undefined ? '.' + e.className : ''));
    check('the field is a magnifier and the input, with no ⌘K badge at its end', { head: headKids.slice(0, 2).map(k => k.split('.')[0]), badge: !!document.querySelector('.pal-head .pal-kbd, .pal-head kbd') }, { head: ['svg', 'input'], badge: false });
    if (!PHONE) check('the hints sit in one footer line', Math.abs(document.querySelector('.pal-keys').getBoundingClientRect().top - document.querySelector('.pal-scopes').getBoundingClientRect().top) <= 2, true);
    const typedKeys = [...document.querySelectorAll('.pal-k, .pal-keys kbd')].map(k => k.textContent);
    check('every key hint is written the one way: glyphs on the Mac, never Ctrl+ / Alt+ / ^X spelled out there', typedKeys.filter(k => (pal.mac ? /Ctrl\+|Alt\+|Cmd\+|Shift\+|\^[A-Z]/.test(k) : /[⌃⌥⌘]/.test(k))), []);
    check('the footer\'s keys are the formatter\'s', [...document.querySelectorAll('.pal-keys kbd')].map(k => k.textContent).slice(-1), [wbutil.keyLabel('Escape', pal.mac)]);

    // matching: letters merely scattered through a title are no hit beside real ones; one item shows once
    type('clean');
    check('"clean" lists what it matches and no ticket whose letters merely contain it', { hit: state().rows.includes('p:clean'), scattered: state().rows.filter(id => /PROJ-131/.test(id)) }, { hit: true, scattered: [] });
    type('proj-131');
    check('a ticket two providers offer (Places and Tickets) shows once', state().rows.filter(id => /PROJ-131/.test(id)), ['t:PROJ-131']);
    type('');

    // typing filters and bolds; a write is active only when typed for
    t0 = performance.now();
    type('re');
    const keyMs = performance.now() - t0;
    check('"re" lists Refresh the Board but never makes it the row Enter runs', { listed: state().rows.includes('cmd:test.refresh'), active: state().active !== 'cmd:test.refresh' }, { listed: true, active: true });
    type('refr');
    check('"refr" makes it the active row, its matched letters bold', { active: state().active, bold: rowEl('cmd:test.refresh').querySelector('.pal-t b').textContent }, { active: 'cmd:test.refresh', bold: 'Refr' });
    check('a write\'s row shows what it writes, and its label says so', { mark: rowEl('cmd:test.refresh').querySelector('.pal-mark').textContent, label: /writes the ledger and Jira/.test(rowEl('cmd:test.refresh').getAttribute('aria-label')) }, { mark: 'ledger · Jira', label: true });
    check('the live region names the write as it becomes the active row', document.querySelector('.pal [role="status"]').textContent, 'Refresh the Board, writes the ledger and Jira');

    // moving
    type('e');
    const rows = state().rows.filter(id => !id.startsWith('msg:'));
    const first = state().active;
    key('ArrowDown');
    const second = state().active;
    key('ArrowUp');
    check('↓ and ↑ move the active row', { moved: second !== first, back: state().active === first }, { moved: true, back: true });
    key('ArrowUp', MOD);
    check('⌘↑ goes to the first row', state().active, rows[0]);
    key('ArrowUp');
    check('↑ on the first row wraps to the last', state().active, rows[rows.length - 1]);
    key('ArrowDown', MOD);
    check('⌘↓ goes to the last row', state().active, rows[rows.length - 1]);
    key('ArrowUp', MOD);
    key('PageDown');
    check('Page Down moves 8 rows', state().active, rows[Math.min(8, rows.length - 1)]);

    // Enter runs once, the palette closed first
    reset();
    type('rename');
    const enter = key('Enter');
    check('Enter runs the active row once, the palette closed before it runs', { ran: calls('ran'), shown: state().shown, prevented: enter.defaultPrevented }, { ran: [['ran', 'rename', false, null]], shown: false, prevented: true });
    check('closing gives the keyboard back: to the Dashboard or the editor when nothing had it', calls('focusMain').length, 1);

    // ⌘Enter, the top hit and its second action
    reset();
    cmdK(document.body);
    type('proj-123');
    check('a key typed makes its ticket the top hit, the active row', { top: document.querySelector('.pal-sec').textContent, active: state().active }, { top: 'Top hit', active: 't:PROJ-123' });
    key('Enter', MOD);
    check('⌘Enter runs the row\'s second action', calls('ran'), [['ran', 'details PROJ-123', false, null]]);

    // Tab drills; ←, Shift+Tab, Backspace and Esc come back with the query and the row
    reset();
    cmdK(document.body);
    type('proj-12');
    moveTo('t:PROJ-124');
    key('Tab');
    check('Tab lists the row\'s actions: the crumb, an empty filter, the first action that is no write active', { levels: state().levels, crumb: document.querySelector('.pal-chip').textContent, query: q().value, active: state().active },
      { levels: ['top', 'actions'], crumb: 'PROJ-124 ›', query: '', active: 'a:open:PROJ-124' });
    key('ArrowLeft');
    check('← comes back to the results, the query and the row as they were', { levels: state().levels, query: q().value, active: state().active }, { levels: ['top'], query: 'proj-12', active: 't:PROJ-124' });
    key('ArrowRight');
    check('→ at the end of the input lists the actions too', state().levels, ['top', 'actions']);
    key('Tab', { shiftKey: true });
    check('Shift+Tab comes back', state().levels, ['top']);
    key('Tab');
    key('Backspace');
    check('Backspace on the empty filter comes back', state().levels, ['top']);
    key('Tab');
    key('Escape');
    check('Esc comes back one level', { levels: state().levels, active: state().active, shown: state().shown }, { levels: ['top'], active: 't:PROJ-124', shown: true });
    key('Escape');
    check('Esc at the top closes', state().shown, false);

    // Move to › drills twice; a list of writes waits for a row to be moved to
    reset();
    cmdK(document.body);
    type('proj-123');
    key('Tab');
    type('move');
    key('Enter');
    check('Enter on Move to lists its lanes, the current one refused, and no write active until one is moved to', { levels: state().levels, active: state().active, off: rowEl('l:prog').classList.contains('off') },
      { levels: ['top', 'actions', 'choices'], active: '', off: true });
    key('Enter');
    check('Enter with no active row runs nothing', { ran: calls('ran'), shown: state().shown }, { ran: [], shown: true });
    key('ArrowDown');
    key('ArrowDown');
    key('Enter');
    check('the lane moved to runs, once', calls('ran'), [['ran', 'move review', false, null]]);
    const kept = JSON.parse(mem.get('palette.recent') || '[]').map(e => e.id);
    check('the recents keep the ticket the write acted on, never the write', kept.includes('t:PROJ-123') && !kept.some(id => id.startsWith('l:')), true);

    // an argument
    reset();
    cmdK(document.body);
    type('proj-123');
    key('Tab');
    type('comment');
    key('Enter');
    check('an argument: the crumb names the command, the line under the input says what Enter does', { levels: state().levels, crumb: document.querySelector('.pal-chip').textContent, says: document.querySelector('.pal-says').textContent, list: document.querySelector('.pal-list').classList.contains('hidden') },
      { levels: ['top', 'actions', 'arg'], crumb: 'PROJ-123 › Comment in Jira… ›', says: 'Enter hands it to the agent beside the Board: it drafts the comment as a card, which writes to Jira only when you press its Apply.', list: true });
    key('Enter');
    check('Enter with no text runs nothing', { ran: calls('ran').length, shown: state().shown }, { ran: 0, shown: true });
    type('The retry backs off');
    key('Enter');
    check('Enter with text runs it with the text', calls('ran'), [['ran', 'comment PROJ-123', false, 'The retry backs off']]);

    // ⌘⇧P, ? and the scopes
    reset();
    key('p', { code: 'KeyP', shiftKey: true, ...MOD }, document.body);
    check('⌘⇧P opens on the commands, its scope a chip in the input', { scope: state().scope, chip: document.querySelector('.pal-chip').textContent, rows: state().rows.every(id => id.startsWith('cmd:')) }, { scope: '>', chip: 'Commands', rows: true });
    key('Backspace');
    check('Backspace at the chip\'s edge takes the scope off', state().scope, '');
    type('?');
    check('? alone lists the scopes', state().rows.slice(0, 3), ['scope:>', 'scope:#', 'scope:/']);
    key('ArrowDown');
    key('Enter');
    check('Enter on a scope sets it', { scope: state().scope, shown: state().shown }, { scope: '#', shown: true });
    key('Backspace');
    type('~');
    check('a prefix typed sets the scope, the input keeping the rest', { scope: state().scope, query: q().value, chip: document.querySelector('.pal-chip').textContent }, { scope: '~', query: '', chip: 'Places' });
    key('Backspace');
    type('?why the retry');
    check('a question in the ? scope: its Ask rows, no "nothing found" above them', { scope: state().scope, msg: !!document.querySelector('.pal-message'), active: state().active }, { scope: '?', msg: false, active: 'ask:agent' });
    key('Escape');

    // a server search answering late never changes the row Enter runs
    reset();
    JIRA.asks.length = 0;
    cmdK(document.body);
    type('proj');
    type('proj-1');
    const before = state().active;
    const quick = state().rows.includes('loading:test.jira');
    await sleep(320); // the loading row shows once a search has run LOADING_AFTER (300ms): a fast answer never flashes it
    const loading = state().rows.includes('loading:test.jira');
    check('a search out for less than LOADING_AFTER shows no loading row; one out longer does', [quick, loading], [false, true]);
    JIRA.asks[0].resolve([{ id: 'j:PROJ-1', title: 'PROJ-1  Stale', key: 'PROJ-1' }]);
    await sleep(20);
    check('a superseded search is aborted and its answer dropped', { aborted: JIRA.asks[0].signal.aborted, stale: state().rows.includes('j:PROJ-1') }, { aborted: true, stale: false });
    JIRA.asks[1].resolve([{ id: 'j:PROJ-100', title: 'PROJ-100  Bulk export of the audit log', key: 'PROJ-100' }]);
    await sleep(20);
    check('the answer of the query shown takes the loading row\'s place, the active row unchanged', { loading, arrived: state().rows.includes('j:PROJ-100'), gone: !state().rows.includes('loading:test.jira'), active: state().active === before },
      { loading: true, arrived: true, gone: true, active: true });
    type('proj-12');
    JIRA.asks[2].reject(Object.assign(new Error('twg timed out'), { title: 'Cannot search Jira: twg timed out', retry: true }));
    await sleep(20);
    const err = rowEl('error:test.jira');
    check('a failed search says why in its section, with Try again', { text: err && err.querySelector('.pal-t').textContent, error: !!err && err.classList.contains('pal-error') }, { text: 'Cannot search Jira: twg timed out', error: true });
    moveTo('error:test.jira');
    key('Enter');
    await sleep(320);
    check('Enter on it asks again', { asks: JIRA.asks.length, loading: state().rows.includes('loading:test.jira') }, { asks: 4, loading: true });
    type('zzqx');
    JIRA.asks[JIRA.asks.length - 1].resolve([]);
    await sleep(20);
    check('nothing found: says so, and the Ask row is the active one', { msg: document.querySelector('.pal-message') && document.querySelector('.pal-message').textContent, active: state().active }, { msg: 'No commands, places, tickets or files match “zzqx”', active: 'ask:agent' });
    await sleep(450);
    check('the live region says what was found once typing stops', document.querySelector('.pal [role="status"]').textContent, 'No results. Ask the agent: “zzqx”');
    key('Escape');

    // the loading row's timer running before Date.now reads LOADING_AFTER (Date.now is not the timer's
    // clock: here it steps 2ms back meanwhile) still draws the loading row, the rest waited out
    reset();
    JIRA.asks.length = 0;
    cmdK(document.body);
    const wall = Date.now;
    let lag = 0;
    Date.now = () => wall.call(Date) - lag;
    type('proj-77');
    await sleep(150);
    lag = 2;
    await sleep(320);
    Date.now = wall;
    check('a loading row\'s timer that runs before Date.now reads LOADING_AFTER still draws the loading row', state().rows.includes('loading:test.jira'), true);
    JIRA.asks[JIRA.asks.length - 1].resolve([]);
    await sleep(20);
    key('Escape');

    // W65 (b8deep r23): a key while a search runs moves nothing until it answers. The rows the search had
    // stay where they are, stale (no key picks or runs one), with no loading row; an answer of as many
    // rows takes their place with the box's height the same and no resize running
    reset();
    JIRA.asks.length = 0;
    cmdK(document.body);
    type('proj-5');
    JIRA.asks[JIRA.asks.length - 1].resolve([{ id: 'j:PROJ-5', title: 'PROJ-5  Retry the export', key: 'PROJ-5', run: ran('issue PROJ-5') }]);
    await sleep(20);
    {
      const box = document.querySelector('.modal.pal'), listEl = document.querySelector('.pal-list'), h0 = box.getBoundingClientRect().height, jiraRow = rowEl('j:PROJ-5');
      const own = el => el.getAnimations().filter(a => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length;
      CB.motion.reduced(false);
      try {
        type('proj-5x');
        const stale = rowEl('j:PROJ-5');
        check('a key while its search runs: the row the search had stays the same element, stale (aria-disabled, never the active row), no loading row, the box\'s height the same, nothing resizing',
          [stale === jiraRow, stale && stale.getAttribute('aria-disabled'), state().active !== 'j:PROJ-5', state().rows.includes('loading:test.jira'), box.getBoundingClientRect().height === h0, own(listEl)], [true, 'true', true, false, true, 0]);
        moveTo('j:PROJ-5');
        check('a pointer over a stale row does not make it the active one', state().active !== 'j:PROJ-5', true);
      } finally { CB.motion.reduced(null); }
      key('Escape');
    }

    // W65 (b8deep r23): nothing found, a key while the next search runs keeps the line that says so, as
    // the same element, with the box's height the same and nothing resizing, until that search answers
    reset();
    JIRA.asks.length = 0;
    cmdK(document.body);
    type('zzq');
    await sleep(320);
    for (const a of JIRA.asks) a.resolve([]);
    await sleep(20);
    {
      const box = document.querySelector('.modal.pal'), listEl = document.querySelector('.pal-list'), h0 = box.getBoundingClientRect().height, line = document.querySelector('.pal-message');
      const own = el => el.getAnimations().filter(a => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length, asked = JIRA.asks.length;
      CB.motion.reduced(false);
      try {
        type('zzqx');
        const now = document.querySelector('.pal-message'), seen = [!!line, now === line, now && now.textContent, box.getBoundingClientRect().height === h0, own(listEl), own(box)];
        await sleep(320);
        check('nothing found, a key while the next search runs (Jira asked again): the line saying so stays (the same element, its words the new ones), the box\'s height the same, nothing resizing',
          [JIRA.asks.length > asked, ...seen], [true, true, true, 'No commands, places, tickets or files match “zzqx”', true, 0, 0]);
        // W65-6 r26 frames: the key and its Backspace keep the height, so no frame changes it; a key that
        // changes it (the query cleared) changes it at once (r17, perf #9: typing does not animate)
        const height = () => Math.round(box.getBoundingClientRect().height * 10), answer = () => { for (const a of JIRA.asks.splice(0)) a.resolve([]); };
        answer();
        await sleep(20);
        const h1 = height(), keep = [];
        for (const q of ['zzq', 'zzqx']) { type(q); keep.push(height() === h1, ...framesOf(box, height)); await sleep(100); answer(); await sleep(20); keep.push(height() === h1, ...framesOf(box, height)); }
        const before = height();
        type('');
        const [n] = framesOf(box, height);
        check('W65-6 r26 frames: Backspace and \'x\' move the box\'s height in no frame, at the key or when the search answers (232 → 270 → 232 in one go before r23)', keep, [true, 0, true, 0, true, 0, true, 0]);
        check('W65-6 r26 frames, r17: a key that changes its height changes it at once, in no frame after the key', [height() !== before, n], [true, 0]);
      } finally { CB.motion.reduced(null); }
      key('Escape');
    }

    // a key no card has: Ask the agent is active while nothing matches, and the issue found takes over
    reset();
    JIRA.asks.length = 0;
    cmdK(document.body);
    type('proj-77');
    await sleep(320);
    check('a key that nothing local matches: Ask the agent is the active row while Jira is searched', { active: state().active, loading: state().rows.includes('loading:test.jira') }, { active: 'ask:agent', loading: true });
    JIRA.asks[JIRA.asks.length - 1].resolve([{ id: 'j:PROJ-77', title: 'PROJ-77  Retry the upload worker', key: 'PROJ-77', run: ran('issue PROJ-77') }]);
    await sleep(20);
    check('the issue that arrives is the active row, as a key goes straight to its ticket', state().active, 'j:PROJ-77');
    key('Enter');
    check('and Enter opens it, not a question to the agent', calls('ran'), [['ran', 'issue PROJ-77', false, null]]);
    reset();
    cmdK(document.body);
    type('proj-78');
    key('ArrowDown');
    JIRA.asks[JIRA.asks.length - 1].resolve([{ id: 'j:PROJ-78', title: 'PROJ-78  Export as CSV', key: 'PROJ-78', run: ran('issue PROJ-78') }]);
    await sleep(20);
    check('Ask the agent, once moved to, stays the row Enter runs as the answer arrives', { active: state().active, arrived: state().rows.includes('j:PROJ-78') }, { active: 'ask:agent', arrived: true });
    key('Escape');

    // a scope with nothing typed: its placeholder says what to type, no "nothing found"
    cmdK(document.body);
    type('/');
    check('/ with nothing typed and no recent file lists nothing and says no "nothing found"', { scope: state().scope, rows: state().rows, msg: !!document.querySelector('.pal-message') }, { scope: '/', rows: [], msg: false });
    key('Escape');

    // the row elements' ids: those of rows no longer shown are taken again, not one per row ever drawn
    cmdK(document.body);
    type('@zfresh0');
    for (let i = 1; i < 60; i++) type('zfresh' + i);
    const nums = [...document.querySelectorAll('.pal-row')].map(e => +String(e.id).replace(/^palR/, ''));
    check(`60 queries of 40 rows each: the ids stay few (the highest palR${Math.max(...nums)})`, { rows: nums.length, few: Math.max(...nums) < 200 }, { rows: 40, few: true });
    key('Escape');

    // the footer's keys and words and the section heads, legible on both themes
    const rgb = c => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const lum = c => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100; };
    const contrast = {};
    for (const th of ['material-darker', 'new-ui-dark']) {
      document.documentElement.dataset.theme = th;
      cmdK(document.body);
      const bg = getComputedStyle(document.querySelector('.modal.pal')).backgroundColor, color = sel => getComputedStyle(document.querySelector(sel)).color;
      contrast[th] = { keys: ratio(color('.pal-scopes kbd'), bg), words: ratio(color('.pal-scopes > span'), bg), heads: ratio(color('.pal-sec'), bg) };
      key('Escape');
    }
    delete document.documentElement.dataset.theme;
    const legible = c => c.keys >= 4.5 && c.words >= 3 && c.heads >= 3;
    check(`the footer's keys at 4.5:1 and more, its words and the section heads at 3:1 and more, as the app's secondary text (${JSON.stringify(contrast)})`, Object.values(contrast).map(legible), [true, true]);

    // one gesture, one run: from a Board card, a held Enter's repeats and keyup reach neither the
    // card nor a dialog the row opens
    reset();
    $('#dash').classList.remove('hidden');
    const card = document.querySelector('.bcard');
    card.focus();
    cmdK(card);
    check('opened over the Board, its context says so', pal.context() && [pal.context().origin, pal.context().dashboard], ['board', true]);
    type('rename');
    key('Enter');
    check('the keyboard goes back to the card that had it', document.activeElement === card, true);
    key('Enter', { repeat: true }, card);
    key('Enter', { repeat: true }, card);
    key('Enter', { type: 'keyup' }, card);
    key('Enter', {}, card);
    check('the held Enter\'s repeats and keyup never open the card; a new Enter does', { ran: calls('ran').length, card: calls('openCard') }, { ran: 1, card: [['openCard', 't:PROJ-123', 'keydown']] });
    reset();
    card.focus();
    cmdK(card);
    type('proj-123');
    key('Tab');
    type('clean');
    key('Enter');
    const btn = document.querySelector('.stub-dialog button');
    key('Enter', { repeat: true }, btn);
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    check('nor the dialog the row opened, its button keeping the keyboard', { focus: document.activeElement === btn, enter: calls('dialog.enter'), click: calls('dialog.click') }, { focus: true, enter: [], click: [] });
    key('Enter', { type: 'keyup' }, btn);
    await sleep(450);
    key('Enter', {}, btn);
    check('once the gesture ended, its keys are its own again', calls('dialog.enter'), [['dialog.enter', false]]);
    document.querySelector('.stub-dialog').remove();
    card.focus();
    cmdK(card);
    key('Escape');
    check('Esc gives the keyboard back to the card', document.activeElement === card, true);
    $('#dash').classList.add('hidden');

    // from an editor: ⌘K then a Monaco chord's second key runs it on that editor; ⌘K ⌘K closes
    reset();
    const ed = document.getElementById('ed');
    ed.focus();
    cmdK(ed);
    check('⌘K opens from an editor, the chord stopping the key before the editor', { shown: state().shown, origin: pal.context().origin, editor: pal.context().editor === ED }, { shown: true, origin: 'editor', editor: true });
    key('c', { code: 'KeyC', ...MOD });
    check('⌘K ⌘C closes and comments the editor\'s lines, the editor keeping the keyboard', { shown: state().shown, trigger: calls('trigger'), focus: document.activeElement === ed }, { shown: false, trigger: [['trigger', 'keyboard', 'editor.action.addCommentLine']], focus: true });
    reset();
    cmdK(ed);
    cmdK(q());
    check('⌘K ⌘K from an editor only closes, the editor getting the keyboard back', { shown: state().shown, trigger: calls('trigger'), focus: document.activeElement === ed }, { shown: false, trigger: [], focus: true });
    reset();
    cmdK(ed);
    type('x');
    type('');
    key('c', { code: 'KeyC', ...MOD });
    check('once something was typed, ⌘C is the input\'s', { shown: state().shown, trigger: calls('trigger') }, { shown: true, trigger: [] });
    key('Escape');

    // from a terminal: ⌘K opens the palette and ⌘K ⌘K only closes it, Clear History being the
    // terminal's Ctrl+L; off the Mac, Ctrl+K Ctrl+K within 600 ms sends the terminal its Ctrl+K
    reset();
    let now = 1000;
    pal.clock = () => now;
    const term = document.getElementById('term');
    term.focus();
    cmdK(term);
    check('⌘K opens from a terminal, the terminal never seeing the key', { shown: state().shown, origin: pal.context().origin, keys: calls('term.key') }, { shown: true, origin: 'terminal', keys: [] });
    check('the footer names Ctrl+K Ctrl+K off the Mac, and no second ⌘K on it', document.querySelector('.pal-keys').textContent.includes('Kill to end of line'), !pal.mac);
    now = 1599;
    cmdK(q());
    check(pal.mac ? '⌘K ⌘K at once only closes, the terminal getting the keyboard back: no scrollback is lost' : 'Ctrl+K Ctrl+K within 600 ms sends the terminal its Ctrl+K, which gets the keyboard back',
      { shown: state().shown, clear: calls('term.clear'), input: calls('term.input'), focus: document.activeElement === term },
      { shown: false, clear: [], input: pal.mac ? [] : [['term.input', 'shell-1', '\x0b']], focus: true });
    reset();
    now = 5000;
    cmdK(term);
    now = 5601;
    cmdK(q());
    check('a second ⌘K after 600 ms only closes', { shown: state().shown, clear: calls('term.clear').concat(calls('term.input')), focus: document.activeElement === term, keys: calls('term.key') }, { shown: false, clear: [], focus: true, keys: [] });
    pal.clock = null;

    // what opens the search with the pointer ([data-search]: the status bar's ⌘K), the built-in commands
    reset();
    const btnK = document.querySelector('#sbSearch[data-search]');
    btnK.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    btnK.click();
    check('the status bar\'s ⌘K opens the palette, and names its key', { shown: state().shown, shortcut: btnK.getAttribute('aria-keyshortcuts'), name: btnK.getAttribute('aria-label') }, { shown: true, shortcut: pal.mac ? 'Meta+K' : 'Control+K', name: 'Search and run commands' });
    await sleep(450);
    btnK.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    btnK.click();
    check('and closes it again', state().shown, false);
    reset();
    cmdK(document.body);
    type('theme');
    key('Tab');
    check('Theme lists the themes, the current one checked', { rows: state().rows, checked: rowEl('theme:material-darker').getAttribute('aria-label').includes('current') }, { rows: ['theme:material-darker', 'theme:new-ui-dark'], checked: true });
    key('ArrowDown');
    key('Enter');
    check('and sets the one picked', calls('theme.set'), [['theme.set', 'new-ui-dark']]);
    cmdK(document.body);
    type('home');
    check('Home is the first row for "home", and is listed once', [state().rows[0], state().rows.filter(r => r === 'cmd:dash.show').length], ['cmd:dash.show', 1]);
    key('Enter');
    check('Home shows the Dashboard', CALLS.filter(c => c[0] === 'ws.showDashboard'), [['ws.showDashboard']]);
    reset();
    cmdK(document.body);
    check('the recents lead the empty state, newest first', state().rows.slice(0, 2), ['cmd:dash.show', 'cmd:theme']);
    key('Escape');

    // many candidates: a keystroke stays fast
    many = true;
    cmdK(document.body);
    const times = [];
    for (const t of ['h', 'ha', 'han', 'hand', 'handl']) { const s = performance.now(); type(t); times.push(performance.now() - s); }
    const worst = Math.max(...times);
    check(`5,000 files: at most 50 rows drawn, a keystroke within ten times its 16 ms budget (the slowest ${Math.round(worst * 10) / 10} ms; one of the first open's ${Math.round(keyMs * 10) / 10} ms)`, { rows: state().rows.length <= 50, fast: worst < 160 }, { rows: true, fast: true });
    key('Escape');
    many = false;
    OUT.times = { openMs: Math.round(openMs * 10) / 10, keyMs: Math.round(keyMs * 10) / 10, keyWith5000Ms: Math.round(worst * 10) / 10 };
    check(`the first open within ten times its 50 ms budget (${Math.round(openMs * 10) / 10} ms)`, openMs < 500, true);

    // phone width: a 390 px iframe of this page
    const phone = await new Promise(resolve => {
      const f = document.createElement('iframe');
      f.style.cssText = 'width: 390px; height: 700px; border: 0;';
      addEventListener('message', function on(e) { if (e.data && e.data.phone) { removeEventListener('message', on); resolve(e.data.phone); } });
      f.src = location.pathname + '?phone';
      document.body.append(f);
      setTimeout(() => resolve(null), 20000);
    });
    check('at phone width: a sheet 8 px in, rows a finger tall, no sideways scroll, no keys shown, a close button', phone,
      { left: 8, right: 8, rowsTall: true, sideways: false, keysShown: false, close: true });
    { // MO-chrome-8 (b8deep's palette): ⌘K comes in as ⌘J does; r17 (perf #9): its rows swap as you type and move on a level change. Reduced
      // motion is off for this look; animations are finished, never waited on.
      const own = () => document.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition) && x.playState !== 'finished');
      const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
      const endAll = () => { for (const x of document.getAnimations()) x.finish(); };
      if (pal.isOpen()) key('Escape');
      endAll();
      await sleep(30);
      CB.motion.reduced(false);
      try {
        document.activeElement.blur();
        cmdK(document.body);
        const box = document.querySelector('.modal.pal'), scrim = document.querySelector('.pal-back');
        check('MO-chrome-8: ⌘K is open and typed into at once; its box and its scrim fade in (--motion-fast), the box settling 4px, its rows and its height not moving on its first draw',
          [pal.isOpen(), document.activeElement === q(), durs(box), durs(scrim), [...document.querySelectorAll('.pal-row')].every(r => !durs(r).length), durs(document.querySelector('.pal-list'))], [true, true, [120], [120], true, []]);
        endAll();
        const ids = () => [...document.querySelectorAll('.pal-row')].filter(r => !r.closest('.mo-ghost')).map(r => r.dataset.id), before = ids().length;
        const sec = k => document.querySelector(`.pal-list > [data-sec="${k}"]:not(.mo-ghost)`);
        // r17 (perf #9): typing and the answers it brings swap the rows: no list animation, nothing
        // measured for one, so a key paints in one frame; a deliberate move (Tab into a row's actions,
        // back out) still moves them
        const M = CB.motion, listCalls = [], realList = M.list, moCalls = [], realMo = {};
        M.list = (...a) => { listCalls.push(a[0] && (a[0].dataset.sec || a[0].className)); return realList(...a); };
        for (const f of ['carry', 'enter', 'leave', 'tint', 'count', 'move', 'glide', 'resize']) if (typeof M[f] === 'function') { realMo[f] = M[f]; M[f] = (...a) => { moCalls.push(f); return realMo[f](...a); }; }
        const realRect = Element.prototype.getBoundingClientRect;
        let measured = 0;
        Element.prototype.getBoundingClientRect = function () { if (this.closest && this.closest('.pal-list')) measured++; return realRect.call(this); };
        let typed;
        try {
          type('re');
          endAll();
          await sleep(30);
          type('ref');
          typed = [listCalls.length, moCalls.length, measured <= 2 * 3];
        } finally { Element.prototype.getBoundingClientRect = realRect; Object.assign(M, realMo); }
        const ghosts = [...document.querySelectorAll('.pal-list > .mo-ghost')];
        const list = document.querySelector('.pal-list');
        check('r17 perf #9: typing on, the sections are the new ones at once; none animates, none leaves as a ghost, the list does not ease its height; no motion.js call on a key, and nothing measured but the picked row\'s reveal (3 reads a key at most)',
          [[...document.querySelectorAll('.pal-list > [role=group]:not(.mo-ghost)')].map(g => g.dataset.sec), ids().every(id => state().rows.includes(id)), ghosts.length, durs(sec('t:Ask')), durs(sec('t:Top hit')), durs(list), typed, !sec('t:Jira')],
          [['t:Top hit', 't:Ask'], true, 0, [], [], [], [0, 0, true], true]);
        await sleep(30);
        const ask = JIRA.asks[JIRA.asks.length - 1], below = sec('t:Ask');
        ask.resolve([1, 2, 3].map(n => ({ id: 'j:PROJ-' + (900 + n), title: `PROJ-${900 + n}  Reference ${n}`, key: 'PROJ-' + (900 + n) })));
        await sleep(30);
        const jira = sec('t:Jira');
        check('r17 perf #9: a late answer to what was typed swaps in too: its section is there with its rows, the one under it moves at once, nothing animating',
          [['j:PROJ-901', 'j:PROJ-902', 'j:PROJ-903'].every(id => state().rows.includes(id)), !!jira && durs(jira).length, sec('t:Ask') === below, durs(below), durs(list), listCalls.length],
          [true, 0, true, [], [], 0]);
        type('proj-12');
        endAll();
        moveTo('t:PROJ-124');
        const before2 = listCalls.length;
        key('Tab');
        const drilled = [state().levels, listCalls.length > before2, own().length > 0];
        endAll();
        key('ArrowLeft');
        const back = [state().levels, listCalls.length > before2 + 1];
        endAll();
        M.list = realList;
        check('r17 perf #9: a deliberate move still animates: Tab into a row\'s actions and back out move the list', [drilled, back], [[['top', 'actions'], true, true], [['top'], true]]);
        endAll();
        CB.motion.reduced(true);
        type('');
        check('MO-chrome-8: under reduced motion the same typing only changes', [own().length, ids().length], [0, before]);
      } finally { CB.motion.reduced(null); }
      key('Escape');
      endAll();
      await sleep(30);
    }
    await closeFades('closing ⌘K fades a still copy of it and its scrim out; ⌘K is gone at once', async () => { document.activeElement.blur(); cmdK(document.body); await sleep(30); }, () => key('Escape'), '.modal.pal', '.pal');
    check('the page threw no error', ERRORS, []);
  }

  // phoneMain is the iframe's part: the palette opened at 390 px and measured
  async function phoneMain() {
    cmdK(document.body);
    await sleep(50);
    const m = document.querySelector('.modal.pal').getBoundingClientRect();
    const rows = [...document.querySelectorAll('.pal-row:not(.pal-message)')];
    const shown = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
    parent.postMessage({ phone: {
      left: Math.round(m.left), right: Math.round(innerWidth - m.right),
      rowsTall: rows.length > 0 && rows.every(r => r.getBoundingClientRect().height >= 44),
      sideways: document.documentElement.scrollWidth > innerWidth || document.querySelector('.pal-list').scrollWidth > document.querySelector('.pal-list').clientWidth,
      keysShown: shown(document.querySelector('.pal-foot')) || shown(document.querySelector('.pal-kbd')),
      close: shown(document.querySelector('.pal-x')),
    } }, '*');
  }

  addEventListener('DOMContentLoaded', async () => {
    if (PHONE) { await phoneMain(); return; }
    try { await main(); } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
