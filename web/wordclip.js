'use strict';
// wordclip.js: a cut row's words end where a word ends, never inside one (W117 K5): "Made the main…",
// not "Made the ma…". CSS's text-overflow: ellipsis, and a line clamp's "…", cut at whatever letter
// the box ends on. An element of class wclip under a watched root keeps its words and its DOM as they
// are; its line is narrowed instead, by a float on its ::before, to the last whole word that fits
// with the "…", so the browser's own "…" lands there, and the title, a copy and a screen reader still
// have every word. A word runs to a space, or to and with a hyphen or a slash ("nt-make-…"); the
// punctuation that ends one stays out of the cut ("2 worktrees…", not "2 worktrees,…"), as does a
// space: the "…" follows a word ("Older than the…", not "Older than the …", W119e). One line
// (nowrap) or a line clamp (-webkit-line-clamp, W117b): a clamp's last line is the one cut, its float
// shaped (shape-outside) to that line, so the lines above it keep their words ("Remind customers of /
// overdue…", not "Remind / customers…"). A first word wider than its box (no end to cut at) is left
// to CSS.
// An identifier (class wclip-id with wclip: a host, a URL, a hash, a command, W118a) is cut where a
// token ends too, on its one line or a clamp's last line (w134a2): after any of . / - + _ : @, a . or : given up for the "…" ("e7-web.example…"); a bare token with none is left to
// CSS. A path (class wclip-path with wclip, W118a) keeps its end, the part that names the thing, and
// gives up its middle: "~/…/state/workbench-redesign", then "…/workbench-redesign"; its words are the
// ones shown then, the whole path in its title. It is read with its whole path in it, and fitted
// again as its parent's width changes: a path sized by its words (a flex item) shrinks to the end it
// shows, and grew back with its room no more (W119e). Where its last name alone is too long, that
// name is cut where a token of it ends (after _ - + @, a . given up), and what follows the name, a
// ":line" and a " (base)", always stays: "…/invoice_rows_writer_test_…:41" (W120b).
// A row that gives way rather than be cut inside a word (class wclip-gone with wclip, W119d: a tag
// such as a branch, whose cut first word says nothing) gives way where no word end fits, instead of
// being left to CSS; one that shows whole or not at all (wclip-whole: a workspace's name, a key such
// as "PROJ-14", whose "PROJ-…" names nothing) gives way wherever it is not whole. Both are for a
// one-line row: a clamp never reaches that test, and a path (wclip-path) has its own loop, so on
// either they do nothing; with wclip-id they hold, the whole test coming first:
// data-wclip="gone": visually hidden as .sr-only is (clip-path: inset(50%): nothing drawn, nothing
// to hit or select), its words still read by a screen reader. Its own title cannot be hovered, so a
// gone row's words must be in its row's tooltip; and it is never on a focusable element (a clipped
// focus is unseen). It keeps its place in the row, not taken out of the flow as .sr-only is, so that
// its width still follows the room and a fit gives it back once the room is there.
// A one-line row with something right after it (class wclip-snug with wclip, w135a: a branch's "]")
// is held to its cut, its box as wide as its words and "…" (data-wclip="cut", its width in
// --wclip-w), not given a float on its right: what follows it follows its "…", with no gap between
// ("[me/…]", not "[me/…   ]"). Held, its own width no longer follows the room, so its room is read
// as a path row's is, from its parent and its siblings, or, alone in a wrapper (a tag's brackets),
// from its wrapper's; it lets go of its cut each time it is fitted again.
// Every fit is of many rows at once, in phases (read them all, narrow them all), so a resize or a
// switch lays the page out a few times, not once a row; a row is fitted again only when its words,
// its width or its font changed, and a one-line row's letters are read once for its words.
// wordclip.watch(root) fits every .wclip under root now, and again as their widths, root's nodes or
// text, or the page's fonts change; wordclip.fit(el) fits one; wordclip.settled(root) says every
// .wclip under root is fitted to its words, width and font as they are now (what a test waits on);
// wordclip.cost is the last fit's {rows, fitted, cut, ms}.
(() => {
  const LAST = new WeakMap(); // el → what it was last fitted for: its words, its width and its font
  // ROW is a one-line row's measure for its words in its font: where its word ends and its last letter
  // stand from its content's left, read once each. Its text runs from the left, so the float a fit
  // sets on its right never moves a letter: a row fitted again (a resize) reads no letter and needs no reset.
  const ROW = new WeakMap(); // el → { words, font, ends, x: Map(index → px) }
  const SEEN = new WeakMap(); // root → { set, ro }: the elements its ResizeObserver watches
  const ROOTS = new Set();
  const BREAK_AFTER = /[-/]/, ID_AFTER = /[./\-+_:@]/, TRAIL = /[,;:·.!?]/, SPACE = /\s/;
  const PATH = new WeakMap(); // el → { full, shown, titled }: a path row's whole path and what it shows of it
  // wordsOf is el's words: a path row's whole path while it shows its fit of it
  const wordsOf = el => { const p = PATH.get(el); return p && p.shown === el.textContent ? p.full : el.textContent; };
  // exactOf is a row's width as laid out, to the fraction (its used width, a transform aside, as
  // frameOf reads it): a row narrowed by part of a pixel within the same whole one (offsetWidth
  // rounds it away) is a row whose cut may move, the "too" of a comment row drawn "to…" by CSS
  // (w122e: 0.625px at 1440)
  const exactOf = (el, cs) => { const w = parseFloat(cs.width); return Number.isFinite(w) ? Math.round(w * 1000) / 1000 : el.offsetWidth; };
  // roomOf is a path row's room as its box's parent gives it: a row sized by its words (a flex item)
  // shrinks to the end it shows, so its own width never grows back with the room (W119e); read to the
  // fraction (exactOf), as a room grown by part of a pixel within the same whole one may hold the whole
  // path again (w122e)
  // and as its siblings leave it: one shrinking gives it room back, its parent's width the same (w123b)
  // A snug row (wclip-snug) is held to its cut too, so its room is read as a path row's: the room of
  // its box, or of the wrapper it is alone in (a tag's brackets, w135a)
  const isPath = el => el.classList.contains('wclip-path');
  const isSnug = el => el.classList.contains('wclip-snug') && !isPath(el);
  const sized = el => (isPath(el) || isSnug(el)) && !!holderOf(el).parentElement;
  const holderOf = el => (isSnug(el) && el.parentElement && el.parentElement.childElementCount === 1 && el.parentElement.parentElement ? el.parentElement : el);
  const besideOf = el => { const h = holderOf(el); return [...h.parentElement.children].filter(c => c !== h); };
  const roomBoxOf = el => holderOf(el).parentElement;
  // (its parent's content box, its siblings' margin boxes: a padding or a margin moves it too)
  const roomOf = el => {
    if (!sized(el)) return 0;
    const inner = x => { const f = frameOf(x, getComputedStyle(x)); return f.width - f.bl - f.br - f.padL - f.padR; };
    const outer = x => { const cs = getComputedStyle(x); return frameOf(x, cs).width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0); };
    return [inner(roomBoxOf(el)), ...besideOf(el).map(outer)].map(w => Math.round(w * 1000) / 1000).join('|');
  };
  // SLACK keeps the box a hair wider than the word and its ellipsis, short of the narrowest space,
  // so rounding never pushes the ellipsis back into the word
  const SLACK = 0.25;
  const cost = { rows: 0, fitted: 0, cut: 0, ms: 0 };

  // dotsWidth is the width of an ellipsis in cs's font, drawn in a hidden span of the page's own (a
  // canvas resolves a system font such as -apple-system to another one)
  const DOTS = new Map();
  let probe = null;
  const fontOf = cs => `${cs.font}|${cs.letterSpacing}`;
  // widthOf is the width of text in cs's font, drawn in a hidden span of the page's own (a canvas
  // resolves a system font such as -apple-system to another one); dotsWidth an ellipsis's, kept a font
  function widthOf(cs, text) {
    if (!probe) { probe = document.createElement('span'); probe.setAttribute('aria-hidden', 'true'); probe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre'; }
    if (!probe.isConnected) document.body.append(probe);
    Object.assign(probe.style, { fontStyle: cs.fontStyle, fontVariant: cs.fontVariant, fontWeight: cs.fontWeight, fontStretch: cs.fontStretch, fontSize: cs.fontSize, fontFamily: cs.fontFamily, letterSpacing: cs.letterSpacing });
    probe.textContent = text;
    return probe.getBoundingClientRect().width;
  }
  // widthsOf is widthOf for many texts at once, asks a list of [cs, texts]: each text in a hidden span of
  // its own in its row's font, all of them laid out once and read, not laid out a text at a time (w123b3)
  function widthsOf(asks) {
    if (!asks.length) return [];
    const box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden';
    const spans = asks.map(([cs, texts]) => texts.map(text => {
      const sp = document.createElement('span');
      sp.style.cssText = 'position:absolute;left:0;top:0;white-space:pre';
      Object.assign(sp.style, { fontStyle: cs.fontStyle, fontVariant: cs.fontVariant, fontWeight: cs.fontWeight, fontStretch: cs.fontStretch, fontSize: cs.fontSize, fontFamily: cs.fontFamily, letterSpacing: cs.letterSpacing });
      sp.textContent = text;
      box.append(sp);
      return sp;
    }));
    document.body.append(box);
    const out = spans.map(list => list.map(sp => sp.getBoundingClientRect().width));
    box.remove();
    return out;
  }
  function dotsWidth(cs) {
    const font = fontOf(cs);
    if (!DOTS.has(font)) DOTS.set(font, widthOf(cs, '…'));
    return DOTS.get(font);
  }

  const clampOf = cs => parseInt(cs.webkitLineClamp, 10) || 0;
  // FLOAT_CSS is the float a cut row's line gives its room to, on its right: a one-line row's a pixel
  // tall, beside its one line; a clamped row's as tall as its content, the lines above the last let
  // through by its shape (an element's own ::before would be replaced: none of the rows has one). Its
  // width is a share of the content box's, not pixels, nor padding: a share counts for nothing in a
  // box's own width, so a row sized by its words (a flex item) that was fitted while held narrower
  // takes its words' width once it has room, not that and the room, which the next fit took back after
  // the ResizeObserver had reported it (a loop error, W117d, W117e); and a box whose width is set on it
  // is cut where a word ends too, its width kept.
  const FLOAT_CSS = '.wclip[data-wclip="cut"]::before, .wclip[data-wclip="clamp"]::before { content: ""; float: right; width: var(--wclip-room); }'
    + ' .wclip[data-wclip="cut"]::before { height: 1px; }'
    + ' .wclip[data-wclip="clamp"]::before { height: var(--wclip-h); shape-outside: inset(var(--wclip-top) 0 0 0); }'
    + ' .wclip[data-wclip="gone"] { clip-path: inset(50%); user-select: none; }'
    + ' .wclip-snug[data-wclip="cut"] { max-width: var(--wclip-w); }';
  function sheet() {
    if (document.getElementById('wclipSheet')) return;
    const st = Object.assign(document.createElement('style'), { id: 'wclipSheet', textContent: FLOAT_CSS });
    document.head.append(st);
  }
  const VARS = ['--wclip-room', '--wclip-top', '--wclip-h'];
  const unfit = el => { for (const v of VARS) el.style.removeProperty(v); delete el.dataset.wclip; };

  // letters reads el's text: the text, and the box of the letter before index i
  function letters(el) {
    const nodes = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data) nodes.push(n);
    const text = nodes.map(n => n.data).join(''), range = document.createRange();
    const box = i => {
      let k = i;
      for (const n of nodes) {
        if (k <= n.data.length) { range.setStart(n, k - 1); range.setEnd(n, k); return range.getBoundingClientRect(); }
        k -= n.data.length;
      }
      return null;
    };
    return { text, box };
  }

  // wordEnd is where a word ends at i (i, or before the punctuation that ends it), -1 inside a word;
  // an identifier's (id) where a token ends: before a space or after a separator. The "…" follows a
  // word, never a space or the punctuation that ended it ("the…", not "the …" or "end.…", W119e): a
  // hyphen or slash it ends after stays, as it says the word goes on
  function wordEnd(text, i, id = false) {
    const a = text[i - 1], b = text[i];
    if (SPACE.test(a) || !(SPACE.test(b) || ((id ? ID_AFTER : BREAK_AFTER).test(a) && !SPACE.test(b)))) return -1;
    let e = i;
    while (e > 1 && TRAIL.test(text[e - 1]) && !SPACE.test(text[e - 2])) e--;
    return TRAIL.test(text[e - 1]) ? -1 : e;
  }

  // frameOf is el's box in layout pixels: its border box's width and height and its borders and
  // paddings, unrounded (from its computed size: clientWidth and clientLeft round to whole pixels, so
  // a row whose words fit exactly in 44.08px read as overflowing 44), and x(vx), y(vy), which take a
  // point on screen (a letter's rect) to layout pixels from its content box's left and top. A
  // transform scales what is on screen (a card's landing, a badge's entrance), not the layout: a
  // letter's place read during one is divided by the scale (its rect's width over its layout width),
  // so a fit, and what it keeps of a row's letters, holds once the scale is gone.
  function frameOf(el, cs) {
    const f = k => parseFloat(cs[k]) || 0, bl = f('borderLeftWidth'), br = f('borderRightWidth'), bt = f('borderTopWidth'), bb = f('borderBottomWidth');
    const padL = f('paddingLeft'), padR = f('paddingRight'), padT = f('paddingTop'), padB = f('paddingBottom');
    const own = cs.boxSizing === 'border-box', w = parseFloat(cs.width), h = parseFloat(cs.height);
    const width = Number.isFinite(w) ? (own ? w : w + padL + padR + bl + br) : el.offsetWidth;
    const height = Number.isFinite(h) ? (own ? h : h + padT + padB + bt + bb) : el.offsetHeight;
    const r = el.getBoundingClientRect(), sx = width > 0 && r.width > 0 ? r.width / width : 1, sy = height > 0 && r.height > 0 ? r.height / height : 1;
    return { width, height, bl, br, bt, bb, padL, padR, padT, padB, x: vx => (vx - r.left) / sx - bl - padL, y: vy => (vy - r.top) / sy - bt - padT };
  }

  // last is the greatest index from lo to hi for which ok holds, lo - 1 for none: ok holds up to some
  // index and not after (letters run left to right, line by line), so a row's few reads are halvings
  function last(lo, hi, ok) {
    let a = lo - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (ok(m)) { a = m; lo = m + 1; } else hi = m - 1; }
    return a;
  }

  // oneLine is the room a nowrap row's line gives up so its cut ends at its last whole word, and its
  // content's width: {room, width, end}, end where its words are cut; null when it is whole; {gone,
  // width} when it runs past its box and no word end fits, or it is to show whole or not at all
  // (wclip-whole): that row then gives way
  function oneLine(el, cs, font) {
    const fr = frameOf(el, cs), width = fr.width - fr.bl - fr.br - fr.padL - fr.padR, words = el.textContent, id = el.classList.contains('wclip-id');
    let m = ROW.get(el);
    if (!m || m.words !== words || m.font !== font || m.id !== id) {
      const ends = [];
      for (let i = 1; i < words.length; i++) { const e = wordEnd(words, i, id); if (e > 0 && e !== ends[ends.length - 1]) ends.push(e); }
      m = { words, font, id, ends, x: new Map() };
      ROW.set(el, m);
    }
    let read = null;
    const x = i => {
      if (!m.x.has(i)) {
        if (!read) { const { box } = letters(el); read = j => fr.x(box(j).right); }
        m.x.set(i, read(i));
      }
      return m.x.get(i);
    };
    if (!words.length || x(words.length) <= width + 0.01) return null;
    if (el.classList.contains('wclip-whole')) return { gone: true, width };
    const dots = dotsWidth(cs), k = last(0, m.ends.length - 1, k => x(m.ends[k]) + dots + SLACK <= width);
    return k >= 0 ? { room: width - (x(m.ends[k]) + dots + SLACK), width, edge: fr.width - width, end: m.ends[k] } : { gone: true, width };
  }

  // shown is what a one-line row shows as fit cuts it: its words whole, those to its cut and "…", or
  // '' when it gives way (restart.js tells rows apart by it)
  function shown(el) {
    const cs = getComputedStyle(el), words = el.textContent, o = oneLine(el, cs, fontOf(cs));
    return !o ? words : o.gone ? '' : `${words.slice(0, o.end)}…`;
  }

  // breakAt is i when a line may wrap there (before a space, or after a hyphen): a clamp's last line
  // given up room ends at the break before it, so only those are its word ends (a slash is none to
  // Chrome, and the punctuation ending a word stays with it)
  const breakAt = (text, i) => (!SPACE.test(text[i - 1]) && (SPACE.test(text[i]) || (text[i - 1] === '-' && !SPACE.test(text[i]))) ? i : -1);

  // clamped is the room a line-clamped element's last line gives up so its cut ends at that line's
  // last whole word, and where that line is in its content box: {room, width, top, h}; null when it is whole
  // or its last line has no word end that fits. A cut CSS lands where a word ends is given its room
  // too: within a hair of the edge only Chrome knows on which side it falls. It reads a few letters,
  // not each: the last line's ends by halving (letters run in order, line by line), then its word ends.
  function clamped(el, cs) {
    if (el.scrollHeight <= el.clientHeight + 0.5) return null;
    const fr = frameOf(el, cs), dots = dotsWidth(cs), { text, box } = letters(el), n = text.length;
    if (!n) return null;
    const width = fr.width - fr.bl - fr.br - fr.padL - fr.padR, height = fr.height - fr.bt - fr.bb - fr.padT - fr.padB;
    const top = i => fr.y(box(i).top), right = i => fr.x(box(i).right);
    const shown = last(1, n, i => { const b = box(i); return (fr.y(b.top) + fr.y(b.bottom)) / 2 < height; });
    if (shown < 1 || shown >= n) return null;
    const lineTop = top(shown), from = last(1, shown, i => top(i) < lineTop - 1) + 1;
    // an identifier's (wclip-id) tokens end there too: one with no space to wrap at wraps anywhere
    // (overflow-wrap), so its last line given up room ends where that token ends (w134a2)
    const breaks = [], id = el.classList.contains('wclip-id');
    for (let i = from; i <= shown; i++) if (breakAt(text, i) > 0 || (id && wordEnd(text, i, true) > 0)) breaks.push(i);
    // its punctuation stays with a word on its line, so the line ends at a word with none when one fits
    // (W119e); one whose words all end in it keeps it, a cut inside a word the worse
    const fit = list => { const k = last(0, list.length - 1, k => right(list[k]) + dots + SLACK <= width); return k >= 0 ? list[k] : 0; };
    const word = fit(breaks.filter(i => !TRAIL.test(text[i - 1]))) || fit(breaks);
    if (!word) return null;
    return { room: width - (right(word) + dots + SLACK), width, top: lineTop, h: height };
  }

  // PATH_AFTER is what may follow a path's last name and always stays: its line (":41", ":2-3") and a
  // note such as " (base)" (W120b); NAME_AFTER is where a token of that name ends, a "." given up
  const PATH_AFTER = /(?::\d+(?:[-–]\d+)?)?(?: \([^()]*\))?$/, NAME_AFTER = /[_\-+@.]/;
  // pathCuts is what a path row may show of its whole path when that doesn't fit, the most first: its
  // end with as many of its last folders as fit after "…/", its first one (~) before that when it fits
  // too. When its last name alone is too long, that name cut where a token ends, what follows it kept
  // ("…/invoice_rows_writer_test_…:41", W120b); last "…/" and its last name, shown when none fits (CSS
  // cuts that); none for no folders to give up
  function pathCuts(full) {
    const parts = full.replace(/\/+$/, '').split('/'), n = parts.length;
    if (n < 2) return [];
    const tail = k => parts.slice(n - k).join('/'), cuts = [];
    for (let k = n - 1; k >= 1; k--) {
      if (k <= n - 2) cuts.push(`${parts[0]}/…/${tail(k)}`);
      cuts.push(`…/${tail(k)}`);
    }
    const last = parts[n - 1], after = last.match(PATH_AFTER)[0], name = last.slice(0, last.length - after.length);
    for (let i = name.length - 1; i > 0; i--) {
      if (!NAME_AFTER.test(name[i - 1]) || NAME_AFTER.test(name[i])) continue;
      const head = name[i - 1] === '.' ? name.slice(0, i - 1) : name.slice(0, i);
      if (head) cuts.push(`…/${head}…${after}`);
    }
    cuts.push(`…/${tail(1)}`);
    return cuts;
  }
  // pathFits is what each of rows (a fitMany todo, its whole path in it) shows: its path when it fits,
  // else the first of its cuts that fits, else its last; null for no folders to give up. Each row's
  // room is read, then every whole path measured, then every cut of the rows those don't fit: the page
  // is laid out three times for them all, not once a text a row (w123b3)
  function pathFits(rows) {
    const rooms = rows.map(t => { const fr = frameOf(t.el, t.cs); return fr.width - fr.bl - fr.br - fr.padL - fr.padR; });
    const whole = widthsOf(rows.map(t => [t.cs, [t.words]])).map(([w], i) => w <= rooms[i] + 0.01);
    const out = rows.map((t, i) => (whole[i] ? t.words : undefined));
    const rest = rows.map((t, i) => i).filter(i => !whole[i]), cuts = rest.map(i => pathCuts(rows[i].words));
    const widths = widthsOf(rest.map((i, j) => [rows[i].cs, cuts[j]]));
    rest.forEach((i, j) => { const k = widths[j].findIndex(w => w <= rooms[i] + 0.01); out[i] = cuts[j].length ? cuts[j][k < 0 ? cuts[j].length - 1 : k] : null; });
    return out;
  }

  // fitMany fits els in phases, so the page is laid out a few times, not once a row: it reads which
  // rows changed (their words, width or font), reads the one-line ones as they stand, resets the
  // clamped ones (a float either way of cutting set narrows their lines) and reads them, then narrows
  // them all; a row is fitted again only when it changed
  function fitMany(els) {
    const t0 = performance.now(), todo = [];
    sheet();
    for (const el of els) {
      if (!el.isConnected) continue;
      const cs = getComputedStyle(el);
      const words = wordsOf(el), width = el.offsetWidth, exact = exactOf(el, cs), font = fontOf(cs), room = roomOf(el), was = LAST.get(el);
      if (was && was.words === words && was.exact === exact && was.font === font && was.room === room) continue;
      LAST.set(el, { words, width, exact, font, room });
      todo.push({ el, cs, width, font, words, lines: width ? clampOf(cs) : 0, one: null, k: null, path: el.classList.contains('wclip-path') });
    }
    // path rows in phases too (w123b3): each given its whole path, then read with it (the room a row
    // sized by its words has is the room it takes then), each given what it shows, then each read again
    const paths = todo.filter(x => x.path), sized = paths.filter(t => t.width);
    for (const t of paths) if (t.el.textContent !== t.words) t.el.textContent = t.words;
    const fits = pathFits(sized);
    sized.forEach((t, i) => { t.shown = fits[i] ?? t.words; });
    for (const t of paths) { t.shown ??= t.words; if (t.el.textContent !== t.shown) t.el.textContent = t.shown; }
    // its room as the fit leaves it: the full path squeezed its siblings, which take back their room now (w123b2)
    for (const t of paths) LAST.set(t.el, { ...LAST.get(t.el), width: t.el.offsetWidth, exact: exactOf(t.el, t.cs), room: roomOf(t.el) });
    for (const t of paths) {
      const p = PATH.get(t.el) || { full: t.words, shown: t.words, titled: false }, shown = t.shown;
      Object.assign(p, { full: t.words, shown });
      PATH.set(t.el, p);
      const cut = shown !== t.words;
      if (cut && !t.el.hasAttribute('title')) { t.el.title = t.words; p.titled = true; } else if (cut && p.titled) t.el.title = t.words;
      else if (!cut && p.titled) { t.el.removeAttribute('title'); p.titled = false; }
      if (cut) t.el.dataset.wclip = 'path'; else if (t.el.dataset.wclip) delete t.el.dataset.wclip;
    }
    // a snug row held to its cut lets go of it before it is read: held, it has no room to show more
    const snug = todo.filter(t => isSnug(t.el) && !t.lines);
    for (const { el } of snug) if (el.dataset.wclip === 'cut') unfit(el);
    for (const t of todo) if (t.width && !t.lines && !t.path) { const o = oneLine(t.el, t.cs, t.font); if (o && o.room > 0) t.one = o; t.gone = !!(o && o.gone); }
    const clamps = todo.filter(t => t.lines);
    for (const { el } of clamps) if (el.dataset.wclip) unfit(el);
    for (const t of clamps) { const k = clamped(t.el, t.cs); if (k && k.room > 0) t.k = k; }
    const share = f => `${f.room / f.width * 100}%`;
    for (const t of todo) {
      const { el, one, k, path, gone } = t;
      if (path) continue;
      if (k) { el.style.setProperty('--wclip-room', share(k)); el.style.setProperty('--wclip-top', `${k.top}px`); el.style.setProperty('--wclip-h', `${k.h}px`); el.dataset.wclip = 'clamp'; continue; }
      if (!one) {
        if (el.dataset.wclip) unfit(el);
        // whole or not at all (wclip-gone): with no word end that fits, a row that runs past its box gives way
        if (gone && (el.classList.contains('wclip-gone') || el.classList.contains('wclip-whole'))) el.dataset.wclip = 'gone';
        continue;
      }
      el.style.removeProperty('--wclip-top');
      el.style.removeProperty('--wclip-h');
      if (isSnug(el)) el.style.setProperty('--wclip-w', `${one.width - one.room + (t.cs.boxSizing === 'border-box' ? one.edge : 0)}px`);
      else el.style.setProperty('--wclip-room', share(one));
      el.dataset.wclip = 'cut';
    }
    // its room as the fit leaves it: held to its cut, its siblings take the rest (as a path row's)
    for (const t of snug) LAST.set(t.el, { ...LAST.get(t.el), width: t.el.offsetWidth, exact: exactOf(t.el, t.cs), room: roomOf(t.el) });
    Object.assign(cost, { rows: els.length, fitted: todo.length, cut: todo.filter(t => t.el.dataset.wclip).length, ms: performance.now() - t0 });
    if (cost.log) cost.log.push({ rows: cost.rows, fitted: cost.fitted, cut: cost.cut, ms: cost.ms });
  }

  const fit = el => fitMany([el]);
  // sizeOf is el's border box as laid out, a transform aside (frameOf), as its ResizeObserver tells it
  const sizeOf = el => { const fr = frameOf(el, getComputedStyle(el)); return `${fr.width}x${fr.height}`; };

  function fitAll(root) {
    const seen = SEEN.get(root), now = new Set(root.querySelectorAll('.wclip'));
    // a path or snug row's parent (a snug row's wrapper's) and its siblings are watched too: its room
    // (roomOf); seen.room maps each to the rows whose room it is, so a told one is looked up, not its
    // parent's children walked (w123b2)
    seen.room.clear();
    for (const el of [...now].filter(sized)) {
      for (const x of [roomBoxOf(el), ...besideOf(el)]) { now.add(x); seen.room.set(x, [...(seen.room.get(x) || []), el]); }
    }
    for (const el of seen.set) if (!now.has(el)) { seen.ro.unobserve(el); seen.set.delete(el); }
    for (const el of now) if (!seen.set.has(el)) { seen.set.add(el); seen.ro.observe(el, { box: 'border-box' }); }
    for (const el of now) if (!el.classList.contains('wclip')) now.delete(el);
    fitMany([...now]);
  }
  function watch(root) {
    if (!root || SEEN.has(root)) return;
    sheet();
    // border-box: the float a fit sets never changes it, so a fit never wakes its own observer. A path
    // row's fit does change sizes: its own (it is sized by the end it shows) and its parent's (a sibling
    // given back the room wraps to fewer lines), which this frame's observer has already told. Those it
    // stops watching till the next frame, when it is told them anew, rather than leave them untold, the
    // loop error ("ResizeObserver loop completed with undelivered notifications", w123a)
    const seen = { set: new Set(), room: new Map(), ro: null };
    seen.ro = new ResizeObserver(es => {
      // a row told, and the path rows whose room one told is
      const els = [...new Set(es.flatMap(({ target: t }) => [...(t.classList.contains('wclip') ? [t] : []), ...(seen.room.get(t) || [])]))];
      const told = [...new Set(els.filter(sized).flatMap(el => [el, roomBoxOf(el), ...besideOf(el)]))].filter(el => seen.set.has(el));
      const was = new Map(told.map(el => [el, sizeOf(el)]));
      fitMany(els);
      const moved = told.filter(el => sizeOf(el) !== was.get(el));
      if (!moved.length) return;
      for (const el of moved) seen.ro.unobserve(el);
      requestAnimationFrame(() => { for (const el of moved) if (seen.set.has(el)) seen.ro.observe(el, { box: 'border-box' }); });
    });
    SEEN.set(root, seen);
    new MutationObserver(() => fitAll(root)).observe(root, { childList: true, subtree: true, characterData: true });
    ROOTS.add(root);
    fitAll(root);
  }
  if (document.fonts) document.fonts.addEventListener('loadingdone', () => ROOTS.forEach(r => { for (const el of SEEN.get(r).set) LAST.delete(el); fitAll(r); }));

  const settled = root => [...root.querySelectorAll('.wclip')].every(el => { const was = LAST.get(el), cs = getComputedStyle(el); return !!was && was.words === wordsOf(el) && was.exact === exactOf(el, cs) && was.font === fontOf(cs) && was.room === roomOf(el); });

  window.wordclip = { fit, watch, settled, cost, shown };
})();
