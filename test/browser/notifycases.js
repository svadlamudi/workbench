// notifycases.js: the browser test of CB.notify (notify.js) in notify.html's tabs: each kind's pill,
// words and lifetime; a hold going out at 0, taken back by Undo or ⌘Z (not from a field), paused by
// the pointer (30 s at most); the stack of three and "N more"; the bar stepping aside for the bell;
// reduced motion; the live regions read once; and with the activity store (notifyfake.js) a hold
// seen in a second tab, surviving a reload and a closed tab, and cancelled by a restart.
(async () => {
  const OUT = { cases: [] };
  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  const check = (label, got, want) => { OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want }); write(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await sleep(20); } return true; };
  window.REQS = [];
  const BASE = new URL('../../web/', location.href).href;
  const TABDOC = `<!doctype html><html lang="en"><head><meta charset="utf-8"><base href="${BASE}"><link rel="stylesheet" href="shell.css"><link rel="stylesheet" href="app.css"></head>
<body style="margin:0"><div id="statusbar" style="position:fixed;left:0;right:0;bottom:0;height:22px"></div><input id="field" aria-label="A field"><button id="btn">A button</button>
<script src="../test/browser/notifyframe.js"><\/script><script src="notifyutil.js"><\/script><script src="notifylocal.js"><\/script><script src="notify.js"><\/script></body></html>`;
  const ERRORS = [];
  async function tab(id, server) {
    const f = document.createElement('iframe');
    f.id = id;
    if (server) f.dataset.server = '1';
    document.body.appendChild(f);
    f.srcdoc = TABDOC;
    if (!await until(() => f.contentWindow && f.contentWindow.CB && f.contentWindow.CB.notify && f.contentWindow.document.readyState === 'complete')) throw new Error(`tab ${id} did not load: CB ${!!(f.contentWindow && f.contentWindow.CB)}, notify ${!!(f.contentWindow && f.contentWindow.CB && f.contentWindow.CB.notify)}`);
    f.contentWindow.addEventListener('error', e => ERRORS.push(id + ': ' + e.message));
    return f.contentWindow;
  }
  const pills = w => [...w.document.querySelectorAll('#toast > .nb:not(.nb-gone)')].map(el => {
    const dg = el.querySelector('.dg'), kbd = el.querySelector('.nb-undo kbd');
    return { kind: el.dataset.kind, key: (el.querySelector('.nk') || {}).textContent || '', text: el.querySelector('.nb-t').textContent,
      mark: el.querySelector('.mk') ? el.querySelector('.mk').className.replace('mk ', '') : el.querySelector('.rg') ? 'ring' : '', secs: dg ? +dg.textContent : null,
      buttons: [...el.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.childNodes[0].textContent.trim()), kbd: kbd ? kbd.textContent : '' };
  });
  const words = w => pills(w).map(p => p.text);
  const click = (w, text, label) => { const el = [...w.document.querySelectorAll('#toast > .nb')].find(e => e.querySelector('.nb-t').textContent === text); const b = el && [...el.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') || x.childNodes[0].textContent.trim()) === label); if (b) b.click(); return !!b; };
  const key = (w, target) => target.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: /Mac/.test(w.navigator.platform), ctrlKey: !/Mac/.test(w.navigator.platform), bubbles: true, cancelable: true }));
  // heard lists what a live region said, from now on
  const heard = (w, id) => { const out = [], el = w.document.getElementById(id); new w.MutationObserver(() => { if (el.textContent) out.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true }); return out; };

  try {
    const PART = document.body.dataset.part; // one: a tab on the stand-in; tabs: tabs of one store
    if (PART === 'one') {
    // ---------------------------------------------------------------- one tab, no store: the stand-in
    const L = await tab('L', false), N = L.CB.notify;
    check('notify: CB.notify has its five kinds, toast() is say, and the two live regions are made at boot',
      [['hold', 'undo', 'result', 'fail', 'say'].map(k => typeof N[k]), L.document.getElementById('notifyPolite').getAttribute('aria-live'), L.document.getElementById('notifyAssertive').getAttribute('aria-live'), typeof L.toastAction, typeof L.CB.toast],
      [['function', 'function', 'function', 'function', 'function'], 'polite', 'assertive', 'undefined', 'undefined']);

    // say
    const saidP = heard(L, 'notifyPolite');
    L.toast('Copied the path');
    await until(() => saidP.length);
    const said = pills(L);
    await until(() => !pills(L).length, 6000);
    check('say: one plain pill, no mark, no button, read politely once, gone in 2.5 s', [said, saidP, pills(L)],
      [[{ kind: 'say', key: '', text: 'Copied the path', mark: '', secs: null, buttons: [], kbd: '' }], ['Copied the path'], []]);
    L.toast('Text size 12'); L.toast('Text size 18'); L.toast('Text size 13');
    check('say: a passing word takes the place of the one before, never a stack of them', words(L), ['Text size 13']);
    await until(() => !pills(L).length, 6000);
    L.toast('Cannot open x: path must be absolute');
    await sleep(3000);
    check('toast() handed words that say something did not work is a fail: the red square, and it stays', pills(L).map(p => [p.kind, p.mark, p.text]), [['fail', 'fail', 'Cannot open x: path must be absolute']]);
    click(L, 'Cannot open x: path must be absolute', 'Dismiss');
    await sleep(50);

    // hold: goes out at 0
    const holdP = heard(L, 'notifyPolite');
    let t0 = Date.now();
    const sent = N.hold({ key: 'PROJ-12', text: 'Sending round 2 to the agent', done: 'Sent round 2 to the agent', undone: 'round 2 is still yours', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 2 } } });
    await until(() => pills(L).length);
    const counting = pills(L);
    await sleep(2050); // off the ticker's 100 ms steps: on one, the page's timer may run before the tick due with it
    const at2 = [pills(L)[0].secs, REQS.length];
    const out = await sent;
    const tookMs = Date.now() - t0;
    const doneSaid = pills(L);
    await until(() => holdP.filter(s => /round 2/.test(s)).length >= 2, 1000); // the region is emptied, then filled 30 ms on
    check('hold: the ring with its second, the key, the words, Undo with ⌘Z; nothing sent before 0; at 0 one request, then ✓ and the done words; the promise answers done',
      [counting, at2, tookMs >= 4900 && tookMs < 6500, REQS.map(r => [r.method, r.url, r.body]), doneSaid.map(p => [p.mark, p.text]), out.state, out.answer && out.answer.status],
      [[{ kind: 'hold', key: 'PROJ-12', text: 'Sending round 2 to the agent', mark: 'ring', secs: 5, buttons: ['Undo'], kbd: /Mac/.test(L.navigator.platform) ? '⌘Z' : 'Ctrl+Z' }], [3, 0], true,
        [['POST', '/api/rounds/send', { round: 2 }]], [['done', 'Sent round 2 to the agent']], 'done', 200]);
    check('hold: the polite region reads it once with its seconds and the key that undoes it, then its end; never per second',
      holdP.filter(s => /round 2/.test(s)), [`PROJ-12: Sending round 2 to the agent, in 5 seconds. Undo: ${/Mac/.test(L.navigator.platform) ? 'Command' : 'Control'} Z`, 'PROJ-12: Sent round 2 to the agent']);
    await until(() => !pills(L).length, 4000);

    // hold: Undo
    REQS.length = 0;
    const kept = N.hold({ key: 'PROJ-12', text: 'Sending round 3 to the agent', done: 'Sent round 3', undone: 'round 3 is still yours', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 3 } } });
    await until(() => pills(L).length);
    await sleep(1000);
    click(L, 'Sending round 3 to the agent', 'Undo');
    const undoneOut = await kept;
    await sleep(6000);
    check('hold: Undo sends nothing, says "Not sent" with what stays yours, and the promise answers undone',
      [undoneOut.state, REQS.length, words(L)], ['undone', 0, []]);

    // ⌘Z: not from a field, then from the page
    const z = N.hold({ key: 'PROJ-4', text: 'Sending the review', done: 'Sent the review', commit: { method: 'POST', url: '/api/review/send', body: {} } });
    await until(() => pills(L).length);
    L.document.getElementById('field').focus();
    key(L, L.document.getElementById('field'));
    await sleep(200);
    const inField = [words(L), pills(L)[0].kbd];
    L.document.getElementById('btn').focus();
    key(L, L.document.getElementById('btn'));
    const zOut = await z;
    check('⌘Z: from a field it stays the field\'s (the pill shows no key then); from the page it takes back the newest hold',
      [inField, zOut.state, REQS.length], [[['Sending the review'], ''], 'undone', 0]);
    await until(() => !pills(L).length, 4000);

    // undo: the way back runs on Undo
    N.undo({ key: 'PROJ-9', text: 'Archived', undone: 'Restored PROJ-9', undo: { method: 'POST', url: '/api/tickets/unarchive', body: { key: 'PROJ-9' } } });
    await until(() => pills(L).length);
    const undoPill = pills(L);
    click(L, 'Archived', 'Undo');
    await until(() => REQS.length);
    await until(() => words(L)[0] === 'Restored PROJ-9', 2000);
    check('undo: done already, the ring and Undo for 5 s; Undo runs its way back and says what it restored',
      [undoPill.map(p => [p.kind, p.key, p.mark, p.buttons]), REQS.map(r => [r.url, r.body]), pills(L).map(p => [p.mark, p.text])],
      [[['undo', 'PROJ-9', 'ring', ['Undo']]], [['/api/tickets/unarchive', { key: 'PROJ-9' }]], [['undone', 'Restored PROJ-9']]]);
    await until(() => !pills(L).length, 4000);
    REQS.length = 0;
    N.undo({ key: 'PROJ-9', text: 'Archived', undone: 'Restored PROJ-9', undo: { method: 'POST', url: '/api/tickets/unarchive', body: {} } });
    await sleep(5600);
    check('undo: after its 5 s it leaves, and ⌘Z then takes nothing back', [words(L), (key(L, L.document.body), REQS.length)], [[], 0]);

    // undo of a view setting: a function, this tab only
    let back = 0;
    N.undo({ text: 'Showing this workspace\'s tasks', undone: 'Showing every task', undo: () => back++ });
    await until(() => pills(L).length);
    key(L, L.document.body);
    await sleep(100);
    check('undo with a function (a view setting): a pill with Undo, and ⌘Z runs it', [back, words(L)], [1, ['Showing every task']]);
    await until(() => !pills(L).length, 4000);
    // one that answers false did not undo (a dialog kept aside while another shows): its pill says
    // nothing of being back, the failure it raised says why
    N.undo({ text: 'Closed the dialog', undone: 'It is back as you left it', undo: () => { N.fail({ text: 'Not brought back: another dialog is open' }); return false; } });
    await until(() => pills(L).length);
    key(L, L.document.body);
    await sleep(100);
    check('undo with a function that answers false: no word of being back, only its failure', words(L), ['Not brought back: another dialog is open']);
    click(L, 'Not brought back: another dialog is open', 'Dismiss');
    await until(() => !pills(L).length, 4000);

    // result
    let opened = 0;
    N.result({ key: 'PROJ-12', text: 'Pushed api, web: CI runs again', go: { label: 'Open PRs', run: () => opened++ } });
    await until(() => pills(L).length);
    const res = pills(L), resRec = L.CB.notify._store().all()[0];
    click(L, 'Pushed api, web: CI runs again', 'Open PRs');
    check('result: ✓, the words, its Open and ✕; Open runs and the pill leaves; its record is born seen',
      [res, opened, words(L), [resRec.kind, resRec.seen]],
      [[{ kind: 'result', key: 'PROJ-12', text: 'Pushed api, web: CI runs again', mark: 'done', secs: null, buttons: ['Open PRs', 'Dismiss'], kbd: '' }], 1, [], ['result', true]]);
    N.result({ text: 'Refreshed the Board' });
    await until(() => pills(L).length);
    await sleep(5800);
    check('result: leaves by itself after 5 s', words(L), []);
    N.result({ text: 'Sent the PR feedback', auto: true });
    await sleep(200);
    check('result auto: no pill, a record only', [words(L), L.CB.notify._store().all()[0].auto], [[], true]);

    // fail
    REQS.length = 0;
    const failA = heard(L, 'notifyAssertive');
    N.fail({ key: 'PROJ-8', text: 'Not cleaned: a terminal is at work in its workspace', done: 'Cleaned up PROJ-8', retry: { method: 'POST', url: '/api/tickets/clean', body: { key: 'PROJ-8' } } });
    await until(() => pills(L).length);
    const failed = pills(L);
    let copied = '';
    Object.defineProperty(L.navigator, 'clipboard', { value: { writeText: async t => { copied = t; } }, configurable: true });
    N.fail({ key: 'PROJ-3', text: 'Cannot open x: path must be absolute', also: 'open x: ENOENT' });
    await until(() => pills(L).length === 2);
    click(L, 'Cannot open x: path must be absolute', 'Copy');
    await sleep(50);
    const copyWords = [copied, pills(L).find(p => p.key === 'PROJ-3').buttons];
    click(L, 'Cannot open x: path must be absolute', 'Dismiss');
    await sleep(50);
    check('fail: Copy copies the key, the words and the raw failure below them, and says Copied; ✕ dismisses it alone',
      [copyWords, words(L)], [['PROJ-3: Cannot open x: path must be absolute\nopen x: ENOENT', ['Copied', 'Dismiss']], ['Not cleaned: a terminal is at work in its workspace']]);
    await sleep(9000);
    const stays = words(L);
    // Try again never ends in silence (CONTRACT 7): the pill stays, its button at work, while the
    // request is out; done, it goes and the site's done words pass ("Done" without them); refused
    // again, it stays saying why this time, with Try again
    const pillEl = text => [...L.document.querySelectorAll('#toast > .nb:not(.nb-gone)')].find(e => e.querySelector('.nb-t').textContent === text);
    const atWork = text => { const btn = pillEl(text) && pillEl(text).querySelector('[data-nb="retry"]'); return btn ? [btn.disabled, btn.getAttribute('aria-busy'), !!btn.querySelector('.ld-spin')] : null; };
    click(L, 'Not cleaned: a terminal is at work in its workspace', 'Try again');
    const busy = atWork('Not cleaned: a terminal is at work in its workspace');
    await until(() => REQS.length);
    await until(() => !words(L).includes('Not cleaned: a terminal is at work in its workspace'), 3000);
    const passed = words(L);
    check('fail: the red square, Try again, Copy and ✕; read at once (assertive); it stays until acted on; Try again keeps it, its button at work, while its retry is out; done, it goes, its done words pass, the failure gone from the list',
      [failed, failA, stays, busy, REQS.map(r => r.url), passed, L.CB.notify._store().all().some(r => r.kind === 'fail' && r.key === 'PROJ-8')],
      [[{ kind: 'fail', key: 'PROJ-8', text: 'Not cleaned: a terminal is at work in its workspace', mark: 'fail', secs: null, buttons: ['Try again', 'Copy', 'Dismiss'], kbd: '' }],
        ['PROJ-8: Not cleaned: a terminal is at work in its workspace', 'PROJ-3: Cannot open x: path must be absolute'], ['Not cleaned: a terminal is at work in its workspace'], [true, 'true', true], ['/api/tickets/clean'], ['Cleaned up PROJ-8'], false]);
    await until(() => !words(L).length, 4000);
    // w133h: ✕ on a note that can neither run again nor go anywhere is reading it: it is seen and holds
    // the bell's number up no more. A failure with a Try again or a go stays new when dismissed
    // (pinned in the bell's Failed), and a pill its page closes leaves its note new. (A Try again pressed
    // is acting on it: the retry above marks its record seen as it always has)
    const rec = text => L.CB.notify._store().all().find(r => r.text === text);
    N.fail({ key: 'PROJ-4', text: 'Could not move the card', go: { label: 'Show on Board', view: 'board' } });
    N.fail({ key: 'PROJ-5', text: 'Could not save the note', retry: { method: 'POST', url: '/api/notes/save', body: { key: 'PROJ-5' } } });
    const closed = N.fail({ text: 'Could not copy the path' });
    await until(() => words(L).length === 3);
    click(L, 'Could not move the card', 'Dismiss');
    click(L, 'Could not save the note', 'Dismiss');
    closed.close();
    // ✕ in the same task as the fail, before make's answer comes back to the pill: seen once it does
    N.fail({ text: 'Could not paste the link' });
    const unmade = click(L, 'Could not paste the link', 'Dismiss');
    await until(() => !words(L).length && rec('Could not paste the link') && rec('Could not paste the link').seen, 3000);
    check('fail: ✕ on a note with no Try again and nowhere to go marks it seen, its record made yet or not; dismissed with a go or a Try again, or closed by its page, a note stays new',
      [unmade, ...['Cannot open x: path must be absolute', 'Could not paste the link', 'Could not move the card', 'Could not save the note', 'Could not copy the path'].map(t => rec(t) && rec(t).seen)], [true, true, true, false, false, false]);
    REQS.length = 0;
    N.fail({ key: 'PROJ-8', text: 'Not reopened', retry: { method: 'POST', url: '/api/tickets/reopen', body: { key: 'PROJ-8', fail: 'the board is locked' } } });
    await until(() => words(L).includes('Not reopened'));
    click(L, 'Not reopened', 'Try again');
    await until(() => REQS.length);
    await until(() => !(atWork('Not reopened') || [])[0], 3000);
    const again = pillEl('Not reopened');
    check('refused again, the pill stays saying why this time, with Try again, its button no longer at work',
      [again && again.querySelector('.nb-w small') && again.querySelector('.nb-w small').textContent, atWork('Not reopened'), pills(L).find(p => p.text === 'Not reopened').buttons],
      ['the board is locked', [false, null, false], ['Try again', 'Copy', 'Dismiss']]);
    click(L, 'Not reopened', 'Dismiss');
    REQS.length = 0;
    N.fail({ key: 'PROJ-8', text: 'Not marked ready', retry: { method: 'POST', url: '/api/tickets/ready', body: { key: 'PROJ-8' } } });
    await until(() => words(L).includes('Not marked ready'));
    click(L, 'Not marked ready', 'Try again');
    await until(() => !words(L).includes('Not marked ready'), 3000);
    check('done with no done words given, "Done" passes', words(L), ['Done']);
    await until(() => !words(L).length, 4000);
    // a function retry is this tab's only: its record offers no retry (can.retry false) and keeps its go
    let ranFn = 0;
    const fnFail = N.fail({ key: 'PROJ-6', text: 'Could not read the changes of web', retry: () => { ranFn++; }, go: { label: 'Open web', view: 'workspace', args: { path: '/w' } } });
    await until(() => L.CB.notify._store().all().some(r => r.key === 'PROJ-6'));
    const fnRec = L.CB.notify._store().all().find(r => r.key === 'PROJ-6');
    check('fail with a function retry: Try again on this tab\'s pill; its record says can.retry false and keeps its Open (go) for the list',
      [pills(L).find(p => p.key === 'PROJ-6').buttons, !!(fnRec.can && fnRec.can.retry), fnRec.go], [['Open web', 'Try again', 'Copy', 'Dismiss'], false, { label: 'Open web', view: 'workspace', args: { path: '/w' } }]);
    click(L, 'Could not read the changes of web', 'Try again');
    check('its Try again runs the function here, the pill goes, gone says retry', [ranFn, await fnFail.gone, words(L).includes('Could not read the changes of web')], [1, 'retry', false]);
    // close() takes the pill down and nothing else: the record stays new
    const closing = N.fail({ key: 'PROJ-7', text: 'A new walkthrough was not written', retry: () => {} });
    await until(() => L.CB.notify._store().all().some(r => r.key === 'PROJ-7'));
    closing.close();
    check('fail close(): the pill goes, its record stays new (unseen)', [words(L).includes('A new walkthrough was not written'), L.CB.notify._store().all().find(r => r.key === 'PROJ-7').seen, await closing.gone], [false, false, 'close']);
    // forget(): a failure put right by another path: the pill goes and its record is forgotten, at
    // once or (called before the record exists) once it does
    const putRight = N.fail({ key: 'PROJ-11', text: 'Reword failed: the agent did not answer', retry: () => {} });
    await until(() => L.CB.notify._store().all().some(r => r.key === 'PROJ-11'));
    putRight.forget();
    const early = N.fail({ key: 'PROJ-13', text: 'Not written: the walkthrough timed out' });
    early.forget();
    await sleep(100);
    check('fail forget(): the pill goes and its record is forgotten, also when called before the record exists',
      [words(L).filter(w => /^(Reword failed|Not written)/.test(w)), L.CB.notify._store().all().filter(r => r.key === 'PROJ-11' || r.key === 'PROJ-13').length, await putRight.gone], [[], 0, 'close']);

    // three at most, then N more, which opens the bell
    const four = [1, 2, 3, 4].map(i => N.hold({ key: 'PROJ-' + i, text: 'Sending ' + i, done: 'Sent ' + i, commit: { method: 'POST', url: '/api/x', body: {} } }));
    await until(() => pills(L).length === 3);
    const more = L.document.querySelector('#toast > .nb-more');
    const stack = [words(L), more && more.textContent, more && more.previousElementSibling === null];
    more.click();
    check('stack: three at most, newest lowest, then "1 more" above them, which opens the bell', [stack, L.CB.bell.opened], [[['Sending 2', 'Sending 3', 'Sending 4'], '1 more', true], 1]);
    // the bell open: the bar steps aside; closed, it comes back
    L.CB.emit('bell', { open: true });
    await sleep(50);
    const aside = [L.document.getElementById('toast').classList.contains('hidden'), words(L)];
    L.CB.emit('bell', { open: false });
    await sleep(50);
    check('bell: while its list is open the bar steps aside (its Pending rows are the Undo), and comes back as it closes', [aside, words(L).length], [[true, []], 3]);
    for (let i = 0; i < 4; i++) { key(L, L.document.body); await sleep(30); }
    check('⌘Z four times takes back the four, newest first', (await Promise.all(four)).map(o => o.state), ['undone', 'undone', 'undone', 'undone']);
    await until(() => !pills(L).length, 4000);

    // the pointer rests: pause, 30 s at most
    REQS.length = 0;
    const rest = N.hold({ key: 'PROJ-5', text: 'Sending a follow-up', done: 'Sent a follow-up', commit: { method: 'POST', url: '/api/follow', body: {} } });
    await until(() => pills(L).length);
    const el5 = () => L.document.querySelector('#toast > .nb');
    el5().dispatchEvent(new L.PointerEvent('pointerenter', { bubbles: false }));
    await sleep(100);
    const paused = [L.CB.notify._store().all()[0].hold.paused, el5().classList.contains('paused')];
    await sleep(8000);
    const stillHeld = [REQS.length, words(L)];
    el5().dispatchEvent(new L.PointerEvent('pointerleave', { bubbles: false }));
    const restOut = await rest;
    check('pause: the pointer resting on a hold stops its clock (marked paused); leaving starts it again, and it goes out',
      [paused, stillHeld, restOut.state, REQS.length], [[true, true], [0, ['Sending a follow-up']], 'done', 1]);
    await until(() => !pills(L).length, 4000);
    REQS.length = 0;
    t0 = Date.now();
    const capped = N.hold({ key: 'PROJ-5', text: 'Sending another', done: 'Sent another', commit: { method: 'POST', url: '/api/follow', body: {} } });
    await until(() => pills(L).length);
    el5().dispatchEvent(new L.PointerEvent('pointerenter', { bubbles: false }));
    const capOut = await capped;
    const capMs = Date.now() - t0;
    check('pause: 30 s at most, then it goes out though the pointer stays', [capOut.state, capMs >= 34000 && capMs < 37000, REQS.length], ['done', true, 1]);
    await until(() => !pills(L).length, 4000);

    // reduced motion: no drain; the second steps as text
    L.CB.motion = { reduced: () => true };
    const still = N.hold({ text: 'Sending quietly', done: 'Sent quietly', commit: { method: 'POST', url: '/api/q', body: {} } });
    await until(() => pills(L).length);
    await sleep(2100);
    const nb = L.document.querySelector('#toast > .nb');
    check('reduced motion: the ring does not drain, its second steps as text', [nb.style.getPropertyValue('--nb-left'), pills(L)[0].secs], ['1', 3]);
    key(L, L.document.body);
    await still;
    delete L.CB.motion;
    await until(() => !pills(L).length, 4000);

    }
    if (PART === 'tabs') {
    // ---------------------------------------------------------------- tabs of one store
    const A = await tab('A', true), B = await tab('B', true);
    const sentA = A.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 4 to the agent', done: 'Sent round 4', undone: 'round 4 is still yours', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 4 } } });
    await until(() => pills(A).length && pills(B).length);
    await sleep(1050); // off the ticker's steps, as above
    // each tab's ticker steps every 100 ms from when its bar drew, and B's drew once its read of the
    // list came in: the second they show is compared once both have stepped past the same instant
    await until(() => pills(A)[0].secs === pills(B)[0].secs, 300);
    const both = [pills(A).map(p => [p.key, p.text, p.secs]), pills(B).map(p => [p.key, p.text, p.secs])];
    const untils = [A.CB.activity.all()[0].until, B.CB.activity.all()[0].until];
    click(B, 'Sending round 4 to the agent', 'Undo');
    const sentAOut = await sentA;
    await sleep(300);
    check('two tabs: a hold made in one shows in the other on the same clock; Undo there takes it back for both, nothing sent',
      [both, untils[0] === untils[1], sentAOut.state, FAKE.SENT.length, words(A), words(B)],
      [[[['PROJ-12', 'Sending round 4 to the agent', 4]], [['PROJ-12', 'Sending round 4 to the agent', 4]]], true, 'undone', 0, [], ['Not sent']]);
    await until(() => !pills(B).length, 4000);

    // the same, with B hearing of it 150 ms late (its read slow): its bar draws later, on the same clock
    FAKE.state.quiet = true;
    const lateA = A.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 8 to the agent', done: 'Sent round 8', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 8 } } });
    await until(() => pills(A).length);
    await sleep(150);
    FAKE.state.quiet = false;
    B.CB.activity.refresh();
    await until(() => pills(B).length);
    await sleep(1050);
    await until(() => pills(A)[0].secs === pills(B)[0].secs, 300);
    const late = [pills(A)[0].secs, pills(B)[0].secs, A.CB.activity.all()[0].until === B.CB.activity.all()[0].until];
    click(A, 'Sending round 8 to the agent', 'Undo');
    check('a tab that heard late shows the same second on the same until', [late[0] === late[1], late[0] >= 3 && late[0] <= 4, late[2], (await lateA).state], [true, true, true, 'undone']);
    await until(() => !pills(A).length && !pills(B).length, 4000);

    // a hold past its until that the store has not yet said went out (its read comes 300 ms after):
    // it stays on the bar at 0, and goes once the store says how it went
    FAKE.state.quiet = true;
    const overdue = A.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 11 to the agent', done: 'Sent round 11', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 11 } } });
    await until(() => pills(A).length);
    const od = FAKE.records[FAKE.records.length - 1];
    od.until = FAKE.now() - 1;
    FAKE.state.quiet = false;
    FAKE.changed();
    await sleep(400);
    const atZero = [pills(A).map(p => [p.text, p.secs]), pills(B).map(p => [p.text, p.secs]), ERRORS.length];
    await FAKE.goOutNow(od.id);
    const odOut = await overdue;
    check('a hold past its until stays on the bar at 0 until the store says it went out, then says so; no tab throws',
      [atZero, odOut.state], [[[['Sending round 11 to the agent', 0]], [['Sending round 11 to the agent', 0]], 0], 'done']);
    await until(() => !pills(A).length && !pills(B).length, 4000);
    FAKE.SENT.length = 0;

    // the pointer resting on it in one tab pauses it in every tab
    A.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 9 to the agent', done: 'Sent round 9', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 9 } } });
    await until(() => pills(A).length && pills(B).length);
    A.document.querySelector('#toast > .nb').dispatchEvent(new A.PointerEvent('pointerenter', { bubbles: false }));
    await sleep(100);
    const pausedB = [B.document.querySelector('#toast > .nb').classList.contains('paused'), pills(B)[0].secs];
    await sleep(6000);
    check('pause: the pointer resting on a hold in one tab shows it paused in the other, its second still', [pausedB, pills(B)[0].secs === pausedB[1], FAKE.SENT.length], [[true, pausedB[1]], true, 0]);
    A.document.querySelector('#toast > .nb').dispatchEvent(new A.PointerEvent('pointerleave', { bubbles: false }));
    key(A, A.document.body);
    await until(() => !pills(A).some(p => p.mark === 'ring') && !pills(B).some(p => p.mark === 'ring'), 4000);
    await until(() => !pills(B).length, 4000);

    // Undo racing the send: it went out first, the tabs not told yet; the Undo hears 409 with the record
    const raced = B.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 10 to the agent', done: 'Sent round 10 to the agent', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 10 } } });
    await until(() => pills(B).length);
    FAKE.state.quiet = true;
    FAKE.goOutNow(FAKE.records[FAKE.records.length - 1].id);
    click(B, 'Sending round 10 to the agent', 'Undo');
    const racedOut = await raced;
    await sleep(100);
    const racedWords = words(B);
    FAKE.state.quiet = false;
    check('race: an Undo that loses to the send hears 409 and says it went out; the hold answers done, said once',
      [racedOut.state, FAKE.SENT.length, racedWords.sort()], ['done', 1, ['Sent round 10 to the agent', 'Too late to undo: it went out']]);
    FAKE.SENT.length = 0;
    await until(() => !pills(A).length && !pills(B).length, 4000);

    // a reload mid-hold: the bar comes back on the server's clock, and it goes out at 0
    A.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 5 to the agent', done: 'Sent round 5 to the agent', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 5 } } });
    await until(() => pills(A).length);
    await sleep(2000);
    const frameA = document.getElementById('A');
    frameA.srcdoc = TABDOC + ' '; // a reload: a new document in the same tab
    await sleep(100);
    await until(() => frameA.contentWindow.CB && frameA.contentWindow.CB.notify && frameA.contentWindow.document.readyState === 'complete');
    const A2 = frameA.contentWindow;
    await until(() => pills(A2).length);
    const afterReload = pills(A2).map(p => [p.text, p.secs <= 3 && p.secs >= 2]);
    await until(() => FAKE.SENT.length === 1, 5000);
    await until(() => words(A2)[0] === 'Sent round 5 to the agent', 2000);
    const rec5 = FAKE.records.find(r => r.text === 'Sent round 5 to the agent');
    check('reload: the hold survives it, its ring on the server\'s clock; it goes out at 0, said in the reloaded tab, which marks it seen',
      [afterReload, FAKE.SENT.map(s => s.body), words(A2), rec5 && rec5.seen], [[['Sending round 5 to the agent', true]], [{ round: 5 }], ['Sent round 5 to the agent'], true]);
    await until(() => !pills(A2).length && !pills(B).length, 4000);

    // the tab that made it closes: it still goes out
    B.CB.notify.hold({ key: 'PROJ-7', text: 'Sending the answer', done: 'Sent the answer', commit: { method: 'POST', url: '/api/asks/answer', body: { id: 'k1' } } });
    await until(() => pills(B).length);
    document.getElementById('B').remove();
    await until(() => FAKE.SENT.length === 2, 7000);
    check('a closed tab: the hold still goes out at 0', FAKE.SENT.map(s => s.url), ['/api/rounds/send', '/api/asks/answer']);
    await until(() => !pills(A2).length, 4000);

    // a restart cancels every hold held, and says so in every tab with Send again
    A2.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 6 to the agent', done: 'Sent round 6', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 6 } } });
    await until(() => pills(A2).length);
    FAKE.restart();
    await sleep(200);
    const restarted = pills(A2);
    await sleep(6000);
    check('restart: never sent late; "Not sent: Workbench restarted" with Send again, in the tab, unseen, and it stays',
      [restarted.map(p => [p.kind, p.key, p.text, p.mark, p.buttons]), FAKE.SENT.length, words(A2), FAKE.records.find(r => r.text === 'Not sent: Workbench restarted').seen],
      [[['fail', 'PROJ-12', 'Not sent: Workbench restarted', 'fail', ['Send again', 'Copy', 'Dismiss']]], 2, ['Not sent: Workbench restarted'], false]);
    click(A2, 'Not sent: Workbench restarted', 'Send again');
    await until(() => pills(A2).some(p => p.mark === 'ring'));
    check('restart: Send again holds it anew', pills(A2).map(p => [p.key, p.mark]), [['PROJ-12', 'ring']]);
    key(A2, A2.document.body);
    await until(() => !pills(A2).length, 4000);

    // hides and keep go to the store as they are (the bell's Clear all)
    A2.CB.notify.hold({ text: 'Clearing 9 notifications', done: 'Cleared 9 notifications', hides: ['a0001', 'a0002'], keep: false, commit: { method: 'POST', url: '/api/activity/forget', body: { ids: ['a0001', 'a0002'] } } });
    await until(() => FAKE.records.some(r => r.text === 'Clearing 9 notifications'));
    const clear = FAKE.records.find(r => r.text === 'Clearing 9 notifications');
    check('hold: hides and keep reach the store as they are', [clear.hold.hides, clear.hold.keep], [['a0001', 'a0002'], false]);
    key(A2, A2.document.body);
    await until(() => !pills(A2).length, 4000);

    // a commit the server would refuse (no write, a hold of a hold, over 256 KiB) is refused here as
    // there, 400 or 413: the hold ends failed, saying why, nothing held or sent
    const before = FAKE.records.length;
    const refusals = [];
    for (const commit of [{ method: 'GET', url: '/api/rounds' }, { method: 'POST', url: '/api/activity/holds' }, { method: 'POST', url: '/rounds/send' },
      { method: 'POST', url: '/api/rounds/../send' }, { method: 'POST', url: '/api/rounds/send', body: { text: 'x'.repeat(256 << 10) } }]) {
      refusals.push((await A2.CB.notify.hold({ text: 'Sending a bad one', commit })).state);
    }
    const why = FAKE.takeRefused().map(x => [x.status, x.why]);
    check('a commit the server refuses is refused by the fake too, the hold failed and nothing kept or sent',
      [refusals, why, FAKE.records.slice(before).filter(r => r.kind === 'hold').length, document.documentElement.dataset.refused || ''],
      [['failed', 'failed', 'failed', 'failed', 'failed'], [[400, '"GET" is not a write'], [400, 'a hold cannot hold a hold'], [400, '"/rounds/send" is not under /api/'],
        [400, '"/api/rounds/../send" is not under /api/'], [413, 'the request body is over 256 KiB']], 0, '']);
    await until(() => words(A2).every(w => /^Not sent: /.test(w)), 2000);
    check('each says why it was not sent', words(A2).slice(-2), ['Not sent: "/api/rounds/../send" is not under /api/', 'Not sent: the request body is over 256 KiB']);
    for (const p of pills(A2)) click(A2, p.text, 'Dismiss');
    await until(() => !pills(A2).length, 4000);

    // Workbench down at the POST that makes a hold: the hold ends failed at once with a pill saying
    // so, nothing is left counting on the bar or in the store, and the request was never sent
    FAKE.state.down = true;
    const kept = FAKE.records.length;
    const down = await A2.CB.notify.hold({ key: 'PROJ-12', text: 'Sending round 12 to the agent', done: 'Sent round 12', commit: { method: 'POST', url: '/api/rounds/send', body: { round: 12 } } });
    FAKE.state.down = false;
    const downPill = () => pills(A2).filter(p => /round 12|didn't answer/.test(p.text)).map(p => [p.kind, p.key, p.text, p.mark]);
    await until(() => downPill().length > 0, 2000);
    check('Workbench down at the hold\'s POST: it fails at once, saying so plainly, with Try again, no hold left counting and nothing sent',
      [down.state, downPill(), FAKE.records.slice(kept).filter(r => r.kind === 'hold').length, FAKE.SENT.filter(s => s.body && s.body.round === 12).length],
      ['failed', [['fail', 'PROJ-12', "Not sent: Workbench didn't answer", 'fail']], 0, 0]);
    check('its pill says what was not sent and offers Try again', pills(A2).filter(p => /didn't answer/.test(p.text)).map(p => p.buttons), [['Try again', 'Copy', 'Dismiss']]);
    click(A2, "Not sent: Workbench didn't answer", 'Try again');
    await until(() => FAKE.records.slice(kept).some(r => r.kind === 'hold' && r.text === 'Sending round 12 to the agent'), 3000);
    check('Try again, Workbench back, holds it anew', FAKE.records.slice(kept).filter(r => r.kind === 'hold' && r.state === 'held').map(r => r.text), ['Sending round 12 to the agent']);
    key(A2, A2.document.body);
    await until(() => !pills(A2).some(p => p.mark === 'ring'), 4000);
    for (const p of pills(A2)) if (p.kind === 'fail') click(A2, p.text, 'Dismiss');
    await until(() => !pills(A2).length, 4000);

    // a hold's failed leads its failure's line: the store's record carries it
    const leadAt = FAKE.records.length;
    A2.CB.notify.hold({ key: 'PROJ-12', text: 'Archiving PROJ-12', done: 'Archived PROJ-12', failed: 'Not archived', commit: { method: 'POST', url: '/api/tickets/archive', body: { key: 'PROJ-12' } } });
    await until(() => FAKE.records.length > leadAt, 3000);
    FAKE.restart();
    await until(() => pills(A2).some(p => p.kind === 'fail'), 3000);
    check('a hold\'s failed leads its failure\'s line', [(FAKE.records[leadAt] || {}).text, pills(A2).filter(p => p.kind === 'fail').map(p => p.text)],
      ['Not archived: Workbench restarted', ['Not archived: Workbench restarted']]);
    for (const p of pills(A2)) click(A2, p.text, 'Dismiss');
    await until(() => !pills(A2).length, 4000);

    // a stored record's Open goes through the store (CB.activity.open: a job's dialog back, else its
    // go), not straight to a view; a go of the tab's own runs where it is
    const opened = [], shown = [];
    A2.CB.activity.open = id => { opened.push(id); return true; };
    A2.CB.views = { show: (v, a) => shown.push([v, a]) };
    A2.CB.notify.result({ key: 'PROJ-12', text: 'Pushed api', go: { label: 'Open PRs', view: 'prs', args: { key: 'PROJ-12' } } });
    await until(() => pills(A2).some(p => p.text === 'Pushed api') && FAKE.records.some(r => r.text === 'Pushed api'), 4000);
    const note = FAKE.records.find(r => r.text === 'Pushed api');
    await until(() => A2.CB.activity.all().some(r => r.id === note.id), 4000);
    click(A2, 'Pushed api', 'Open PRs');
    await sleep(50);
    check('Open on a stored result opens it through CB.activity.open, not CB.views.show', [opened, shown], [[note.id], []]);
    delete A2.CB.activity.open;

    // Open on a pill the store cannot open (a tab's own Undo, a record the list no longer has) goes
    // where its go says through CB.jobs.goTo (a workspace: CB.ws.open), never CB.views.show, the
    // sidebar's view switch that hid the file explorer (W116 walk #2)
    const goneTo = [], shown2 = [];
    A2.CB.jobs = { goTo: go => { goneTo.push([go.view, go.args && go.args.path]); return true; } };
    A2.CB.views = { show: (v, a) => shown2.push([v, a]) };
    A2.CB.notify.undo({ key: 'PROJ-9', text: 'Hid PROJ-9', undo: () => {}, go: { label: 'Open workspace', view: 'workspace', args: { path: '/w/proj9' } } });
    await until(() => pills(A2).some(p => p.text === 'Hid PROJ-9'), 3000);
    click(A2, 'Hid PROJ-9', 'Open workspace');
    A2.CB.activity.open = () => false;
    A2.CB.notify.result({ key: 'PROJ-14', text: 'Made its workspace', go: { label: 'Open workspace', view: 'workspace', args: { path: '/w/proj14' } } });
    await until(() => FAKE.records.some(r => r.text === 'Made its workspace'), 4000);
    const made = FAKE.records.find(r => r.text === 'Made its workspace');
    await until(() => A2.CB.activity.all().some(r => r.id === made.id), 4000);
    click(A2, 'Made its workspace', 'Open workspace');
    await sleep(50);
    check('Open on a pill the store cannot open goes to its workspace through CB.jobs.goTo, never the sidebar\'s view switch',
      [goneTo, shown2], [[['workspace', '/w/proj9'], ['workspace', '/w/proj14']], []]);
    delete A2.CB.activity.open;
    await until(() => !pills(A2).length, 6000);

    // the words take a pill's width at 412: the key leads them, inline, and is left out when they name
    // it; the buttons drop under them, right-aligned, before they squeeze them (W116 walk #9)
    frameA.style.width = '412px';
    frameA.style.height = '700px';
    await sleep(50);
    const shape = text => {
      const el = [...A2.document.querySelectorAll('#toast > .nb:not(.nb-gone)')].find(e => e.querySelector('.nb-t').textContent === text);
      const w = el.querySelector('.nb-w'), acts = [...el.querySelectorAll('button')], lh = parseFloat(A2.getComputedStyle(el.querySelector('.nb-t')).lineHeight);
      const wr = w.getBoundingClientRect(), under = acts.length > 0 && acts.every(b => b.getBoundingClientRect().top >= wr.bottom - 1);
      return { key: (el.querySelector('.nk') || {}).textContent || '', inline: !!el.querySelector('.nk') && !!el.querySelector('.nk').closest('.nb-w'), lines: Math.round(wr.height / lh), roomy: wr.width >= 180, under };
    };
    A2.CB.notify.result({ key: 'nt-proj14-tax-api', text: 'Split G1 off to nt-proj14-tax-api', go: { label: 'Open workspace', run: () => {} } });
    A2.CB.notify.result({ key: 'PROJ-14', text: 'Made its workspace', go: { label: 'Open workspace', run: () => {} } });
    await until(() => pills(A2).some(p => p.text === 'Made its workspace'), 3000);
    check('at 412 a pill\'s words keep its width: no key they name, a key they don\'t inline, one line each, the buttons under them',
      [shape('Split G1 off to nt-proj14-tax-api'), shape('Made its workspace')],
      [{ key: '', inline: false, lines: 1, roomy: true, under: true }, { key: 'PROJ-14', inline: true, lines: 1, roomy: true, under: true }]);
    for (const p of pills(A2)) click(A2, p.text, 'Dismiss');
    await until(() => !pills(A2).length, 4000);

    // a failed job's pill offers its record's Open and, where its kind tries it again (a walkthrough:
    // its tab's Try again), Try again; it leaves once its record is opened anywhere (W116 walk #6)
    const retried = [];
    A2.CB.jobs = { goTo: () => true, canRetry: r => !!r && r.kind === 'job' && r.state === 'failed' && r.job.name === 'walkthrough', retry: id => { retried.push(id); return true; } };
    const walk = (id, key, state) => ({ id, kind: 'job', state, key, place: { view: 'walkthrough', ref: '/w/' + key }, at: FAKE.now() - 2000, changed: FAKE.now(), ended: state === 'running' ? 0 : FAKE.now(), seen: false,
      text: state === 'running' ? 'Writing its walkthrough' : 'Not written: claude ended without an answer', can: { stop: state === 'running', retry: false },
      go: { label: 'Open walkthrough', view: 'workspace', args: { path: '/w/' + key } }, job: { name: 'walkthrough', step: '', n: 0, of: 0, usually: 90000 } });
    const putWalk = r => { const i = FAKE.records.findIndex(x => x.id === r.id); if (i >= 0) FAKE.records.splice(i, 1); FAKE.records.unshift(r); FAKE.changed(); };
    const failedOf = key => pills(A2).find(p => p.kind === 'fail' && p.key === key);
    for (const [id, key] of [['wk12', 'PROJ-12'], ['wk13', 'PROJ-13']]) {
      putWalk(walk(id, key, 'running'));
      await until(() => A2.CB.activity.all().some(r => r.id === id), 4000);
      putWalk(walk(id, key, 'failed'));
      await until(() => !!failedOf(key), 4000);
    }
    const twelve = failedOf('PROJ-12'), twelveShape = shape(twelve.text);
    click(A2, twelve.text, 'Try again');
    await sleep(50);
    check('a failed walkthrough\'s pill: Open walkthrough, Try again (its kind\'s, CB.jobs.retry), Copy and ✕, its words roomy over them at 412',
      [twelve.buttons, { roomy: twelveShape.roomy, under: twelveShape.under }, retried, !!failedOf('PROJ-12')],
      [['Open walkthrough', 'Try again', 'Copy', 'Dismiss'], { roomy: true, under: true }, ['wk12'], false]);
    Object.assign(FAKE.find('wk13'), { seen: true, changed: FAKE.now() });
    FAKE.changed();
    await until(() => !failedOf('PROJ-13'), 4000);
    check('a failure\'s pill leaves once its record is opened elsewhere (another tab, the list)', !!failedOf('PROJ-13'), false);
    // this tab's own failure stays until acted on here, even marked seen (the bell marks what ends
    // about the workspace shown, a failure raised there too)
    A2.CB.notify.fail({ key: 'PROJ-15', text: 'Answers did not reach the agent' });
    await until(() => FAKE.records.some(r => r.key === 'PROJ-15' && r.kind === 'fail'), 4000);
    Object.assign(FAKE.records.find(r => r.key === 'PROJ-15' && r.kind === 'fail'), { seen: true, changed: FAKE.now() });
    FAKE.changed();
    await until(() => A2.CB.activity.all().some(r => r.key === 'PROJ-15' && r.seen), 4000);
    await sleep(100);
    check('this tab\'s own failure stays though its record is marked seen', !!failedOf('PROJ-15'), true);
    click(A2, 'Answers did not reach the agent', 'Dismiss');

    // Try again through the store (CONTRACT 7): refused again (502), the pill stays saying why this time,
    // with Try again; done, the store drops the failure and the pill goes, its done words passing
    const sendWas = FAKE.state.send;
    FAKE.state.send = async q => (q.body && q.body.refuse ? { status: 500, body: { error: 'the board is locked' } } : { status: 200, body: { ok: true } });
    const alsoOf = key => { const el = [...A2.document.querySelectorAll('#toast > .nb[data-kind="fail"]:not(.nb-gone)')].find(e => (e.querySelector('.nk') || {}).textContent === key); return el ? (el.querySelector('.nb-w small') || {}).textContent || '' : null; };
    const stored = key => FAKE.records.find(r => r.key === key && r.kind === 'fail');
    A2.CB.notify.fail({ key: 'PROJ-16', text: 'Not archived', retry: { method: 'POST', url: '/api/tickets/archive', body: { key: 'PROJ-16', refuse: true } } });
    await until(() => stored('PROJ-16') && A2.CB.activity.all().some(r => r.key === 'PROJ-16' && r.can && r.can.retry), 4000);
    let sentAt = FAKE.SENT.length;
    click(A2, 'Not archived', 'Try again');
    await until(() => FAKE.SENT.length > sentAt && alsoOf('PROJ-16') === 'the board is locked', 4000);
    check('Try again refused again through the store: the pill stays, saying why this time, with Try again; the failure kept',
      [alsoOf('PROJ-16'), failedOf('PROJ-16') && failedOf('PROJ-16').buttons, !!stored('PROJ-16')], ['the board is locked', ['Try again', 'Copy', 'Dismiss'], true]);
    click(A2, 'Not archived', 'Dismiss');
    A2.CB.notify.fail({ key: 'PROJ-17', text: 'Not archived either', done: 'Archived PROJ-17', retry: { method: 'POST', url: '/api/tickets/archive', body: { key: 'PROJ-17' } } });
    await until(() => stored('PROJ-17') && A2.CB.activity.all().some(r => r.key === 'PROJ-17' && r.can && r.can.retry), 4000);
    click(A2, 'Not archived either', 'Try again');
    await until(() => !failedOf('PROJ-17'), 4000);
    check('Try again done through the store: the failure gone from the list, its done words passing', [!!stored('PROJ-17'), words(A2).includes('Archived PROJ-17')], [false, true]);
    FAKE.state.send = sendWas;
    frameA.style.width = '';
    frameA.style.height = '';
    }
  } catch (err) { check('no exception', String(err && err.stack || err).slice(0, 400), ''); }
  check('no tab threw an error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
