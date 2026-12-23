'use strict';
// landing.js: where the chip's one button lands for what an agent asks at its own prompt (D33, D41):
// the agent's terminal tab in the Terminals pane, shown with the keyboard in it and its last lines in
// view. The terminal's own prompt or picker is the answer's UI, so nothing is docked over it and the
// question is not repeated. Only a message of your own (Message agent, Write a message…) gets a box
// docked above the terminal: free text, sent to the session as one message. CB.landing.open answers
// false when there is no terminal to land on, and the header then falls back to its own box.
(() => {
  const CB = window.CB;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const HOLD_MS = 2500;
  let el = null, at = null;
  const drafts = new Map(); // workspace path → the words typed into its box and not sent: Esc and a failed send keep them

  const termBody = () => document.getElementById('rpTerm');
  const termBox = () => document.getElementById('bTerm');

  function close({ quiet = false } = {}) {
    if (!el) return;
    el.remove();
    el = null; at = null;
    if (!quiet) CB.emit('landing', { path: '' });
  }

  // holdFocus keeps the keyboard in box while the terminal under it attaches: a terminal takes the
  // focus when it opens, which would move it out of the message the user came to write. It lets go at the
  // first key or press of the user's own.
  function holdFocus(box) {
    const term = termBox();
    if (!term) return;
    const back = () => { if (el && el.contains(box)) box.focus({ preventScroll: true }); };
    const done = () => { term.removeEventListener('focusin', back); removeEventListener('pointerdown', done, true); removeEventListener('keydown', done, true); };
    term.addEventListener('focusin', back);
    addEventListener('pointerdown', done, true);
    addEventListener('keydown', done, true);
    setTimeout(done, HOLD_MS);
  }

  // focusTerminal puts the keyboard in the shown terminal, scrolled to its prompt
  function focusTerminal() {
    if (CB.term.toPrompt && CB.term.toPrompt()) return;
    const t = termBox();
    const ta = t && t.querySelector('.term-view:not(.hidden) textarea, .term-view:not(.hidden) [tabindex]');
    if (ta) ta.focus({ preventScroll: true });
  }

  async function send(session, text) {
    try {
      const r = await fetch('/api/sessions/paste', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: session, text: text + '\r' }) });
      return r.ok;
    } catch { return false; }
  }

  function build(item, session, text = '') {
    const who = item.key || item.name || 'the agent';
    const box = document.createElement('div');
    box.className = 'land-compose';
    box.dataset.path = item.path;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `Message ${who}'s agent`);
    box.innerHTML = `<div class="lc-to">Message ${esc(who)}'s agent</div>`
      + '<textarea class="lc-in" rows="1" placeholder="Tell the agent what to do next" aria-label="Message to the agent"></textarea>'
      + '<div class="lc-a"><button class="bp lc-send" data-lc="send" title="Send it to the agent (⌘↵)">Send</button>'
      + '<button class="btn-ghost" data-lc="cancel" title="Close without sending (Esc)">Cancel</button>'
      + '<span class="lc-hint">⌘↵ sends · Esc closes and keeps your words</span></div>';
    const input = box.querySelector('.lc-in'), sendBtn = box.querySelector('[data-lc="send"]');
    const ready = () => { sendBtn.disabled = !input.value.trim(); };
    const keep = () => { if (input.value.trim()) drafts.set(item.path, input.value); else drafts.delete(item.path); };
    input.value = drafts.get(item.path) || text;
    ready();
    const go = async () => {
      if (sendBtn.disabled) return;
      sendBtn.disabled = true;
      if (await send(session, input.value.trim())) {
        drafts.delete(item.path);
        if (typeof toast === 'function') toast(`Sent to ${who}'s agent`);
        close();
        focusTerminal();
        if (CB.inventory) CB.inventory.refresh();
      } else {
        // a box that cannot deliver steps aside: the terminal takes the keyboard, the words are kept
        keep();
        close();
        focusTerminal();
        if (typeof toast === 'function') CB.notify.fail({ text: 'Could not send it: the terminal has the keyboard now, and your words are kept for when you open the box again' });
      }
    };
    input.addEventListener('input', () => { ready(); keep(); input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight + 2) + 'px'; });
    box.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); focusTerminal(); } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); go(); }
    });
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-lc]');
      if (b && b.dataset.lc === 'send') go();
      else if (b) { close(); focusTerminal(); }
    });
    return box;
  }

  // open lands on the agent's terminal tab. For an ask it answers 'terminal': the tab shows with the
  // keyboard in it, and the prompt or picker the agent drew is where the answer goes. For a message
  // of the user's own (ask null) it answers 'composer': the box is docked above the terminal with the
  // keyboard in it, holding text when no draft of the user's is kept. It answers false when there is
  // nothing to land on.
  function open({ item, ask = null, session = '', text = '' } = {}) {
    const body = termBody(), term = termBox();
    if (!item || !session || !body || !term || !CB.term || !CB.panes || !CB.panes.get || !CB.panes.get('terminal')) return false;
    close({ quiet: true });
    CB.panes.show('terminal', 'landing');
    for (const slot of ['left', 'right']) if (CB.panes.maximized && CB.panes.maximized(slot)) CB.panes.maximize(slot, false);
    const shown = Promise.resolve(CB.term.show(session, { workspace: item.path })).catch(() => false);
    if (ask) { shown.then(focusTerminal); CB.emit('landing', { path: '' }); return 'terminal'; }
    el = build(item, session, text);
    at = item.path;
    body.insertBefore(el, term);
    const input = el.querySelector('.lc-in');
    input.focus({ preventScroll: true });
    holdFocus(input);
    CB.emit('landing', { path: at });
    return 'composer';
  }

  CB.on('workspace', () => { if (!el) return; const ws = CB.ws && CB.ws.current ? CB.ws.current() : ''; if (ws && ws !== at) close(); });
  CB.landing = { open, close, shown: () => (el && el.isConnected ? at : ''), element: () => el };
})();
