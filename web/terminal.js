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
  // fontSize is the terminals' font size as Settings has it: their own (ui.termSize) or the interface's.
  const fontSize = () => (CB.prefs ? themes.codeSize(CB.prefs.get('ui.termSize', themes.SAME), CB.prefs.get('ui.textSize', themes.TEXT_BASE)) : themes.TEXT_BASE);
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
    fontFamily: FONT, lineHeight: 1, fontWeight: '400', fontWeightBold: '600',
    cursorStyle: 'block', cursorBlink: false, cursorInactiveStyle: 'outline',
    scrollback: 0, // tmux keeps the history, and its client puts xterm.js on the alternate screen anyway
    macOptionIsMeta: true, macOptionClickForcesSelection: true, altClickMovesCursor: false, rightClickSelectsWord: false,
    wordSeparator: ' ()[]{}\',"`│─', linkHandler: { activate: openLink, allowNonHttpProtocols: false }, logLevel: 'warn',
  };
  // Keys xterm.js would send otherwise, by modifiers (Shift, Alt, Ctrl, Meta) and key: Shift+Enter is
  // claude's newline, Esc+CR (xterm.js sends a plain CR); the rest are iTerm's natural text editing.
  const KEYMAP = { 'S Enter': '\x1b\r', 'A ArrowLeft': '\x1bb', 'A ArrowRight': '\x1bf', 'M ArrowLeft': '\x01', 'M ArrowRight': '\x05', 'M Backspace': '\x15' };
  const KINDS = [['shell', 'shell'], ['claude', 'Claude'], ['codex', 'Codex']];
  const SHELLS = /^-?(zsh|bash|sh|fish)$/;
  // CLEAR_AFTER is how long after a program got its Ctrl+L the session's history is emptied: tmux
  // keeps a screen its program clears in the history (scroll-on-clear), so it goes once the program
  // has redrawn.
  const CLEAR_AFTER = 300;
  const CTRL_L = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌃L' : 'Ctrl+L';
  const MODIFIER_KEYS = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|FnLock|Hyper|Super|OS|NumLock|ScrollLock)$/;
  const BOT_ICON = '<svg class="term-tab-ic" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ((typeof paneutil !== 'undefined' && paneutil.ICONS.bot) || '') + '</svg>';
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
  const exitRead = new Set(); // the sessions whose exit, the board's word, had the session list read again
  let conversations = new Map(); // tmux session name → whether its exited claude left a conversation to resume
  let names = sessutil.keptNames(store.get('term.names', {})); // tmux session name → the name the user gave its tab
  const opening = new Map(); // workspace path → [{id, kind}]: a new session asked for there, its tab shown at once in its starting state (Z7-16)
  const fresh = new Map(); // session name → until when its dot reads starting, while the board knows it no better (Z7-16)
  const FRESH_MS = 10000;
  const CONNECTING_MS = 150; // a first connection's wait before its pane says Connecting…
  let openingSeq = 0;
  const startingNote = new Map(); // workspace path → {text, undo, timer}: an agent on its way to a terminal there (a round sent, a resume)
  const STARTING_MAX = 20000; // ms that note stands at most: by then the session shows, or its failure was said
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
  // covered tells that another slot is maximized over the Terminals: the pane keeps its box under it,
  // but nobody sees it.
  const SLOTS = ['left', 'right', 'bottom'];
  function covered() {
    const s = CB.rp.slots;
    if (!s) return false;
    const mine = s.slotOf('terminal');
    return SLOTS.some(slot => slot !== mine && s.maximized(slot));
  }

  // A tmux client that attaches resizes the session for everyone on it, so a session attaches only
  // once its pane really shows (showActive): never hidden, under a maximized pane or at 0x0.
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
    const loads = ['', '600 '].map(w => document.fonts.load(`${w}${fontSize()}px "JetBrains Mono"`));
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
  // killing are the sessions whose End is held (kill): their tabs are gone meanwhile. ending are those
  // End several holds, their tabs kept until it is done. A refresh says neither ended by itself: its
  // hold says so, and the session can go before the hold hears its answer.
  const killing = new Set(), ending = new Set();
  // forgotAt is when this page ended a session (forget): a list read asked before then may still have
  // it, and leaves it out (W122d: × on a pane just exited, as its exit had the list read again)
  const forgotAt = new Map();
  const tabsOf = h => h.infos.filter(s => !h.closed.has(s.name) && !killing.has(s.name))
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
    switched();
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
    list = list.filter(s => !(forgotAt.get(s.name) >= asked));
    h.error = '';
    const gone = [...h.closed].filter(n => !list.some(s => s.name === n));
    for (const n of gone) h.closed.delete(n);
    if (gone.length) keepClosedOf(h);
    learnHostTitle(h, list, asked);
    if (path === current) lastRefresh = Date.now();
    // a session that ended by itself or from outside (its shell exited, it was killed elsewhere): say so
    const ended = h.loaded ? h.infos.filter(s => !h.pinned.has(s.name) && !h.closed.has(s.name) && !killing.has(s.name) && !ending.has(s.name) && !list.some(x => x.name === s.name)) : [];
    const hadFocus = path === current && termFocused();
    for (const s of ended) { const v = h.views.get(s.name); if (v) dropView(v); }
    h.infos = list.concat(h.infos.filter(s => h.pinned.has(s.name) && !list.some(x => x.name === s.name)));
    h.loaded = true;
    const tabs = tabsOf(h);
    if (tabs.length) starting(path, '');
    if (!tabs.some(s => s.name === h.active)) h.active = (tabs[0] || {}).name || null;
    if (pruneNames(list)) store.set('term.names', names);
    if (path !== current) return;
    if (ended.length) toast(ended.length === 1 ? `${labelOf(h, ended[0])} ended` : `${ended.length} terminals ended`, 4000);
    renderTabs();
    if (panelOpen()) showActive(focus || (hadFocus && ended.length > 0));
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
    if (!h.loaded || !name) {
      if (h.loaded || h.error) perf('none', { host: h, name: '' });
      if (focus) h.el.querySelector('.term-empty:not(.hidden) button:not(:disabled)')?.focus();
      return;
    }
    const v = view(h, name);
    if (covered()) return; // 'pane-max' comes back once the pane shows again
    try { await loadXterm(); } catch (err) { CB.notify.fail({ text: 'Cannot load the terminal: ' + err.message }); return; }
    // A session is attached at the size of the box the terminal really has: never before the pane
    // shows, nor while it is still opening (a smaller client would shrink a live session for all)
    if (!v.term || v.waiting) await boxSettled(v.el);
    if (h.active !== name || current !== h.path || !panelOpen() || covered() || v.closing) return;
    if (!v.el.clientWidth || !v.el.clientHeight) return; // not laid out yet: the pane's observer comes back
    const kept = !!v.term && v.connected;
    // Fitted before it reconnects: a socket opened at the size from before the box changed would
    // attach tmux at that size and resize it again at once, two SIGWINCHes and two redraws of
    // Claude Code's whole transcript. One still connected is fitted in the next frame, out of the
    // click that showed it.
    if (kept) requestAnimationFrame(() => fitView(v));
    else if (v.term) fitView(v);
    if (!v.term) start(v);
    else if (v.waiting) connect(v);
    if (v.bell) { v.bell = false; renderTabs(); }
    if (!v.webgl) attachWebgl(v);
    v.hidden = false;
    if (v.rowsDue) { v.rowsDue = false; v.term.refresh(0, v.term.rows - 1); }
    if (focus) v.term.focus();
    shownNow(v, kept);
  }

  // ---- what the switch-timing recorder reads (switchperf.js, cb:term-perf)

  const SP = typeof switchperfutil !== 'undefined' ? switchperfutil : null;
  // perf tells a moment of a workspace's terminal: 'shown' (kept: it was still connected from
  // before), 'open' (its socket), 'drawn' (its first frame after it showed), or 'none' (the workspace
  // shows no terminal after all: it has no session, or its sessions could not be listed).
  const perf = (type, v, more) => { if (v.host.path && CB.emit) CB.emit('term-perf', { type, path: v.host.path, name: v.name, at: performance.now(), ...more }); };
  // shownNow tells that v shows; its first frame is its next render, or, with nothing new to draw,
  // the frame it shows in.
  function shownNow(v, kept) {
    perf('shown', v, { kept, show: { hiddenBytes: v.hiddenRx, backlog: backlogOf(v) } });
    v.hiddenRx = 0;
    v.drawWanted = true;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (v.drawWanted) { v.drawWanted = false; perf('drawn', v); } }));
  }
  // backlogOf is the bytes xterm.js holds written but not parsed yet (its write buffer), null where it
  // does not say
  const backlogOf = v => { const b = v.term && v.term._core && v.term._core._writeBuffer; return b && typeof b._pendingData === 'number' ? b._pendingData : null; };
  const perfApi = {
    // traffic is every terminal's bytes per second over the BEFORE_MS before t, shown: in one of paths
    traffic: (t, paths = []) => [...hosts.values()].flatMap(h => [...h.views.values()].map(v => ({ path: h.path, name: v.name, shown: paths.includes(h.path), live: !!v.connected, rate: SP ? SP.rate(v.rx, t) : 0 }))),
    // expects says whether the workspace shown shows a terminal, or will once its sessions are known
    expects: () => { const h = current && hosts.get(current); return !!h && panelOpen() && !covered() && (!h.loaded || !!h.active); },
    lastRx: (path, name) => { const h = hosts.get(path), v = h && h.views.get(name); return v ? v.lastRx : 0; },
    // counts is what a long-lived tab could pile up: terminals, renderers (retired ones too), and the
    // glyph atlas's size and renewals
    counts: () => {
      const views = [...hosts.values()].flatMap(h => [...h.views.values()]);
      return { terms: views.filter(v => v.term).length, renderers: views.filter(v => v.webgl).length + retired.length, atlasPx: atlasArea(), atlasPages: atlas.pages.size, atlasRenewed: atlas.renewed };
    },
    // idle is the last IDLE_KEEP of xterm.js's idle tasks that ran IDLE_LONG_MS or more (watchIdle)
    idle: () => idleLong.slice(),
  };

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
    setHTML(h.emptyEl, h.error ? failedHTML(h) : emptyOrStarting(h));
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
    const stopped = stoppedAgent(h.path);
    if (stopped && t.state === 'open') {
      // the agent's terminal is gone mid-work: the same conversation first, a fresh start second
      head = `<span class="term-stopped">${CB.icon ? CB.icon('x', 13) : ''}The agent of ${name} stopped</span><span class="term-empty-sub">Its terminal ended. Resume goes on with the same conversation; the worktrees and the plan stay.</span>`;
      btns = `<button class="tbtn primary" data-agent="resume" title="${esc(crewutil.RESUME.consequence)}">${esc(crewutil.RESUME.label)}</button>`
        + `<button class="tbtn" data-agent="fresh" title="${esc(crewutil.FRESH.consequence)}">${esc(crewutil.FRESH.label)}</button><button class="tbtn" data-kind="shell">New shell</button>`;
    } else if (t.cleaned) {
      head = esc(t.note);
      btns = '';
    } else if (t.state === 'pending') {
      head = `${name} doesn't exist yet: the ticket session creates it`;
      btns = t.key && !h.infos.some(s => s.role === 'ticket') ? `<button class="tbtn primary" data-ticket="${esc(t.key)}">New ticket workspace…</button>` : '';
    } else if (t.state === 'gone') {
      head = `${name} is no longer a project, so no terminal starts in it`;
      btns = '';
    }
    return `<div>${head}</div>` + (btns ? `<div class="term-empty-btns">${btns}</div>` : '') +
      (running.length ? `<div class="term-empty-btns"><span>Still running:</span>${running.map(s => `<button class="tbtn" data-reopen="${esc(s.name)}" title="${esc(s.name)}">${esc(labelOf(h, s))}</button>`).join('')}</div>` : '');
  }

  // stoppedAgent is the ticket whose agent stopped with no terminal left in the workspace at path
  // (the header's chip reads Agent stopped, its one action Resume): its key, else ''.
  function stoppedAgent(path) {
    const it = CB.inventory && CB.inventory.get ? CB.inventory.get(path) : null;
    return it && it.key && it.step && it.step.tone === 'fail' && it.step.primary === 'resume' ? it.key : '';
  }

  // startingHTML stands in for the empty state while an agent is on its way to a terminal here.
  const startingHTML = h => { const n = startingNote.get(h.path); return `<div class="term-starting" role="status"><span class="ld-spin"></span>${esc(n.text)}${n.undo ? ' <button class="tbtn" data-start-undo>Undo</button>' : ''}</div>`; };
  const emptyOrStarting = h => (startingNote.has(h.path) ? startingHTML(h) : emptyHTML(h));

  // starting says an agent is about to show in the workspace's terminals (text), so the pane never
  // reads "No terminal" in between; '' takes the note back. It goes by itself once a tab shows.
  // opts.undo puts an Undo beside it (a round held for its Undo window), which runs it. It tells
  // whether the note is in sight now: the pane open on that workspace, uncovered, with no tab.
  function starting(path, text, opts = {}) {
    const old = startingNote.get(path);
    if (old) clearTimeout(old.timer);
    if (text) startingNote.set(path, { text, undo: opts.undo || null, timer: setTimeout(() => starting(path, ''), STARTING_MAX) });
    else startingNote.delete(path);
    const h = hosts.get(path);
    if (h && path === current && panelOpen()) layout(h);
    if (text && path === current) refreshSoon(path);
    return !!text && !!h && path === current && panelOpen() && !covered() && !!h.loaded && !h.error && !tabsOf(h).length;
  }
  // refreshSoon lists a workspace's sessions again shortly, and again, while a start is awaited there.
  function refreshSoon(path, tries = 8) {
    setTimeout(() => {
      if (!startingNote.has(path) || !hosts.has(path)) return;
      refresh(path).then(() => { const h = hosts.get(path); if (h && tabsOf(h).length) starting(path, ''); else if (tries > 1) refreshSoon(path, tries - 1); });
    }, 700);
  }

  const failedHTML = h => `<div>Cannot list terminal sessions: ${esc(h.error)}</div><div class="term-empty-btns">` +
    `<button class="tbtn primary" data-retry${h.retrying ? ' disabled>Trying again…' : '>Try again'}</button></div>`;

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
      openedAt: 0, attempts: 0, timer: 0, waiting: false, resizeTimer: 0, acked: 0, bell: false, title: '', titledAt: 0, attachTitle: false, scrolled: false, closing: false,
      rx: SP ? SP.ring() : null, lastRx: 0, drawWanted: false, hiddenRx: 0 };
    h.views.set(name, v);
    return v;
  }

  // start opens the session's terminal in its (shown) element and connects it.
  function start(v) {
    const term = new Terminal({ ...OPTIONS, fontSize: fontSize(), theme: themes.terminal(themes.current()) });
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
    term.onRender(() => { if (v.drawWanted) { v.drawWanted = false; perf('drawn', v); } });
    // In a shell a wheel-up puts the pane in tmux's copy mode, which would swallow what is typed or
    // pasted next (typed); the key handler covers keys.
    v.el.addEventListener('wheel', e => { if (e.deltaY < 0) v.scrolled = true; }, { capture: true, passive: true });
    for (const type of ['paste', 'input']) v.el.addEventListener(type, () => typed(v), true);
    if (CB.attach) CB.attach.intercept(v.el, files => pasteImages(v, files));
    term.open(v.el);
    v.term = term;
    v.fit = fit;
    watchIdle(v);
    hiddenRows(v);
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
    // a first connection says Connecting… only once it takes longer than a blink (Z7-16): most open
    // within it, and a flash of the word is noise
    clearTimeout(v.msgTimer);
    if (v.everConnected) status(v, 'Reconnecting…');
    else { status(v, ''); v.msgTimer = setTimeout(() => { if (v.ws === ws && !v.connected) status(v, 'Connecting…'); }, CONNECTING_MS); }
    ws.onopen = () => {
      clearTimeout(v.msgTimer);
      perf('open', v);
      v.connected = v.everConnected = true;
      v.openedAt = Date.now();
      status(v, '');
      sendSize(v);
      renderTabs();
      retryWaiting(); // the server is back for the others too
    };
    ws.onmessage = e => {
      if (v.closing || typeof e.data === 'string') return;
      v.lastRx = performance.now();
      if (v.rx) SP.count(v.rx, v.lastRx, e.data.byteLength);
      if (v !== visibleView()) v.hiddenRx += e.data.byteLength;
      output(v, ws, new Uint8Array(e.data));
    };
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
      try { a = await CB.attach.upload(file); } catch (err) { CB.notify.fail({ text: `Cannot paste ${file.name || 'the image'}: ${err.message}` }); continue; }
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
    const back = retired.findIndex(r => r.v === v);
    if (back >= 0) v.webgl = retired.splice(back, 1)[0].gl; // shown again before its renderer went
    try {
      if (!v.webgl) {
        const gl = new WebglAddon.WebglAddon();
        gl.onContextLoss(() => { if (v.webgl === gl) v.webgl = null; unretire(gl); gl.dispose(); });
        v.term.loadAddon(gl);
        v.webgl = gl;
        watchAtlas(gl);
      }
    } catch (err) {
      webglBroken = true;
      console.warn('terminal: no WebGL, using the DOM renderer:', err.message);
    }
    disposeAfterPaint();
  }

  // The renderers share one glyph atlas for as long as one of them lives, and the next one draws
  // every glyph anew once the last went (tens of ms on a full screen). So the renderer of a terminal
  // just hidden is retired, not disposed: shown again soon, the terminal takes it back (attachWebgl).
  // Retired renderers go one an idle slice, and none within QUIET_MS of a switch (a workspace's, or a
  // terminal hidden: its tab's, the pane's) (perf r35): a
  // renderer's dispose hands its terminal to xterm.js's DOM renderer, which then lays out its rows,
  // and a switch's frames must not pay for that. Past RETIRED_MAX kept, the oldest go at the next idle
  // slice whatever the switches: each holds one of the WebGL contexts a page may have.
  const QUIET_MS = 2000, SLICE_MS = 10, IDLE_WAIT_MS = 1000, RETIRED_MAX = 3;
  let retired = [], retireTimer = 0, lastSwitch = -Infinity;
  const idle = fn => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: IDLE_WAIT_MS }) : setTimeout(fn, 0));
  function switched() { lastSwitch = performance.now(); }
  CB.on('workspace', switched);
  function dropWebgl(v) {
    v.hidden = true;
    if (!v.webgl) return;
    switched();
    retired.push({ v, gl: v.webgl });
    v.webgl = null;
    disposeSoon();
  }
  function unretire(gl) { retired = retired.filter(r => r.gl !== gl); }
  function disposeAfterPaint() { disposeSoon(); }
  function disposeSoon() {
    if (retireTimer || !retired.length) return;
    const wait = retired.length > RETIRED_MAX ? 0 : Math.max(0, lastSwitch + QUIET_MS - performance.now());
    retireTimer = setTimeout(() => idle(slice), wait);
  }
  // slice disposes one retired renderer in an idle moment with SLICE_MS left, or in the next one
  // whatever is left (a page that is never idle long still lets them go).
  function slice(deadline, again = false) {
    retireTimer = 0;
    if (retired.length <= RETIRED_MAX && performance.now() - lastSwitch < QUIET_MS) { disposeSoon(); return; }
    if (!again && deadline && !deadline.didTimeout && deadline.timeRemaining() < SLICE_MS) { retireTimer = -1; idle(d => slice(d, true)); return; }
    const r = retired.shift();
    if (r) { try { r.gl.dispose(); } catch { /* went with its terminal */ } }
    disposeSoon();
  }
  function disposeRetired() {
    const gone = retired;
    retired = [];
    for (const r of gone) { try { r.gl.dispose(); } catch { /* went with its terminal */ } }
  }

  // hiddenRows keeps a hidden terminal from drawing its rows (perf r35). xterm.js's DOM renderer, which
  // a terminal has once its WebGL renderer went, draws every row again on each selection change (a
  // busy terminal's every scroll), on a resize and on a blur, measuring each cell's width as it goes.
  // Hidden, each width reads 0, which its cache never keeps, so every cell forces a layout: seconds a
  // frame on a large page. While v is hidden its DOM renderer only notes the rows are due, and showing
  // it (reveal) draws them all once. It reaches into xterm.js's insides and does nothing where they
  // are not as expected.
  function hiddenRows(v) {
    const rs = v.term && v.term._core && v.term._core._renderService;
    if (!rs || typeof rs.setRenderer !== 'function' || rs.cbRows) return;
    rs.cbRows = true;
    const guard = r => {
      if (!r || !r._widthCache || r.cbRows || typeof r.renderRows !== 'function') return;
      r.cbRows = true;
      const draw = r.renderRows;
      r.renderRows = function (start, end) {
        if (v.hidden) { v.rowsDue = true; return undefined; }
        return draw.call(this, start, end);
      };
    };
    guard(rs._renderer && rs._renderer.value);
    const set = rs.setRenderer;
    rs.setRenderer = function (r) { guard(r); return set.call(this, r); };
  }

  // The renderers' shared glyph atlas only grows: each glyph in each colour a terminal draws adds to
  // it, its pages merge into larger ones up to the GPU's limit, and a renderer made for a terminal that
  // shows uploads all of it. A busy agent's colours over hours took that to seconds a show, and then
  // the tab's memory (canvases and textures, not the JS heap). So once it passes ATLAS_MAX pixels
  // every renderer is made anew on the next frame, on an atlas of what the screen shows (tens of ms):
  // a show never costs more than an atlas that size, however long the tab has lived.
  // watchIdle names xterm.js's idle tasks that run long. xterm runs each queued task whole in one
  // idle callback, which a recorded switch only names as its _process: a resize queued while the
  // terminal was out of view (its renderer's resize), a buffer's memory clean-up after a resize, or
  // the decorations' sorting. Each such queue of v's terminal is labelled, and the queues' shared
  // enqueue times every task: one of IDLE_LONG_MS or more goes to perf.idle() with its terminal, size
  // and whether it showed, and to the recorder as a term-perf 'idle'. Reaching into xterm's insides,
  // it does nothing where they are not as expected.
  const IDLE_LONG_MS = 50, IDLE_KEEP = 20, idleLong = [];
  let idleTimed = null;
  function watchIdle(v) {
    const core = v.term && v.term._core;
    if (!core) return;
    const rs = core._renderService, bufs = core._bufferService && core._bufferService.buffers, deco = core._decorationService && core._decorationService._decorations;
    const queues = [[rs && rs._pausedResizeTask && rs._pausedResizeTask._queue, 'resize while out of view'],
      [bufs && bufs.normal && bufs.normal._memoryCleanupQueue, 'buffer clean-up'], [bufs && bufs.alt && bufs.alt._memoryCleanupQueue, 'buffer clean-up'],
      [deco && deco._flushInsertedTask, 'decorations'], [deco && deco._flushDeletedTask, 'decorations']].filter(([q]) => q && typeof q.enqueue === 'function');
    for (const [q, task] of queues) { q.cbView = v; q.cbTask = task; }
    if (!queues.length || idleTimed) return;
    idleTimed = Object.getPrototypeOf(queues[0][0]);
    const enqueue = idleTimed.enqueue;
    idleTimed.enqueue = function (task) {
      const q = this;
      return enqueue.call(q, () => {
        const t0 = performance.now(), more = task(), ms = performance.now() - t0;
        if (ms >= IDLE_LONG_MS) idleSaid(q, ms);
        return more;
      });
    };
  }
  function idleSaid(q, ms) {
    const v = q.cbView, term = v && v.term, shown = !!v && v === visibleView();
    const d = { task: q.cbTask || 'xterm idle task', ms: Math.round(ms), name: v ? v.name : '', path: v ? v.host.path : '', shown, size: term ? `${term.cols}x${term.rows}` : '', atlasPx: atlasArea(), at: Math.round(performance.now()) };
    idleLong.push(d);
    if (idleLong.length > IDLE_KEEP) idleLong.splice(0, idleLong.length - IDLE_KEEP);
    if (v) perf('idle', v, { idle: d });
  }

  const ATLAS_MAX = 2 * 2048 * 2048;
  const atlas = { pages: new Set(), renewed: 0, due: 0 };
  const atlasArea = () => [...atlas.pages].reduce((n, c) => n + c.width * c.height, 0);
  function watchAtlas(gl) {
    if (gl.textureAtlas) atlas.pages.add(gl.textureAtlas);
    if (typeof gl.onAddTextureAtlasCanvas !== 'function') return;
    gl.onAddTextureAtlasCanvas(c => { atlas.pages.add(c); if (!atlas.due && atlasArea() > ATLAS_MAX) atlas.due = requestAnimationFrame(renewAtlas); });
    gl.onRemoveTextureAtlasCanvas(c => atlas.pages.delete(c));
  }
  function renewAtlas() {
    atlas.due = 0;
    const shown = [...hosts.values()].flatMap(h => [...h.views.values()]).filter(v => v.webgl);
    for (const v of shown) { const gl = v.webgl; v.webgl = null; try { gl.dispose(); } catch { /* went with its terminal */ } }
    disposeRetired();
    atlas.pages.clear();
    atlas.renewed++;
    for (const v of shown) if (v.term && !v.closing) attachWebgl(v);
  }

  // boxSettled waits until an element has a size that held for two frames (a pane opening grows
  // into its slot), or gives up after SETTLE_FRAMES: its caller checks the box again.
  const SETTLE_FRAMES = 40;
  function boxSettled(el) {
    return new Promise(resolve => {
      let w = -1, h = -1, n = 0;
      const tick = () => {
        const cw = el.clientWidth, ch = el.clientHeight;
        if ((cw && ch && cw === w && ch === h) || ++n > SETTLE_FRAMES) { resolve(); return; }
        w = cw; h = ch;
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  // fitView sizes the terminal to its element, unless that is hidden or collapsed (0×0), which
  // must never reach the PTY, or is not the one shown (a workspace's terminal is fitted as it shows,
  // showActive): a terminal xterm.js sees out of view puts its renderer's resize off to an idle
  // callback that runs it whole. Where xterm still sees the shown one out of view (its observer has
  // not said otherwise yet), the resize it put off runs now, in this frame.
  function fitView(v) {
    if (!v.term || !v.el.clientWidth || !v.el.clientHeight) return;
    if (v.host.path && (v !== visibleView() || covered())) return;
    try { v.fit.fit(); } catch (err) { console.warn('terminal fit:', err.message); }
    const rs = v.term._core && v.term._core._renderService, put = rs && rs._pausedResizeTask;
    if (put && typeof put.flush === 'function') put.flush();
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
    const go = () => post('sessions/clear', { name }).catch(err => CB.notify.fail({ text: 'Cannot clear the history: ' + err.message }));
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
  const NO_WORKSPACE = 'Open a workspace to use the terminal';
  const tabsBar = $('#bTermTabs');
  tabsBar.innerHTML = '<span class="term-tabs"></span><button class="term-add" data-new title="New shell" aria-label="New shell">+</button>'
    + `<button class="term-add term-more" data-menu title="New Claude or Codex, and the terminals whose tab is hidden" aria-label="More terminals" aria-haspopup="menu" aria-expanded="false">${CB.icon ? CB.icon('chevron-down', 11) : '▾'}</button>`
    // the terminals whose tab is hidden, still running: a quiet count, one click to reopen (W122a)
    + `<button class="term-hidden" data-hidden>${CB.icon ? CB.icon('eye', 12) : ''}<span class="term-hidden-l"></span></button>`;
  const tabStrip = tabsBar.firstElementChild, hiddenBtn = tabsBar.querySelector('.term-hidden');
  // hiddenOf is a workspace's sessions whose tab is hidden (closeTab), still running
  const hiddenOf = h => h.infos.filter(s => h.closed.has(s.name) && !killing.has(s.name));
  const hiddenLabel = hiddenBtn.querySelector('.term-hidden-l');
  // paintHidden says how many are hidden, "2 hidden", and "None hidden", disabled, when none (w127c): one
  // reopens at its click, more are each a click in its menu (W122a)
  function paintHidden(h) {
    const hid = h ? hiddenOf(h) : [];
    hiddenBtn.disabled = !hid.length;
    if (!hid.length) {
      hiddenLabel.textContent = 'None hidden';
      hiddenBtn.title = h ? 'No hidden terminals' : NO_WORKSPACE;
      hiddenBtn.setAttribute('aria-label', 'None hidden');
      hiddenBtn.removeAttribute('aria-haspopup');
    } else {
      const names = hid.map(s => labelOf(h, s));
      hiddenLabel.textContent = `${hid.length} hidden`;
      hiddenBtn.title = hid.length === 1 ? `Reopen ${names[0]}: still running, its tab hidden` : `Hidden, still running: ${names.join(', ')}`;
      hiddenBtn.setAttribute('aria-label', hid.length === 1 ? `Reopen ${names[0]}, hidden` : `${hid.length} hidden terminals: ${names.join(', ')}`);
      if (hid.length > 1) hiddenBtn.setAttribute('aria-haspopup', 'menu'); else hiddenBtn.removeAttribute('aria-haspopup');
    }
    fitHidden();
  }
  // fitHidden keeps the count inside the sub-tabs' room, the + and ▾ first: its words, else its icon
  // alone (bare), else none, then a row of the slot head's ⋯ (gone, headMenu below), as the Agent's
  // session head drops a control (w127c: "None hidden" was cut in a bottom slot under 386px). "None
  // hidden" gives way to the terminals' tabs too, never scrolling one out of sight.
  const squeezed = () => wbutil.overflows(tabsBar) || (hiddenBtn.disabled && wbutil.overflows(tabStrip));
  function fitHidden() {
    if (!tabsBar.clientWidth || typeof wbutil === 'undefined') return; // not drawn: fitted once it is
    hiddenBtn.classList.remove('bare', 'gone');
    for (const step of ['bare', 'gone']) {
      if (!squeezed()) return;
      hiddenBtn.classList.add(step);
    }
  }
  // a head's width, which the count's fit does not change, fits it at once; the sub-tabs' own (drawn,
  // moved to another head) in the next frame, as fitting it there changes the size told (Chrome's loop)
  if (typeof ResizeObserver !== 'undefined') {
    const heads = new ResizeObserver(fitHidden);
    for (const head of document.querySelectorAll('.pane-head')) heads.observe(head, { box: 'border-box' });
    let later = 0;
    new ResizeObserver(() => { if (!later) later = requestAnimationFrame(() => { later = 0; fitHidden(); }); }).observe(tabsBar);
  }
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('terminal', (at, layout) => {
    if (!hiddenBtn.classList.contains('gone') || !tabsBar.closest('.pane-head') || !tabsBar.closest('.pane-head').contains(at)) return false;
    const off = hiddenBtn.disabled;
    showMenu(at, [{ label: hiddenLabel.textContent, icon: 'eye', disabled: off, desc: off ? hiddenBtn.title : '', title: hiddenBtn.title, action: () => { reopenHidden(at); } }, 'sep', ...layout]);
    return true;
  });
  tabStrip.setAttribute('data-mo', ''); // its first draw for a workspace only changes (renderTabs); later ones move
  let revealedTab = ''; // the workspace, its active session and its tabs, when that tab was last scrolled into view

  function renderTabs() {
    const h = current && hosts.get(current);
    // no workspace (beside the board, no session shown): + and ▾ stay, disabled, saying why (w127c)
    for (const b of tabsBar.querySelectorAll(':scope > .term-add')) {
      b.disabled = !h;
      if (!h) b.title = NO_WORKSPACE; else b.title = b.classList.contains('term-more') ? 'New Claude or Codex, and the terminals whose tab is hidden' : 'New shell';
    }
    paintHidden(h);
    const left = tabStrip.scrollLeft;
    const tabs = h ? [...tabsOf(h).map(s => [s.name, tabHtml(h, s)]), ...(opening.get(h.path) || []).map(o => [o.id, openingHtml(o)])] : [], html = tabs.map(t => t[1]).join('');
    const M = CB.motion && h && tabStrip.dataset.ws === h.path && !CB.motion.reduced() ? CB.motion : null;
    tabStrip.dataset.ws = h ? h.path : '';
    const settle = () => { tabStrip.scrollLeft = left; revealTab(h); };
    if (M && shownHTML.get(tabStrip) !== html) { moveTabs(tabs, html, M, settle); return; }
    if (!M) { setHTML(tabStrip, html); [...tabStrip.children].forEach((el, i) => tabShown.set(el, tabs[i] && tabs[i][1])); }
    settle();
  }

  // moveTabs draws the workspace's tabs again in place (MO-flows-3): a tab that stays is the same
  // button (its state, title and dot set on it, a new label cross-fading as the tab eases to its
  // width), a new one comes in, an ended one leaves as a ghost while its neighbours slide over and
  // the strip eases to its new width, so the + after it slides too (CB.motion.list). The terminal
  // under them is never moved.
  const tabShown = new WeakMap(); // a tab's button → the markup it shows
  const tabNode = html => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; };
  function patchTab(el, html, M) {
    const n = tabNode(html), l0 = el.querySelector(':scope > .term-tab-label'), l1 = n.querySelector(':scope > .term-tab-label');
    el.className = n.className;
    el.title = n.title;
    const d0 = el.querySelector(':scope > .cb-dot'), d1 = n.querySelector(':scope > .cb-dot');
    const same = !!l0 && !!l1 && !!d0 && !!d1 && !!el.querySelector(':scope > .term-tab-ic') === !!n.querySelector(':scope > .term-tab-ic');
    if (!same) M.resize(el, () => el.replaceChildren(...n.childNodes));
    else {
      d0.dataset.state = d1.dataset.state;
      if (l0.textContent !== l1.textContent) M.text(l0, l1.textContent, { box: el });
      // its × says what it does now: an exited pane's closes (W122d)
      const x0 = el.querySelector(':scope > .term-tab-x'), x1 = n.querySelector(':scope > .term-tab-x');
      if (x0 && x1) x0.title = x1.title;
    }
    tabShown.set(el, html);
  }
  // settle scrolls the active tab into view on the drawn tabs at their new widths, inside the
  // change, so that scroll is part of the move rather than a jump after it.
  function moveTabs(tabs, html, M, settle) {
    const had = new Map([...tabStrip.children].filter(c => !c.classList.contains('mo-ghost')).map(c => [c.dataset.name, c]));
    M.list(tabStrip, () => {
      const nodes = tabs.map(([name, h]) => {
        const el = had.get(name);
        if (!el) { const n = tabNode(h); tabShown.set(n, h); return n; }
        if (tabShown.get(el) !== h) patchTab(el, h, M);
        return el;
      });
      tabStrip.replaceChildren(...nodes, ...tabStrip.querySelectorAll(':scope > .mo-ghost')); // a draw soon after keeps the ghosts still going
      settle();
    }, c => c.dataset.name || '', { box: tabStrip });
    shownHTML.set(tabStrip, html);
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

  // exited tells a session whose pane exited: the session list's word, or the board's, which draws
  // the tab's dot and comes first (the list is read again only after it, W122d)
  const exited = s => !!s && (!!s.dead || states.get(s.name) === 'exited');
  // closeTip says what the tab's × does (xTab): it hides the tab, the session running on (W122a); an
  // exited pane, nothing running in it, closes. Ending it is the tab's menu's End session
  const closeTip = s => (exited(s) ? 'Close the tab' : 'Hide the tab: it keeps running (its menu has End session)');

  // openingHtml is the tab of a session on its way (newSession): its kind's label and a starting dot,
  // busy, taking no click until the server answers and its own tab takes its place.
  const openingHtml = o => `<button class="term-tab opening" data-name="${esc(o.id)}" data-mo="" disabled aria-busy="true" title="Starting ${esc(o.label)}…">` +
    `<span class="cb-dot" data-state="starting"></span>${o.kind !== 'shell' ? BOT_ICON : ''}<span class="term-tab-label" data-mo="">${esc(o.label)}</span></button>`;
  // tabState is the state a tab's dot shows: the board's, but starting for a session just made
  // while the board says no more than idle of it (fresh), so it never reads idle before it starts.
  function tabState(s) {
    const st = states.get(s.name), until = fresh.get(s.name);
    if (until && (Date.now() > until || (st && st !== 'idle'))) fresh.delete(s.name);
    if (fresh.has(s.name) && !s.dead && (!st || st === 'idle')) return 'starting';
    return st || (s.dead ? 'exited' : 'idle');
  }

  function tabHtml(h, s) {
    const v = h.views.get(s.name);
    const offline = v && v.everConnected && !v.connected;
    const state = tabState(s);
    const cls = ['term-tab', s.name === h.active && 'active', v && v.bell && 'bell', offline && 'offline'].filter(Boolean).join(' ');
    const exit = exited(s) && 'exited' + (s.deadStatus != null && s.deadStatus !== '' ? ' with status ' + s.deadStatus : '');
    const tip = [s.name, paneTitle(v, s), exit, offline && 'reconnecting…', 'Double-click renames'].filter(Boolean).join('\n');
    return `<button class="${cls}" data-name="${esc(s.name)}" data-mo="" title="${esc(tip)}"><span class="cb-dot" data-state="${state}"></span>${agentOf(s) ? BOT_ICON : ''}` +
      `<span class="term-tab-label" data-mo="">${esc(labelOf(h, s))}</span><span class="term-tab-x" title="${closeTip(s)}">${X_ICON}</span></button>`;
  }

  // agentOf is the tool of an agent's session ('' for a shell): its tab carries the agent's icon.
  const agentOf = s => (s.kind && s.kind !== 'shell' ? String(s.kind) : '');
  // labelOf names a session on its tab and in what is said of it: the name the user gave it, else
  // what it is (sessutil.tabLabel): Agent, Reviewer, claude, the shell's name, numbered from the second.
  const labelOf = (h, s) => sessutil.tabLabel(s, { names, shell: wbprofile.get().shell || 'shell' });

  function pruneNames(list) {
    const live = new Set([...hosts.values()].flatMap(h => h.infos.map(s => s.name)).concat(list.map(s => s.name)));
    const gone = Object.keys(names).filter(n => !live.has(n));
    for (const n of gone) delete names[n];
    return gone.length > 0;
  }

  // rename turns a tab's label into a box: Enter keeps the name (empty takes the given one back), Esc leaves it.
  function rename(name) {
    const h = current && hosts.get(current), tab = h && [...tabStrip.children].find(t => t.dataset.name === name), label = tab && tab.querySelector('.term-tab-label');
    const info = h && h.infos.find(s => s.name === name);
    if (!label || !info) return;
    const box = Object.assign(document.createElement('input'), { className: 'term-tab-rename', value: labelOf(h, info), spellcheck: false });
    box.setAttribute('aria-label', 'Name of this terminal');
    box.maxLength = sessutil.NAME_MAX;
    label.replaceWith(box);
    shownHTML.delete(tabStrip);
    let done = false;
    const end = keep => {
      if (done) return;
      done = true;
      if (keep) { names = sessutil.rename(names, name, box.value); store.set('term.names', names); }
      tabShown.delete(tab); // its label is a box now: drawn again, whatever its markup
      renderTabs();
    };
    box.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(true); showActive(true); } else if (e.key === 'Escape') { e.preventDefault(); end(false); showActive(true); } });
    box.addEventListener('click', e => e.stopPropagation());
    box.addEventListener('blur', () => end(true));
    box.focus();
    box.select();
  }

  function activate(name, focus) {
    const h = current && hosts.get(current);
    if (!h) return;
    if (h.active !== name) remember(h, name);
    renderTabs();
    showActive(focus);
  }

  // closeTab hides a session's tab and terminal; the session keeps running, and the pane head's
  // "N hidden", the + menu and the empty pane each reopen it.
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
    const items = [{ html: '<span class="mcheck"></span><span>Rename…</span>', title: 'Double-click the tab does the same', action: () => { rename(name); } }];
    // The dashboard knows whether an exited claude left a conversation; Resume finds out otherwise.
    // a Claude still running is drawn Resume Claude, disabled, as is End several… with one terminal (w127c)
    if (info.kind === 'claude') {
      items.push(!info.dead ? { html: '<span class="mcheck">⟳</span><span>Resume Claude</span>', disabled: true, desc: 'Claude is still running', title: 'Claude is still running', action: () => true }
        : conversations.get(name) === false
          ? { html: '<span class="mcheck">⟳</span><span>Restart Claude</span>', title: 'Claude exited before a conversation began: start it again', action: () => { restart(name); } }
          : { html: '<span class="mcheck">⟳</span><span>Resume Claude</span>', action: () => { resume(name); } });
    }
    items.push({ html: `<span class="mcheck"></span><span>Clear history</span><span class="mkey">${CTRL_L}</span>`, action: () => clear(name) });
    items.push('sep', { html: '<span class="mcheck"></span><span>End session</span>', title: 'Ends this terminal and what runs in it, with 5 s to undo (× only hides its tab)', action: () => { endTab(name); } });
    items.push(h.infos.length > 1 ? { html: '<span class="mcheck"></span><span>End several…</span>', title: 'Pick which of this workspace\'s terminals to end, open or not', action: () => { askEnd(); } }
      : { html: '<span class="mcheck"></span><span>End several…</span>', disabled: true, desc: 'Only one terminal here', title: 'Only one terminal here', action: () => true });
    showMenu(tab, items);
  }

  // addMenu is the + button's arrow: the other kinds of session (the + itself makes a shell; in a
  // workspace that does not exist only its ticket session), and the running sessions whose tab was
  // closed. Ending is on a tab's own menu.
  function addMenu(anchor) {
    const h = current && hosts.get(current);
    const t = wsTab(current);
    // the kinds of session are drawn in every state, disabled with why where none can start (w127c)
    const groups = [], why = t.state === 'open' ? '' : unavailable(t);
    groups.push(KINDS.map(([kind, label]) => (why ? { html: `<span class="mcheck">+</span><span>New ${label}</span>`, disabled: true, desc: why, title: why, action: () => true }
      : { html: `<span class="mcheck">+</span><span>New ${label}</span>`, action: () => { newSession(kind); } })));
    if (t.state === 'pending' && !t.cleaned && t.key && !(h && h.infos.some(s => s.role === 'ticket'))) groups.push([{ html: '<span class="mcheck">+</span><span>New ticket workspace…</span>', action: () => { newTicket(t.key); } }]);
    const running = h ? hiddenOf(h) : [];
    if (running.length) groups.push(reopenItems(h, running));
    showMenu(anchor, groups.flatMap((g, i) => (i ? ['sep', ...g] : g)));
  }

  // reopenItems are a Reopen row for each hidden session: a click shows its tab again
  const reopenItems = (h, list) => list.map(s => ({
    html: `<span class="mcheck"></span><span>Reopen ${esc(labelOf(h, s))}</span>`, title: 'Still running: its tab is hidden',
    action: () => { show(s.name); },
  }));
  // reopenHidden is the pane head's "N hidden": the one hidden reopens at once, more are a menu of them
  function reopenHidden(anchor) {
    const h = current && hosts.get(current), hid = h ? hiddenOf(h) : [];
    if (hid.length === 1) show(hid[0].name);
    else if (hid.length) showMenu(anchor, reopenItems(h, hid));
  }

  // unavailable says why a workspace that does not exist takes no new session.
  const unavailable = t => (t.cleaned ? t.note : t.state === 'pending' ? `${basename(t.path)} doesn't exist yet: the ticket session creates it` : `${basename(t.path)} is no longer a project`);

  // ---- API (CB.term)

  // newSession starts a shell, claude or codex session in the active workspace and shows it. With
  // failed, why it did not start goes there for its caller to tell, instead of a failure of its own.
  async function newSession(kind, { failed } = {}) {
    const path = workspacePath() || current;
    const fail = why => { if (failed) failed(why); else CB.notify.fail({ text: `Cannot start ${kind}: ${why}` }); return null; };
    if (!path) { if (failed) return fail('no workspace is open'); toast('Open a workspace first'); return null; }
    const t = wsTab(path);
    if (t.state !== 'open') return fail(unavailable(t));
    setWorkspace(path);
    if (!panelOpen()) { wantFocus = true; CB.rp.show('terminal'); }
    const { cols, rows } = size();
    const o = { id: `opening-${++openingSeq}`, kind, label: (KINDS.find(k => k[0] === kind) || [kind, kind])[1] };
    opening.set(path, [...(opening.get(path) || []), o]);
    renderTabs();
    const done = () => { opening.set(path, (opening.get(path) || []).filter(x => x !== o)); if (!opening.get(path).length) opening.delete(path); };
    let res;
    try { res = await post('sessions', { kind, workspace: path, cols, rows }); } catch (err) { done(); renderTabs(); return fail(err.message); }
    if (kind !== 'shell') fresh.set(res.name, Date.now() + FRESH_MS);
    done();
    await show(res.name);
    return res.name;
  }

  // newShell is the + button: a shell at once where the workspace takes one, else the menu saying why not.
  function newShell() {
    const t = wsTab(workspacePath() || current || '');
    if (t.state === 'open') newSession('shell'); else addMenu(tabsBar.querySelector('.term-more'));
  }

  // agentAct runs the stopped agent's Resume (the header's own, CB.crew) or its fresh start.
  function agentAct(act) {
    const key = stoppedAgent(current);
    if (!key) return;
    if (act === 'resume' && CB.crew && CB.crew.actInPlace) CB.crew.actInPlace(current, 'resume');
    else if (CB.dash) CB.dash.start(key);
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
    // a session moved into another workspace (Move, Create workspace) is listed under the one it left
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

  // kill ends a tmux session and everything running in it as a hold (CB.notify), asking nothing: its
  // tab goes at once, the session is ended (DELETE /api/sessions) only once the hold ends, and Undo or
  // a failure brings the tab back. A second Kill of it meanwhile does nothing. It answers whether the
  // session ended.
  async function kill(name) {
    if (killing.has(name)) return false;
    const info = infoOf(name), h = info && [...hosts.values()].find(x => x.infos.includes(info)), label = info && h ? labelOf(h, info) : name;
    killing.add(name);
    for (const o of hosts.values()) if (o.active === name) o.active = (tabsOf(o)[0] || {}).name || null;
    renderTabs();
    if (panelOpen()) showActive(false);
    let ended = false;
    try {
      const o = await CB.notify.hold({ key: (info && info.ticket) || '', place: h ? { view: 'terminal', ref: h.path } : null, text: `Ending ${label}`, failed: 'Not ended', done: `Ended ${label}`, also: 'The programs running in it stop.', undone: `${label} keeps running`,
        commit: { method: 'DELETE', url: '/api/sessions?' + new URLSearchParams({ name }) } });
      ended = o.state === 'done';
    } finally {
      killing.delete(name);
    }
    if (ended) forget(name);
    else { renderTabs(); if (panelOpen()) showActive(false); }
    return ended;
  }

  // forget drops what the page keeps of a session that was killed.
  function forget(name) {
    forgotAt.set(name, Date.now());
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

  // xTab is a tab's × and its middle-click: the tab hides and the session runs on, no hold (W122a);
  // an exited pane, nothing left running in it, ends at once as End session does
  function xTab(name) {
    const info = infoOf(name);
    if (exited(info)) endTab(name); else closeTab(name);
  }

  // endTab is a tab's menu's End session: an exited pane ends at once, and says so;
  // anything else ends as a hold (CB.notify.hold, CONTRACT 9), no question: "Ending sh", what stops,
  // Undo keeping it running. An idle shell holds too, its words short: it may have jobs in the
  // background, and idle is only the last poll's word. Its tab leaves at once and comes back, as it
  // was, on Undo or a failure ("Not ended", why on the pill); the session runs until the hold goes
  // out. Hiding its tab and keeping it is its ×.
  async function endTab(name) {
    const info = infoOf(name);
    if (!info) { closeTab(name); return; }
    const path = current, h = path && hosts.get(path), label = h ? labelOf(h, info) : info.name;
    if (exited(info)) {
      const failed = await endSessions([name]);
      if (failed.length) CB.notify.fail({ text: failed[0] }); else toast(`Ended ${label}`, 3000);
      return;
    }
    const wasActive = !!h && h.active === name;
    closeTab(name);
    const idle = sessutil.endsAtOnce(info, wbprofile.get().shell);
    const o = await CB.notify.hold({ ...sessutil.endHold([{ name, label, busy: busyStates.includes(stateOf(info)) }], { key: wsTab(path).key, path }), ...(idle ? { also: '' } : {}) });
    if (o.state === 'done') forget(name);
    else backTab(path, name, wasActive);
  }

  // backTab brings back the tab endTab took away (Undo, a failure): the session is still there.
  function backTab(path, name, active) {
    const h = hosts.get(path);
    if (!h || !h.infos.some(s => s.name === name)) return;
    if (h.closed.delete(name)) keepClosedOf(h);
    if (active) h.active = name;
    if (path === current) { renderTabs(); showActive(false); }
  }

  // askEnd lists this workspace's sessions, open or not, to end any of them: the idle and exited ones
  // checked to begin with, a working or waiting one not.
  function askEnd() {
    const h = current && hosts.get(current);
    const list = h ? h.infos.slice() : [];
    if (!list.length) { toast('No sessions in this workspace'); return; }
    const rows = list.map(s => {
      const state = stateOf(s), busy = busyStates.includes(state), label = labelOf(h, s);
      const note = [label !== s.name && s.name, busy && 'ending it stops what it is doing'].filter(Boolean).join(' — ');
      return `<label class="tc-check"><input type="checkbox" data-name="${esc(s.name)}"${busy ? '' : ' checked'}><span>${esc(label)}` +
        `<span class="tc-state${busy ? ' tc-warn' : ''}">${esc(s.kind || 'shell')} · ${esc(state)}${h.closed.has(s.name) ? ' · tab closed' : ''}</span>` +
        (note ? `<span class="tc-note">${esc(note)}</span>` : '') + '</span></label>';
    }).join('');
    const { m, close } = modal('term-end', `<h2>End terminals in ${esc(basename(current))}</h2>
      <div class="tc-list" data-wm-fit="rows">${rows}</div>
      <div class="tc-sel"><button class="all">Select all</button> · <button class="none">Select none</button></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn danger ok">End selected</button></div>`);
    const boxes = [...m.querySelectorAll('input[data-name]')], ok = $('.ok', m);
    const ready = () => { const n = boxes.filter(b => b.checked).length; ok.disabled = !n; ok.textContent = n ? `End ${n} terminal${n === 1 ? '' : 's'}` : 'End selected'; };
    for (const b of boxes) b.addEventListener('change', ready);
    $('.all', m).onclick = () => { for (const b of boxes) b.checked = true; ready(); };
    $('.none', m).onclick = () => { for (const b of boxes) b.checked = false; ready(); };
    // End is one hold (CB.notify.hold) of one request, POST /api/sessions/end: the picker closes at
    // once, and each session the answer says ended (or found gone) is forgotten, the rest kept
    ok.onclick = async () => {
      const picked = boxes.filter(b => b.checked).map(b => list.find(s => s.name === b.dataset.name)).filter(Boolean);
      if (!picked.length) return;
      close();
      for (const s of picked) ending.add(s.name);
      try {
        const o = await CB.notify.hold(sessutil.endHold(picked.map(s => ({ name: s.name, label: labelOf(h, s), busy: busyStates.includes(stateOf(s)) })), { key: wsTab(h.path).key, path: h.path }));
        if (o.state === 'undone') return;
        for (const s of ((o.answer && o.answer.body) || {}).sessions || []) if (!s.error) forget(s.name);
      } finally {
        for (const s of picked) ending.delete(s.name);
      }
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
  // claude exited before one began, there is none and nothing to lose: it restarts claude in a new
  // conversation at once, saying so, and a second Resume meanwhile does nothing.
  const restarting = new Set();
  async function resume(name) {
    if (restarting.has(name)) return;
    const r = await postJSON('sessions/resume', { name }).catch(failed);
    if (r.status === 409 && r.json && r.json.error === 'no-conversation') {
      if (restarting.has(name)) return;
      restarting.add(name);
      try {
        const info = infoOf(name), label = CB.term.labelOf(name);
        if (await restart(name)) {
          CB.notify.result({ key: (info && info.ticket) || '', text: `Restarted claude in ${label} in a new conversation`, also: 'It exited before a conversation began, so there was nothing to resume.' });
        }
      } finally {
        restarting.delete(name);
      }
      return;
    }
    if (!r.ok) { CB.notify.fail({ text: 'Cannot resume: ' + ((r.json && r.json.detail) || said(r)) }); return; }
    refresh();
  }

  // restart starts claude afresh in a session whose claude exited. The ticket's own session, told by
  // its tags, goes through the ticket route, which starts a new launch in its dead pane; another
  // becomes a new claude session in its workspace, and the dead one goes once that started. It
  // answers whether claude started.
  async function restart(name) {
    const info = infoOf(name);
    if (!info) { toast(`No terminal session “${name}”`); return false; }
    const { cols, rows } = size();
    if (info.role === 'ticket' && info.ticket) {
      const r = await postJSON('sessions/ticket', { ticket: info.ticket, cols, rows, replace: true }).catch(failed);
      const running = r.status === 409 && r.json && r.json.dead === false; // resumed from elsewhere meanwhile
      if (!r.ok && !running) { CB.notify.fail({ text: 'Cannot restart: ' + said(r) }); return false; }
      await refresh(info.workspace || current);
      await show((r.json && r.json.name) || name);
      return true;
    }
    let res;
    try { res = await post('sessions', { kind: 'claude', workspace: info.workspace || current, cols, rows }); } catch (err) { CB.notify.fail({ text: 'Cannot restart: ' + err.message }); return false; }
    try { await api('sessions', { name }, { method: 'DELETE' }); } catch { /* gone already */ }
    forget(name);
    await show(res.name);
    return true;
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
    ctx.font = `${fontSize()}px ${FONT}`;
    const m = ctx.measureText('W');
    const cellH = Math.ceil(m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) || Math.ceil(fontSize() * 1.3);
    return { cols: clamp(Math.floor(w / (m.width || fontSize() * 0.6)), 20, 400), rows: clamp(Math.floor(h / cellH), 5, 150) };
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
    if (h && h.emptyEl && !h.error && !h.emptyEl.classList.contains('hidden')) setHTML(h.emptyEl, emptyOrStarting(h));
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
  CB.on('signedin', () => retryWaiting()); // a socket that closed while signed out comes back at once
  CB.on('dash', d => { if (d && !d.visible) setWorkspace(workspacePath()); }); // after the board's Attach showed another workspace's
  CB.on('theme', () => {
    const theme = themes.terminal(themes.current());
    for (const h of hosts.values()) for (const v of h.views.values()) if (v.term) v.term.options.theme = theme;
  });
  // A size picked in Settings sizes every terminal now: each takes the font and is fitted again, so
  // its PTY learns the new columns and rows; one that is hidden is fitted when it next shows.
  function applyFontSize() {
    const size = fontSize();
    for (const h of hosts.values()) for (const v of h.views.values()) {
      if (!v.term || v.term.options.fontSize === size) continue;
      v.term.options.fontSize = size;
      fitView(v);
    }
  }
  if (CB.prefs) for (const key of ['ui.textSize', 'ui.termSize']) CB.prefs.on(key, applyFontSize);
  CB.on('dashboard', ({ data }) => {
    states = dashutil.tmuxStates(data || {});
    conversations = conversationsOf(data || {});
    renderTabs();
    reword();
    // a pane the board says exited, its list not knowing yet, has the list read again at once (W122d):
    // the board's read that tells it may be the last for a while (an unchanged one does not come)
    const h = current && hosts.get(current), now = h ? h.infos.filter(s => !s.dead && states.get(s.name) === 'exited' && !exitRead.has(s.name)) : [];
    for (const s of now) exitRead.add(s.name);
    if (panelOpen() && (now.length || Date.now() - lastRefresh > REFRESH_EVERY)) refresh();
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
    if (tab && e.button === 1) { e.preventDefault(); xTab(tab.dataset.name); }
  });
  tabsBar.addEventListener('click', e => {
    if (e.target.closest(':disabled')) return;
    const add = e.target.closest('.term-add');
    if (add) { if (add.hasAttribute('data-menu')) addMenu(add); else newShell(); return; }
    if (e.target.closest('.term-hidden')) { reopenHidden(hiddenBtn); return; }
    const tab = e.target.closest('.term-tab');
    if (!tab || e.target.closest('.term-tab-rename')) return;
    if (e.target.closest('.term-tab-x')) xTab(tab.dataset.name); else activate(tab.dataset.name, true);
  });
  tabsBar.addEventListener('contextmenu', e => {
    const tab = e.target.closest('.term-tab');
    if (!tab) return;
    e.preventDefault();
    tabMenu(tab);
  });
  tabStrip.addEventListener('dblclick', e => {
    const tab = e.target.closest('.term-tab');
    if (tab && !e.target.closest('.term-tab-x, .term-tab-rename')) { e.preventDefault(); rename(tab.dataset.name); }
  });
  // a round on its way to the agent starts or resumes its terminal: the pane says so until it shows
  CB.on('round-sent', d => { if (d && d.workspace) starting(d.workspace, 'Starting the agent…'); });
  tabStrip.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { tabStrip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });

  $('#bTerm').addEventListener('click', e => {
    const b = e.target.closest('[data-kind], [data-reopen], [data-ticket], [data-retry], [data-agent], [data-start-undo]');
    if (!b) return;
    const h = current && hosts.get(current), note = current && startingNote.get(current);
    if (b.hasAttribute('data-start-undo')) { if (note && note.undo) note.undo(); }
    else if (b.dataset.agent) agentAct(b.dataset.agent);
    else if (b.dataset.kind) newSession(b.dataset.kind);
    else if (b.dataset.reopen) show(b.dataset.reopen);
    else if (b.dataset.ticket) newTicket(b.dataset.ticket);
    else if (h && !h.retrying) retry(h);
  });

  // One observer for the pane: a resized panel or window refits the shown terminal once per frame.
  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    // two frames: a pane still opening or a splitter still moving is fitted once it rests
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      const v = visibleView();
      const h = current && hosts.get(current), unattached = !!h && h.loaded && !!h.active && !(v && v.term);
      if (v && v.term) fitView(v); else if (unattached && panelOpen()) showActive(false);
    }); });
  }).observe($('#bTerm'));

  // A pane maximized over the Terminals went: the shown session attaches now.
  CB.on('pane-max', () => { if (panelOpen() && !covered()) showActive(false); });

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

  // guest shows session name's terminal in el, outside the Terminal pane (Open beside): the same
  // view a tab has (keys, paste, reconnecting), attached once el has a size that rests. The session
  // keeps running and its own tab is untouched; close() detaches. A second client on a session
  // resizes it for all, so a guest is only for a session whose own terminal does not show.
  function guest(el, name) {
    const h = { path: '', el, views: new Map(), infos: [], closed: new Set(), pinned: new Set(), active: name, loaded: true, error: '' };
    const v = view(h, name);
    const sized = new ResizeObserver(() => fitView(v));
    (async () => {
      try { await loadXterm(); } catch (err) { status(v, 'Cannot load the terminal: ' + err.message); return; }
      await boxSettled(v.el);
      if (v.closing || !v.el.clientWidth || !v.el.clientHeight) return;
      start(v);
      sized.observe(el);
    })();
    return { name, focus: () => { if (v.term) v.term.focus(); }, attached: () => !!v.term && v.connected, close: () => { sized.disconnect(); if (!v.closing) dropView(v); } };
  }

  // input types a sequence into a session's terminal of the workspace shown, as its keys would.
  function input(name, seq) {
    const h = current && hosts.get(current), v = h && h.views.get(name);
    if (!v || !v.term) return false;
    v.term.input(seq);
    return true;
  }

  // toPrompt puts the keyboard in the shown session's terminal with its last lines, where its prompt
  // or picker is, in view. false while that terminal has not opened yet (showActive focuses it then).
  function toPrompt() {
    const h = current && hosts.get(current), v = h && h.active && h.views.get(h.active);
    if (!v || !v.term) return false;
    v.term.scrollToBottom();
    v.term.focus();
    return true;
  }

  // resume and restart bring back a claude that exited, as the tab menu's Resume and Restart Claude do
  // The pane's collapsed line (its strip icon's tooltip): the workspace's sessions and how many work.
  if (CB.pane && CB.pane.summary) CB.pane.summary('terminal', () => {
    const h = current && hosts.get(current), tabs = h ? tabsOf(h) : [], busy = tabs.filter(s => stateOf(s) === 'working').length;
    return tabs.length ? `${tabs.length} session${tabs.length === 1 ? '' : 's'}${busy ? ` · ${busy} working` : ''}` : '';
  });

  window.CB.term = { perf: perfApi, fontSize, show, newSession, kill, toggle: () => toggle(false), open, size, shown, clear, input, toPrompt, resume, restart, guest, starting, labelOf: name => { const s = infoOf(name), h = s && [...hosts.values()].find(x => x.infos.includes(s)); return s ? labelOf(h, s) : name; } };
})();
