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
      [['function', 'function', 'function', 'function', 'function'], 'polite', 'assertive', 'function', 'function']);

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
    L.toast('Could not reach the server', 5000, { tone: 'error', title: 'dial tcp: refused' });
    check('toast() with tone error is a fail too, its title the second line', [pills(L).map(p => [p.kind, p.mark, p.text]), L.document.querySelector('#toast > .nb small').textContent], [[['fail', 'fail', 'Could not reach the server']], 'dial tcp: refused']);
    click(L, 'Could not reach the server', 'Dismiss');
    await sleep(50);

    // the old primitives, kept until each caller moves to a kind (part 2): a pill each
    let actRan = 0;
    const withAct = L.CB.toast('Saved the layout', { tone: 'success', actions: [{ label: 'Open', run: () => { actRan++; } }] });
    check('CB.toast: a pill with its action and ✕, a success its ✓, answering its element', [pills(L).map(p => [p.kind, p.mark, p.text, p.buttons]), withAct.el === L.document.querySelector('#toast > .nb')], [[['toast', 'done', 'Saved the layout', ['Open', 'Dismiss']]], true]);
    click(L, 'Saved the layout', 'Open');
    check('CB.toast: its action runs it, the pill goes and closed says action', [actRan, await withAct.closed, pills(L).length], [1, 'action', 0]);
    const err = L.CB.toast('Cannot save the layout', { tone: 'error', title: 'EACCES', ms: 100 });
    await sleep(400);
    check('CB.toast: a failure has the red square and Copy, stays past its time, its tooltip the raw failure', [pills(L).map(p => [p.kind, p.mark, p.buttons]), err.el.title], [[['toast', 'fail', ['Copy', 'Dismiss']]], 'EACCES']);
    err.close();
    check('CB.toast: close() takes it down, closed says dismiss', [await err.closed, pills(L).length], ['dismiss', 0]);
    const timed = L.toastAction('Moved PROJ-4 to Done', 'Undo', () => {}, 150);
    check('toastAction: one action, then ✕', pills(L).map(p => p.buttons), [['Undo', 'Dismiss']]);
    check('toastAction: it goes at its time, closed says timeout', [await timed.closed, pills(L).length], ['timeout', 0]);
    const first = L.CB.toast('Indexing 1 of 3', { tag: 'index', ms: 5000 }), second = L.CB.toast('Indexing 2 of 3', { tag: 'index', ms: 5000 });
    check('CB.toast: the same tag renews its pill, the one before closed as replaced', [await first.closed, words(L)], ['replaced', ['Indexing 2 of 3']]);
    second.close();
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
    N.fail({ key: 'PROJ-8', text: 'Not cleaned: a terminal is at work in PROJ-8', retry: { method: 'POST', url: '/api/tickets/clean', body: { key: 'PROJ-8' } } });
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
      [copyWords, words(L)], [['PROJ-3: Cannot open x: path must be absolute\nopen x: ENOENT', ['Copied', 'Dismiss']], ['Not cleaned: a terminal is at work in PROJ-8']]);
    await sleep(9000);
    const stays = words(L);
    click(L, 'Not cleaned: a terminal is at work in PROJ-8', 'Try again');
    await until(() => REQS.length);
    check('fail: the red square, Try again, Copy and ✕; read at once (assertive); it stays until acted on; Try again sends its retry, leaves, and marks it seen',
      [failed, failA, stays, REQS.map(r => r.url), words(L), L.CB.notify._store().all().find(r => r.kind === 'fail' && r.key === 'PROJ-8').seen],
      [[{ kind: 'fail', key: 'PROJ-8', text: 'Not cleaned: a terminal is at work in PROJ-8', mark: 'fail', secs: null, buttons: ['Try again', 'Copy', 'Dismiss'], kbd: '' }],
        ['PROJ-8: Not cleaned: a terminal is at work in PROJ-8', 'PROJ-3: Cannot open x: path must be absolute'], ['Not cleaned: a terminal is at work in PROJ-8'], ['/api/tickets/clean'], [], true]);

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
    const both = [pills(A).map(p => [p.key, p.text, p.secs]), pills(B).map(p => [p.key, p.text, p.secs])];
    click(B, 'Sending round 4 to the agent', 'Undo');
    const sentAOut = await sentA;
    await sleep(300);
    check('two tabs: a hold made in one shows in the other on the same clock; Undo there takes it back for both, nothing sent',
      [both, sentAOut.state, FAKE.SENT.length, words(A), words(B)],
      [[[['PROJ-12', 'Sending round 4 to the agent', 4]], [['PROJ-12', 'Sending round 4 to the agent', 4]]], 'undone', 0, [], ['Not sent']]);
    await until(() => !pills(B).length, 4000);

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
    }
  } catch (err) { check('no exception', String(err && err.stack || err).slice(0, 400), ''); }
  check('no tab threw an error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
