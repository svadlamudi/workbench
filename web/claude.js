'use strict';
// claude.js: Send to Claude Code (Cmd+Alt+K) and Ask About Selection (Ctrl+Alt+A). Send pastes
// "<path>:<lines>" and the selected lines in a fenced block into a claude session's prompt as one
// bracketed paste, never pressing Enter (POST /api/sessions/paste), then shows that terminal for the
// question to be typed; a review's change goes the same way with its unified diff as the block
// (sendChange). The session: the terminal shown in the bottom panel when it runs claude, else the
// workspace's ticket session, else its claude session active last; with none it offers to start
// one and waits for it to take pastes. Ask asks the walkthrough chat (CB.walk.ask) a question typed
// in a box at the selection, with the images pasted or dropped on the box (chips, as the chat's own,
// CB.attach.tray); without CB.walk.ask it shows the walkthrough tab with the selection in the chat's
// question box. CB.claude is the API. Loads after editoractions.js.

(() => {
  const U = actionutil;
  const CB = window.CB;
  if (!CB || !CB.actions) { console.warn('claude.js: load it after editoractions.js'); return; }
  const START_WAIT = 20000;    // ms a new claude session gets to start taking pastes
  const RETRY_EVERY = 600;     // ms between pastes while it starts
  const PASTE_MAX = 512 << 10; // bytes the server pastes at most
  const LIST_TTL = 4000;       // ms the session list is reused (menus read it as they open)

  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const say = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.log(msg));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const appFn = name => (typeof window[name] === 'function' ? window[name] : null);
  const appState = () => (typeof S !== 'undefined' && S) || null;

  const style = document.createElement('style');
  style.id = 'cb-ask-style';
  style.textContent = `
.cb-ask { position: fixed; z-index: 2500; width: min(520px, calc(100vw - 16px)); background: var(--popup-bg); border: 1px solid var(--border); border-radius: 8px; box-shadow: 0 10px 32px color-mix(in srgb, var(--shadow) 55%, transparent); padding: 8px; display: flex; flex-direction: column; gap: 6px; font: var(--fs-base, 13px) var(--ui-font); color: var(--text); }
.cb-ask-head { color: var(--text-dim); font-size: var(--fs-md, 12.5px); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cb-ask-head code { font-family: var(--code-font); color: var(--text); }
.cb-ask-input { resize: vertical; min-height: 46px; max-height: 220px; background: var(--input-bg); color: var(--text); border: 1px solid var(--focus); border-radius: 4px; padding: 6px 8px; font: var(--fs-base, 13px) var(--ui-font); outline: none; }
.cb-ask-foot { display: flex; align-items: center; gap: 6px; }
.cb-ask-hint { flex: 1; color: var(--text-dimmer); font-size: var(--fs-sm, 12px); }
`;
  document.head.appendChild(style);

  // ---- sessions

  // L: GET /api/sessions, reused for LIST_TTL; off once the server says it has no terminals.
  const L = { list: null, at: 0, p: null, off: false };
  function sessions(force) {
    if (!force && L.list && Date.now() - L.at < LIST_TTL) return Promise.resolve(L.list);
    if (L.p) return L.p;
    L.p = CB.actions.api('GET', 'sessions').then(list => {
      L.list = Array.isArray(list) ? list : [];
      L.at = Date.now();
      L.off = false;
      return L.list;
    }, err => {
      if (err.status === 404 || err.status === 403) L.off = true;
      throw err;
    }).finally(() => { L.p = null; });
    return L.p;
  }

  // shownName is the session in the visible Terminal tab: CB.term.shown() when terminal.js has it,
  // else the active terminal tab while the bottom panel shows the Terminal tab.
  function shownName() {
    if (CB.term && typeof CB.term.shown === 'function') {
      const s = CB.term.shown();
      return s ? (typeof s === 'string' ? s : s.name) : null;
    }
    const bottom = document.getElementById('bottom'), s = appState();
    if (!bottom || bottom.classList.contains('hidden') || (s && s.bottomTab && s.bottomTab !== 'terminal')) return null;
    const tab = document.querySelector('#bTermTabs .term-tab.active');
    return tab ? tab.dataset.name || null : null;
  }

  // workspaceOf is the workspace a file's sessions belong to: its project's root.
  function workspaceOf(info) {
    if (info && info.root) return info.root;
    const w = CB.ws && typeof CB.ws.active === 'function' ? CB.ws.active() : null;
    return w ? w.path : '';
  }

  async function target(info) {
    const list = await sessions(true);
    return U.claudeTarget(list, { shown: shownName(), workspace: workspaceOf(info) });
  }

  // label names the session Send to Claude Code would paste into, for the menu: from the last
  // session list (asking for a newer one), '' while none is known.
  function label(info) {
    sessions().catch(() => {});
    if (!L.list || L.off) return '';
    const s = U.claudeTarget(L.list, { shown: shownName(), workspace: workspaceOf(info) });
    return s ? U.sessionLabel(s) : 'a new session';
  }

  async function postJSON(path, body) {
    try { return { ok: true, status: 200, json: await CB.actions.api('POST', path, {}, { json: body }) }; } catch (err) {
      return { ok: false, status: err.status || 0, json: err.data || null, text: err.message };
    }
  }

  // paste types text into a session's prompt. While a session started for it is not taking pastes
  // yet (409 nobracket: claude still starting), it tries again for up to wait ms.
  async function paste(name, text, wait) {
    const t0 = Date.now();
    let told = false;
    for (;;) {
      const r = await postJSON('sessions/paste', { name, text });
      if (r.ok || !(wait && r.status === 409 && r.json && r.json.reason === 'nobracket' && Date.now() - t0 < wait)) return r;
      if (!told) { say('Waiting for Claude Code to start…', wait); told = true; }
      await sleep(RETRY_EVERY);
    }
  }

  function refusal(s, r) {
    const who = U.sessionLabel(s) || s.name, reason = r.json && r.json.reason;
    if (r.status === 409 && reason === 'nobracket') return `${who} is not at its prompt (Claude may be busy): nothing was sent`;
    if (r.status === 409 && reason === 'mode') return `${who} is in a tmux mode: nothing was sent`;
    if (r.status === 409 && reason === 'dead') return `Claude Code has exited in ${who}: nothing was sent`;
    if (r.status === 404) return `${who} is gone: nothing was sent`;
    return `Cannot send to ${who}: ${(r.json && r.json.error) || r.text || 'error ' + r.status}`;
  }

  // startClaude starts a claude session in the workspace (terminal.js shows it): {name}, or {error}
  // saying why it did not start, which its caller tells.
  async function startClaude(ws) {
    if (CB.term && typeof CB.term.newSession === 'function') {
      let error = '';
      const name = await CB.term.newSession('claude', { failed: why => { error = why; } });
      return name ? { name } : { error: error || 'it did not start' };
    }
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    const r = await postJSON('sessions', { kind: 'claude', workspace: ws, cols: size.cols || 120, rows: size.rows || 30 });
    return r.ok ? { name: r.json.name } : { error: (r.json && r.json.error) || r.text || 'error ' + r.status };
  }

  // send pastes the selection of ed into a claude session's prompt and shows that terminal.
  async function send(ed) {
    const info = CB.actions.selectionInfo(ed);
    if (!info || !info.path) { say('Send to Claude Code works on files'); return null; }
    const ws = workspaceOf(info);
    const text = s => U.pasteText({ path: info.path, cwd: s.cwd || ws, a: info.a, b: info.b, code: info.code, language: info.language, empty: info.empty });
    return deliver(ws, text, { what: 'the selection', label: `${U.basename(info.path)}:${info.empty ? info.a : U.spanText(info.a, info.b)}` });
  }

  // sendChange pastes a change of a review into the workspace's claude session's prompt, as send
  // does a selection: "<path>:<lines>" (from..to, 1-based lines of the current version) over its
  // unified diff in a diff block.
  function sendChange({ path, workspace, from, to, diff }) {
    const ws = workspace || workspaceOf(null);
    const text = s => U.pasteText({ path, cwd: s.cwd || ws, a: from, b: to, code: String(diff || '').replace(/\n$/, ''), language: 'diff' });
    return deliver(ws, text, { what: 'the change', label: `${U.basename(path)}:${U.spanText(from, to)}` });
  }

  // deliver pastes text(session) into the claude session of the workspace ws (target's rules),
  // starting one when none runs, asking nothing (another send to ws meanwhile does nothing), and
  // shows that terminal. A start that fails is a failure with Try again, nothing sent; a send to the
  // session it started that fails says the session runs and the message was not sent.
  const starting = new Set();
  async function deliver(ws, text, { what, label }) {
    if (starting.has(ws)) return null;
    let s;
    try { s = await target({ root: ws }); } catch (err) {
      say(L.off ? 'There are no terminals here, so no Claude Code sessions either' : 'Cannot list the terminal sessions: ' + err.message, 6000);
      return null;
    }
    let started = false;
    const where = ws ? U.basename(ws) : 'this workspace';
    if (!s) {
      if (starting.has(ws)) return null;
      starting.add(ws);
      const out = await startClaude(ws).finally(() => starting.delete(ws));
      if (!out.name) {
        CB.notify.fail({ text: `Could not start Claude Code in ${where}: ${out.error}`, also: `${what[0].toUpperCase()}${what.slice(1)} was not sent.`, retry: () => deliver(ws, text, { what, label }) });
        return null;
      }
      s = { name: out.name, kind: 'claude', cwd: ws, workspace: ws };
      started = true;
    }
    const body = text(s);
    if (U.utf8Length(body) > PASTE_MAX) { say(`${what[0].toUpperCase()}${what.slice(1)} is too large to send (512 KiB at most)`, 5000); return null; }
    const r = await paste(s.name, body, started ? START_WAIT : 0);
    if (!r.ok && started) {
      const gone = r.status === 404 || (r.json && r.json.reason === 'dead');
      CB.notify.fail({ text: `${gone ? 'Started Claude Code' : 'Claude Code is running'} in ${where}, but ${what} was not sent`, also: `${refusal(s, r)}.` });
      return null;
    }
    if (!r.ok) { say(refusal(s, r), 6000); return null; }
    L.at = 0; // the next menu asks for the list again
    if (CB.term && typeof CB.term.show === 'function') await CB.term.show(s.name);
    say(`Sent ${label} to ${U.sessionLabel(s) || s.name}: type your question there`, 4000);
    return s.name;
  }

  // ---- Ask About Selection

  let askBox = null;

  // question asks for the question in a box at the selection, and the images pasted or dropped on
  // it: {q, images}, null when cancelled.
  function question(ed, info) {
    closeAsk(null);
    return new Promise(resolve => {
      const box = document.createElement('div');
      box.className = 'cb-ask';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'Ask the walkthrough chat about the selection');
      box.innerHTML = `<div class="cb-ask-head">Ask about <code>${escHtml(`${info.rel}:${U.spanText(info.a, info.b)}`)}</code></div>` +
        '<div class="cb-ask-imgs" aria-label="Images that go with the question"></div>' +
        '<textarea class="cb-ask-input" aria-label="Your question" rows="2" spellcheck="false" placeholder="Your question (Enter asks, Shift+Enter starts a new line, Esc cancels; paste or drop images)"></textarea>' +
        '<div class="cb-ask-foot"><span class="cb-ask-hint">The walkthrough chat answers in its tab</span><button class="tbtn" data-act="cancel">Cancel</button><button class="tbtn primary" data-act="ask">Ask</button></div>';
      document.body.appendChild(box);
      const ta = box.querySelector('textarea'), askBtn = box.querySelector('[data-act="ask"]');
      // the chips' row coming or going changes the box's height, which place fits in the window again
      const tray = CB.attach ? CB.attach.tray(box.querySelector('.cb-ask-imgs'), { changed: () => { askBtn.disabled = tray.busy(); place(box, ed, info); }, input: ta }) : null;
      if (tray) {
        tray.set([]);
        CB.attach.intercept(ta, files => { tray.add(files); ta.focus(); }, { dropOn: box });
      }
      place(box, ed, info);
      const onDown = e => { if (!box.contains(e.target)) closeAsk(null); };
      askBox = { box, resolve, ed, onDown, tray };
      // asked closes the box with its question once its images uploaded, else says to wait.
      const asked = () => {
        if (!ta.value.trim()) { ta.focus(); return; }
        if (tray && tray.busy()) { say('Wait for the images to upload'); return; }
        closeAsk({ q: ta.value.trim(), images: tray ? tray.take() : [] });
      };
      ta.addEventListener('keydown', e => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); asked(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAsk(null); }
      });
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        if (b.dataset.act === 'cancel') closeAsk(null); else asked();
      });
      addEventListener('mousedown', onDown, true);
      ta.focus();
    });
  }

  // place puts the box under the selection, or above it when it does not fit.
  function place(box, ed, info) {
    const r = ed.getDomNode().getBoundingClientRect(), left = r.left + ed.getLayoutInfo().contentLeft;
    const below = ed.getScrolledVisiblePosition({ lineNumber: info.b, column: 1 }), above = ed.getScrolledVisiblePosition({ lineNumber: info.a, column: 1 });
    const w = box.offsetWidth, h = box.offsetHeight;
    let top = below ? r.top + below.top + below.height + 4 : r.top + 40;
    if (top + h > innerHeight - 8 && above && r.top + above.top - 4 - h >= 8) top = r.top + above.top - 4 - h;
    box.style.left = Math.round(Math.max(8, Math.min(left, innerWidth - w - 8))) + 'px';
    box.style.top = Math.round(Math.max(8, Math.min(top, innerHeight - h - 8))) + 'px';
  }

  // closeAsk removes the box, and the images of a question cancelled; the focus it had goes back to
  // the editor (a chat box it fills next takes it from there).
  function closeAsk(value) {
    if (!askBox) return;
    const { box, resolve, ed, onDown, tray } = askBox;
    askBox = null;
    removeEventListener('mousedown', onDown, true);
    if (tray) tray.take();
    const hadFocus = box.contains(document.activeElement);
    box.remove();
    if (ed && (hadFocus || value == null)) ed.focus();
    resolve(value);
  }

  // chatInput is the walkthrough chat's question box when it takes text.
  function chatInput() {
    const ta = document.querySelector('#wtChat .wt-input') || document.querySelector('.wt-input');
    return ta && !ta.disabled && ta.getClientRects().length ? ta : null;
  }

  // prefill puts text in the chat's question box (before what it held) and focuses it.
  function prefill(text, caretAtStart) {
    const ta = chatInput();
    if (!ta) return false;
    ta.value = text + (ta.value.trim() ? '\n\n' + ta.value : '');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    const at = caretAtStart ? 0 : ta.value.length;
    ta.setSelectionRange(at, at);
    return true;
  }

  async function prefillSoon(text, caretAtStart, wait = 1500) {
    for (const t0 = Date.now(); Date.now() - t0 < wait; await sleep(100)) if (prefill(text, caretAtStart)) return true;
    return false;
  }

  function showWalkthroughTab() {
    if (CB.walk && typeof CB.walk.open === 'function') return Promise.resolve(CB.walk.open()).catch(err => console.error(err));
    if (CB.rp && typeof CB.rp.show === 'function') CB.rp.show('walkthrough');
    else if (appFn('showBottom')) window.showBottom('tour');
    return Promise.resolve();
  }

  // ask asks the walkthrough chat about the selection of ed.
  async function ask(ed) {
    const info = CB.actions.selectionInfo(ed);
    if (!info) return false;
    const text = q => U.askText({ question: q, rel: info.rel, a: info.a, b: info.b, code: info.code, language: info.language });
    const W = CB.walk;
    if (W && typeof W.ask === 'function') {
      const asked = await question(ed, info);
      if (asked == null) return false;
      let ok;
      try { ok = await W.ask(text(asked.q), asked.images); } catch (err) { console.error(err); ok = false; }
      await showWalkthroughTab();
      if (ok !== false) return true;
      // The chat cannot take it now (an answer still coming, a walkthrough being written)
      if (await prefillSoon(text(asked.q), false)) {
        if (typeof W.addImages === 'function') W.addImages(asked.images);
        say('The walkthrough chat is busy: your question waits in its box', 5000);
      } else say('The walkthrough chat cannot take questions yet: it needs a generated walkthrough', 6000);
      return false;
    }
    await showWalkthroughTab();
    if (await prefillSoon('\n\n' + text(''), true)) return true;
    await CB.actions.copyText(text(''), 'the selection: paste it into the walkthrough chat', ed);
    return false;
  }

  // sendSelection sends the active editor's selection, as Mod+Alt+K does there.
  const sendSelection = () => {
    const ed = CB.groups && typeof CB.groups.activeEditor === 'function' ? CB.groups.activeEditor() : null;
    if (!ed) { say('Open a file and select code first'); return null; }
    return send(ed);
  };
  CB.claude = { send, sendSelection, sendChange, ask, target, label, sessions: () => sessions(true), available: () => !L.off };
})();
