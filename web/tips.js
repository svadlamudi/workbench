'use strict';
// tips.js: one tooltip (Z8-20). A title shows in the app's popover (CB.shell.pop), as the strip's,
// the pane heads' and the rail's data-tip do, after the same rest (DELAY) and never as the browser's
// slow, unstyled tooltip. The title is the nearest one under the pointer, whatever carries it (W133j:
// a word, a mark, a cell, a row), as the browser's own would be: a child's own title wins over its
// row's, and the titles around it are away with it, so the browser has none to fall back to (W133l).
// Over an untitled control inside a titled box no tip shows; a box's tip (over 320×64) shows beside
// the pointer. On hover the title moves to data-tip and comes back once the pointer leaves, so the page's
// own code keeps reading and writing its titles as before (el.title, setAttribute and removeAttribute
// of title go to the tip while it is away, so a title written meanwhile shows and none goes back
// stale), and a screen reader keeps what the title said: a control the title alone named carries it
// as aria-label, anything else as aria-description. Tips with an owner (shell.js's strip and pane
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
  // CONTROL is what a title may name: a control. Only a control the title alone names is given its
  // name (aria-label) while the title is away; anything else titled (a span, a row, .tip-host words
  // marked before W133j) keeps its title as a description (aria-description), never a name.
  const CONTROL = 'button, a[href], summary, label, select, input:not([type=hidden]), textarea, .cb-mi, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="option"], [role="link"], [tabindex]:not([tabindex="-1"])';
  // OWN keep their own tooltips: Monaco's hovers, xterm's, and the strip and pane heads' popover
  const OWN = '.monaco-editor, .monaco-diff-editor, .xterm';
  // cur is the element whose title is away while the pointer is on it: {el, tip, named, said, shown}.
  // tip is its title as the page has it now ('' when the page took it off meanwhile). away holds it
  // and the titled elements around it, whose titles are lifted with it (W133j: the browser's tooltip
  // falls back to the nearest title left above the pointer), each {el, tip, named, said}
  let cur = null;
  const away = new Map();
  const own = el => cur && cur.el === el;
  // TITLE, SET and REMOVE stand in for an element's title property and its setAttribute and
  // removeAttribute of title while its title is away: the page reads and writes it as before
  const TITLE = {
    configurable: true,
    get() { const a = away.get(this); return a ? a.tip : this.dataset.tip || ''; },
    set(v) { const a = away.get(this); if (a) retitle(a, String(v == null ? '' : v)); else this.dataset.tip = String(v == null ? '' : v); },
  };
  const isTitle = n => String(n).toLowerCase() === 'title';
  function SET(n, v) { const a = isTitle(n) && away.get(this); if (a) retitle(a, String(v)); else Element.prototype.setAttribute.call(this, n, v); }
  function REMOVE(n) { const a = isTitle(n) && away.get(this); if (a) retitle(a, ''); else Element.prototype.removeAttribute.call(this, n); }

  const owned = el => !!(el.closest(OWN) || (window.CB && CB.shell && CB.shell.tipOwned && CB.shell.tipOwned(el)));
  // hasName: something besides the title names el (aria, a label, its words, an image's alt)
  function hasName(el) {
    if ((el.getAttribute('aria-label') || '').trim() || el.hasAttribute('aria-labelledby')) return true;
    if (el.labels && [...el.labels].some(l => l.textContent.trim())) return true;
    if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.textContent.trim()) return true;
    return !!el.querySelector('img[alt]:not([alt=""]), svg[aria-label]');
  }
  // says puts what the title said where a screen reader finds it while the title is away: a control
  // it alone named as its name, else as its description (unless the page gave it one)
  function says(c) {
    const { el, tip } = c;
    if (c.named && el.getAttribute('aria-label') === c.named) el.removeAttribute('aria-label');
    if (c.said && el.getAttribute('aria-description') === c.said) el.removeAttribute('aria-description');
    c.named = c.said = '';
    if (!tip) return;
    if (el.matches(CONTROL) && !hasName(el)) { c.named = U.nameOf(tip); el.setAttribute('aria-label', c.named); }
    else if (!el.hasAttribute('aria-description') && !el.hasAttribute('aria-describedby')) { c.said = tip; el.setAttribute('aria-description', tip); }
  }

  // lift takes el's title away (cur's to data-tip too) and puts the stand-ins on it
  function lift(el, a) {
    el.removeAttribute('title');
    away.set(el, a);
    says(a);
    Object.defineProperty(el, 'title', TITLE);
    el.setAttribute = SET;
    el.removeAttribute = REMOVE;
  }
  // restore puts every title away back: on each element the one the page has now, none when the page
  // took it off meanwhile, and one the page wrote past the stand-ins is left as it is
  function restore() {
    const c = cur;
    cur = null;
    for (const [el, a] of away) {
      delete el.title; // the instance's stand-ins; the prototype's are the attribute's again
      delete el.setAttribute;
      delete el.removeAttribute;
      if (!el.hasAttribute('title') && a.tip) el.setAttribute('title', a.tip);
      if (a === c) delete el.dataset.tip;
      a.tip = '';
      says(a);
    }
    away.clear();
  }

  // take moves el's title to data-tip for the hover, and lifts the titles around it (W133l) up to one
  // the page left empty, which the browser's tooltip stops at; true when el's tip is this layer's to show
  function take(el) {
    if (own(el)) return true;
    if (away.has(el)) restore(); // the pointer back from a titled child onto its host
    const title = el.getAttribute('title');
    if (!title || el.hasAttribute('data-tip') || owned(el)) return false;
    restore();
    cur = { el, tip: title, named: '', said: '', shown: false, quiet: false };
    lift(el, cur);
    el.dataset.tip = title;
    for (let up = el.parentElement && el.parentElement.closest('[title]'); up; up = up.parentElement && up.parentElement.closest('[title]')) {
      const t = up.getAttribute('title');
      if (!t) break;
      lift(up, { el: up, tip: t, named: '', said: '' });
    }
    return true;
  }

  // retitle is the page writing the title of an element whose title is away (W133j): for the one the
  // tip is of, the tip it shows, or will after the rest, is the new one, and a title taken off ends
  // the tip; one lifted around it keeps what the page wrote, for when the pointer leaves
  function retitle(a, tip) {
    const same = tip === a.tip;
    a.tip = tip;
    says(a);
    if (a !== cur) return;
    const c = cur;
    if (tip) c.el.dataset.tip = tip; else delete c.el.dataset.tip;
    // the popover again only for a new tip, not for a page drawing it as it was (homeutil.morph writes
    // every title it draws)
    if (!c.shown || same) return;
    if (tip) put(c.el);
    else { const p = pop(); if (p) p.hide(); c.shown = false; }
  }

  // The one delegated listener does no layout and touches nothing but the titled element under the
  // pointer: moving within the element it has, or over anything untitled, it returns at once; while a
  // workspace switch is being timed (CB.switchPerf) it takes nothing, so the switch's frames carry no
  // tip work. The tip's side is read when it shows, after the rest.
  let timer = 0;
  const stats = { events: 0, taken: 0, shown: 0, ms: 0 };
  const switching = () => !!(CB.switchPerf && CB.switchPerf.timing && CB.switchPerf.timing());
  const pop = () => CB.shell && CB.shell.pop;
  function leave() { clearTimeout(timer); if (cur) { restore(); const p = pop(); if (p) p.hide(); } }
  // at is where the pointer last came onto something: a big box's tip is put there (b8deep2's w133c), a
  // whole row's or card's title beside the pointer, not at the box's far corner; a control's under it
  let at = null;
  // ptr is where the pointer is, null once it left the page: where a scroll's end looks (W133o)
  let ptr = null;
  const BIG = r => r.width > 320 || r.height > 64;
  function anchorOf(el) {
    const pt = at;
    if (!pt || !BIG(el.getBoundingClientRect())) return el;
    return { get isConnected() { return el.isConnected; }, getBoundingClientRect: () => new DOMRect(pt.x - 8, pt.y - 10, 16, 20) };
  }
  // put shows el's tip, unless an open hover card already shows its words: one thing, not two (W134e:
  // a Board card's clipped title under its card at 412); the tip a moment ago, another element's or
  // el's before the page wrote a new one, goes, and the title stays away, so the browser shows none
  function put(el) {
    if (CB.hoverCards && CB.hoverCards.says && CB.hoverCards.says(cur.tip)) { pop().hide(); cur.shown = false; return; }
    const a = anchorOf(el);
    pop().show(a, U.tipHTML(cur.tip), { side: U.side(a.getBoundingClientRect(), innerHeight) });
  }
  function show(el) {
    timer = 0;
    const p = pop();
    if (!cur || cur.el !== el || !el.isConnected || !cur.tip || switching() || !p) return;
    stats.shown++;
    cur.shown = true;
    put(el);
  }
  // nearest is the titled element the pointer on t is on: the nearest with a title, those whose title
  // is away counting as titled
  function nearest(t) {
    for (let e = t && t.nodeType === 1 ? t : t && t.parentElement; e; e = e.parentElement) if (away.has(e) || e.hasAttribute('title')) return e;
    return null;
  }
  // quietOn: the pointer at t is on an untitled control inside el, the titled element taken (b8deep2's
  // w133c): a titled row's or card's words are not put over its buttons, and its title and those around
  // it stay away, so the browser shows none either. A label's own field is the label.
  const quietOn = (el, t) => { const c = t.closest ? t.closest(CONTROL) : null; return !!c && c !== el && el.contains(c) && el.tagName !== 'LABEL'; };
  // rest waits for the pointer to rest on el, or, quiet, shows nothing meanwhile
  function rest(el, quiet) {
    clearTimeout(timer);
    timer = 0;
    cur.quiet = quiet;
    if (!quiet) { timer = setTimeout(show, U.DELAY, el); return; }
    cur.shown = false;
    const p = pop();
    if (p) p.hide();
  }
  document.addEventListener('mouseover', e => {
    const t0 = performance.now();
    stats.events++;
    at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null;
    const el = switching() ? null : nearest(e.target);
    if (cur && el === cur.el) {
      // the pointer moving on within el: a rest again when quiet flips, or when nothing waits or shows
      // (a scroll took the tip away and no scrollend came)
      const quiet = quietOn(el, e.target);
      if (quiet !== cur.quiet || (!quiet && !timer && !cur.shown)) rest(el, quiet);
    } else if (el && take(el)) {
      stats.taken++;
      rest(el, quietOn(el, e.target));
    } else if (cur) leave();
    stats.ms += performance.now() - t0;
  });
  document.addEventListener('mouseout', e => {
    if (!e.relatedTarget) ptr = null;
    if (cur && cur.el.contains(e.target) && !cur.el.contains(e.relatedTarget)) leave();
  });
  addEventListener('mousemove', e => { ptr = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });
  // A scroll moves the page under a still pointer (W133o): the tip goes at its first event, but the
  // titles stay away, so the browser's tooltip gets none, and once the scroll ends the titled element
  // under the pointer is taken again and its tip shows after the rest. Nothing runs per frame while it
  // scrolls: each later scroll event returns at once, unless a take meanwhile left a tip waiting.
  let scrolled = false;
  addEventListener('scroll', () => {
    if (!cur || (scrolled && !timer && !cur.shown)) return;
    scrolled = true;
    clearTimeout(timer);
    timer = 0;
    cur.shown = false;
    const p = pop();
    if (p) p.hide();
  }, true);
  addEventListener('scrollend', () => {
    if (!scrolled) return;
    scrolled = false;
    const u = ptr && !switching() ? document.elementFromPoint(ptr.x, ptr.y) : null, el = u ? nearest(u) : null;
    if (el && take(el)) { at = ptr; rest(el, quietOn(el, u)); } else leave();
  }, true);
  // a key moves on from the element: its tip goes and its title comes back
  addEventListener('keydown', () => { if (cur) leave(); }, true);
  window.CB = window.CB || {};
  // stats: the listener's events, the titles it took, the tips it showed and its main-thread ms
  CB.tips = { current: () => (cur ? cur.el : null), restore: leave, stats: () => ({ ...stats }) };
})();
