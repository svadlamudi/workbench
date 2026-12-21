// toast.js: the one toast of every page (CB.toast). Toasts sit at the bottom centre, over the status
// bar (over the bottom pane while one shows under the editor), the newest lowest and the others stacking upward, up to wbutil.TOAST_MAX at once (one more
// drops the oldest plain one; the same words said again, or a toast of the same tag, renew theirs).
// Every one has the same anatomy: its words, its action buttons if any, Copy for a failure, and ✕.
// A plain one stays while the pointer rests on it; a failure (wbutil.toastTone) stays until
// dismissed. One comes in from 6px below and leaves by closing its height, so the stack slides
// (CB.motion).
(() => {
  const host = () => {
    let box = document.getElementById('toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toast';
      box.className = 'toast hidden';
      document.body.appendChild(box);
    }
    // a screen reader hears each toast as it comes, a failure at once (its item an alert)
    if (!box.getAttribute('role')) { box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); }
    return box;
  };
  const motion = () => window.CB && window.CB.motion;
  const X = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const live = [];

  // place puts the stack 8px over the status bar, centred on the work area over it: the editor column
  // (#center) while a workspace shows, so that no toast covers a docked pane's foot (its buttons),
  // and 8px over the bottom pane while one shows under it (its composer, a terminal's prompt); else
  // the whole bar (on-bar); never wider than that room less 16px a side. The sheet does it by
  // anchor (app.css), so the stack keeps to the room as panes dock, resize or shut; a browser
  // without anchors gets the same from here, as a toast shows and the window resizes.
  const ANCHORED = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('anchor-name: --a');
  // onTop is a top view over the workspace (Home, the Board, a tab's own view, the Grid), or a pane
  // maximized over the editor column (app.js #app.pane-max-<slot>): either way no column shows
  const onTop = () => /(^|\s)pane-max-/.test((document.getElementById('app') || {}).className || '')
    || ['dash', 'tabview', 'overview'].some(id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden') && el.offsetWidth > 0; });
  function place(box) {
    const centre = document.getElementById('center'), work = !!centre && centre.offsetWidth > 0 && !onTop();
    box.classList.toggle('on-bar', !work);
    if (ANCHORED) return;
    const bar = document.getElementById('statusbar'), r = bar && bar.offsetHeight ? bar.getBoundingClientRect() : null, c = work ? centre.getBoundingClientRect() : null;
    const pane = work && document.getElementById('bpanel'), under = pane && !pane.classList.contains('hidden') && pane.offsetHeight ? pane.getBoundingClientRect() : null;
    const left = c ? c.left : r ? r.left : 0, width = c ? c.width : r ? r.width : innerWidth;
    box.style.bottom = `${(under ? innerHeight - under.top : r ? innerHeight - r.top : 0) + 8}px`;
    box.style.left = `${left + width / 2}px`;
    box.style.maxWidth = `${Math.max(240, Math.min(560, width - 32))}px`;
  }
  const replace = () => { const box = document.getElementById('toast'); if (box && live.length) place(box); };
  addEventListener('resize', replace);
  for (const ev of ['cb:tab', 'cb:dash', 'cb:workspace', 'cb:pane', 'cb:pane-max']) document.addEventListener(ev, replace);

  function drop(item, why) {
    const i = live.indexOf(item);
    if (i < 0) return;
    live.splice(i, 1);
    clearTimeout(item.timer);
    const box = host(), done = () => box.classList.toggle('hidden', !live.length);
    const M = motion();
    if (M) M.leave(item.el, done); else { item.el.remove(); done(); }
    item.settle(why);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* the page's own way next */ }
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* nothing more to try */ }
    ta.remove();
  }

  // show says msg. opts: tone ('error', 'success' or 'info'; words that say something failed are a
  // failure when no action is offered, wbutil.toastTone), ms (how long a plain one stays; a failure
  // stays until dismissed), title (the raw failure: its tooltip, and what Copy adds), tag (what it
  // is about, when its words change as it is said again), actions ([{label, run, keys}]: a click
  // runs run and closes the toast; keys its aria-keyshortcuts, title its tooltip), ownKeys (the page's keys stay off
  // while the focus is in it). It answers {el, close(), closed}: closed resolves to how it went,
  // 'action', 'timeout', 'dismiss' or 'replaced'.
  function show(msg, opts = {}) {
    const o = opts || {}, words = String(msg == null ? '' : msg), actions = (o.actions || []).filter(a => a && a.label);
    const W = typeof wbutil !== 'undefined' ? wbutil : null;
    const tone = W && W.toastTone ? W.toastTone(words, o.tone || '', actions.length > 0) : (o.tone === 'error' ? 'error' : '');
    const failure = tone === 'error', tag = o.tag || words;
    for (const gone of (W && W.toastDrops ? W.toastDrops(live.map(x => ({ tag: x.tag, sticky: x.sticky })), tag) : []).map(i => live[i])) drop(gone, 'replaced');
    const el = document.createElement('div');
    let settle = () => {};
    const closed = new Promise(res => { settle = res; });
    const item = { el, tag, timer: 0, sticky: failure, settle: why => { settle(why); } };
    el.className = failure ? 'toast-item err' : 'toast-item';
    el.dataset.tone = failure ? 'error' : o.tone === 'success' ? 'success' : 'info';
    el.setAttribute('role', failure ? 'alert' : 'status');
    if (failure) el.setAttribute('aria-live', 'assertive');
    if (o.ownKeys) el.setAttribute('data-own-keys', '');
    if (o.title) el.title = o.title;
    const say = document.createElement('span');
    say.className = 'toast-w';
    say.textContent = words;
    el.append(say);
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'toast-act';
      b.textContent = a.label;
      if (a.keys) b.setAttribute('aria-keyshortcuts', a.keys);
      if (a.title) b.title = a.title;
      b.onclick = () => { drop(item, 'action'); a.run(); };
      el.append(b);
    }
    if (failure) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'toast-copy';
      copy.textContent = 'Copy';
      copy.onclick = async () => {
        await copyText(o.title ? `${words}\n${o.title}` : words);
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
      };
      el.append(copy);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'toast-x';
    x.setAttribute('aria-label', 'Dismiss');
    x.title = 'Dismiss';
    x.innerHTML = window.CB && window.CB.icon ? window.CB.icon('x', 12) : X;
    x.onclick = () => drop(item, 'dismiss');
    el.append(x);
    const ms = o.ms == null ? (actions.length ? 6000 : 2600) : o.ms;
    const wait = () => { clearTimeout(item.timer); if (!failure) item.timer = setTimeout(() => drop(item, 'timeout'), ms); };
    el.onmouseenter = () => clearTimeout(item.timer);
    el.onmouseleave = wait;
    live.push(item);
    const box = host();
    box.prepend(el);
    box.classList.remove('hidden');
    place(box);
    const M = motion();
    if (M) M.enter(el, { dy: 6 });
    wait();
    return { el, closed, close: () => drop(item, 'dismiss') };
  }

  // toast and toastAction are the page's old names for it: toast(msg, ms, {tone, title, tag}) and
  // toastAction(msg, label, run, ms), a toast with one action
  window.toast = (msg, ms = 2600, opts = {}) => show(msg, { ...(opts || {}), ms });
  window.toastAction = (msg, label, run, ms = 6000) => show(msg, { actions: [{ label, run }], ms });

  const install = () => { if (window.CB) window.CB.toast = show; };
  install();
  document.addEventListener('DOMContentLoaded', install);
})();
