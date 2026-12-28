'use strict';
// modal.js: the one modal system (CB.modal; its rules are modalutil.js's, its look modal.css's).
// Every dialog of the page has one anatomy: a header (an icon tile, red-tinted when the dialog
// destroys, the title, one line of context and ✕), an optional context block, a one-column body and a
// footer (ghost Cancel with esc, at most one secondary, one action at the far right with ⌘↵, and on the
// left one quiet line that says why the action is off). It opens centred at one of five widths
// (S 380, M 480, L 640, XL 880, XXL 1040: the restart's list and preview side by side) on the scrim.
//
// CB.modal.adopt(el, spec) gives a dialog built the page's old way (.modal > .form with an h2 first
// and .row-btns last) that anatomy and its keys, and keeps it through the dialog's own repaints:
//   size      's' | 'm' | 'l' | 'xl' | 'xxl' (m)
//   icon      the header tile's icon (icons.js); danger tints it red and starts the keyboard on Cancel
//   sub       the context line: a string, or a function of the dialog read again at every repaint;
//             without one, the dialog's own line under its title (.dc-title), which then shows there only
//   action    the action's selector (else .ok, else the last .primary or .danger of the footer, a
//             .danger one making the dialog a destructive one); secondary, cancel likewise ('.btn.cancel')
//   done      true for a dialog that applies at once: its closing button is a secondary with esc
//   actionKey the key shown inside the action: false for none, a string for the dialog's own (the
//             restart's ↵, which it takes itself); ⌘↵ by default, which takes the action either way
//   reason    () => why the action is off, shown on the footer's left line while it is
//   note      the footer's left line otherwise ('Changes apply at once'): a string, or a function of
//             the dialog read again at every repaint
//   close     what ✕ runs (else Cancel's click, else the backdrop's)
//   locked    true for a dialog that cannot be left (the signed-out one): no ✕; its own code keeps
//             Esc and the scrim from closing it
// A dialog that does not call it is adopted as it lands in the body, by its class (KINDS).
// It returns {refresh, release}. ⌘↵ takes the action and ⇧⌘↵ the secondary (where spec.secondaryKey),
// from any field; Tab stays inside. Esc stays the dialog's own.
//
// CB.modal.aside(m, {text, close, open}) takes a dialog left with typed text away at once, with an
// Undo that puts it back as it was.
//
// CB.modal.context(lines) is the context block's HTML ([{icon, html, warn}], at most three);
// CB.modal.steps(rows) the in-dialog progress rows' ([{state: run | done | fail | wait, text}]);
// CB.modal.details(summary, html, open) the one Details or Options fold.
// A list dialog asks for its step up by marking its list data-wm-fit: "rows" (like rows), "block" (a
// block per repo), "grid" (ticks laid in a row already, the repos to include: they stay so, the
// dialog's width giving them more to a line) or "order" (read in order: progress rows, a merge order).
// Each time the dialog is drawn, CB.modal.fit(dialog, list, {block, grid, order}) reads the list's rows
// (modalutil.splits): past 6 rows (block: from 4) the dialog goes to XL (an XXL one stays) and a list of rows or blocks
// into two columns (.wm-cols), down the first and on into the second; ← and → move across a line, ↑
// and ↓ in reading order. The dialog never steps back down while open; a list read in order stays one
// column, and so does one of 6 or fewer.
(() => {
  const u = modalutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, size = 16, cls = '') => (name && window.CB.icon ? window.CB.icon(name, size, cls) : '');
  const SECOND_CLICK = 800; // ms a closed dialog keeps a double-click's second click off the page (eatSecondClick)
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

  function adopt(m, spec = {}) {
    const size = u.sizeOf(spec.size);
    m.classList.add('wm', 'wm-' + size);
    if (!m.getAttribute('role')) m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    const sel = { action: spec.action || '', secondary: spec.secondary || '', cancel: spec.cancel || '.btn.cancel' };
    // part finds a footer button by its role: the one the spec names, else the action by the page's
    // old marks (.ok, else the last .primary or .danger); a dialog that applies at once has none
    const part = name => {
      const ft = [...m.querySelectorAll('.row-btns')].pop();
      if (!ft) return null;
      if (sel[name]) return ft.querySelector(sel[name]);
      if (name !== 'action' || spec.done) return null;
      const b = ft.querySelector('.btn.ok') || [...ft.querySelectorAll('.btn.primary, .btn.danger')].pop() || null;
      return b && b !== ft.querySelector(sel.cancel) ? b : null;
    };
    const destroys = () => { const b = part('action'); return !!(spec.danger || (b && b.classList.contains('danger'))); };
    let writing = false;
    // what the dialog repaints of itself is dressed again; what refresh writes is not seen
    const WATCHED = { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'class'] };
    const seen = new MutationObserver(recs => { keep(recs); refresh(); grow(recs); });

    // Motion (MO-chrome-10): the dialog fades in and settles 6px over its scrim, which fades in
    // under the first one; it closes as a still copy fading where it was, the dialog itself gone at
    // once (its own remove(), which every page calls); and as its own content arrives (Clean up's
    // list, a fold of options) it eases to its new height from the one it had. Content that grew or
    // shrank by itself since (a row CB.motion brought in by its height, a ghost closing) carries the
    // dialog's height with it, so the dialog adds no ease of its own then and takes the box it has:
    // once every ease ends, or is finished, its box is its own, nothing pinned.
    const M = () => window.CB.motion;
    let boxWas = null, measuredAt = 0, topWas = null;
    // measure reads the dialog's layout box (CB.motion.box): its entrance's scale is no part of it, so
    // a growth starts from the box it has, not 2% under it; and its top as laid out (offsetTop: no
    // entrance's shift in it)
    const measure = () => { const r = M().box ? M().box(m) : m.getBoundingClientRect(), w = r.w ?? r.width, h = r.h ?? r.height; boxWas = w && h ? { w, h } : null; topWas = m.offsetTop; measuredAt = performance.now(); };
    // keepTop holds a dialog marked data-wm-keep-top (a job's view, CB.jobs.watch) at the top it was
    // shown at, once its height changes: it eases from there, its bottom moving, not centred anew
    const keepTop = () => { if (m.hasAttribute('data-wm-keep-top') && topWas != null && !m.style.marginTop) { m.style.marginTop = topWas + 'px'; m.style.marginBottom = 'auto'; } };
    const ghost = n => n.nodeType === 1 && n.classList.contains('mo-ghost');
    const easedItself = (recs, since) => recs.some(r => [...r.removedNodes].some(ghost))
      || (!!M().sizedSince && [...m.querySelectorAll('[data-mo]')].some(n => M().sizedSince(n, since)));
    const sizing = a => { const k = a.effect && a.effect.getKeyframes()[0]; return !!k && ('height' in k || 'width' in k); };
    const contentEases = () => m.getAnimations({ subtree: true }).some(a => a.effect && a.effect.target !== m && a.playState === 'running' && sizing(a));
    function grow(recs = []) {
      if (!M() || !m.isConnected) return;
      // mid-ease, the dialog's box is the frame it shows now, not the one it was easing to: a new ease
      // starts there. The running one is set aside to read the box the dialog takes, and goes on where
      // it was when that is still where it goes.
      const since = measuredAt, own = m.getAnimations().filter(a => a.effect && a.effect.target === m && a.playState === 'running' && sizing(a));
      const was = own.length && M().box ? M().box(m) : boxWas, at = own.map(a => a.currentTime);
      const goal = own.length ? parseFloat(own[own.length - 1].effect.getKeyframes().pop().height) : NaN;
      for (const a of own) a.cancel();
      keepTop();
      measure();
      const goOn = () => own.forEach((a, i) => { a.currentTime = at[i]; a.play(); });
      if (contentEases()) { boxWas = null; return; }
      if (easedItself(recs, since)) return;
      if (own.length && boxWas && Math.abs(goal - boxWas.h) < 1) { goOn(); return; }
      if (was && boxWas && Math.abs(was.h - boxWas.h) >= 1) M().resize(m, null, { from: was });
    }
    // eatSecondClick keeps the rest of a double-click whose first click closed the dialog (✕, Cancel,
    // the action, the scrim) off the page under it, which the copy fading in its place (inert) lets
    // through: its second press, release and click (detail 2 and up) go nowhere, until a single click
    // or SECOND_CLICK has passed.
    function eatSecondClick() {
      const until = performance.now() + SECOND_CLICK, kinds = ['mousedown', 'mouseup', 'click', 'dblclick'];
      const done = () => kinds.forEach(k => window.removeEventListener(k, eat, true));
      function eat(e) {
        if (performance.now() > until || e.detail < 2) { done(); return; }
        if (e.target.closest && e.target.closest('.modal')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      kinds.forEach(k => window.addEventListener(k, eat, true));
      setTimeout(done, SECOND_CLICK);
    }
    function open() {
      if (!M()) return;
      const back = document.getElementById('modalBack'), first = document.querySelectorAll('.modal.wm').length === 1;
      M().enter(m, { grow: false, dy: -6 });
      if (first && back && !back.classList.contains('hidden')) M().enter(back, { grow: false, dy: 0 });
      measure();
    }
    m.remove = function remove() {
      const back = document.getElementById('modalBack'), lone = document.querySelectorAll('.modal.wm').length === 1;
      eatSecondClick();
      const scrim = M() && lone && back && !back.classList.contains('hidden') ? M().dismiss(back, { dy: 0 }) : [];
      if (M()) M().dismiss(m, { drop: ['modal'] });
      Element.prototype.remove.call(m);
      // the page hides its scrim with its last dialog; one it keeps up for the next has no copy
      if (scrim.length) queueMicrotask(() => { if (!back.classList.contains('hidden')) for (const a of scrim) { a.cancel(); a.effect.target.remove(); } });
    };

    // keep holds the keyboard in the dialog, where its keys (Esc, Tab, ⌘↵) reach it, when the browser
    // would drop it on the page: the control it is on turns itself off (a button busy while it
    // works), and the next control that is on takes it, else the one before; or the control is
    // taken out (a footer drawn again with new buttons), and the dialog's first control takes it.
    // With no control on, the dialog itself holds it (tabindex -1).
    let had = null;
    const onFocus = e => { had = e.target; };
    m.addEventListener('focusin', onFocus);
    if (!m.hasAttribute('tabindex')) m.tabIndex = -1;
    function keep(recs) {
      if (!m.isConnected) return;
      const at = document.activeElement;
      const off = !!at && at.disabled && m.contains(at) && recs.some(r => r.type === 'attributes' && r.attributeName === 'disabled' && r.target === at);
      const gone = (!at || at === document.body) && !!had && !m.contains(had)
        && recs.some(r => r.type === 'childList' && [...r.removedNodes].some(n => n === had || (n.contains && n.contains(had))));
      if (!off && !gone) return;
      const stops = [...m.querySelectorAll(FOCUSABLE)].filter(el => el.tabIndex >= 0 && el.getClientRects().length && !el.closest('[inert]'));
      const to = gone ? stops[0]
        : stops.find(el => at.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || stops.reverse().find(el => at.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
      (to || m).focus({ preventScroll: true });
    }

    function header(form) {
      let hd = form.querySelector(':scope > .wm-hd');
      const h2 = form.querySelector(':scope > h2, :scope > .wm-hd h2');
      if (!hd) {
        hd = document.createElement('div');
        hd.className = 'wm-hd';
        const act = part('action');
        hd.innerHTML = `<span class="wm-tile" aria-hidden="true">${icon(spec.icon || u.iconFor(act ? act.textContent : '', destroys()))}</span><div class="wm-tt"><span class="wm-sub"></span></div>` +
          (spec.locked ? '' : `<button type="button" class="wm-x" tabindex="-1" aria-label="Close" title="Close (Esc)">${icon('x', 14) || '✕'}</button>`);
        form.prepend(hd);
        if (!spec.locked) hd.querySelector('.wm-x').addEventListener('click', shut);
      }
      if (h2 && h2.parentElement !== hd.querySelector('.wm-tt')) hd.querySelector('.wm-tt').prepend(h2);
      if (h2 && !m.getAttribute('aria-labelledby')) { if (!h2.id) h2.id = 'wmTitle' + (++adopt.seq); m.setAttribute('aria-labelledby', h2.id); }
      const own = form.querySelector(':scope > .dc-title');
      const sub = hd.querySelector('.wm-sub'), words = String((typeof spec.sub === 'function' ? spec.sub(m) : spec.sub) || (own ? own.textContent : '') || '').trim();
      if (sub.textContent !== words) sub.textContent = words;
      sub.classList.toggle('hidden', !words);
      if (words) sub.title = words;
    }

    function footer(form) {
      const ft = [...form.querySelectorAll(':scope > .row-btns')].pop();
      if (!ft) return;
      ft.classList.add('wm-ft');
      let fl = ft.querySelector(':scope > .wm-fl');
      if (!fl) { fl = document.createElement('span'); fl.className = 'wm-fl'; fl.setAttribute('aria-live', 'polite'); ft.prepend(fl); }
      const action = part('action'), secondary = part('secondary'), cancel = part('cancel');
      const mark = (b, role, key) => {
        if (!b) return;
        if (b.dataset.wm !== role) b.dataset.wm = role;
        if ((b.dataset.key || '') !== key) { if (key) b.dataset.key = key; else delete b.dataset.key; }
      };
      mark(cancel, spec.done ? 'done' : 'cancel', u.keyLabel('cancel'));
      mark(secondary, 'secondary', spec.secondaryKey ? u.keyLabel('secondary') : '');
      mark(action, action && action.classList.contains('danger') ? 'danger' : 'action', spec.actionKey === false ? '' : typeof spec.actionKey === 'string' ? spec.actionKey : u.keyLabel('action'));
      m.classList.toggle('wm-red', destroys());
      for (const b of ft.querySelectorAll('button')) if (!b.dataset.wm) b.dataset.wm = 'secondary';
      const off = action && (action.disabled || action.classList.contains('hidden'));
      const why = (action && action.disabled && typeof spec.reason === 'function' && spec.reason()) || '';
      const note = typeof spec.note === 'function' ? spec.note() : spec.note;
      const words = String(why || (off ? '' : note) || (spec.done ? note : '') || '');
      const want = words ? `<span class="wm-fnote" title="${esc(words)}">${icon('alert', 12)}<span>${esc(words)}</span></span>` : '';
      if (fl.dataset.words !== words) { fl.dataset.words = words; fl.innerHTML = want; }
    }

    function refresh() {
      if (writing || !m.isConnected) return;
      writing = true;
      // a page calls this after its own repaint: what that changed of the dialog's size is grow's too
      const missed = seen.takeRecords();
      seen.disconnect();
      try {
        const form = m.querySelector(':scope > .form') || m;
        header(form);
        footer(form);
        for (const l of m.querySelectorAll('[data-wm-fit]')) { const k = l.dataset.wmFit; fit(m, l, { block: k === 'block', order: k === 'order', grid: k === 'grid' }); }
      } finally { writing = false; seen.observe(m, WATCHED); }
      if (missed.length) { keep(missed); grow(missed); }
    }

    // shut is ✕: the dialog's own way out, so that what it asks before closing is still asked.
    function shut() {
      if (typeof spec.close === 'function') return spec.close();
      const cancel = part('cancel'), back = document.getElementById('modalBack');
      if (cancel && !cancel.disabled) cancel.click();
      else if (back && typeof back.onclick === 'function') back.onclick(new MouseEvent('click'));
    }

    function onKey(e) {
      const what = u.keyOf(e);
      if (what === 'action' || (what === 'secondary' && spec.secondaryKey)) {
        const b = part(what);
        e.preventDefault();
        e.stopPropagation();
        if (b && !b.disabled && !b.classList.contains('hidden')) b.click();
      } else if (!what && across(e)) {
        e.preventDefault();
        e.stopPropagation();
      } else if (what === 'next' || what === 'prev') {
        if (e.defaultPrevented) return;
        // the stops Tab walks: ✕ and a list's own ticks (tabindex -1) are none of them, so the wrap
        // goes from the last to the first real stop, as keep's do
        const stops = [...m.querySelectorAll(FOCUSABLE)].filter(el => el.tabIndex >= 0 && el.getClientRects().length && !el.closest('[inert]'));
        const at = stops.indexOf(document.activeElement), first = at === 0, last = at === stops.length - 1;
        if (!stops.length || at < 0 || (what === 'next' && last) || (what === 'prev' && first)) {
          const to = stops[u.trapNext(at, stops.length, what === 'prev')];
          e.preventDefault();
          if (to) to.focus({ preventScroll: true });
        }
      }
    }

    m.addEventListener('keydown', onKey, true);
    refresh();
    open();
    if (destroys()) { const c = part('cancel'); if (c) queueMicrotask(() => { if (m.isConnected && (!m.contains(document.activeElement) || document.activeElement === part('action'))) c.focus({ preventScroll: true }); }); }
    return { refresh, release() { seen.disconnect(); delete m.remove; m.removeEventListener('keydown', onKey, true); m.removeEventListener('focusin', onFocus); } };
  }
  adopt.seq = 0;

  // fit steps dialog m up to XL once its list (list's rows: its children) splits, and sets the list in
  // two columns, or back in one when it no longer splits; the width it reached stays. A step up while
  // the dialog shows eases there over --motion-size. Answers the size it has.
  const TIERS = Object.keys(u.SIZES);
  const rowsOf = list => [...list.children].filter(r => !r.classList.contains('mo-ghost'));
  function fit(m, list, opts = {}) {
    if (!m || !m.classList.contains('wm')) return '';
    const at = TIERS.find(t => m.classList.contains('wm-' + t)) || 'm', n = list ? rowsOf(list).length : 0, to = u.fitOf(at, n, opts);
    if (to !== at) {
      const swap = () => { m.classList.remove('wm-' + at); m.classList.add('wm-' + to); };
      if (window.CB.motion && m.isConnected) window.CB.motion.resize(m, swap); else swap();
    }
    if (list) {
      const two = u.splits(n, opts) && !opts.grid;
      list.classList.toggle('wm-cols', two);
      if (two) list.style.setProperty('--wm-lines', String(u.linesOf(n))); else list.style.removeProperty('--wm-lines');
    }
    return to;
  }

  // across moves the keyboard by an arrow key from a row of a list in two columns (modalutil.across) to
  // the same control of the row it lands on, and says whether it did: from a tick or a button of a row,
  // not from a field, a choice or a list box whose arrows are their own, and not where the list is in one
  // column (a narrow window).
  const OWN_ARROWS = 'input:not([type="checkbox"]), textarea, select, [role="radio"], [role="listbox"], [aria-haspopup], [contenteditable]';
  function across(e) {
    if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !e.target.closest) return false;
    const list = e.target.closest('.wm-cols');
    if (!list || e.target.matches(OWN_ARROWS) || getComputedStyle(list).gridAutoFlow.indexOf('column') < 0) return false;
    const rows = rowsOf(list), at = rows.findIndex(r => r.contains(e.target));
    if (at < 0) return false;
    const to = u.across(at, rows.length, e.key);
    if (to < 0) return true;
    const stops = r => [...r.querySelectorAll(FOCUSABLE)].filter(el => el.getClientRects().length && !el.closest('[inert]'));
    const mine = stops(rows[at]).indexOf(e.target), there = stops(rows[to]);
    const land = there[Math.max(0, Math.min(mine, there.length - 1))];
    if (land) land.focus({ preventScroll: false });
    return true;
  }

  // context is the context block: only what the decision needs, at most three lines, each with a
  // 14px icon; a blocker leads it with the yellow alert.
  function context(lines) {
    const rows = (lines || []).filter(Boolean).sort((a, b) => !!b.warn - !!a.warn).slice(0, 3);
    if (!rows.length) return '';
    return `<div class="wm-cx">${rows.map(l => `<div${l.warn ? ' class="wm-warn"' : ''}>${icon(l.warn ? 'alert' : l.icon || 'chevron-right', 14)}<span>${l.html}</span></div>`).join('')}</div>`;
  }

  // steps are the progress rows that replace a dialog's body while it runs.
  function steps(rows) {
    return `<div class="wm-steps" role="status">${(rows || []).map(r => {
      const state = u.stepState(r.state), ic = u.STEP_ICONS[state];
      return `<div class="wm-st" data-state="${state}">${ic ? icon(ic, 14) : '<span class="ld-spin" aria-hidden="true"></span>'}<span>${esc(r.text)}</span></div>`;
    }).join('')}</div>`;
  }

  // details is the one fold of rarely needed detail: its line shows a summary of what is inside, and
  // it opens itself when the caller says something there matters (a blocker, a value off its default).
  function details(label, summary, html, open = false) {
    return `<details class="wm-disc"${open ? ' open' : ''}><summary>${icon('chevron-right', 12)}<span>${esc(label)}</span><span class="wm-disc-r">${esc(summary)}</span></summary><div class="wm-disc-in">${html}</div></details>`;
  }

  // KINDS are the page's dialog classes that open the old way, each with its width and its icon, the
  // one its button or menu item has; the first that matches wins. A dialog of none of them is M, its
  // icon the one of its action's verb. The pickers and viewers that are not dialogs of this system
  // (⌘K, ⌘J, Help, the lightbox, Break Up Changes' board) are left as they are.
  const typed = sel => m => { const el = m.querySelector(sel); return el ? String(el.value || el.textContent || '').trim() : ''; };
  const KINDS = [
    ['dash-start', { size: 'l', icon: 'play', sub: m => typed('.tk')(m) || 'A ticket of the board' }], ['dash-cw', { size: 'm', icon: 'folder' }],
    ['dash-submit', { size: 'l', icon: 'pr' }],
    ['rb-clean', { size: 'm', icon: 'trash', sub: () => 'The review spaces whose PRs you approved or that merged' }],
    ['dash-cleanup', { size: 'm', icon: 'trash', sub: () => 'The finished tickets that keep a workspace' }], ['dash-clean', { size: 'm', icon: 'trash' }],
    ['as-dialog', { size: 'l', icon: 'pr' }], ['tw-dialog', { size: 'l', icon: 'play' }], ['sk-split', { size: 'm', icon: 'layers' }],
    ['dash-new', { size: 'l', icon: 'plus', sub: m => (m.dataset.cont ? 'The workspace and the plan stay' : 'From a Jira ticket, or without one') }], ['pm-dialog', { size: 'l', icon: 'merge' }], ['pp-send', { size: 'l', icon: 'send' }], ['pp-push', { size: 's', icon: 'pr' }],
    ['rv-reword', { size: 'l', icon: 'sparkle' }], ['q-release-dialog', { size: 'm', icon: 'server' }],
    ['term-end', { size: 'm', icon: 'terminal' }], ['ws-gdialog', { size: 's', icon: 'folder' }],
  ];
  const NOT_DIALOGS = '.pal, .wsj, .hp-modal, .helpm, .af-lb, .bk-dialog';
  const kindOf = m => (KINDS.find(([cls]) => m.classList.contains(cls)) || [null, {}])[1];

  // Every dialog the page opens the old way is dressed as it lands in the body, unless it dressed itself.
  function adoptNew(nodes) {
    for (const m of nodes) {
      if (!(m instanceof Element) || !m.classList.contains('modal') || m.classList.contains('wm') || m.matches(NOT_DIALOGS)) continue;
      if (!m.querySelector(':scope > .form > h2') || !m.querySelector(':scope > .form > .row-btns')) continue;
      adopt(m, kindOf(m));
    }
  }
  const watch = () => new MutationObserver(recs => adoptNew(recs.flatMap(r => [...r.addedNodes]))).observe(document.body, { childList: true });
  if (document.body) watch(); else document.addEventListener('DOMContentLoaded', watch);

  // aside takes a dialog left with what was typed in it (Esc, a click outside) away at once, asking
  // nothing, with an Undo (CB.notify) that puts it back as it was, the keyboard where it was: close is
  // the page's own close of it, open what puts its scrim and keys back once it is in the page again.
  // While another dialog shows, the Undo says so and leaves it.
  function aside(m, { text, key = '', close, open }) {
    const at = m.contains(document.activeElement) ? document.activeElement : null;
    close();
    // while another dialog shows it stays aside: a failure whose Bring it back tries again
    const back = () => {
      if (document.querySelector('.modal')) { CB.notify.fail({ key, text: 'Not brought back: another dialog is open', also: text, retry: back, action: 'Bring it back' }); return false; }
      document.body.appendChild(m);
      open();
      const to = at && m.contains(at) ? at : m.querySelector('textarea, input:not([type=hidden]), select, button');
      if (to) to.focus({ preventScroll: true });
      return true;
    };
    return CB.notify.undo({ key, text, undone: 'It is back as you left it', undo: back });
  }

  window.CB.modal = { adopt, fit, aside, context, steps, details, sizes: u.SIZES, kindOf };
})();
