'use strict';
// terminal.js: the right panel's Terminal tab (#bTerm, #bTermTabs). One xterm.js host per workspace,
// attached to the workspace's tmux sessions over /api/terminal/ws; CB.term is the API. An image
// pasted or dropped on a terminal is uploaded (CB.attach) and its absolute path pasted, which Claude
// Code and Codex attach as the image and a shell takes as text.

(() => {
  const XTERM_CSS = 'vendor/xterm-6.0.0.css';
  // The graphemes width provider counts emoji sequences (keycaps, ZWJ, skin tones, VS16) as tmux
  // 3.7b does, which unicode11 does not, so tmux's partial redraws land in the cells it means.
  const XTERM_JS = ['vendor/xterm-6.0.0.js', 'vendor/xterm-addon-fit-0.11.0.js', 'vendor/xterm-addon-web-links-0.12.0.js',
    'vendor/xterm-addon-unicode-graphemes-0.4.0.js', 'vendor/xterm-addon-webgl-0.19.0.js'];
  const FONT_SIZE = 13;
  const FONT = '"JetBrains Mono", Menlo, monospace';
  const ACK_STEP = 64 << 10;     // output bytes acknowledged at once; the server pauses the PTY at 1 MiB unacknowledged
  const INPUT_CHUNK = 256 << 10; // UTF-16 units per input message, at most 768 KiB as UTF-8: under the server's cap
  const RESIZE_DELAY = 60;       // ms; a splitter drag sends one resize, not one per frame
  const REFRESH_EVERY = 5000;    // ms; the session list follows the dashboard's polls at most this often
  const LIVED = 5000;            // ms a connection must last before reconnecting backs off from the start again
  // tmux asks for XTVERSION on every attach and holds a lone Esc for 500 ms until all its queries are
  // answered; xterm.js answers the others itself (the colour ones only once open, so connect after).
  const XTVERSION = '\x1bP>|xterm.js(6.0.0)\x1b\\';

  const openLink = (e, uri) => { if (e.metaKey && /^https?:\/\//i.test(uri)) window.open(uri, '_blank', 'noopener'); };
  // The colours are the theme's (theme.js): a terminal takes them as it starts, and again on cb:theme
  const OPTIONS = {
    allowProposedApi: true, // the graphemes width provider needs term.unicode
    fontFamily: FONT, fontSize: FONT_SIZE, lineHeight: 1, fontWeight: '400', fontWeightBold: '600',
    cursorStyle: 'block', cursorBlink: false, cursorInactiveStyle: 'outline',
    scrollback: 0, // tmux keeps the history, and its client puts xterm.js on the alternate screen anyway
    macOptionIsMeta: true, macOptionClickForcesSelection: true, altClickMovesCursor: false, rightClickSelectsWord: false,
    wordSeparator: ' ()[]{}\',"`│─', linkHandler: { activate: openLink, allowNonHttpProtocols: false }, logLevel: 'warn',
  };
  // Keys xterm.js would send otherwise, by modifiers (Shift, Alt, Ctrl, Meta) and key: Shift+Enter is
  // claude's newline, Esc+CR (xterm.js sends a plain CR); the rest are iTerm's natural text editing.
  const KEYMAP = { 'S Enter': '\x1b\r', 'A ArrowLeft': '\x1bb', 'A ArrowRight': '\x1bf', 'M ArrowLeft': '\x01', 'M ArrowRight': '\x05', 'M Backspace': '\x15' };
  const KINDS = [['shell', 'Shell'], ['claude', 'Claude'], ['codex', 'Codex']];
  const SHELLS = /^-?(zsh|bash|sh|fish)$/;
  // CLEAR_AFTER is how long after a program got its Ctrl+L the session's history is emptied: tmux
  // keeps a screen its program clears in the history (scroll-on-clear), so it goes once the program
  // has redrawn.
  const CLEAR_AFTER = 300;
  const CTRL_L = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌃L' : 'Ctrl+L';
  const MODIFIER_KEYS = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|FnLock|Hyper|Super|OS|NumLock|ScrollLock)$/;
  const X_ICON = '<svg viewBox="0 0 16 16" width="11" height="11"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const enc = new TextEncoder();

  // hosts: workspace path → { path, el, views: Map(name → view), infos (its sessions, /api/sessions),
  // closed (sessions whose tab was closed; they keep running), pinned (sessions of no workspace shown
  // here), active, loaded, error (why the last session list failed), retrying, emptyEl }. A view is
  // one session's xterm.js and socket, made the first time the session shows and kept until its tab
  // closes, the session ends or the workspace tab closes.
  const hosts = new Map();
  let shownLast = wbutil.shownTerms(store.get('term.active', {})); // workspace path → the session shown last
  let closedKept = wbutil.closedTerms(store.get('term.closed', {})); // workspace path → the sessions whose tab was closed
  let boardShown = wbutil.boardTerm(store.get('term.board', null)); // the workspace whose terminal shows beside the board
  let current = null;      // the workspace whose host shows in #bTerm
  let states = new Map();  // tmux session name → dashboard state
  let conversations = new Map(); // tmux session name → whether its exited claude left a conversation to resume
  let hostTitle = null;    // tmux's title for a pane whose program set none, the host name, once learned
  let xtermLoad = null, webglBroken = false, wantFocus = false, lastRefresh = 0;

  // post sends a mutation's fields as a JSON body and, for routes reading form values like the core
  // ones do, as query parameters too.
  const post = (path, body) => api(path, body, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  // postJSON posts for a route whose refusals say why in JSON: {ok, status, json, text}, json null
  // for a plain message. A 401 goes to the login page as api() does.
  async function postJSON(path, body) {
    const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = (await res.text()).trim();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    return { ok: res.ok, status: res.status, json, text: text || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });
  const said = r => (r.json && r.json.error) || r.text;
  const sessions = params => api('sessions', params).then(list => (Array.isArray(list) ? list : [])); // none may come as null
  const panelOpen = () => CB.rp.visible() && CB.rp.active() === 'terminal';
  const besideBoard = () => panelOpen() && CB.rp.place() === 'board';
  const termFocused = () => $('#bTerm').contains(document.activeElement);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

  // ---- loading

  // xterm.js (~800 KB) loads with the first terminal, like Mermaid; the fonts too, because xterm.js
  // measures its cells once. Its bundles are UMD: CB.loadScript runs them one after the other with
  // Monaco's AMD define hidden, so they set their globals.
  function loadXterm() {
    if (!xtermLoad) {
      if (!document.querySelector(`link[href="${XTERM_CSS}"]`)) document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: XTERM_CSS }));
      xtermLoad = XTERM_JS.reduce((p, src) => p.then(() => CB.loadScript(src)), Promise.resolve()).then(fontsReady);
      xtermLoad.catch(() => { xtermLoad = null; });
    }
    return xtermLoad;
  }

  function fontsReady() {
    const loads = ['', '600 '].map(w => document.fonts.load(`${w}${FONT_SIZE}px "JetBrains Mono"`));
    return Promise.race([Promise.all(loads), new Promise(r => setTimeout(r, 1500))]).catch(() => {});
  }

  // ---- workspaces and their sessions

  // workspacePath is the active workspace's directory: the workspace tab's, else the project's. null
  // while none is (the dashboard tab, no project).
  function workspacePath() {
    if (CB.ws) { const w = CB.ws.active(); return w && w.path && w.path.startsWith('/') ? w.path : null; }
    const p = proj();
    return p ? p.path : null;
  }

  // wsTab is a workspace's tab (CB.ws.list()): its key and state, 'open', 'pending' while its ticket
  // session is still to create the directory (cleaned once nothing will, its ticket finished or off
  // the board, note saying so), or 'gone'. Before the projects load nothing is known, so every
  // workspace counts as open.
  function wsTab(path) {
    const t = CB.ws && S.projects.length ? CB.ws.list().find(w => w.path === path) : null;
    return t || { path, key: null, state: 'open' };
  }

  function host(path) {
    let h = hosts.get(path);
    if (!h) {
      const el = document.createElement('div');
      el.className = 'term-host hidden';
      el.dataset.path = path;
      $('#bTerm').appendChild(el);
      hosts.set(path, h = { path, el, views: new Map(), infos: [], closed: new Set(closedKept[path] || []), pinned: new Set(), active: shownLast[path] || null,
        loaded: false, error: '', retrying: false, emptyEl: null });
    }
    return h;
  }

  // dropHost lets go of a workspace's terminals once its tab closed: the sockets close, so the tmux
  // clients detach, and the sessions keep running for when the workspace opens again.
  function dropHost(path) {
    const h = hosts.get(path);
    if (!h) return;
    if (path === boardShown) keepBoard(null);
    for (const v of [...h.views.values()]) dropView(v);
    h.el.remove();
    hosts.delete(path);
    if (current !== path) return;
    current = null;
    renderTabs();
    if (panelOpen()) renderNoWorkspace();
  }

  // tabsOf lists the sessions with a tab: all but those whose tab was closed, the ticket session
  // first, then as they were created.
  const tabsOf = h => h.infos.filter(s => !h.closed.has(s.name))
    .sort((a, b) => (b.role === 'ticket') - (a.role === 'ticket') || (+a.created || 0) - (+b.created || 0));

  function visibleView() {
    const h = current && hosts.get(current);
    return h && panelOpen() ? h.views.get(h.active) || null : null;
  }

  function remember(h, name) {
    h.active = name;
    shownLast = wbutil.rememberShown(shownLast, h.path, name);
    store.set('term.active', shownLast);
  }

  // keepClosedOf stores the sessions whose tab a workspace closed, so they wait in its Reopen list
  // after a reload too.
  function keepClosedOf(h) {
    closedKept = wbutil.keepClosed(closedKept, h.path, [...h.closed]);
    store.set('term.closed', closedKept);
  }

  // keepBoard stores the workspace whose terminal shows beside the board (null for none), which the
  // board's terminal shows again after a reload.
  function keepBoard(path) {
    if (path === boardShown) return;
    boardShown = path;
    store.set('term.board', path);
  }

  // setWorkspace shows a workspace's host; the other hosts' terminals stay connected meanwhile, until
  // their workspace tab closes (dropHost).
  function setWorkspace(path, focus = termFocused()) {
    if (!path || path === current) return;
    const old = visibleView();
    if (old) dropWebgl(old);
    current = path;
    host(path);
    for (const h of hosts.values()) h.el.classList.toggle('hidden', h.path !== path);
    $('#bTerm').querySelector(':scope > .term-empty')?.remove();
    renderTabs();
    if (panelOpen()) reveal(focus);
  }

  // reveal shows the current host, at once when its sessions are known, and reloads them.
  function reveal(focus) {
    const h = current && hosts.get(current);
    if (!h) { renderNoWorkspace(); return; }
    if (besideBoard()) keepBoard(current);
    if (h.loaded) showActive(focus);
    refresh(h.path, focus && !h.loaded);
  }

  // refresh reloads a workspace's sessions, then shows the active one if the workspace is shown. A
  // failure shows in the pane, with Retry, while the workspace has no terminal to show.
  async function refresh(path = current, focus = false) {
    if (!path) return;
    const h = host(path);
    const asked = Date.now();
    let list;
    try { list = await sessions({ workspace: path }); } catch (err) {
      if (hosts.get(path) !== h) return;
      h.error = err.message || 'the server did not answer';
      if (path === current && panelOpen()) showActive(focus);
      return;
    }
    if (hosts.get(path) !== h) return; // its tab closed meanwhile
    h.error = '';
    const gone = [...h.closed].filter(n => !list.some(s => s.name === n));
    for (const n of gone) h.closed.delete(n);
    if (gone.length) keepClosedOf(h);
    learnHostTitle(h, list, asked);
    if (path === current) lastRefresh = Date.now();
    h.infos = list.concat(h.infos.filter(s => h.pinned.has(s.name) && !list.some(x => x.name === s.name)));
    h.loaded = true;
    const tabs = tabsOf(h);
    if (!tabs.some(s => s.name === h.active)) h.active = (tabs[0] || {}).name || null;
    if (path !== current) return;
    renderTabs();
    if (panelOpen()) showActive(focus);
  }

  // retry lists a workspace's sessions again after the list failed.
  async function retry(h) {
    h.retrying = true;
    layout(h);
    await refresh(h.path, true);
    h.retrying = false;
    if (hosts.get(h.path) !== h || h.path !== current || !panelOpen()) return;
    layout(h);
    h.el.querySelector('.term-empty:not(.hidden) [data-retry]')?.focus();
  }

  // learnHostTitle finds the host name, which the session list leaves out of titles (tmux titles a
  // pane with it until its program sets one): a terminal's title from before the list was asked
  // for, of a session the list gives no title. paneTitle leaves it out of live titles too.
  function learnHostTitle(h, list, asked) {
    for (const s of list) {
      const v = h.views.get(s.name);
      if (s.title && s.title === hostTitle) hostTitle = null; // a program's title after all
      else if (!s.title && v && v.title && v.titledAt < asked) hostTitle = v.title;
    }
  }

  // showActive shows the current host's active session, opening its terminal the first time, and
  // gives it the pane's size, the WebGL renderer and, when asked, the keyboard.
  async function showActive(focus) {
    const h = current && hosts.get(current);
    if (!h) { renderNoWorkspace(); return; }
    layout(h);
    const name = h.active;
    if (!panelOpen()) return;
    if (!h.loaded || !name) { if (focus) h.el.querySelector('.term-empty:not(.hidden) button:not(:disabled)')?.focus(); return; }
    const v = view(h, name);
    try { await loadXterm(); } catch (err) { toast('Cannot load the terminal: ' + err.message); return; }
    if (h.active !== name || current !== h.path || !panelOpen() || v.closing) return;
    if (!v.term) start(v);
    else if (v.waiting) connect(v);
    if (v.bell) { v.bell = false; renderTabs(); }
    fitView(v);
    if (!v.webgl) attachWebgl(v);
    if (focus) v.term.focus();
  }

  // layout shows the host's active view only and, when it has no tab, the ways to start one, or why
  // its sessions could not be listed.
  function layout(h) {
    for (const v of h.views.values()) {
      const on = v.name === h.active;
      v.el.classList.toggle('hidden', !on);
      if (!on) dropWebgl(v);
    }
    if (h.loaded ? tabsOf(h).length : !h.error) { h.emptyEl?.classList.add('hidden'); return; }
    if (!h.emptyEl) h.emptyEl = Object.assign(document.createElement('div'), { className: 'term-empty' });
    setHTML(h.emptyEl, h.error ? failedHTML(h) : emptyHTML(h));
    h.el.appendChild(h.emptyEl);
    h.emptyEl.classList.remove('hidden');
  }

  // emptyHTML offers new sessions in an open workspace. One whose directory does not exist offers
  // none, as the server would refuse them: a pending one only its ticket session, which creates
  // the directory, and a cleaned one not even that. Sessions whose tab was closed can be reopened.
  function emptyHTML(h) {
    const t = wsTab(h.path), name = `<b>${esc(basename(h.path))}</b>`;
    const running = h.infos.filter(s => h.closed.has(s.name));
    let head = `No terminal in ${name}`;
    let btns = KINDS.map(([k, l], i) => `<button class="tbtn${i ? '' : ' primary'}" data-kind="${k}">New ${l}</button>`).join('');
    if (t.cleaned) {
      head = esc(t.note);
      btns = '';
    } else if (t.state === 'pending') {
      head = `${name} doesn't exist yet: the ticket session creates it`;
      btns = t.key && !h.infos.some(s => s.role === 'ticket') ? `<button class="tbtn primary" data-ticket="${esc(t.key)}">New Ticket Session…</button>` : '';
    } else if (t.state === 'gone') {
      head = `${name} is no longer a project, so no terminal starts in it`;
      btns = '';
    }
    return `<div>${head}</div>` + (btns ? `<div class="term-empty-btns">${btns}</div>` : '') +
      (running.length ? `<div class="term-empty-btns"><span>Still running:</span>${running.map(s => `<button class="tbtn" data-reopen="${esc(s.name)}" title="${esc(s.name)}">${esc(dashutil.sessionLabel(s))}</button>`).join('')}</div>` : '');
  }

  const failedHTML = h => `<div>Cannot list terminal sessions: ${esc(h.error)}</div><div class="term-empty-btns">` +
    `<button class="tbtn primary" data-retry${h.retrying ? ' disabled>Retrying…' : '>Retry'}</button></div>`;

  function renderNoWorkspace() {
    const el = $('#bTerm');
    if (!el.querySelector(':scope > .term-empty')) el.insertAdjacentHTML('beforeend', '<div class="term-empty">Open a workspace to use the terminal</div>');
  }

  // ---- one session's terminal

  function view(h, name) {
    let v = h.views.get(name);
    if (v) return v;
    const el = document.createElement('div');
    el.className = 'term-view';
    el.dataset.name = name;
    el.innerHTML = '<div class="term-msg hidden"></div>';
    h.el.appendChild(el);
    v = { name, host: h, el, msg: el.firstChild, term: null, fit: null, ws: null, webgl: null, connected: false, everConnected: false,
      openedAt: 0, attempts: 0, timer: 0, waiting: false, resizeTimer: 0, acked: 0, bell: false, title: '', titledAt: 0, attachTitle: false, scrolled: false, closing: false };
    h.views.set(name, v);
    return v;
  }

  // start opens the session's terminal in its (shown) element and connects it.
  function start(v) {
    const term = new Terminal({ ...OPTIONS, theme: themes.terminal(themes.current()) });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new UnicodeGraphemesAddon.UnicodeGraphemesAddon());
    term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
    term.attachCustomKeyEventHandler(keyHandler(v));
    term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => { send(v, enc.encode(XTVERSION)); return true; });
    term.parser.registerOscHandler(52, osc52);
    term.onData(d => { for (const part of dashutil.chunkText(d, INPUT_CHUNK)) send(v, enc.encode(part)); });
    term.onBinary(d => send(v, Uint8Array.from(d, c => c.charCodeAt(0) & 255)));
    term.onResize(() => { clearTimeout(v.resizeTimer); v.resizeTimer = setTimeout(() => sendSize(v), RESIZE_DELAY); });
    // tmux sends the pane's title as a client attaches, then each title its program sets
    term.onTitleChange(t => { v.title = t; v.titledAt = v.attachTitle ? 0 : Date.now(); v.attachTitle = false; renderTabs(); });
    term.onBell(() => { if (v !== visibleView() || !document.hasFocus()) { v.bell = true; renderTabs(); } });
    // In a shell a wheel-up puts the pane in tmux's copy mode, which would swallow what is typed or
    // pasted next (typed); the key handler covers keys.
    v.el.addEventListener('wheel', e => { if (e.deltaY < 0) v.scrolled = true; }, { capture: true, passive: true });
    for (const type of ['paste', 'input']) v.el.addEventListener(type, () => typed(v), true);
    if (CB.attach) CB.attach.intercept(v.el, files => pasteImages(v, files));
    term.open(v.el);
    v.term = term;
    v.fit = fit;
    fitView(v);
    connect(v);
  }

  function connect(v) {
    clearTimeout(v.timer);
    v.waiting = false;
    if (v.closing) return;
    if (v.ws) { v.ws.onclose = null; v.ws.close(); }
    if (v.everConnected) v.term.reset(); // a dropped tmux client leaves its modes behind; attaching repaints
    const url = new URL('/api/terminal/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = new URLSearchParams({ name: v.name, cols: v.term.cols, rows: v.term.rows });
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    v.ws = ws;
    v.acked = 0;
    v.attachTitle = true;
    status(v, v.everConnected ? 'Reconnecting…' : 'Connecting…');
    ws.onopen = () => {
      v.connected = v.everConnected = true;
      v.openedAt = Date.now();
      status(v, '');
      sendSize(v);
      renderTabs();
      retryWaiting(); // the server is back for the others too
    };
    ws.onmessage = e => { if (!v.closing && typeof e.data !== 'string') output(v, ws, new Uint8Array(e.data)); };
    ws.onclose = () => { if (v.ws === ws) closed(v); };
  }

  // output shows bytes from the PTY and acknowledges them once xterm.js has parsed them, so the
  // server stops reading the PTY while the page falls behind.
  function output(v, ws, chunk) {
    v.term.write(chunk, () => {
      if (v.ws !== ws) return;
      v.acked += chunk.length;
      if (v.acked >= ACK_STEP) { control(v, { type: 'ack', bytes: v.acked }); v.acked = 0; }
    });
  }

  const send = (v, data) => { if (v.ws && v.ws.readyState === WebSocket.OPEN) v.ws.send(data); };
  const control = (v, msg) => send(v, JSON.stringify(msg));
  const sendSize = v => control(v, { type: 'resize', cols: v.term.cols, rows: v.term.rows });

  // typed runs before input someone typed or pasted goes out. After a wheel-up it first asks the
  // server to leave tmux's copy mode, if the pane is in it, so the input reaches the program whole.
  // The wheel's own mouse reports never come through here.
  function typed(v) {
    if (!v.scrolled) return;
    v.scrolled = false;
    control(v, { type: 'exit-copy-mode' });
  }

  // pasteImages uploads images pasted or dropped on a session's terminal (CB.attach.intercept took
  // them from xterm.js), one after the other, and pastes each one's absolute path and a space as
  // xterm.js pastes text (bracketed while the program asks for it): Claude Code and Codex attach the
  // image, a shell gets the path. Outside claude a toast says what went in.
  async function pasteImages(v, files) {
    for (const file of files) {
      let a;
      try { a = await CB.attach.upload(file); } catch (err) { toast(`Cannot paste ${file.name || 'the image'}: ${err.message}`, 6000); continue; }
      if (v.closing || !v.term) return;
      typed(v);
      v.term.paste(a.path + ' ');
      const info = infoOf(v.name);
      if (!info || info.kind !== 'claude') toast(`Image pasted as ${a.path}`, 5000);
    }
  }

  // closed handles a dropped connection. Workbench restarting (1006), a detach from elsewhere and the
  // session ending (both 1000) look alike, so it asks whether the session still exists: if so it
  // reconnects, backing off, else the tab goes.
  async function closed(v) {
    const lived = v.openedAt ? Date.now() - v.openedAt : 0;
    v.connected = false;
    v.ws = null;
    v.openedAt = 0;
    renderTabs();
    if (v.closing) return;
    if (lived > LIVED) v.attempts = 0;
    status(v, 'Reconnecting…');
    let alive = true; // when the server cannot say, keep trying
    try { alive = (await sessions()).some(s => s.name === v.name); } catch { /* down or restarting */ }
    if (v.closing || v.ws) return;
    if (!alive) { v.host.pinned.delete(v.name); dropView(v); refresh(v.host.path); return; }
    v.waiting = true;
    v.timer = setTimeout(() => connect(v), dashutil.backoff(v.attempts++));
  }

  // retryWaiting reconnects the terminals waiting out their back-off now.
  function retryWaiting() {
    for (const h of hosts.values()) for (const v of h.views.values()) if (v.waiting) connect(v);
  }

  function dropView(v) {
    v.closing = true;
    clearTimeout(v.timer);
    clearTimeout(v.resizeTimer);
    if (v.ws) v.ws.close();
    v.term?.dispose();
    v.el.remove();
    v.host.views.delete(v.name);
  }

  function status(v, text) {
    v.msg.textContent = text;
    v.msg.classList.toggle('hidden', !text);
  }

  // attachWebgl gives the shown terminal the WebGL renderer, which draws box and block characters
  // pixel-exact. Browsers cap live WebGL contexts, so hidden terminals go back to the DOM renderer,
  // as do all after WebGL failed once; a lost context falls back to it too.
  function attachWebgl(v) {
    if (webglBroken) return;
    try {
      const gl = new WebglAddon.WebglAddon();
      gl.onContextLoss(() => { if (v.webgl === gl) v.webgl = null; gl.dispose(); });
      v.term.loadAddon(gl);
      v.webgl = gl;
    } catch (err) {
      webglBroken = true;
      console.warn('terminal: no WebGL, using the DOM renderer:', err.message);
    }
  }

  function dropWebgl(v) {
    if (!v.webgl) return;
    v.webgl.dispose();
    v.webgl = null;
  }

  // fitView sizes the terminal to its element, unless that is hidden or collapsed (0×0), which
  // must never reach the PTY.
  function fitView(v) {
    if (!v.term || !v.el.clientWidth || !v.el.clientHeight) return;
    try { v.fit.fit(); } catch (err) { console.warn('terminal fit:', err.message); }
  }

  // keyHandler sends the KEYMAP keys. It stops every event of such a key (keydown, keypress, keyup),
  // or xterm.js would send the key's own bytes as well. Any key that types (not a lone modifier, not a
  // Cmd shortcut of the browser's) goes through typed first. Ctrl+L is Clear History: the program
  // gets it as typed (a shell clears its screen and redraws its prompt), and the session's history is
  // emptied after it. Cmd+K (Ctrl+K off the Mac) never gets here: it is the palette's chord
  // (palette.js).
  function keyHandler(v) {
    const swallow = (e, act) => { if (e.type === 'keydown') { typed(v); act(); } e.preventDefault(); return false; };
    return e => {
      if (e.type === 'keydown' && !e.metaKey && !MODIFIER_KEYS.test(e.key)) typed(v);
      if (e.isComposing || e.keyCode === 229) return true;
      if (e.type === 'keydown' && !e.repeat && wbutil.clearKey(e)) emptyHistory(v.name, CLEAR_AFTER);
      const mods = (e.shiftKey ? 'S' : '') + (e.altKey ? 'A' : '') + (e.ctrlKey ? 'C' : '') + (e.metaKey ? 'M' : '');
      const seq = KEYMAP[mods + ' ' + e.key];
      if (seq) return swallow(e, () => v.term.input(seq));
      return true;
    };
  }

  // emptyHistory empties a session's tmux history, after wait ms.
  function emptyHistory(name, wait = 0) {
    const go = () => post('sessions/clear', { name }).catch(err => toast('Cannot clear the history: ' + err.message));
    if (wait > 0) setTimeout(go, wait); else go();
  }

  // clear is Clear History from a menu or the palette: a shell gets Ctrl+L to clear its screen, as the
  // key would type it (claude binds Ctrl+L to clearing its prompt, so other programs keep their
  // screen), then the session's tmux history is emptied.
  function clear(name) {
    const h = current && hosts.get(current), v = h && h.views.get(name);
    const info = h && h.infos.find(s => s.name === name);
    const shell = !!(v && v.term && info && SHELLS.test(info.command || ''));
    if (shell) v.term.input('\x0c');
    emptyHistory(name, shell ? CLEAR_AFTER : 0);
  }

  // osc52 copies what a program, or tmux's copy mode, sends with OSC 52 (any target) to the
  // clipboard. It never answers a '?' query, so nothing in a terminal can read the clipboard.
  function osc52(data) {
    const sep = data.indexOf(';');
    const payload = sep < 0 ? '' : data.slice(sep + 1);
    if (!payload || payload === '?' || !navigator.clipboard) return true;
    try {
      const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
      navigator.clipboard.writeText(new TextDecoder().decode(bytes)).catch(() => {});
    } catch { /* not base64 */ }
    return true;
  }

  // ---- session tabs (#bTermTabs)

  // setHTML replaces an element's content only when it changed, so the redraws that follow polls
  // never swap a button out from under a click.
  const shownHTML = new WeakMap();
  function setHTML(el, html) {
    if (shownHTML.get(el) === html) return;
    el.innerHTML = html;
    shownHTML.set(el, html);
  }

  // The session tabs scroll sideways in their own strip, so the + after them stays in reach.
  const tabsBar = $('#bTermTabs');
  tabsBar.innerHTML = '<span class="term-tabs"></span><button class="term-add" data-menu title="New terminal session">+</button>';
  const tabStrip = tabsBar.firstElementChild;
  let revealedTab = ''; // the workspace, its active session and its tabs, when that tab was last scrolled into view

  function renderTabs() {
    const h = current && hosts.get(current);
    tabsBar.classList.toggle('no-workspace', !h);
    const left = tabStrip.scrollLeft;
    setHTML(tabStrip, h ? tabsOf(h).map(s => tabHtml(h, s)).join('') : '');
    tabStrip.scrollLeft = left;
    revealTab(h);
  }

  // revealTab scrolls the active tab into view when it or the tabs changed (a session shown before
  // the list had it moves once the list comes), leaving manual scrolling alone otherwise.
  function revealTab(h) {
    const el = tabStrip.querySelector('.term-tab.active');
    const key = el ? [h.path, h.active, ...[...tabStrip.children].map(c => c.dataset.name)].join('\n') : '';
    if (!el || key === revealedTab || !tabStrip.clientWidth) return;
    revealedTab = key;
    const er = el.getBoundingClientRect(), sr = tabStrip.getBoundingClientRect();
    if (er.left < sr.left) tabStrip.scrollLeft -= sr.left - er.left;
    else if (er.right > sr.right) tabStrip.scrollLeft += er.right - sr.right;
  }

  // paneTitle is the title the session's program set: the session list's, which leaves out the host
  // name tmux titles a pane with until then, or the terminal's own once the program changed it
  // since the terminal attached, unless that is the host name too.
  const paneTitle = (v, s) => (v && v.titledAt ? (v.title === hostTitle ? '' : v.title) : s.title);

  function tabHtml(h, s) {
    const v = h.views.get(s.name);
    const offline = v && v.everConnected && !v.connected;
    const state = states.get(s.name) || (s.dead ? 'exited' : 'idle');
    const cls = ['term-tab', s.name === h.active && 'active', v && v.bell && 'bell', offline && 'offline'].filter(Boolean).join(' ');
    const exit = s.dead && 'exited' + (s.deadStatus != null && s.deadStatus !== '' ? ' with status ' + s.deadStatus : '');
    const tip = [s.name, paneTitle(v, s), exit, offline && 'reconnecting…'].filter(Boolean).join('\n');
    return `<button class="${cls}" data-name="${esc(s.name)}" title="${esc(tip)}"><span class="cb-dot" data-state="${state}"></span>` +
      `<span class="term-tab-label">${esc(dashutil.sessionLabel(s))}</span><span class="term-tab-x" title="Close the tab (asks whether to end the session)">${X_ICON}</span></button>`;
  }

  function activate(name, focus) {
    const h = current && hosts.get(current);
    if (!h) return;
    if (h.active !== name) remember(h, name);
    renderTabs();
    showActive(focus);
  }

  // closeTab closes a session's tab and terminal; the session keeps running and can be reopened
  // from the + menu.
  function closeTab(name) {
    const h = current && hosts.get(current);
    if (!h) return;
    h.closed.add(name);
    keepClosedOf(h);
    h.pinned.delete(name);
    const v = h.views.get(name);
    if (v) dropView(v);
    if (h.active === name) h.active = (tabsOf(h)[0] || {}).name || null;
    renderTabs();
    showActive(false);
  }

  function tabMenu(tab) {
    const h = current && hosts.get(current), name = tab.dataset.name;
    const info = h && h.infos.find(s => s.name === name);
    if (!info) return;
    const items = [{ html: '<span class="mcheck"></span><span>Close Tab…</span>', title: 'Asks whether to end the session too', action: () => { askClose(name); } }];
    // The dashboard knows whether an exited claude left a conversation; Resume finds out otherwise.
    if (info.dead && info.kind === 'claude') {
      items.push(conversations.get(name) === false
        ? { html: '<span class="mcheck">⟳</span><span>Restart Claude</span>', title: 'Claude exited before a conversation began: start it again', action: () => { restart(name); } }
        : { html: '<span class="mcheck">⟳</span><span>Resume Claude</span>', action: () => { resume(name); } });
    }
    items.push({ html: `<span class="mcheck"></span><span>Clear History</span><span class="msub">${CTRL_L}</span>`, action: () => clear(name) });
    items.push('sep', { html: '<span class="mcheck"></span><span>Kill Session…</span>', action: () => { kill(name); } });
    showMenu(tab, items);
  }

  // addMenu: new sessions (in a workspace that does not exist only its ticket session), the running
  // sessions whose tab was closed, and killing the shown one.
  function addMenu(anchor) {
    const h = current && hosts.get(current);
    const t = wsTab(current);
    const groups = [];
    if (t.state === 'open') groups.push(KINDS.map(([kind, label]) => ({ html: `<span class="mcheck">+</span><span>New ${label}</span>`, action: () => { newSession(kind); } })));
    else if (t.state === 'pending' && !t.cleaned && t.key && !(h && h.infos.some(s => s.role === 'ticket'))) groups.push([{ html: '<span class="mcheck">+</span><span>New Ticket Session…</span>', action: () => { newTicket(t.key); } }]);
    const running = h ? h.infos.filter(s => h.closed.has(s.name)) : [];
    if (running.length) groups.push(running.map(s => ({
      html: `<span class="mcheck"></span><span>Reopen ${esc(dashutil.sessionLabel(s))}</span>${dashutil.sessionLabel(s) === s.name ? '' : `<span class="msub">${esc(s.name)}</span>`}`,
      action: () => { show(s.name); },
    })));
    const shown = h && h.infos.find(s => s.name === h.active && !h.closed.has(s.name));
    const end = [];
    if (shown) end.push({ html: `<span class="mcheck"></span><span>Kill ${esc(dashutil.sessionLabel(shown))}…</span>`, action: () => { kill(shown.name); } });
    if (h && h.infos.length) end.push({ html: '<span class="mcheck"></span><span>End Sessions…</span>', title: 'End any of this workspace\'s sessions, open or not', action: () => { askEnd(); } });
    if (end.length) groups.push(end);
    if (!groups.length) groups.push([{ html: `<span class="mcheck"></span><span class="msub">${esc(unavailable(t))}</span>`, action: () => true }]);
    showMenu(anchor, groups.flatMap((g, i) => (i ? ['sep', ...g] : g)));
  }

  // unavailable says why a workspace that does not exist takes no new session.
  const unavailable = t => (t.cleaned ? t.note : t.state === 'pending' ? `${basename(t.path)} doesn't exist yet: the ticket session creates it` : `${basename(t.path)} is no longer a project`);

  // ---- API (CB.term)

  // newSession starts a shell, claude or codex session in the active workspace and shows it.
  async function newSession(kind) {
    const path = workspacePath() || current;
    if (!path) { toast('Open a workspace first'); return null; }
    const t = wsTab(path);
    if (t.state !== 'open') { toast(`Cannot start ${kind}: ${unavailable(t)}`); return null; }
    setWorkspace(path);
    if (!panelOpen()) { wantFocus = true; CB.rp.show('terminal'); }
    const { cols, rows } = size();
    let res;
    try { res = await post('sessions', { kind, workspace: path, cols, rows }); } catch (err) { toast(`Cannot start ${kind}: ${err.message}`); return null; }
    await show(res.name);
    return res.name;
  }

  // newTicket asks for a ticket session in the dashboard's dialog.
  function newTicket(key) {
    if (CB.dash && typeof CB.dash.newTicketSession === 'function') CB.dash.newTicketSession(key);
    else toast('Ticket sessions are not available');
  }

  const infoOf = name => [...hosts.values()].flatMap(h => h.infos).find(s => s.name === name);

  // show reveals a session's terminal in its workspace, opening the panel (and, with workspace
  // tabs, the workspace's tab).
  async function show(name, { workspace = null, keepDashboard = false } = {}) {
    let info = infoOf(name);
    // a session moved into another workspace (Move, Create Workspace) is listed under the one it left
    // until that lists its sessions again: the server knows where it is now
    if (!info || (workspace && info.workspace && info.workspace !== workspace)) {
      try { info = (await sessions()).find(s => s.name === name) || info; } catch { /* reported below */ }
    }
    if (!info) { toast(`No terminal session “${name}”`); return false; }
    // workspace places a session that names none; keepDashboard leaves a shown dashboard in place
    // (the board's Attach), the panel showing the session beside it
    const path = info.workspace || workspace || current || workspacePath();
    if (!path) { toast('Open a workspace first'); return false; }
    if (info.workspace) left(name, path);
    const h = host(path);
    if (h.closed.delete(name)) keepClosedOf(h);
    if (!info.workspace) h.pinned.add(name);
    if (!h.infos.some(s => s.name === name)) h.infos.push(info);
    remember(h, name);
    // CB.ws.active() is the workspace under the dashboard, so a shown dashboard needs the tab too
    const dashShown = !$('#dash').classList.contains('hidden');
    if (CB.ws && !(dashShown && keepDashboard) && (dashShown || (info.workspace && path !== workspacePath()))) CB.ws.open(path, { activate: true });
    if (!panelOpen()) { setWorkspace(path); wantFocus = true; CB.rp.show('terminal'); }
    else if (path !== current) setWorkspace(path, true);
    else { renderTabs(); reveal(true); }
    return true;
  }

  // left forgets a session in the workspaces other than path, the one it belongs to now: their tab
  // and terminal of it go.
  function left(name, path) {
    for (const o of hosts.values()) {
      if (o.path === path || !o.infos.some(s => s.name === name)) continue;
      const v = o.views.get(name);
      if (v) dropView(v);
      o.infos = o.infos.filter(s => s.name !== name);
      o.pinned.delete(name);
      if (o.closed.delete(name)) keepClosedOf(o);
      if (o.active === name) o.active = (tabsOf(o)[0] || {}).name || null;
    }
  }

  // kill ends a tmux session and everything running in it, after asking (CB.confirm); a second Kill
  // of it meanwhile does nothing.
  const killing = new Set();
  async function kill(name) {
    if (killing.has(name)) return false;
    killing.add(name);
    try {
      if (!(await CB.confirm({ title: `Kill the terminal session “${name}”?`, text: 'The programs running in it stop.', ok: 'Kill', danger: true }))) return false;
      try { await api('sessions', { name }, { method: 'DELETE' }); } catch (err) { toast(`Cannot kill ${name}: ${err.message}`); return false; }
      forget(name);
      return true;
    } finally {
      killing.delete(name);
    }
  }

  // forget drops what the page keeps of a session that was killed.
  function forget(name) {
    for (const h of hosts.values()) {
      const v = h.views.get(name);
      if (v) dropView(v);
      h.pinned.delete(name);
      if (h.closed.delete(name)) keepClosedOf(h);
      h.infos = h.infos.filter(s => s.name !== name);
      if (h.active === name) h.active = (tabsOf(h)[0] || {}).name || null;
    }
    renderTabs();
    if (panelOpen()) showActive(false);
  }

  // ---- closing and ending sessions

  const busyStates = ['working', 'waiting', 'starting'];
  const stateOf = s => states.get(s.name) || (s.dead ? 'exited' : 'idle');

  // modal shows a dialog in the app's style, giving the keyboard back to where it was once it closes.
  function modal(cls, html) {
    document.querySelector('.modal.' + cls)?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal ' + cls;
    m.setAttribute('data-own-keys', '');
    m.innerHTML = `<div class="form">${html}</div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && document.contains(opener)) opener.focus();
    };
    back.onclick = close;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    $('.cancel', m).onclick = close;
    return { m, close };
  }

  // askClose closes a session's tab, by default ending the session too, a destructive action: Close in
  // the danger style, the keyboard starting on Cancel. Unchecked, the session keeps running, the + menu
  // can reopen it, and Close Tab Only is the dialog's primary action.
  function askClose(name) {
    const info = infoOf(name);
    if (!info) { closeTab(name); return; }
    const state = stateOf(info);
    const note = (info.kind === 'claude' ? 'Its conversation can be resumed later.' : 'Programs running in it stop.') +
      (busyStates.includes(state) ? ` It is ${state} now: ending it stops that.` : '');
    const { m, close } = modal('term-close', `<h2>Close ${esc(dashutil.sessionLabel(info))}?</h2>
      <label class="tc-check"><input type="checkbox" class="end" checked><span>Also end the session <span class="tc-note">${esc(note)}</span></span></label>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn danger ok">Close</button></div>`);
    const ok = $('.ok', m), end = $('.end', m);
    end.addEventListener('change', () => {
      ok.textContent = end.checked ? 'Close' : 'Close Tab Only';
      ok.classList.toggle('danger', end.checked);
      ok.classList.toggle('primary', !end.checked);
    });
    ok.onclick = async () => {
      if (!end.checked) { close(); closeTab(name); return; }
      ok.disabled = true;
      const failed = await endSessions([name]);
      if (failed.length) { $('.err', m).textContent = failed[0]; ok.disabled = false; return; }
      close();
    };
    m.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.target.closest('button')) { e.preventDefault(); ok.click(); } });
    $('.cancel', m).focus(); // on Cancel, as every question before a destructive action starts (CB.confirm)
  }

  // askEnd lists this workspace's sessions, open or not, to end any of them: the idle and exited ones
  // checked to begin with, a working or waiting one not.
  function askEnd() {
    const h = current && hosts.get(current);
    const list = h ? h.infos.slice() : [];
    if (!list.length) { toast('No sessions in this workspace'); return; }
    const rows = list.map(s => {
      const state = stateOf(s), busy = busyStates.includes(state), label = dashutil.sessionLabel(s);
      const note = [label !== s.name && s.name, busy && 'ending it stops what it is doing'].filter(Boolean).join(' — ');
      return `<label class="tc-check"><input type="checkbox" data-name="${esc(s.name)}"${busy ? '' : ' checked'}><span>${esc(label)}` +
        `<span class="tc-state${busy ? ' tc-warn' : ''}">${esc(s.kind || 'shell')} · ${esc(state)}${h.closed.has(s.name) ? ' · tab closed' : ''}</span>` +
        (note ? `<span class="tc-note">${esc(note)}</span>` : '') + '</span></label>';
    }).join('');
    const { m, close } = modal('term-end', `<h2>End sessions in ${esc(basename(current))}</h2>
      <div class="tc-list">${rows}</div>
      <div class="tc-sel"><button class="all">Select all</button> · <button class="none">Select none</button></div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn danger ok">End Selected</button></div>`);
    const boxes = [...m.querySelectorAll('input[data-name]')], ok = $('.ok', m), err = $('.err', m);
    const ready = () => { const n = boxes.filter(b => b.checked).length; ok.disabled = !n; ok.textContent = n ? `End ${n} Session${n === 1 ? '' : 's'}` : 'End Selected'; };
    for (const b of boxes) b.addEventListener('change', ready);
    $('.all', m).onclick = () => { for (const b of boxes) b.checked = true; ready(); };
    $('.none', m).onclick = () => { for (const b of boxes) b.checked = false; ready(); };
    ok.onclick = async () => {
      ok.disabled = true;
      err.textContent = '';
      const failed = await endSessions(boxes.filter(b => b.checked).map(b => b.dataset.name));
      if (!failed.length) { close(); return; }
      err.textContent = failed.join('\n');
      for (const b of boxes) if (!infoOf(b.dataset.name)) b.closest('label').remove();
      boxes.splice(0, boxes.length, ...m.querySelectorAll('input[data-name]'));
      ready();
    };
    ready();
    $('.cancel', m).focus(); // on Cancel, as every question before a destructive action starts (CB.confirm)
  }

  // endSessions ends the sessions one at a time, forgetting each one ended (one already gone counts),
  // and returns why the others could not be ended.
  async function endSessions(names) {
    const failed = [];
    for (const name of names) {
      try {
        await api('sessions', { name }, { method: 'DELETE' });
        forget(name);
      } catch (err) {
        if (/no such session/.test(err.message)) forget(name); else failed.push(`Cannot end ${name}: ${err.message}`);
      }
    }
    return failed;
  }

  // resume restarts claude in a session whose claude exited, continuing its conversation. When
  // claude exited before one began, there is none: it offers to restart claude instead (CB.confirm),
  // which a second Resume meanwhile leaves to that question.
  const restarting = new Set();
  async function resume(name) {
    if (restarting.has(name)) return;
    const r = await postJSON('sessions/resume', { name }).catch(failed);
    if (r.status === 409 && r.json && r.json.error === 'no-conversation') {
      if (restarting.has(name)) return;
      restarting.add(name);
      try {
        if (await CB.confirm({ title: 'Restart claude in a new conversation?', text: `Claude exited in “${name}” before a conversation began, so there is nothing to resume.`, ok: 'Restart' })) await restart(name);
      } finally {
        restarting.delete(name);
      }
      return;
    }
    if (!r.ok) { toast('Cannot resume: ' + ((r.json && r.json.detail) || said(r)), 6000); return; }
    refresh();
  }

  // restart starts claude afresh in a session whose claude exited. The ticket's own session, told by
  // its tags, goes through the ticket route, which starts a new launch in its dead pane; another
  // becomes a new claude session in its workspace, and the dead one goes once that started.
  async function restart(name) {
    const info = infoOf(name);
    if (!info) { toast(`No terminal session “${name}”`); return; }
    const { cols, rows } = size();
    if (info.role === 'ticket' && info.ticket) {
      const r = await postJSON('sessions/ticket', { ticket: info.ticket, cols, rows, replace: true }).catch(failed);
      const running = r.status === 409 && r.json && r.json.dead === false; // resumed from elsewhere meanwhile
      if (!r.ok && !running) { toast('Cannot restart: ' + said(r)); return; }
      await refresh(info.workspace || current);
      await show((r.json && r.json.name) || name);
      return;
    }
    let res;
    try { res = await post('sessions', { kind: 'claude', workspace: info.workspace || current, cols, rows }); } catch (err) { toast('Cannot restart: ' + err.message); return; }
    try { await api('sessions', { name }, { method: 'DELETE' }); } catch { /* gone already */ }
    forget(name);
    await show(res.name);
  }

  // toggle shows or hides the terminal. From the keyboard (Alt+F12) it first moves the focus into a
  // shown terminal, as in IntelliJ. Over the dashboard the terminal shows beside it.
  function toggle(fromKeys) {
    if (panelOpen() && (!fromKeys || termFocused())) {
      CB.rp.hide();
      focusMain();
      return;
    }
    open();
  }

  // open shows the terminal, its shown session taking the keyboard.
  function open() {
    if (panelOpen()) { showActive(true); return; }
    wantFocus = true;
    CB.rp.show('terminal');
  }

  // size is the size a new session starts with: the shown terminal's, else what the pane fits.
  function size() {
    const v = visibleView() || [...hosts.values()].flatMap(h => [...h.views.values()]).find(x => x.term);
    if (v && v.term) return { cols: v.term.cols, rows: v.term.rows };
    const el = $('#bTerm');
    const w = (el.clientWidth || CB.rp.width()) - 12;
    const h = (el.clientHeight || innerHeight - 90) - 4; // the window less the workspace strip, the panel's head and the status bar
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${FONT_SIZE}px ${FONT}`;
    const m = ctx.measureText('W');
    const cellH = Math.ceil(m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) || Math.ceil(FONT_SIZE * 1.3);
    return { cols: clamp(Math.floor(w / (m.width || FONT_SIZE * 0.6)), 20, 400), rows: clamp(Math.floor(h / cellH), 5, 150) };
  }

  // ---- wiring

  // The Terminal tab shows the workspace shown last, or while none has shown yet (a page booting
  // beside the board) the one the board's terminal showed.
  CB.rpTabs.terminal = {
    show() {
      const focus = wantFocus;
      wantFocus = false;
      const path = current || (CB.rp.place() === 'board' && boardShown) || workspacePath();
      if (path && path !== current) setWorkspace(path, focus); else reveal(focus);
    },
    hide() {
      const v = visibleView();
      if (v) dropWebgl(v);
    },
  };

  CB.chords.push({ match: e => e.code === 'F12' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey, run: () => toggle(true) });
  CB.help.push(['Alt+F12', 'Show / hide the terminal (focuses a shown one first)'],
    ['Shift+Enter', 'In the terminal: new line in claude (sends Esc+Enter)'], ['Ctrl+L', 'In the terminal: clear the session history; the program gets its Ctrl+L too (a shell clears its screen and redraws its prompt)'],
    ...(/Mac|iPhone|iPad/.test(navigator.platform || '') ? [] : [['Ctrl+K Ctrl+K', 'In the terminal: the program\'s own Ctrl+K (a shell\'s kill to the end of the line); Ctrl+K alone opens the palette']]));

  // relayout redraws the current workspace's tabs and empty state, as its tab's state changed (a
  // pending workspace appeared, an open one went).
  function relayout() {
    const h = current && hosts.get(current);
    if (!h) return;
    renderTabs();
    if (panelOpen()) layout(h);
  }

  // reword redraws the empty state the current workspace shows, which follows the board as its tab
  // does (a pending workspace found cleaned up), leaving it in place for the focus it holds.
  function reword() {
    const h = current && hosts.get(current);
    if (h && h.emptyEl && !h.error && !h.emptyEl.classList.contains('hidden')) setHTML(h.emptyEl, emptyHTML(h));
  }

  // conversationsOf maps the tmux sessions whose claude exited to whether it left a conversation:
  // the dashboard has its transcript, and a resume command only while the transcript exists.
  function conversationsOf(data) {
    const out = new Map();
    for (const s of [...(data.sessions || []), ...(data.tickets || []).flatMap(t => t.sessions || [])]) {
      const tm = s && s.tmux;
      if (tm && tm.session && tm.dead) out.set(tm.session, out.get(tm.session) || !!(s.resume || s.transcript));
    }
    return out;
  }

  // A workspace showing moves the terminal to it, except a terminal beside the board, which keeps its
  // workspace until the board hides (cb:dash).
  CB.on('workspace', w => { if (w && w.path === current) relayout(); else if (!current || !besideBoard()) setWorkspace(w && w.path); });
  // A space's tab closing lets go of its stack groups' terminals too
  CB.on('workspace-closed', d => {
    if (!d || !d.path) return;
    dropHost(d.path);
    for (const g of CB.ws && typeof CB.ws.stacks === 'function' ? CB.ws.stacks(d.path) : []) dropHost(g.path);
  });
  CB.on('projects', relayout);
  CB.on('project', () => { if (!CB.ws) setWorkspace(workspacePath()); });
  CB.on('ready', () => { if (!current) setWorkspace(workspacePath()); });
  CB.on('dash', d => { if (d && !d.visible) setWorkspace(workspacePath()); }); // after the board's Attach showed another workspace's
  CB.on('theme', () => {
    const theme = themes.terminal(themes.current());
    for (const h of hosts.values()) for (const v of h.views.values()) if (v.term) v.term.options.theme = theme;
  });
  CB.on('dashboard', ({ data }) => {
    states = dashutil.tmuxStates(data || {});
    conversations = conversationsOf(data || {});
    renderTabs();
    reword();
    if (panelOpen() && Date.now() - lastRefresh > REFRESH_EVERY) refresh();
  });

  // The right strip's terminal button toggles the panel. Capturing the click keeps any other handler
  // from toggling it a second time.
  document.addEventListener('click', e => {
    if (!e.target.closest('#rstrip [data-rtool="terminal"]')) return;
    e.stopPropagation();
    toggle(false);
  }, true);

  tabsBar.addEventListener('mousedown', e => {
    const tab = e.target.closest('.term-tab');
    if (tab && e.button === 1) { e.preventDefault(); askClose(tab.dataset.name); }
  });
  tabsBar.addEventListener('click', e => {
    const add = e.target.closest('.term-add');
    if (add) { addMenu(add); return; }
    const tab = e.target.closest('.term-tab');
    if (!tab) return;
    if (e.target.closest('.term-tab-x')) askClose(tab.dataset.name); else activate(tab.dataset.name, true);
  });
  tabsBar.addEventListener('contextmenu', e => {
    const tab = e.target.closest('.term-tab');
    if (!tab) return;
    e.preventDefault();
    tabMenu(tab);
  });
  tabStrip.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { tabStrip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });

  $('#bTerm').addEventListener('click', e => {
    const b = e.target.closest('[data-kind], [data-reopen], [data-ticket], [data-retry]');
    if (!b) return;
    const h = current && hosts.get(current);
    if (b.dataset.kind) newSession(b.dataset.kind);
    else if (b.dataset.reopen) show(b.dataset.reopen);
    else if (b.dataset.ticket) newTicket(b.dataset.ticket);
    else if (h && !h.retrying) retry(h);
  });

  // One observer for the pane: a resized panel or window refits the shown terminal once per frame.
  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { const v = visibleView(); if (v) fitView(v); });
  }).observe($('#bTerm'));

  // Back from elsewhere: catch up on sessions, clear the shown terminal's bell, and retry dropped
  // connections now instead of after their back-off.
  window.addEventListener('focus', () => {
    const shown = visibleView();
    if (shown && shown.bell) { shown.bell = false; renderTabs(); }
    if (panelOpen()) refresh();
    retryWaiting();
  });

  // shown is the session of the terminal the right panel shows, or null.
  const shown = () => { const v = visibleView(); return v ? v.name : null; };

  // input types a sequence into a session's terminal of the workspace shown, as its keys would.
  function input(name, seq) {
    const h = current && hosts.get(current), v = h && h.views.get(name);
    if (v && v.term) v.term.input(seq);
  }

  // resume and restart bring back a claude that exited, as the tab menu's Resume and Restart Claude do
  window.CB.term = { show, newSession, kill, toggle: () => toggle(false), open, size, shown, clear, input, resume, restart };
})();
