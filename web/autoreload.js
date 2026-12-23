'use strict';
// autoreload.js: a page left open across a deploy reloads itself at its next quiet moment, with no
// prompt and no toast; the boot puts the user back where they were (the workspace, its tabs and
// panes, the drafts). The page keeps the build it booted with: its own load's Server-Timing wb-build
// (server.BuildID), else the first X-WB-Build an /api answer told. Every /api answer tells the
// server's build (this wraps fetch after netsched, as activity.js does); one this tab has not booted
// with makes it stale, and it tells the other tabs (BroadcastChannel), as the answers netsched
// shares between them carry no headers. A stale page looks every CHECK_MS for its quiet moment
// (autoreloadutil.blockers): no dialog or menu open, no pointer held or drag, no text typed in a
// field that keeps no draft of it (one that does is marked data-draft-kept), focused or not, no file
// edits their server draft lacks (CB.files.leaveSafe), and QUIET_MS since the last key, pointer or
// wheel. The focus alone holds nothing: an empty field, the Agent composer, an editor or a terminal
// (its input is tmux's at once) may keep it for hours; the quiet covers typing. A hidden tab reloads
// as soon as it is quiet. Before it reloads, the page notes what has the focus (a terminal, an editor
// with its selection, the Agent composer, a rail or tree item), and the next boot puts the focus back
// there, keeping the boot's own focus calls off anything editable meanwhile (restore). A page reloads
// once for a build: one the reload did not renew stays as it is (sessionStorage), rather than loop.
(() => {
  const U = autoreloadutil, raw = window.fetch.bind(window);
  const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel('workbench-build') : null;
  const nav = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0]) || null;
  const OPEN = '.modal, dialog[open], [role="dialog"], [role="alertdialog"]';
  const FIELD = 'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="password"], input[type="number"], textarea, [contenteditable=""], [contenteditable="true"]';
  const KEPT = '[data-draft-kept], .monaco-editor, .xterm'; // text the page keeps: a draft, an editor's (leaveSafe), tmux's
  let st = { boot: U.bootOf(nav), target: '' }, timer = 0, lastInput = performance.now(), dragged = false, warned = '';
  const held = new Set();

  const tried = () => { try { return sessionStorage.getItem(U.TRIED) || ''; } catch { return ''; } };
  const setTried = id => { try { if (id) sessionStorage.setItem(U.TRIED, id); else sessionStorage.removeItem(U.TRIED); } catch { /* none kept */ } };
  const typed = el => !el.closest(KEPT) && String(el.matches('input, textarea') ? el.value : el.textContent).trim() !== '';
  const shown = el => el.isConnected && !el.closest('.hidden') && el.getClientRects().length > 0;

  // read is what keeps the page from reloading now, for autoreloadutil.blockers
  function read() {
    const a = document.activeElement;
    return {
      dialog: [...document.querySelectorAll(OPEN)].some(shown) || !!(window.CB && CB.menu && CB.menu.isOpen()),
      held: held.size > 0 || dragged || !!document.querySelector('.dragging'),
      field: !!(a && a !== document.body && a.matches && a.matches(FIELD) && typed(a)),
      unsent: [...document.querySelectorAll('textarea')].some(t => !t.readOnly && !t.disabled && t.value !== t.defaultValue && typed(t)),
      unsaved: !!(window.CB && CB.files && CB.files.leaveSafe && !CB.files.leaveSafe()),
      sinceInput: performance.now() - lastInput,
    };
  }

  function check() {
    if (!st.target) return stop();
    if (tried() === st.target) {
      if (warned !== st.target) console.warn(`Workbench ${st.target} is out; this page reloaded for it once and still runs ${st.boot}: reload it yourself`);
      warned = st.target;
      return stop();
    }
    if (!U.reload(st, U.blockers(read()), tried())) return;
    setTried(st.target);
    stop();
    keepFocus();
    location.reload();
  }
  function stop() { clearInterval(timer); timer = 0; }

  // saw takes a build an answer told, or another tab (peer): that tab's news counts once this tab
  // knows its own boot
  function saw(id, peer) {
    if (!id || (peer && !st.boot)) return;
    const was = st.target;
    st = U.seen(st, id);
    if (st.boot && tried() === st.boot) setTried('');
    if (st.target && st.target !== was && !peer && chan) chan.postMessage({ build: st.target });
    if (st.target && !timer) timer = setInterval(check, U.CHECK_MS);
    if (!st.target) stop();
  }
  if (st.boot && tried() === st.boot) setTried('');
  if (chan) chan.onmessage = e => saw(e.data && e.data.build, true);

  window.fetch = async (input, init) => {
    const res = await raw(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
      if (new URL(url, location.href).pathname.startsWith('/api/')) saw(res.headers.get(U.HEADER), false);
    } catch { /* not ours to read */ }
    return res;
  };

  const input = () => { lastInput = performance.now(); };
  for (const ev of ['keydown', 'wheel', 'input']) addEventListener(ev, input, { capture: true, passive: true });
  addEventListener('pointerdown', e => { input(); held.add(e.pointerId); }, { capture: true, passive: true });
  for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, e => { input(); held.delete(e.pointerId); }, { capture: true, passive: true });
  addEventListener('dragstart', () => { dragged = true; }, true);
  for (const ev of ['dragend', 'drop']) addEventListener(ev, () => { dragged = false; }, true);
  addEventListener('blur', () => { held.clear(); dragged = false; });

  // ---- the focus, put back where it was

  // describe names what has the focus as the page reloads, to find it again after: a terminal by its
  // session, an editor by its model, the selection with it, anything else by autoreloadutil.selectorOf;
  // none for the page itself or what nothing names
  const editors = () => (window.monaco && monaco.editor && monaco.editor.getEditors ? monaco.editor.getEditors() : []);
  function describe(a) {
    if (!a || a === document.body || !a.closest) return { kind: 'none' };
    const view = a.closest('.term-view[data-name]');
    if (view && a.closest('.xterm')) return { kind: 'terminal', name: view.dataset.name };
    const ed = a.closest('.monaco-editor') && editors().find(e => e.getDomNode() && e.getDomNode().contains(a));
    if (ed) {
      const m = ed.getModel(), sel = ed.getSelection();
      return m ? { kind: 'editor', uri: m.uri.toString(), sel: sel ? [sel.selectionStartLineNumber, sel.selectionStartColumn, sel.positionLineNumber, sel.positionColumn] : null } : { kind: 'none' };
    }
    const scope = a.parentElement && a.parentElement.closest('[id]');
    const sel = U.selectorOf({ tag: a.tagName, id: a.id, cls: [...a.classList], data: { ...a.dataset }, scope: scope ? scope.id : '' });
    return sel ? { kind: 'el', sel } : { kind: 'none' };
  }
  function keepFocus() { try { sessionStorage.setItem(U.FOCUS, JSON.stringify(describe(document.activeElement))); } catch { /* none kept */ } }

  // place finds what want names, shown and ready for the keyboard: {el, focus()}; for none, the page
  // itself, which focus() leaves nothing editable focused on
  function place(want) {
    if (want.kind === 'none') return { el: null, focus: unfocus };
    if (want.kind === 'terminal') {
      const keys = [...document.querySelectorAll('.term-view[data-name] .xterm .xterm-helper-textarea')]
        .find(t => t.closest('.term-view').dataset.name === want.name && shown(t.closest('.xterm')));
      return keys ? { el: keys.closest('.xterm'), focus: () => keys.focus() } : null;
    }
    if (want.kind === 'editor') {
      const ed = editors().find(e => e.getModel() && e.getModel().uri.toString() === want.uri && e.getDomNode() && shown(e.getDomNode()));
      if (!ed) return null;
      return { el: ed.getDomNode(), focus: () => { if (want.sel) ed.setSelection({ selectionStartLineNumber: want.sel[0], selectionStartColumn: want.sel[1], positionLineNumber: want.sel[2], positionColumn: want.sel[3] }); ed.focus(); } };
    }
    let el = null;
    try { el = document.querySelector(want.sel); } catch { return null; }
    return el && shown(el) ? { el, focus: () => el.focus() } : null;
  }

  const EDITABLE = `.monaco-editor, .xterm, ${FIELD}`;
  const editable = el => !!(el && el !== document.body && el.closest && el.closest(EDITABLE) && !el.closest(OPEN));
  function unfocus() { const a = document.activeElement; if (editable(a)) a.blur(); }

  // restore puts the focus back after a reload autoreload made: once the boot is done and its place
  // has come back (RESTORE_MS at most; a terminal attaches, an editor opens its file), there. Until
  // then, and SETTLE_MS after, the boot's own focus calls are kept off anything editable that is not
  // that place (an editor, a terminal, a field; a dialog's are left be): a key typed goes to the
  // place it went before the reload, or nowhere, never into a file. A click or Tab ends it: the user
  // chose. A place gone for good leaves nothing editable focused: the guard took every grab off.
  function restore(want) {
    let target = null, settled = 0, timer = 0;
    const until = performance.now() + U.RESTORE_MS;
    const end = () => {
      clearInterval(timer);
      removeEventListener('focusin', stray, true);
      removeEventListener('pointerdown', chose, true);
      removeEventListener('keydown', tabbed, true);
    };
    const chose = e => { if (e.isTrusted) end(); };
    const tabbed = e => { if (e.isTrusted && e.key === 'Tab') end(); };
    const stray = e => {
      const el = e.target;
      if (!editable(el) || (target && target.el && target.el.contains(el))) return;
      setTimeout(() => { if (document.activeElement === el) (target ? target.focus : unfocus)(); });
    };
    const tick = () => {
      const now = performance.now();
      if (target) { if (now > settled) end(); return; }
      const booted = !!(window.CB && CB.boot && CB.boot.done), found = booted && place(want);
      if (found) { target = found; settled = now + U.SETTLE_MS; found.focus(); return; }
      if (now > until) end();
    };
    addEventListener('focusin', stray, true);
    addEventListener('pointerdown', chose, true);
    addEventListener('keydown', tabbed, true);
    timer = setInterval(tick, 100);
  }
  let wanted = null;
  try { wanted = JSON.parse(sessionStorage.getItem(U.FOCUS) || 'null'); sessionStorage.removeItem(U.FOCUS); } catch { /* none kept */ }
  if (wanted && wanted.kind) restore(wanted);

  window.CB = window.CB || {};
  CB.autoreload = { state: () => ({ ...st }), blockers: () => U.blockers(read()), focusOf: () => describe(document.activeElement) };
})();
