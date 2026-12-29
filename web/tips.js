'use strict';
// tips.js: one tooltip (Z8-20). A control's native title shows in the app's popover (CB.shell.pop),
// as the strip's, the pane heads' and the rail's data-tip do, after the same rest (DELAY) and never
// as the browser's slow, unstyled tooltip. On hover the title moves to data-tip and comes back once
// the pointer leaves, so the page's own code keeps reading and writing its titles as before, and a
// screen reader keeps the name or description the title gave: while it is away, a control the title
// alone named carries it as aria-label. Controls whose tip has an owner (shell.js's strip and pane
// heads, the rail) and editors and terminals keep theirs. tiputil is pure and tested in node.

const tiputil = (() => {
  const KEY = /\s*\((?:(?:Alt|Ctrl|Shift|Cmd|Mod|⌘|⌥|⇧|⌃)[^()]*|Esc|Enter|Tab|Space|F\d+|[A-Z0-9?/\\[\]])\)/;
  // nameOf is the name a title gives a control it alone names: its first line, without the key.
  const nameOf = title => String(title || '').split('\n')[0].replace(KEY, '').trim();
  // tipHTML is the popover's content for a title: escaped, a line break per line.
  const tipHTML = title => String(title || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])).replace(/\n/g, '<br>');
  // side is where the tip goes for a control's box in a window vh high: below, else above near the foot.
  const side = (r, vh) => (r.bottom + 48 > vh ? 'top' : 'bottom');
  return { nameOf, tipHTML, side, DELAY: 350 };
})();

if (typeof module !== 'undefined') module.exports = tiputil;

if (typeof document !== 'undefined') (() => {
  const U = tiputil;
  // CONTROL is what a tip belongs to: the control the pointer is on, or words marked tip-host whose
  // title is a tip of their own though they are no control (a line cut short, its whole words; a
  // group of options off, why: Pull in latest main's cards, w132i)
  const CONTROL = 'button, a[href], summary, label, select, input:not([type=hidden]), textarea, .cb-mi, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="option"], [role="link"], [tabindex]:not([tabindex="-1"]), .tip-host';
  // OWN keep their own tooltips: Monaco's hovers, xterm's, and the strip and pane heads' popover
  const OWN = '.monaco-editor, .monaco-diff-editor, .xterm';
  let cur = null; // {el, title, named}: the control whose title is away while the pointer is on it
  // TITLE stands in for a control's title property while its title is away: the page reads and
  // writes it as before, through data-tip
  const TITLE = {
    configurable: true,
    get() { return this.dataset.tip || ''; },
    set(v) { this.dataset.tip = String(v == null ? '' : v); },
  };

  const owned = el => !!(el.closest(OWN) || (window.CB && CB.shell && CB.shell.tipOwned && CB.shell.tipOwned(el)));
  // hasName: something besides the title names el (aria, a label, its words, an image's alt)
  function hasName(el) {
    if ((el.getAttribute('aria-label') || '').trim() || el.hasAttribute('aria-labelledby')) return true;
    if (el.labels && [...el.labels].some(l => l.textContent.trim())) return true;
    if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.textContent.trim()) return true;
    return !!el.querySelector('img[alt]:not([alt=""]), svg[aria-label]');
  }

  // restore puts the title back on the control the pointer left, unless the page set a new one meanwhile
  function restore() {
    const c = cur;
    cur = null;
    if (!c) return;
    const { el } = c, was = el.dataset.tip;
    delete el.title; // the instance's stand-in; the prototype's title is the attribute again
    if (!el.hasAttribute('title') && was) el.setAttribute('title', was);
    delete el.dataset.tip;
    if (c.named && el.getAttribute('aria-label') === c.named) el.removeAttribute('aria-label');
  }

  // take moves el's title to data-tip for the hover; true when el's tip is this layer's to show
  function take(el) {
    if (cur && cur.el === el) return true;
    const title = el.getAttribute('title');
    if (!title || el.hasAttribute('data-tip') || owned(el)) return false;
    restore();
    const named = hasName(el) ? '' : U.nameOf(title);
    if (named) el.setAttribute('aria-label', named);
    el.removeAttribute('title');
    el.dataset.tip = title;
    Object.defineProperty(el, 'title', TITLE);
    cur = { el, title, named };
    return true;
  }

  // The one delegated listener does no layout and touches nothing but the titled control under the
  // pointer: moving within the control it has, or over anything untitled, it returns at once; while a
  // workspace switch is being timed (CB.switchPerf) it takes nothing, so the switch's frames carry no
  // tip work. The tip's side is read when it shows, after the rest.
  let timer = 0;
  const stats = { events: 0, taken: 0, shown: 0, ms: 0 };
  const switching = () => !!(CB.switchPerf && CB.switchPerf.timing && CB.switchPerf.timing());
  const pop = () => CB.shell && CB.shell.pop;
  function leave() { clearTimeout(timer); if (cur) { restore(); const p = pop(); if (p) p.hide(); } }
  function show(el) {
    timer = 0;
    const p = pop();
    if (!cur || cur.el !== el || !el.isConnected || switching() || !p) return;
    stats.shown++;
    p.show(el, U.tipHTML(el.dataset.tip), { side: U.side(el.getBoundingClientRect(), innerHeight) });
  }
  document.addEventListener('mouseover', e => {
    const t0 = performance.now();
    stats.events++;
    const t = e.target;
    if (!(cur && cur.el.contains(t))) {
      let el = !switching() && t.closest ? t.closest('[title]') : null;
      while (el && !el.matches(CONTROL)) el = el.parentElement && el.parentElement.closest('[title]'); // a titled word inside a titled button
      if (el && take(el)) {
        stats.taken++;
        clearTimeout(timer);
        timer = setTimeout(show, U.DELAY, el);
      } else if (cur) leave();
    }
    stats.ms += performance.now() - t0;
  });
  document.addEventListener('mouseout', e => {
    if (cur && cur.el.contains(e.target) && !cur.el.contains(e.relatedTarget)) leave();
  });
  // a scroll or a key moves on from the control: its tip goes and its title comes back
  for (const ev of ['scroll', 'keydown']) addEventListener(ev, () => { if (cur) leave(); }, true);
  window.CB = window.CB || {};
  // stats: the listener's events, the titles it took, the tips it showed and its main-thread ms
  CB.tips = { current: () => (cur ? cur.el : null), restore: leave, stats: () => ({ ...stats }) };
})();
