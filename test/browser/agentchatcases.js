'use strict';
// agentchatcases.js: the browser test of a chat of the Agent tab as it runs, in agentchat.html
// (run.mjs), on a stand-in server whose turn the cases drive (TURN). One agent picker, the + menu;
// a new chat's words name its own agent; the paperclip, and a pasted file that is no image refused
// in words; the tool line folding to its sum once the answer is written; Enter during an answer
// queued under the stream and sent as it ends, Esc taking it back; a link to a file without a line
// opening it, a workspace picture inline; a code link keeping the message clicked in place; the
// reading measure and Copy on code; Stop as a quiet line with Continue; a failure as one sentence
// with Details; a short pane keeping the composer's pickers for focus; nothing off the edge at 480
// and 900. In a 2560 window: no text cut beside room. It writes {cases, error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const pane = $('#rpAgent'), bar = $('#rpAgentBar'), host = $('#host');
  const q = s => pane.querySelector(s), qa = s => [...pane.querySelectorAll(s)];
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const shows = el => !!el && el.getClientRects().length > 0;
  const input = () => q('.ag-input');
  const type = v => { input().value = v; input().dispatchEvent(new Event('input', { bubbles: true })); };
  const key = (k, more = {}) => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const asks = () => CALLS.filter(x => x.path === 'agent/ask').map(x => x.body.text);
  const spill = () => { const pr = pane.getBoundingClientRect(); return qa('*').filter(shows).filter(el => !el.closest('pre, .ag-msgs table')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1); }).map(el => String(el.className || el.tagName)).slice(0, 5); };
  let MENU = [];
  window.showMenu = (anchor, items) => { MENU = items; const m = document.querySelector('#menu'); m.innerHTML = '<div></div>'; m.classList.remove('hidden'); };
  const menuWords = () => MENU.filter(m => m && m.html).map(m => { const d = document.createElement('div'); d.innerHTML = m.html; return text(d); });
  let COPIED = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { COPIED = t; } } });
  const ANSWER = 'The export is in [export.go](api/export.go), not in [gone.go](api/gone.go), and the handler at api/export.go:12 calls it.\n\n![before](shots/before.png)\n\n'
    + '```go\nfunc Export(w io.Writer, rows []Row) error {\n\treturn csv.NewWriter(w).WriteAll(toRecords(rows))\n}\n```\n\n'
    + Array.from({ length: 14 }, (_, i) => `Step ${i + 1}: the widget report is read a page at a time and each page is written to the response before the next is read, so memory stays flat however long the report is.`).join('\n\n');
  try {
    if (WIDE) Object.assign(host.style, { width: '100vw', height: '100vh' });
    CB.rpTabs.agent.show();
    await waitFor(() => text(q('.ag-empty-title')) === 'Ask about PROJ-12');

    if (!WIDE) {
      // D-09: one place to pick the agent
      bar.querySelector('[data-ag="new"]').click();
      check('the agent is picked in one place, the + menu: no toggle in a new chat, a plain label in the composer',
        [menuWords(), !!q('.ag-agents'), q('.ag-agent').tagName, text(q('.ag-agent')), !!q('.ag-agent .chev-d')],
        [['New chat with ClaudeClaude Code', 'New chat with CodexCodex CLI'], false, 'SPAN', 'Claude', false]);
      // D-10: a Codex chat speaks of Codex
      MENU[1].action();
      await waitFor(() => text(q('.ag-agent')) === 'Codex');
      check('a new Codex chat names Codex, never Claude Code, in its words and its access tip', [/^Codex sees/.test(text(q('.ag-empty-text'))), /Claude/.test(text(q('.ag-empty-text')) + q('.ag-access').title)], [true, false]);
      MENU[0].action();
      await waitFor(() => text(q('.ag-agent')) === 'Claude');
      // D-11: the paperclip, and a file that is no image
      const dt = new DataTransfer();
      dt.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }));
      input().dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      // D-11: in a ticket's workspace the paperclip offers the ticket's QA captures
      {
        let picked = 0;
        const toasts = TOASTS.length;
        MENU = [];
        q('.ag-file').click = () => { picked++; };
        q('.ag-clip').click();
        const plain = [picked, MENU.length];
        BOARD.tickets.push({ key: 'PROJ-12', status: 'implementing' });
        MENU = [];
        q('.ag-clip').click();
        await waitFor(() => menuWords().includes('proj-12_after.png'), 3000);
        const words = menuWords(), calls = CALLS.length;
        const head = MENU.find(m => m && m.html && m.html.includes('QA capture') && !m.html.includes('.png'));
        check('Z7-19: the Attach menu\'s "QA capture" is a label, not an item: no focus, no click', [!!head && head.disabled === true, !!head && typeof head.action], [true, 'undefined']);
        MENU.find(m => m && m.html && m.html.includes('proj-12_after.png')).action();
        await waitFor(() => CALLS.slice(calls).some(c => c.path === 'artifacts/file'), 3000);
        MENU[0].action();
        check('the paperclip: no ticket, the file picker at once; in a ticket\'s workspace Image… and its QA captures, pictures only, and a pick reads the capture',
          [plain, words, CALLS.slice(calls).filter(c => c.path === 'artifacts/file').map(c => c.query), picked, TOASTS.length - toasts],
          [[1, 0], ['Image…', 'QA capture', 'proj-12_after.png'], ['?key=PROJ-12&name=proj-12_after.png'], 2, 0]);
        BOARD.tickets.pop();
        document.querySelector('#menu').classList.add('hidden');
        delete q('.ag-file').click;
      }
      check('a paperclip attaches images; a pasted file that is no image is refused in words', [shows(q('.ag-clip')), q('.ag-file').accept, TOASTS.splice(0)], [true, 'image/*', ['Only images can be attached']]);
      check('the composer\'s controls are 24px targets: attach, model, effort and access', ['.ag-clip', '.ag-model', '.ag-effort', '.ag-access'].map(sel => { const r = q(sel).getBoundingClientRect(); return [sel, Math.round(r.height) >= 24, Math.round(r.width) >= 24]; }),
        [['.ag-clip', true, true], ['.ag-model', true, true], ['.ag-effort', true, true], ['.ag-access', true, true]]);
      // Z7-14: the effort menu and its chip are in sentence case, as New ticket session's Effort row is; the
      // level a pick sets stays as it is
      const effortOpen = async () => { document.querySelector('#menu').classList.add('hidden'); MENU = []; q('.ag-effort').click(); await waitFor(() => menuWords().length > 1, 3000); return menuWords(); };
      const effortsShown = await effortOpen(), chipWas = text(q('.ag-effort'));
      MENU.filter(m => m && m.html).at(-1).action();
      await waitFor(() => text(q('.ag-effort')) !== chipWas, 3000);
      const chipMax = [text(q('.ag-effort')), q('.ag-effort').title.replace(/^.*: /, ''), (await effortOpen()).at(-1)];
      check('Z7-14: the effort menu reads Default, Low, Medium, High, X-high, Max, and so does its chip; Max picked sets max',
        [effortsShown, chipWas, chipMax],
        [['✓DefaultClaude\'s own', 'Low', 'Medium', 'High', 'X-high', 'Max'], 'EffortDefault', ['EffortMax', 'max', '✓Max']]);
      MENU.find(m => m && m.html).action();
      await waitFor(() => text(q('.ag-effort')) === chipWas, 3000);
      document.querySelector('#menu').classList.add('hidden');
    }

    // a turn: a tool, then the answer written
    type('Where is the export?');
    key('Enter');
    await waitFor(() => !!TURN && !!q('.ag-live'));
    TURN.tool('Glob', '**/*.md'); // the stream's tool events carry their detail as a string
    await waitFor(() => /\*\*\/\*\.md/.test(text(q('.ag-live .ag-activity'))));
    const searching = [!!q('.ag-live .ag-activity .ld-spin'), !!q('.ag-live .ag-writing')];
    TURN.text_('The export is in ');
    await waitFor(() => !!q('.ag-live .ag-writing'));
    if (!WIDE) {
      // D-02
      check('the head names the chat and what it does while a turn runs, apart from the session', text(bar.querySelector('.ag-chat-st')), 'Chat · answering');
      // D-03
      check('once the answer is written the tool line folds to its sum, and the spinner follows the text',
        [searching, !!q('.ag-live .ag-activity.ag-done .ld-spin'), /\*\*\/\*\.md/.test(text(q('.ag-live .ag-activity.ag-done'))), !!text(q('.ag-live .ag-activity.ag-done')), !!q('.ag-live .ag-writing .ld-spin'),
          q('.ag-live').lastElementChild.classList.contains('ag-writing')], [[true, false], false, false, true, true, true]);
      // D-01
      type('And who calls it?');
      key('Enter');
      await waitFor(() => !!q('.ag-queued'));
      check('Enter while the answer runs queues the message under the stream: no toast, nothing sent yet, the field empty',
        [text(q('.ag-queued .ag-user')), /queued/.test(text(q('.ag-queue-chip'))), TOASTS.length, asks().length, input().value, q('.ag-queued').previousElementSibling.classList.contains('ag-live')],
        ['And who calls it?', true, 0, 1, '', true]);
    }
    TURN.text_(ANSWER.slice('The export is in '.length));
    TURN.end();
    if (WIDE) {
      await waitFor(() => qa('.ag-a:not(.ag-live)').length === 1 && !q('.ag-live'));
      dispatchEvent(new Event('resize'));
      await sleep(400);
      check(wide.label('Agent chat, an answer'), wide.cut(pane), []);
      check('at 2560 an answer keeps a reading measure', q('.ag-answer > .ag-md').getBoundingClientRect().width < 1000, true);
      check('at 2560 the question sits by its answer, not across the pane', q('.ag-user').getBoundingClientRect().right - q('.ag-answer > .ag-md').getBoundingClientRect().right < 400, true);
      return;
    }
    await waitFor(() => asks().length === 2 && !!TURN);
    check('the queued message goes as the answer ends', [asks(), !!q('.ag-queued'), qa('.ag-user').map(text)], [['Where is the export?', 'And who calls it?'], false, ['Where is the export?', 'And who calls it?']]);
    // Esc takes a queued message back
    type('One more');
    key('Enter');
    await waitFor(() => !!q('.ag-queued'));
    key('Escape');
    await waitFor(() => !q('.ag-queued'));
    check('Esc takes the queued message back into the field', [input().value, asks().length], ['One more', 2]);
    type('');
    type('Or this');
    key('Enter');
    await waitFor(() => !!q('.ag-queued'));
    q('.ag-queued [data-ag="queue-cancel"]').click();
    await waitFor(() => !q('.ag-queued'));
    check('Cancel on the queued chip removes it: the words back in the field, nothing sent', [input().value, asks().length], ['Or this', 2]);
    type('');

    // D-06: links and pictures of the first answer
    const first = qa('.ag-a:not(.ag-live)')[0];
    const link = [...first.querySelectorAll('.ag-ref')].find(a => text(a) === 'export.go');
    const img = first.querySelector('img.ag-img');
    check('a link to a file without a line is a link; a picture of the workspace shows inline', [!!link, link && link.dataset.ref, !!img && new URL(img.src, 'http://wb.test').search],
      [true, 'api/export.go:1', '?project=proj-12&path=shots%2Fbefore.png']);
    // D-07: the message clicked keeps its place
    const box = q('.ag-msgs');
    box.scrollTop = first.offsetTop - box.offsetTop;
    await sleep(60);
    const topOf = () => Math.round(first.getBoundingClientRect().top - box.getBoundingClientRect().top);
    const before = topOf();
    link.click();
    await sleep(200);
    check('a click on it opens the file at its first line beside the chat, and the message clicked stays where it was', [OPENED.map(([p, l]) => [String(p).replace(WS_ROOT + '/', ''), l]), REVEALS, Math.abs(topOf() - before) <= 2, box.scrollHeight > box.clientHeight],
      [[['api/export.go', 0]], 1, true, true]);
    // D-06: a path the workspace does not hold is no link
    const gone = [...first.querySelectorAll('.ag-md a, .ag-md .ag-ref-gone')].find(a => text(a) === 'gone.go');
    await waitFor(() => !!gone && gone.classList.contains('ag-ref-gone'), 3000);
    const opened = OPENED.length;
    if (gone) gone.click();
    await sleep(60);
    check('a link to a file that is not there is no link: no underline, a click opens nothing, its tip says why',
      [!!gone && gone.className, !!gone && getComputedStyle(gone).textDecorationLine, !!gone && gone.title, OPENED.length - opened, link.classList.contains('ag-ref')],
      ['ag-ref-gone', 'none', 'No such file here: api/gone.go', 0, true]);
    // D-07 from maximized: showing the editor shrinks the pane to its dock; the message clicked stays
    {
      const h0 = host.style.height;
      host.style.height = '800px';
      dispatchEvent(new Event('resize'));
      await sleep(120);
      box.scrollTop = first.offsetTop - box.offsetTop;
      await sleep(60);
      const was = topOf(), reveals = REVEALS;
      window.ON_REVEAL = () => { host.style.height = '280px'; dispatchEvent(new Event('resize')); };
      link.click();
      await sleep(300);
      window.ON_REVEAL = null;
      check('a code link clicked in a maximized chat: the pane shrinks so the editor shows, and the message clicked stays where it was', [REVEALS - reveals, Math.abs(topOf() - was) <= 2, host.getBoundingClientRect().height], [1, true, 280]);
      // r32-1: a link deep in a long answer, near the foot of the maximized chat, would sit below the
      // dock's transcript with its message kept in place: it shows whole, centred
      const spacer = document.createElement('div');
      spacer.style.height = '700px';
      link.closest('p, li').before(spacer);
      const inBox = () => { const b = box.getBoundingClientRect(), l = link.getBoundingClientRect(); return l.top >= b.top && l.bottom <= b.bottom; };
      window.ON_REVEAL = () => { host.style.height = '280px'; dispatchEvent(new Event('resize')); };
      host.style.height = '800px';
      dispatchEvent(new Event('resize'));
      await sleep(120);
      box.scrollTop += link.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 24;
      await sleep(60);
      const seenAt800 = inBox();
      link.click();
      await sleep(300);
      window.ON_REVEAL = null;
      const b = box.getBoundingClientRect(), l = link.getBoundingClientRect(), mid = Math.abs((l.top + l.bottom) / 2 - (b.top + b.bottom) / 2);
      check('a link deep in a long answer, clicked in a maximized chat: once the pane shrinks it shows whole in the transcript, centred', [seenAt800, host.getBoundingClientRect().height, inBox(), mid < 20], [true, 280, true, true]);
      spacer.remove();
      host.style.height = h0;
      dispatchEvent(new Event('resize'));
      await sleep(120);
    }
    // D-08: the measure, Copy on code
    const md = first.querySelector('.ag-answer > .ag-md'), copy = first.querySelector('.ag-code > .ag-copy');
    copy.click();
    await waitFor(() => !!COPIED);
    check('an answer has a reading measure, a code block Copy, a message its time on hover', [getComputedStyle(md).maxWidth !== 'none', /^func Export/.test(COPIED), text(copy), !!first.title], [true, true, 'Copied', true]);

    // D-04: Stop is no failure
    TURN.text_('Half an answer');
    await waitFor(() => /Half an answer/.test(text(q('.ag-live'))));
    q('.ag-send').click();
    await waitFor(() => !!q('.ag-stopped'));
    check('Stop leaves a quiet line and Continue, not a red failure with Retry', [text(q('.ag-stopped span')), text(q('.ag-stopped button')), qa('.ag-err').length, q('.ag-send').dataset.ag], ['Stopped by you', 'Continue', 0, 'send']);

    // D-05: a failure is one sentence, the raw text under Details
    const RAW = 'claude failed: API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
    type('Try once more');
    key('Enter');
    await waitFor(() => asks().length === 3 && !!TURN);
    TURN.end(RAW);
    await waitFor(() => !!q('.ag-err'));
    const err = q('.ag-err'), more = err.querySelector('.ag-err-more');
    check('a failed turn says it in one sentence with Retry, what the server said folded under Details, nothing off the edge',
      [text(err.querySelector('.ag-err-text').firstChild), more.open, text(more.querySelector('pre')), text(err.querySelector('[data-ag="retry"]')), spill()],
      ['The model is overloaded. Try again in a moment.', false, RAW, 'Try again', []]);

    // D-12: a short pane gives the transcript the height
    host.style.height = '250px';
    input().blur();
    dispatchEvent(new Event('resize'));
    await waitFor(() => pane.classList.contains('ag-short'));
    const quiet = [shows(q('.ag-model')), shows(q('.ag-hint')), shows(q('.ag-send')), q('.ag-msgs').clientHeight >= 170];
    input().focus();
    await sleep(60);
    check('docked short, the composer is its field and Send until it has focus, and the transcript gets the height', [quiet, shows(q('.ag-model')), shows(q('.ag-send'))], [[false, false, true, true], true, true]);
    input().blur();
    // A2-76: the bottom slot at 480 and 900: the same layout, nothing cut off the edge
    const at = [];
    for (const w of [480, 900]) { host.style.width = w + 'px'; dispatchEvent(new Event('resize')); await sleep(120); at.push([pane.classList.contains('ag-short'), spill(), shows(q('.ag-send'))]); }
    check('in the bottom slot at 480 and at 900 the chat is laid out the same way, nothing off the edge', at, [[true, [], true], [true, [], true]]);
    host.style.height = '640px';
    dispatchEvent(new Event('resize'));
    await waitFor(() => !pane.classList.contains('ag-short'));
    check('taller again, the pickers are back', shows(q('.ag-model')), true);
    check('the page threw no error and toasted nothing more', [ERRORS, TOASTS], [[], []]);
    // MO-flows-2 (b8deep): Send and Stop cross-fade, the hint's words with them; motion on for this
    // look, caught the moment the button turns, then finished
    const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
    {
      const n = asks().length, send = q('.ag-send');
      let seen = null;
      const mo = new MutationObserver(() => {
        if (seen || send.dataset.ag !== 'stop') return;
        seen = [send.firstElementChild && durs(send.firstElementChild), [...send.querySelectorAll('.mo-copy')].map(c => [c.getAttribute('aria-hidden'), durs(c)]), send.querySelectorAll(':scope > :not(.mo-copy)').length, durs(q('.ag-hint')), text(q('.ag-hint'))];
      });
      mo.observe(pane, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-ag'] });
      CB.motion.reduced(false);
      try {
        type('Cross-fade please');
        key('Enter');
        await waitFor(() => asks().length === n + 1 && !!TURN && !!seen);
      } finally { CB.motion.reduced(null); mo.disconnect(); }
      for (const an of document.getAnimations()) an.finish();
      check('MO-flows-2: Send turns to Stop as a cross-fade (--motion-fast): the stop icon fades in, a still copy of the send icon no one can read fades out, the hint\'s words fade (--motion-fade)',
        seen && [seen[0], seen[1], seen[2], seen[3], /answering/.test(seen[4])], [[120], [['true', [120]]], 1, [100], true]);
      TURN.end();
      await waitFor(() => q('.ag-send').dataset.ag === 'send');
      await sleep(200);
      check('MO-flows-2: no copy is left in the button', q('.ag-send').querySelectorAll('.mo-copy').length, 0);
    }
    // a sent question's thumbnail opens in the lightbox where it stands: no new tab, no path in its tooltip
    {
      // attach.js comes last, so the chat's cases above run as they always have
      await new Promise((done, fail) => { const sc = document.createElement('script'); sc.src = '../../web/attach.js'; sc.onload = done; sc.onerror = () => fail(new Error('attach.js did not load')); document.head.appendChild(sc); });
      const shot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      const stage = document.createElement('div'), opened = [], realOpen = window.open;
      stage.innerHTML = `<div class="attach-thumbs"><a class="attach-thumb" href="${shot}" title="${attachutil.fileTip('/srv/docs/attachments/2026-01-01/ab.png')}"><img src="${shot}" alt="image"></a></div>`;
      document.body.appendChild(stage);
      window.open = (...a) => { opened.push(a); return null; };
      const thumb = stage.querySelector('a.attach-thumb'), lb = () => document.querySelector('.attach-lb');
      thumb.focus();
      const went = !thumb.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      check('a click on a sent thumbnail shows the image in the lightbox, the link not followed and no tab opened; its tooltip is the file name alone', [went, !!lb() && lb().querySelector('img').getAttribute('src') === shot, opened.length, thumb.title, thumb.hasAttribute('target')], [true, true, 0, 'ab.png', false]);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc closes it and the keyboard is back on the thumbnail', [!!lb(), document.activeElement === thumb], [false, true]);
      const kept = !thumb.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
      check('a ⌘ click is left to the browser', [kept, !!lb()], [false, false]);
      window.open = realOpen;
      stage.remove();
      check('the lightbox threw no error', ERRORS, []);
    }
    // MO-flows-2 (b8deep): the composer's image chips come in and go; the tray grows with its first
    // and closes after its last
    {
      const box = document.createElement('div'), el = document.createElement('div');
      box.className = 'ag-box';
      box.style.cssText = 'width: 400px;';
      box.append(el);
      document.body.append(box);
      const tray = CB.attach.tray(el), png = n => ({ path: `/srv/docs/attachments/2026-01-01/${String(n).repeat(32)}.png`, url: `/api/attachments/2026-01-01/${String(n).repeat(32)}.png`, type: 'image/png' });
      tray.put([png(1)]);
      check('MO-flows-2: the tray shows its first chip at once, no motion when motion is reduced', [el.classList.contains('hidden'), el.querySelectorAll('.attach-chip').length, durs(el)], [false, 1, []]);
      tray.set([]);
      tray.put([]);
      CB.motion.reduced(false);
      try {
        await sleep(30);
        tray.put([png(2)]);
        check('MO-flows-2: with motion, the first chip\'s tray comes in by its height (--motion-fast fade, --motion-size height)', [el.classList.contains('hidden'), durs(el)], [false, [120, 170]]);
        for (const an of document.getAnimations()) an.finish();
        const one = el.querySelector('.attach-chip');
        tray.put([png(3)]);
        const chips = [...el.querySelectorAll('.attach-chip:not(.mo-ghost)')];
        check('MO-flows-2: a new chip comes in (--motion-fast); the one shown stays the same element, not moving', [chips.length, chips[0] === one, durs(one).length, durs(chips[1])], [2, true, 0, [120]]);
        for (const an of document.getAnimations()) an.finish();
        el.querySelector('.attach-x').click();
        const ghost = el.querySelector('.attach-chip.mo-ghost');
        check('MO-flows-2: a removed chip leaves as a ghost no one can click (--motion-fast); the other moves to its place (--motion-size)',
          [!!ghost && ghost.inert, durs(ghost), el.querySelectorAll('.attach-chip:not(.mo-ghost)').length, durs(el.querySelector('.attach-chip:not(.mo-ghost)'))], [true, [120], 1, [170]]);
        for (const an of document.getAnimations()) an.finish();
        el.querySelector('.attach-x').click();
        check('MO-flows-2: the last chip leaving closes the tray by its height first (--motion-size), then it hides', [el.classList.contains('hidden'), durs(el)], [false, [170]]);
        for (const an of document.getAnimations()) an.finish();
        await sleep(30);
        check('MO-flows-2: once closed the tray is hidden and empty, no ghost left', [el.classList.contains('hidden'), el.children.length], [true, 0]);
      } finally { CB.motion.reduced(null); }
      box.remove();
    }
    if (!WIDE) {
      // Z7-01: Ask the agent about a change keeps what is typed in the composer
      const change = { workspace: WS_ROOT, file: 'api/export.go', from: 3, to: 5, side: 'new', diff: '@@ -3,3 +3,3 @@\n-a\n+b' };
      const sent = asks().length;
      type('my own half-typed question');
      await CB.agent.askAbout(change);
      {
        // Z7-13: the change chip's ✕, drawn 16px, takes clicks 24px across
        const reach = el => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, on = (px, py) => { const h = document.elementFromPoint(px, py); return !!h && (h === el || el.contains(h)); };
        return [Math.round(Math.min(r.width, r.height)) < 24, on(x, y - 11.5), on(x, y + 11.5), on(x - Math.max(11.5, r.width / 2 - 0.5), y)]; };
        check('Z7-13: the composer change chip\'s ✕, drawn under 24px, takes clicks 11.5px above and below and beside its middle', reach(q('.ag-ctx .ag-ctx-x')), [true, true, true, true]);
      }
      check('Z7-01: Ask the agent keeps the half-typed text and attaches the change as a chip', [input().value, !!q('.ag-ctx .ag-ctx-x'), asks().length],
        ['my own half-typed question', true, sent]);
      await CB.agent.askAbout({ ...change, question: 'Why retry here?', send: true });
      check('Z7-01: a comment\'s question goes after the typed text, and nothing is sent over it', [input().value, asks().length],
        ['my own half-typed question\n\nWhy retry here?', sent]);
      type('');
      await CB.agent.askAbout(change);
      check('Z7-01: an empty composer gets "Explain this change"', input().value, 'Explain this change');
      type('');
      // Z7-19: Full access and Read-only show two icons; the hint shows whole or not at all
      const access = () => q('.ag-access'), icon = () => access().querySelector('.ag-access-ic');
      const ic0 = [icon().dataset.ic, icon().innerHTML];
      access().click();
      await waitFor(() => text(access()) !== (ic0[0] === 'edit' ? 'Full access' : 'Read-only'));
      const ic1 = [icon().dataset.ic, icon().innerHTML];
      access().click();
      await waitFor(() => icon().dataset.ic === ic0[0]);
      check('Z7-19: Full access is a pencil, Read-only a lock: two shapes, not one', [[ic0[0], ic1[0]].sort(), ic0[1] !== ic1[1]], [['edit', 'lock'], true]);
      const hintAt = async w => {
        host.style.width = w + 'px';
        dispatchEvent(new Event('resize')); // this page draws no frames, so no ResizeObserver hears of it
        await sleep(120);
        const h = q('.ag-hint');
        return [w, getComputedStyle(h).visibility === 'hidden' || h.scrollWidth <= h.clientWidth];
      };
      const fits = [await hintAt(560), await hintAt(420), await hintAt(360)];
      check('Z7-19: the composer\'s hint is whole or hidden, never cut mid-word, as the dock narrows', fits, [[560, true], [420, true], [360, true]]);
      check('Z7-19: narrow, the hint hides', getComputedStyle(q('.ag-hint')).visibility, 'hidden');
      host.style.width = '900px';
      dispatchEvent(new Event('resize'));
      await sleep(120);
      check('Z7-19: wide again, the hint shows whole', [getComputedStyle(q('.ag-hint')).visibility, q('.ag-hint').scrollWidth <= q('.ag-hint').clientWidth], ['visible', true]);
      { // W120b: a hint 0.4px too long for its box hides (fitHint: wbutil.overflows, not whole pixels); its need read
        // from its content box's left to its words' right, its padding and border back under border-box
        const h = q('.ag-hint'), cs = getComputedStyle(h), px = v => parseFloat(v) || 0, r = document.createRange(), was = h.getAttribute('style') || '';
        r.selectNodeContents(h);
        const words = r.getBoundingClientRect().right - (h.getBoundingClientRect().left + px(cs.borderLeftWidth) + px(cs.paddingLeft));
        const need = cs.boxSizing === 'border-box' ? words + px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth) : words;
        h.style.flex = 'none';
        h.style.width = `${need - 0.4}px`;
        dispatchEvent(new Event('resize'));
        await sleep(120);
        const short = getComputedStyle(h).visibility;
        h.setAttribute('style', was);
        dispatchEvent(new Event('resize'));
        await sleep(120);
        check('W120b: the composer\'s hint 0.4px too long for its box hides; whole again, it shows', [short, getComputedStyle(h).visibility], ['hidden', 'visible']);
      }
      host.style.width = '';
    }
  } catch (err) { OUT.error = String(err && err.stack || err); } finally {
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  }
})();
