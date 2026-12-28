'use strict';
// doccomments.js: comments on a ticket's documents in the Plan tab and the Artifacts tab's Report
// (CB.docComments). They are kept in the review of the ticket's space as comments of kind doc
// (CB.reviews), each on lines of a plan, an nt- item's brief, a QA report or the hand-off, its
// document named by the ticket's key and its file name, and found again in the text a view shows
// (doccommentsutil.docLocate) as GET /api/reviews may not have anchored it again yet. A view renders
// its document with lines (renderMarkdownDoc(src, {lines: true})) and mounts this on it: a selection
// and its + in the gutter, the gutter's + on a block, or J/K to a block and C open a box under the
// passage (CB.reviews.composer), one per document, put aside with its text when another document
// shows; saved, a comment is a card in a thread under its passage, a draft's selected words
// highlighted (the CSS Custom Highlight API, which leaves the DOM alone), a sent one's while it is
// picked or its card hovered, a bar in the gutter for one with no words found; N / Shift+N go
// through them, E edits, Delete deletes a draft, Esc clears the pick; a strip at the top of the
// document lists its outdated comments and the other documents'. While a selection is in the
// document or a box has the focus or typed text, the view holds its re-render (holds) and draws it
// once neither does. bar() draws a review bar: the round, Send Now, Submit Review…. The pure helpers
// are doccommentsutil's.

(() => {
  const D = doccommentsutil, R = reviewutil;
  // SKIP is what is never the document's text: what Workbench draws in it, and the source behind a
  // drawn diagram.
  const SKIP = '[data-derived], .dc-thread, .dc-strip, .dc-plus, .dc-bar, .mermaid-block.done > .mermaid-src';
  // BLOCK is what the gutter's + and J/K comment on, innermost first: paragraphs, headings, items, a
  // table's body rows, code, diagrams, and the Report's rows and head and build lines; a raw HTML
  // block goes by its marker.
  const BLOCK = 'p, h1, h2, h3, h4, h5, h6, li, tr, pre, .mermaid-block, .af-crit, .af-meta-line > span, .af-build > div';
  // QUOTE_LINES are the elements a quote breaks a line after; QUOTE_SPACED those it puts a space after.
  const QUOTE_LINES = new Set(['P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'DIV', 'UL', 'OL', 'TABLE', 'DETAILS', 'SUMMARY']);
  const QUOTE_SPACED = '.af-crit, .af-meta-line, .v';
  const ANCHOR_SHOWN = 6;     // lines of the passage as read a strip row shows
  const ROLES = { plan: ['plan', 'brief'], report: ['qa', 'handoff'] };
  const NOUN = { plan: 'the plan', report: 'the report' };
  const FIELD = 'input, textarea, select, [contenteditable="true"], [data-own-keys]';
  const HL = typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight === 'function';

  const svg = (d, w = 12) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = { talk: svg('<path d="M2.5 3h11v7.5H7L4.5 13v-2.5h-2z"/>', 11), plus: svg('<path d="M8 3.5v9M3.5 8h9"/>', 10) };

  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const notify = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.warn(msg));
  const copy = (text, what) => (CB.actions && typeof CB.actions.copyText === 'function' ? CB.actions.copyText(text, what)
    : navigator.clipboard.writeText(text).then(() => notify('Copied ' + what), () => notify(text, 8000)));
  const pref = {
    get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const baseName = p => String(p || '').slice(String(p || '').lastIndexOf('/') + 1);

  // ---- the review of a ticket's space

  const refused = new Map(); // ticket key → the server's words refusing a comment on its documents
  const writers = new Set(); // functions answering, for a ticket key, the comments being written on its documents and captures: [{name, focus}]

  // writing lists the comments being written on a ticket's documents and captures, saved nowhere yet
  // (a box with typed text, put aside too), which a round sent now would leave out: [{name, focus()}],
  // focus giving one the keyboard where it shows. A view's mount adds its boxes; the lightbox adds its
  // own (writer).
  const writing = key => [...writers].flatMap(f => list(f(key)));

  // spaceOf is the ticket's space, whose review keeps the comments on its documents: the board's
  // ticket's, whichever workspace shows, once it exists.
  function spaceOf(key) {
    const data = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null;
    const t = data ? list(data.tickets).find(x => x && x.key === key) : null;
    return (t && t.space && t.space.exists && t.space.path) || '';
  }

  // offReason says why comments on a ticket's documents cannot be left, '' when they can.
  function offReason(key) {
    if (!CB.reviews || !CB.reviews.available()) return 'Comments on documents need the review routes, which are off here. Reading works as usual.';
    if (!spaceOf(key)) return `Comments on ${key}'s documents go to the review of its space, which the board does not name yet. Reading works as usual.`;
    return refused.get(key) || '';
  }

  // waiting is the name of the ticket's Claude session of a workspace's review (ws) while the board
  // shows it waiting for an answer, which nothing types into; '' otherwise.
  function waiting(ws) {
    const st = CB.reviews && CB.reviews.state(ws), key = st && st.key;
    const data = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null;
    if (!key || !data || typeof wbutil === 'undefined') return '';
    const own = s => (s.tmux && s.tmux.ticket === key && (s.tmux.role === 'ticket' || s.tmux.session === key + '-claude')) || (s.ticket === key && s.role === 'ticket');
    const s = wbutil.sessionsOf(data, { path: ws, key }).find(x => x && x.state === 'waiting' && own(x));
    return s ? (s.tmux && s.tmux.session) || s.name || `${key}-claude` : '';
  }

  // ---- the lines of the rendered document (§5.1)

  const hasLines = el => !!el && el.nodeType === 1 && /^\d+$/.test(el.dataset.line || '') && /^\d+$/.test(el.dataset.end || '');
  const linesOf = el => ({ a: +el.dataset.line, e: +el.dataset.end });
  const isMarker = el => hasLines(el) && el.tagName === 'SPAN' && !el.childNodes.length;
  const whole = el => /^(TR|HR|SPAN)$/.test(el.tagName) || el.classList.contains('mermaid-block');

  // trusted reports whether an element's lines can be its own: in order, and within those of the
  // nearest element with lines holding it, so raw HTML inside a block never points elsewhere.
  function trusted(x, root) {
    for (let p = x.parentElement; p && p !== root; p = p.parentElement) if (hasLines(p)) return D.trusts(linesOf(p), linesOf(x));
    return D.trusts(null, linesOf(x));
  }

  // owner is the element whose lines a node of the document is on: its nearest trusted element with
  // lines, none in what Workbench draws; one in no such element is a raw HTML block's, whose marker
  // is the last trusted element with lines before it.
  function owner(node, root) {
    for (let x = node && node.nodeType === 1 ? node : node && node.parentNode; x && x !== root; x = x.parentNode) {
      if (x.nodeType !== 1) continue;
      if (x.matches(SKIP)) return null;
      if (hasLines(x) && trusted(x, root)) return x;
    }
    return node ? markerBefore(node, root) : null;
  }

  function markerBefore(node, root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    w.currentNode = node;
    for (let x = w.previousNode(); x; x = w.previousNode()) if (hasLines(x) && trusted(x, root)) return isMarker(x) ? x : null;
    return null;
  }

  // breaksIn counts the line breaks of a fragment: its <br>s, and the \n of its text and comments.
  function breaksIn(frag) {
    let n = frag.querySelectorAll('br').length;
    const w = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
    for (let t = w.nextNode(); t; t = w.nextNode()) n += (t.data.match(/\n/g) || []).length;
    return n;
  }

  // pointLine is the source line of a point (node, offset) of the document, lines its source:
  // {el (its owner), line, from, to} (doccommentsutil.lineIn), null outside the document's text.
  function pointLine(root, lines, node, offset) {
    const el = owner(node, root);
    if (!el) return null;
    const { a } = linesOf(el), e = D.trimEnd(lines, a, linesOf(el).e)[1], one = whole(el);
    let breaks = 0;
    if (!one && !/^H[1-6]$/.test(el.tagName)) {
      const r = document.createRange();
      r.setStart(el, 0);
      r.setEnd(node, offset);
      const frag = r.cloneContents();
      for (const x of frag.querySelectorAll(SKIP)) x.remove();
      breaks = breaksIn(frag);
    }
    return { el, ...D.lineIn({ tag: el.tagName, a, e, fenced: el.tagName === 'PRE' && el.hasAttribute('data-fence'), breaks, whole: one }) };
  }

  // covered is the text of the document a range covers: the text nodes it meets that have an owner,
  // their selected parts not blank, in order. [{n, from, to}].
  function covered(root, range) {
    const out = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!range.intersectsNode(n)) continue;
      const from = n === range.startContainer ? range.startOffset : 0, to = n === range.endContainer ? range.endOffset : n.data.length;
      if (to > from && n.data.slice(from, to).trim() && owner(n, root)) out.push({ n, from, to });
    }
    return out;
  }

  // quoteOf is the words of a range as a person reads them: what Workbench draws left out, a line
  // break for a <br> and after each block, a space after each cell and each part of the Report's
  // rows, its white space collapsed and cut (doccommentsutil.quoteText). Unlike the selection's own
  // text, no text-transform applies and no hidden text comes along.
  function quoteOf(range) {
    const frag = range.cloneContents(), common = range.commonAncestorContainer;
    for (const x of frag.querySelectorAll(SKIP)) x.remove();
    for (const br of frag.querySelectorAll('br')) br.replaceWith('\n');
    const spaced = el => (el.parentElement ? el.parentElement.matches(QUOTE_SPACED) : common.nodeType === 1 && common.matches(QUOTE_SPACED));
    for (const el of frag.querySelectorAll('*')) {
      if (QUOTE_LINES.has(el.tagName)) el.append('\n');
      else if (el.tagName === 'TD' || el.tagName === 'TH' || spaced(el)) el.append(' ');
    }
    return D.quoteText(frag.textContent);
  }

  // passageOf is the passage a range selects (§5.2): from the line of its first text to that of its
  // last, cut where the document's order leaves the source's (a hand-off's sections moved), its
  // trailing blank lines trimmed; {start, end (1-based), anchor (those lines of lines), quote (the
  // words selected, '' when they are the passage's whole text)}, null when it covers no text.
  function passageOf(root, lines, range) {
    const texts = covered(root, range);
    if (!texts.length) return null;
    const first = pointLine(root, lines, texts[0].n, texts[0].from);
    let last = pointLine(root, lines, texts[0].n, texts[0].to), kept = texts[0];
    for (const t of texts.slice(1)) {
      const q = pointLine(root, lines, t.n, t.from), p = pointLine(root, lines, t.n, t.to);
      if (q.line < last.line && !(q.el === last.el || last.el.contains(q.el) || q.el.contains(last.el))) break;
      if (p.line < last.line) continue;
      last = p;
      kept = t;
    }
    const [a, e] = D.trimEnd(lines, first.from, Math.max(first.from, last.to));
    const words = document.createRange(), all = document.createRange();
    words.setStart(texts[0].n, texts[0].from);
    words.setEnd(kept.n, kept.to);
    all.setStartBefore(first.el);
    all.setEndAfter(last.el);
    const quote = quoteOf(words);
    return { start: a + 1, end: e + 1, anchor: lines.slice(a, e + 1).join('\n'), quote: quote === quoteOf(all) ? '' : quote };
  }

  // owners are the trusted elements with lines meeting lines a..e (0-based), innermost: none holding
  // another of them.
  function owners(root, a, e) {
    const all = [...root.querySelectorAll('[data-line][data-end]')].filter(el => !el.closest(SKIP) && trusted(el, root) && linesOf(el).a <= e && linesOf(el).e >= a);
    return all.filter(el => !all.some(x => x !== el && el.contains(x)));
  }

  // wordsOf is the range of a comment's words in the text of its passage (start, end 1-based), found
  // again as its characters but white space; null when it has no words, or they are not found, or
  // its passage is code, a diagram, a rule or raw HTML, which takes a bar instead.
  function wordsOf(root, start, end, quote) {
    const want = String(quote || '').replace(/…$/, '').replace(/\s+/g, '');
    if (!want) return null;
    const blocks = owners(root, start - 1, end - 1);
    if (!blocks.length || blocks.some(el => el.matches('pre, .mermaid-block, hr') || isMarker(el))) return null;
    const nodes = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = owner(n, root);
      if (el && blocks.some(b => b === el || b.contains(el) || el.contains(b)) && !n.parentElement.closest('pre, .mermaid-block')) nodes.push(n);
    }
    let flat = '';
    const map = [];
    for (const n of nodes) for (let i = 0; i < n.data.length; i++) if (!/\s/.test(n.data[i])) { flat += n.data[i]; map.push([n, i]); }
    const at = flat.indexOf(want);
    if (at < 0) return null;
    const r = document.createRange(), [sn, so] = map[at], [en, eo] = map[at + want.length - 1];
    r.setStart(sn, so);
    r.setEnd(en, eo + 1);
    return r;
  }

  // placeOf is where the thread of a passage ending on line (0-based) goes (§5.5): by the innermost
  // trusted element with lines holding it, a table row after its table, in an item as its last
  // child, a raw HTML block's marker after the element after it, an inline part of the Report's
  // head after the head line, anything else after it. {el, how ('after' or 'in'), key}, null for none.
  function placeOf(root, line) {
    let best = null;
    for (const el of root.querySelectorAll('[data-line][data-end]')) {
      if (el.closest(SKIP) || !trusted(el, root)) continue;
      const l = linesOf(el);
      if (l.a <= line && line <= l.e && (!best || best.contains(el))) best = el;
    }
    if (!best) return null;
    const key = (how, el) => `${how}:${el.tagName}:${best.dataset.line}:${best.dataset.end}`;
    if (best.tagName === 'TR' && best.closest('table')) { const t = best.closest('table'); return { el: t, how: 'after', key: key('after', t) }; }
    if (best.tagName === 'LI') return { el: best, how: 'in', key: key('in', best) };
    if (isMarker(best)) { const raw = best.nextElementSibling && !best.nextElementSibling.matches(SKIP) ? best.nextElementSibling : best; return { el: raw, how: 'after', key: key('after', raw) }; }
    if (best.tagName === 'SPAN' && best.parentElement && best.parentElement !== root) return { el: best.parentElement, how: 'after', key: key('after', best.parentElement) };
    return { el: best, how: 'after', key: key('after', best) };
  }

  // blockAt is the commentable block (BLOCK, or a raw HTML block's marker) a node is in, innermost.
  function blockAt(root, node) {
    for (let x = node && node.nodeType === 1 ? node : node && node.parentNode; x && x !== root; x = x.parentNode) {
      if (x.nodeType !== 1) continue;
      if (x.matches(SKIP)) return null;
      if (x.matches(BLOCK) && hasLines(x) && trusted(x, root) && !(x.tagName === 'TR' && !x.closest('tbody'))) return x;
    }
    const o = node ? owner(node, root) : null;
    return o && isMarker(o) ? o : null;
  }

  // blocksOf are the commentable blocks of the document in order, J's and K's stops: a loose item
  // by its paragraphs.
  function blocksOf(root) {
    const out = [], w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, { acceptNode: el => (el.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    for (let el = w.nextNode(); el; el = w.nextNode()) {
      if (!hasLines(el) || !trusted(el, root)) continue;
      if (isMarker(el)) { out.push(el); continue; }
      if (!el.matches(BLOCK) || (el.tagName === 'TR' && !el.closest('tbody')) || (el.tagName === 'LI' && el.querySelector(':scope > p'))) continue;
      out.push(el);
    }
    return out;
  }

  // blockLines are the lines (0-based) a block's comment takes: an item's own, before its nested
  // blocks; any other's, its trailing blank lines trimmed.
  function blockLines(el, lines) {
    const { a, e } = linesOf(el);
    let end = e;
    if (el.tagName === 'LI') { const inner = [...el.children].find(x => hasLines(x) && !x.matches(SKIP) && linesOf(x).a > a); if (inner) end = linesOf(inner).a - 1; }
    return D.trimEnd(lines, a, Math.max(a, end));
  }

  // blockTop is where a block's first line is drawn: a raw HTML block's at the element after its marker.
  const blockTop = el => (isMarker(el) && el.nextElementSibling ? el.nextElementSibling : el);

  // ownSpan is the top and bottom of the text an owner holds itself, its nested blocks and the
  // threads in it left out; of where it is drawn when it holds none (a diagram, a rule, raw HTML).
  function ownSpan(root, el) {
    const r = document.createRange(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let top = Infinity, bottom = -Infinity;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.data.trim() || owner(n, root) !== el) continue;
      r.selectNodeContents(n);
      for (const b of r.getClientRects()) if (b.width || b.height) { top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom); }
    }
    if (top !== Infinity) return { top, bottom };
    const b = blockTop(el).getBoundingClientRect();
    return { top: b.top, bottom: b.bottom };
  }

  // unfold opens the folds (<details>) an element of the document is under, so that it shows: a
  // view may draw its document's sections as fold lines (the QA pane's Report).
  function unfold(el) {
    for (let x = el && el.parentElement && el.parentElement.closest('details'); x; x = x.parentElement && x.parentElement.closest('details')) x.open = true;
  }
  // laidOut reports whether an element shows: one under a closed fold does not.
  const laidOut = el => !!el && (typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length > 0);

  // ---- mount

  // mount comments on the document a view renders with lines. opts: view ('plan' or 'report'), body
  // and scroller (the rendered document and the element scrolling it, or functions answering them as
  // the view draws them anew), strip (the strip's element or a function answering it, else it goes
  // first in the body), doc()
  // answering {ws, key, name, markdown, truncated} of what is rendered, docs() the view's documents
  // listed ([{name, role, run, label}], in its picker's order), pin(name | null) asking the view to
  // keep a document shown while a box is open on it, show(name) to show another, onCounts(counts) for
  // the head's chip, the outline, the picker and the strip's button, and redraw() to draw the re-render
  // held once nothing holds it. It answers {decorate, before, keep, key, comment, next, holds, held,
  // counts, composing, chip}; its boxes holding typed text are among a ticket's comments being written
  // (writing).
  function mount(opts) {
    const view = opts.view, roles = ROLES[view] || [];
    const body = () => (typeof opts.body === 'function' ? opts.body() : opts.body);
    const scroller = () => (typeof opts.scroller === 'function' ? opts.scroller() : opts.scroller);
    const boxes = new Map();     // workspace, key and name of a document → the box being written on it
    const threads = new Map();   // a place's key → its thread, kept across decorates
    const wiredScrollers = new WeakSet(), wiredBodies = new WeakSet(); // the scrollers and bodies listened to
    const bars = new Map();      // comment id → its bar in the gutter
    const ranges = new Map();    // comment id → the range of its words found, drawn or not
    const opened = new Set();    // the ids of the strip rows showing their passage
    let resolved = pref.get(`dc.resolved.${view}`, false) === true;
    let othersOpen = false;      // opts.foldOthers: the other documents' rows showing under the strip's line
    let picked = '', hover = '', cursor = null, cursorAt = '', pending = '', seq = 0, pinned = '';
    let shown = null;            // the last decorate: {d, lines, placed, outdated, rows, comments, space}
    let heldOn = false, saved = null, frame = 0, selFrame = 0, hoverBlock = null, linesCache = { md: null, lines: [] };
    let plus = null, selPlus = null, strip = null;
    let last = { open: 0, drafts: 0, outdated: 0, any: false, byName: new Map(), total: 0, placed: [], title: '' }; // the counts reported last

    const boxKey = d => [d.ws, d.key, d.name].join('\n');
    const textOf = b => (b.el ? b.el.querySelector('textarea').value : b.text || '');
    const docLines = md => { if (linesCache.md !== md) linesCache = { md, lines: D.linesOf(md) }; return linesCache.lines; };
    const commentOf = id => (shown ? shown.comments.find(c => c.id === id) || null : null);

    // ---- holds

    function selecting() {
      const s = getSelection(), b = body();
      return !!b && !!s && s.rangeCount > 0 && !s.isCollapsed && (b.contains(s.anchorNode) || b.contains(s.focusNode));
    }

    // holds reports whether the view's re-render waits: a selection in the document, or a box drawn
    // with the focus or typed text.
    function holds() {
      return D.holds({ selecting: selecting(), boxes: [...boxes.values()].filter(b => b.el && b.el.isConnected).map(b => ({ focused: b.el.contains(document.activeElement), text: textOf(b) })) });
    }

    // held notes that the view holds a re-render; once nothing holds it, the view draws it (redraw).
    function held(on = true) { heldOn = !!on; }
    function release() {
      if (!heldOn || holds()) return;
      heldOn = false;
      if (typeof opts.redraw === 'function') opts.redraw();
    }

    // before notes the box that has the focus and its caret, for decorate to give them back once the
    // view drew the document anew or a thread moved.
    function before() {
      const a = document.activeElement;
      if (saved) return;
      for (const b of boxes.values()) if (b.el && a && a.tagName === 'TEXTAREA' && b.el.contains(a)) { saved = { b, start: a.selectionStart, end: a.selectionEnd, at: performance.now() }; return; }
    }
    function giveBack() {
      const s = saved;
      saved = null;
      if (!s || !s.b.el || !s.b.el.isConnected || performance.now() - s.at > 1000) return;
      const ta = s.b.el.querySelector('textarea');
      if (document.activeElement !== ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(s.start, s.end); }
    }

    // keep notes the box being written on the document shown, with the focus or typed text, and its
    // caret, as the view draws a new version the reviewer asked for (Show), whose button took the
    // focus: decorate gives the box the keyboard and its caret back, and the function it answers, run
    // once the view put its scroll back, scrolls to the box wherever its passage put it (under the
    // passage, or in the strip when it is gone).
    function keep() {
      before();
      const d = opts.doc(), b = saved ? saved.b : d && boxes.get(boxKey(d));
      if (!b || !b.el || (!saved && !textOf(b).trim())) return () => {};
      if (!saved) saved = { b, start: b.caret[0], end: b.caret[1], at: performance.now() };
      const s = saved;
      return () => {
        if (saved === s) giveBack();
        const sc = scroller();
        if (b.el.isConnected && sc && typeof reveal === 'function') reveal(b.el, sc);
      };
    }

    // ---- boxes

    // openBox opens the box for a new comment on a passage of the document shown ({start, end,
    // anchor, quote}, 1-based), once a box with typed text on it was discarded (discard).
    function openBox(p) {
      const d = opts.doc();
      if (!d || !p) return;
      const off = offReason(d.key);
      if (off) { notify(off, 5000); return; }
      const limit = D.commentable({ truncated: d.truncated, lines: docLines(d.markdown) });
      if (p.start - 1 > limit) { notify('The document is cut short there: its last line may be partial, so it takes no comment', 4000); return; }
      if (p.end - 1 > limit) Object.assign(p, { end: limit + 1, anchor: docLines(d.markdown).slice(p.start - 1, limit + 1).join('\n') });
      const k = boxKey(d), was = boxes.get(k);
      if (was) { discard(was, () => openBox(p)); return; }
      const b = { seq: ++seq, ws: d.ws, key: d.key, name: d.name, start: p.start, end: p.end, anchor: p.anchor, quote: p.quote || '', id: '', draft: true,
        heading: D.docHeading(docLines(d.markdown), p.start), markdown: d.markdown, lost: false, text: '', el: null };
      b.el = composerOf(b);
      boxes.set(k, b);
      pin(d.name);
      clearPick();
      decorate();
      focusBox(b);
    }

    // pin asks the view to keep a box's document shown while it is open, and lets it go once the box
    // that set it closes.
    function pin(name) {
      pinned = name || '';
      opts.pin(name || null);
    }

    // editBox opens a comment's box in place of its card, its body to edit.
    function editBox(c) {
      const d = opts.doc();
      if (!d || !c) return;
      const k = boxKey(d), was = boxes.get(k);
      if (was) { discard(was, () => editBox(c)); return; }
      const b = { seq: ++seq, ws: d.ws, key: d.key, name: d.name, start: c.start, end: c.end, anchor: c.anchor, quote: (c.doc && c.doc.quote) || '', id: c.id,
        draft: c.status === 'draft' && !c.round, heading: (c.doc && c.doc.heading) || '', markdown: d.markdown, lost: false, text: c.body || '', el: null };
      b.el = composerOf(b);
      boxes.set(k, b);
      pin(d.name);
      decorate();
      focusBox(b);
    }

    function focusBox(b) {
      requestAnimationFrame(() => {
        if (!b.el || !b.el.isConnected) return;
        const ta = b.el.querySelector('textarea'), sc = scroller();
        unfold(b.el);
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(ta.value.length, ta.value.length);
        if (sc && typeof reveal === 'function') reveal(b.el, sc);
      });
    }

    // unsaved reports whether a box holds text typed and not saved: a new comment's, or an edit's other
    // than the comment's body.
    const unsaved = b => { const t = textOf(b).trim(); return !!t && t !== String(b.id ? commentOf(b.id) && commentOf(b.id).body : '').trim(); };

    // discard closes a box, then runs then, asking nothing: with typed text in it an Undo (this tab's)
    // opens it again as it was (reopenBox).
    function discard(b, then = () => {}) {
      const typed = unsaved(b);
      closeBox(b);
      then();
      if (typed) CB.reviews.discardedComment(() => reopenBox(b));
    }

    // reopenBox opens a box closed with typed text again, its text and caret as they were, its
    // document shown, unless another box of that document holds typed text of its own.
    function reopenBox(b) {
      const k = boxKey(b), now = boxes.get(k);
      if (now && now !== b && unsaved(now)) { notify('Save or cancel the comment being written first, then undo', 4000); return; }
      if (now && now !== b) closeBox(now);
      boxes.set(k, b);
      pin(b.name);
      decorate();
      focusBox(b);
    }

    // the boxes holding text not saved, put aside ones too, as a ticket's comments being written
    writers.add(key => [...boxes.values()].filter(b => b.key === key && unsaved(b)).map(b => ({ name: b.name, focus: () => focusBox(b) })));

    function closeBox(b) {
      if (b.el) b.el.remove();
      boxes.delete(boxKey(b));
      if (pinned === b.name) pin(null);
      decorate();
      release();
      const sc = scroller();
      if (sc && (!document.activeElement || document.activeElement === document.body)) sc.focus({ preventScroll: true });
    }

    // composerOf is a box's element (CB.reviews.composer): its title the lines, the words selected
    // under it, Save Draft posting the box's own document and passage.
    function composerOf(b) {
      const el = CB.reviews.composer({
        title: b.id ? `Edit comment · ${R.lineLabel(b.start, b.end)}` : `Comment on ${R.lineLabel(b.start, b.end)}`,
        placeholder: 'Feedback for the agent', text: b.text, draft: b.draft,
        onSave: body => save(b, body),
        onCancel: () => closeBox(b),
        onReopen: () => reopenBox(b),
      });
      el.classList.add('dc-box');
      el.dataset.seq = b.seq;
      if (b.quote) el.querySelector('.cb-cm-head').insertAdjacentHTML('afterend', `<div class="cb-cm-quote">“${escHtml(b.quote)}”</div>`);
      const ta = el.querySelector('textarea');
      b.caret = [b.text.length, b.text.length]; // where the caret was as the box last had the focus (keep)
      ta.addEventListener('input', () => { b.text = textOf(b); });
      ta.addEventListener('blur', () => { b.caret = [ta.selectionStart, ta.selectionEnd]; });
      return el;
    }

    // save posts a box: a new comment on its document (POST /api/reviews/comments, kind doc) or the
    // edited one's body. One the server keeps outdated, its passage changed on disk since, says so;
    // the server's refusal shows in the box, and one of the workspace turns the comments off.
    async function save(b, text) {
      const space = spaceOf(b.key);
      try {
        if (b.id) { await CB.reviews.update(space, b.id, { body: text }); closeBox(b); return; }
        const c = await CB.reviews.add(space, { kind: R.DOC, doc: { key: b.key, name: b.name, quote: D.plainText(b.quote), heading: D.plainText(b.heading) }, start: b.start, end: b.end, anchor: b.anchor, body: text });
        closeBox(b);
        if (c && c.status === 'outdated') {
          notify(`Saved as an outdated comment: the passage changed on disk since you selected it. ${opts.listsOutdated ? 'It is in the Comments list, marked outdated' : `It is at the top of ${NOUN[view]}`}, and the next round sends it under the outdated comments, quoting the passage as you read it.`, 8000);
        } else if (c && c.id) pick(c.id, { scroll: false });
      } catch (e) {
        if (e && e.status === 400 && /ticket's workspace/.test(e.message || '')) { refused.set(b.key, e.message); decorate(); }
        throw e;
      }
    }

    // relocate finds a box's passage again in the text shown, which changed under it; one not found
    // goes to the strip, kept on the text as read.
    function relocate(b, lines, markdown) {
      b.markdown = markdown;
      const f = D.docLocate(lines, b.start, b.anchor, b.heading);
      if (f) Object.assign(b, { start: f.at, end: f.end, lost: false }); else b.lost = true;
      const where = b.el && b.el.querySelector('.cb-cm-where');
      if (where && f) where.textContent = b.id ? `Edit comment · ${R.lineLabel(b.start, b.end)}` : `Comment on ${R.lineLabel(b.start, b.end)}`;
    }

    // ---- picking

    function pick(id, { scroll = true } = {}) {
      picked = id || '';
      marks();
      if (!picked || !scroll) return;
      const sc = scroller(), el = sc && (sc.querySelector(`.dc-thread .cb-cm[data-id="${CSS.escape(picked)}"]`) || sc.querySelector(`.dc-row[data-id="${CSS.escape(picked)}"]`));
      if (!el) return;
      unfold(el);
      if (typeof reveal === 'function') reveal(el, sc);
      el.classList.remove('cb-cm-flash');
      void el.offsetWidth;
      el.classList.add('cb-cm-flash');
    }
    const clearPick = () => { if (picked) { picked = ''; marks(); } };

    // order is the comments N steps through: the threads' in order, then the strip's rows.
    const order = () => (shown ? [...shown.placed.map(p => p.c.id), ...shown.rows.filter(r => r.c).map(r => r.c.id)] : []);

    function next(dir = 1) {
      const ids = order();
      if (!ids.length) { notify(`No comments on ${NOUN[view]}`, 1800); return; }
      pick(D.step(ids, picked, dir));
    }

    // ---- the block cursor

    function setCursor(el) {
      const sc = scroller();
      if (cursor) cursor.classList.remove('dc-at');
      cursor = el;
      cursorAt = el ? `${el.tagName}:${el.dataset.line}` : '';
      if (!el) { drawPlus(); return; }
      el.classList.add('dc-at');
      if (sc && typeof reveal === 'function') reveal(el, sc);
      hoverBlock = el;
      drawPlus();
    }
    const clearCursor = () => { if (cursor) setCursor(null); };

    function moveCursor(dir) {
      const b = body(), sc = scroller();
      if (!b) return;
      const all = blocksOf(b).filter(laidOut);
      if (!all.length) return;
      let at = cursor ? all.indexOf(cursor) : -1;
      if (at < 0) {
        const top = sc.getBoundingClientRect().top, bottom = sc.getBoundingClientRect().bottom;
        at = dir > 0 ? all.findIndex(el => el.getBoundingClientRect().top >= top) : all.map(el => el.getBoundingClientRect().bottom <= bottom).lastIndexOf(true);
        if (at < 0) at = dir > 0 ? 0 : all.length - 1;
      } else at = Math.max(0, Math.min(all.length - 1, at + dir));
      setCursor(all[at]);
    }

    // ---- commenting: C, the +

    // selectionPassage is the passage the selection in the document selects; null for none, false
    // for one covering no text of the document itself (a tile, a strip, a thread).
    function selectionPassage() {
      const s = getSelection(), b = body(), d = opts.doc();
      if (!s || !s.rangeCount || s.isCollapsed || !b || !d) return null;
      const r = s.getRangeAt(0).cloneRange();
      if (!b.contains(r.startContainer) && !b.contains(r.endContainer)) return null;
      if (!b.contains(r.startContainer)) r.setStart(b, 0);
      if (!b.contains(r.endContainer)) r.setEnd(b, b.childNodes.length);
      return passageOf(b, docLines(d.markdown), r) || false;
    }

    function blockPassage(el) {
      const d = opts.doc();
      if (!d || !el) return null;
      const lines = docLines(d.markdown), [a, e] = blockLines(el, lines);
      return { start: a + 1, end: e + 1, anchor: lines.slice(a, e + 1).join('\n'), quote: '' };
    }

    // comment is C: on the selection, else the block at the cursor, else the block under the pointer.
    function comment() {
      const d = opts.doc();
      if (!d) return;
      const off = offReason(d.key);
      if (off) { notify(off, 5000); return; }
      const sel = selectionPassage();
      if (sel === false) { notify('Select text of the document itself: the tiles, figures and comments are Workbench\'s', 3500); return; }
      if (sel) { openBox(sel); return; }
      const block = cursor || hoverBlock;
      if (block && block.isConnected) { openBox(blockPassage(block)); return; }
      notify('Select text, or press J to pick a paragraph, to comment on it', 3500);
    }

    // ---- what decorate draws: threads, the strip, marks, the +

    // placeElement puts el at a place ({el, how}) unless it is there, giving its box the focus back.
    function placeElement(el, place) {
      const there = place.how === 'in' ? el.parentElement === place.el && !el.nextElementSibling : place.el.nextElementSibling === el;
      if (there) return;
      before();
      if (place.how === 'in') place.el.append(el); else place.el.after(el);
    }

    // fill puts a thread's items (key → make) in it in order, keeping the elements that did not change,
    // as the review tabs' fillZone does, so that a box being typed in keeps its text and focus.
    function fill(box, want) {
      const keys = new Set(want.map(([k]) => k)), els = new Map();
      for (const el of [...box.children]) {
        if (keys.has(el.dataset.k)) { els.set(el.dataset.k, el); continue; }
        if (el.contains(document.activeElement)) before();
        el.remove();
      }
      want.forEach(([k, make], i) => {
        const el = els.get(k) || make();
        el.dataset.k = k;
        if (box.children[i] !== el) { if (el.isConnected) before(); box.insertBefore(el, box.children[i] || null); }
      });
    }

    function cardOf(c) {
      // f22plan/plan: a view may draw a comment under its passage itself (opts.card), as the Plan's shared comment row
      const el = opts.card ? opts.card(c) : CB.reviews.cardOf(c);
      el.classList.add('dc-card');
      return el;
    }

    // drawThreads brings the threads under their passages in line with the comments placed and the
    // box, whose place is its passage's (an edit's, its comment's card's); false when the box has none
    // there, which puts it in the strip. A thread's cards go in N's order: by their passages' first
    // lines, then last, then age; a new box after the cards of its first line.
    function drawThreads(b, placed, box) {
      let boxed = false;
      const want = new Map();
      const at = (line, item) => {
        const place = placeOf(b, line);
        if (!place) return false;
        if (!want.has(place.key)) want.set(place.key, { place, items: [] });
        want.get(place.key).items.push(item);
        return true;
      };
      for (const p of placed) {
        if (box && box.id === p.c.id && !box.lost) { boxed = at(p.end - 1, { order: [p.start, 1, p.end, p.c.created], key: 'b' + box.seq, make: () => box.el }); continue; }
        at(p.end - 1, { order: [p.start, 1, p.end, p.c.created], key: `c:${p.c.id}:${p.c.status}:${p.c.updated || ''}:${p.c.start}-${p.c.end}:${p.c.round || 0}`, make: () => cardOf(p.c) });
      }
      if (box && !box.id && !box.lost) boxed = at(box.end - 1, { order: [box.start, 2, box.end, ''], key: 'b' + box.seq, make: () => box.el });
      for (const [k, t] of threads) {
        if (want.has(k)) continue;
        if (t.contains(document.activeElement)) before();
        t.remove();
        threads.delete(k);
      }
      for (const [k, w] of want) {
        let t = threads.get(k);
        if (!t) { t = document.createElement('div'); t.className = 'dc-thread'; t.dataset.derived = ''; threads.set(k, t); }
        placeElement(t, w.place);
        w.items.sort((x, y) => x.order[0] - y.order[0] || x.order[1] - y.order[1] || x.order[2] - y.order[2] || String(x.order[3] || '').localeCompare(String(y.order[3] || '')));
        fill(t, w.items.map(i => [i.key, i.make]));
      }
      return boxed;
    }

    // widen gives each thread in a list item a negative inline-start margin, its offset from the
    // body's text column, so that its cards and box take the column's width.
    function widen(b) {
      const cs = getComputedStyle(b), left = b.getBoundingClientRect().left + parseFloat(cs.paddingLeft || '0') + parseFloat(cs.borderLeftWidth || '0');
      const nested = [...threads.values()].filter(t => t.isConnected && t.parentElement !== b && t.parentElement.closest('li'));
      for (const t of nested) t.style.marginInlineStart = '';
      const offsets = nested.map(t => t.getBoundingClientRect().left - left);
      nested.forEach((t, i) => { if (offsets[i] > 0.5) t.style.marginInlineStart = `${-offsets[i]}px`; });
    }

    // rowHTML is a strip row's one line, the agent that wrote its comment (R.authorLabel), and its
    // buttons.
    function rowHTML(r) {
      if (r.kind === 'box') return `<div class="dc-row-head"><span class="dc-row-text" title="${escHtml(r.label)}">${escHtml(r.label)}</span><button class="cb-cm-act hit" data-dc="copy">Copy</button><button class="cb-cm-act hit" data-dc="discard">Discard</button></div>`
        + `<div class="dc-row-said">${escHtml(r.box.text || textOf(r.box))}</div>`;
      // Discard keeps its place on a comment sent, off, saying why (w127e)
      const c = r.c, acts = [['discard', 'Discard', c.round ? `Sent with round ${c.round}: Resolve it instead` : ''], c.status === 'resolved' ? ['reopen', 'Reopen'] : ['resolve', 'Resolve'], ...(r.kind === 'other' ? [['show', 'Show']] : [])], by = R.authorLabel(c);
      return `<div class="dc-row-head"><span class="dc-row-text" title="${escHtml(r.label)}">${escHtml(r.label)}</span>${by ? `<span class="cb-cm-author">${escHtml(by)}</span>` : ''}${acts.map(([a, l, why]) => `<button class="cb-cm-act hit" data-dc="${a}"${why ? ` disabled title="${escHtml(why)}"` : ''}>${l}</button>`).join('')}</div>`;
    }

    function rowEl(r) {
      const el = document.createElement('div');
      el.className = `dc-row dc-row-${r.kind}${r.c ? ` dc-row-${r.c.status}` : ''}`;
      if (r.c) el.dataset.id = r.c.id; else el.dataset.seq = r.box.seq;
      el.innerHTML = rowHTML(r);
      if (r.c && opened.has(r.c.id)) {
        const anchor = String(r.c.anchor || '').split('\n').slice(0, ANCHOR_SHOWN).join('\n');
        if (anchor.trim()) { const pre = document.createElement('pre'); pre.className = 'dc-anchor'; pre.textContent = anchor; el.append(pre); }
        el.append(cardOf(r.c));
        el.classList.add('open');
      }
      return el;
    }

    // drawStrip lists the outdated comments of the document shown, those of the view's other
    // documents and of documents no longer listed, the box that has no place in a thread (its
    // passage gone: said so; an edit of a comment of the strip), and the boxes put aside on documents
    // no longer listed; hidden with none.
    function drawStrip(b, d, stripRows, lost) {
      // f22plan/plan: a view that shows only its own document's threads (opts.own) leaves the other documents' rows out
      if (opts.own) stripRows = stripRows.filter(r => r.kind !== 'other');
      // a view that lists its outdated comments elsewhere (opts.listsOutdated: the Plan's Comments
      // list) leaves them out, so the strip is there only for what has no other place
      if (opts.listsOutdated) stripRows = stripRows.filter(r => r.kind !== 'outdated');
      // a view that folds them (opts.foldOthers: the QA Report) keeps the other documents' comments
      // behind the strip's one line until it is opened; one of them showing its passage stays in view
      const elsewhere = r => r.kind === 'other' || r.kind === 'gone';
      const folded = !!opts.foldOthers && !othersOpen;
      const all = stripRows;
      if (folded) stripRows = stripRows.filter(r => !elsewhere(r) || (r.c && opened.has(r.c.id)));
      const fixed = typeof opts.strip === 'function' ? opts.strip() : opts.strip;
      if (fixed && strip !== fixed) strip = fixed;
      if (!strip) strip = document.createElement('div');
      strip.classList.add('dc-strip');
      strip.dataset.derived = '';
      if (!fixed && b.firstElementChild !== strip) { before(); b.prepend(strip); }
      const mine = all.filter(r => r.kind === 'outdated').length, others = all.filter(elsewhere).length;
      const show = all.length > 0 || !!lost;
      strip.classList.toggle('hidden', !show);
      const headText = (mine ? `${plural(mine, 'outdated comment')}: ${mine === 1 ? 'its passage' : 'their passages'} changed since` : '')
        + (others ? `${mine ? ' · ' : ''}${others.toLocaleString()} on ${others === 1 ? 'another document' : 'other documents'}` : '');
      const headKey = `${mine}:${others}:${resolved}:${othersOpen}`;
      let head = strip.querySelector(':scope > .dc-strip-head');
      if (!head) { head = document.createElement('div'); head.className = 'dc-strip-head'; strip.prepend(head); }
      if (head.dataset.k !== headKey) {
        head.dataset.k = headKey;
        const mineText = mine ? `${plural(mine, 'outdated comment')}: ${mine === 1 ? 'its passage' : 'their passages'} changed since` : '';
        const text = opts.foldOthers && others
          ? `${mine ? `<span class="dc-strip-text">${escHtml(mineText)} ·</span>` : ''}<button class="dc-strip-text dc-strip-fold" data-dc="others" aria-expanded="${othersOpen}" title="${othersOpen ? 'Hide them' : 'Show them here'}">${escHtml(`${plural(others, 'comment')} on ${others === 1 ? 'another document' : 'other documents'}`)} <span class="dc-strip-chev">${othersOpen ? '⌄' : '›'}</span></button>`
          : `<span class="dc-strip-text">${escHtml(headText || 'Comments')}</span>`;
        head.innerHTML = `${mine ? '<span class="dc-mark">!</span>' : ''}${text}<span class="spacer"></span>`
          + `<label class="dc-check" title="Show the resolved comments too"><input type="checkbox" data-dc="resolved"${resolved ? ' checked' : ''}>Show resolved</label>`;
      }
      let rowsBox = strip.querySelector(':scope > .dc-rows');
      if (!rowsBox) { rowsBox = document.createElement('div'); rowsBox.className = 'dc-rows'; strip.append(rowsBox); }
      const want = [];
      if (lost && lost.lost) {
        want.push([`lost:${lost.seq}`, () => {
          const el = document.createElement('div');
          el.className = 'dc-row dc-row-lost';
          el.innerHTML = '<div class="dc-row-note">The passage changed on disk: saving keeps your comment as an outdated one, on the text as you read it.</div>';
          return el;
        }]);
      }
      if (lost) want.push([`b${lost.seq}`, () => lost.el]);
      for (const r of stripRows) {
        const k = r.c ? `${r.kind}:${r.c.id}:${r.c.status}:${r.c.updated || ''}:${opened.has(r.c.id) ? 1 : 0}` : `box:${r.box.seq}:${r.box.text.length}`;
        want.push([k, () => rowEl(r)]);
      }
      fill(rowsBox, want);
    }

    // marks sets the highlights of the words, the bars and the picked card and row.
    function marks() {
      const sc = scroller(), b = body();
      if (!sc || !b || !shown) return;
      const draftRanges = [], curRanges = [], live = new Set();
      for (const p of shown.placed) {
        const c = p.c, on = c.id === picked || c.id === hover, r = ranges.get(c.id);
        if (c.status === 'resolved') continue;
        if (r && (c.status === 'draft' || on)) (on ? curRanges : draftRanges).push(r);
        if (!r && (c.status === 'draft' || on)) { live.add(c.id); drawBar(sc, b, p, on); }
      }
      for (const [id, el] of bars) if (!live.has(id)) { el.remove(); bars.delete(id); }
      if (HL) {
        CSS.highlights.set(`dc-draft-${view}`, new Highlight(...draftRanges));
        CSS.highlights.set(`dc-cur-${view}`, new Highlight(...curRanges));
      }
      for (const el of sc.querySelectorAll('.dc-thread .cb-cm[data-id], .dc-row[data-id]')) el.classList.toggle('dc-cur', el.dataset.id === picked);
    }

    // drawBar places a comment's bar in the gutter beside its passage, from the top of its first
    // block's text to the bottom of its last's (ownSpan: a thread in an item never lengthens it).
    function drawBar(sc, b, p, on) {
      const blocks = owners(b, p.start - 1, p.end - 1);
      if (!blocks.length || !sc.offsetParent) return;
      // a passage under a closed fold has no place to draw its bar beside
      if (!blocks.some(x => laidOut(blockTop(x)))) { const was = bars.get(p.c.id); if (was) { was.remove(); bars.delete(p.c.id); } return; }
      let el = bars.get(p.c.id);
      if (!el) { el = document.createElement('div'); el.className = 'dc-bar'; el.dataset.derived = ''; el.dataset.id = p.c.id; bars.set(p.c.id, el); }
      if (el.parentElement !== sc) sc.append(el);
      const base = sc.getBoundingClientRect().top - sc.scrollTop, rects = blocks.map(x => ownSpan(b, x));
      const top = Math.min(...rects.map(r => r.top)) - base, bottom = Math.max(...rects.map(r => r.bottom)) - base;
      el.classList.toggle('dc-bar-draft', p.c.status === 'draft');
      el.classList.toggle('dc-bar-cur', on);
      Object.assign(el.style, { left: `${gutterX(sc, b, '--dc-bar-x', 6)}px`, top: `${top}px`, height: `${Math.max(4, bottom - top)}px` });
    }

    // gutterX is where a mark of the gutter goes, px from the scroller's left: the body's left edge
    // plus the view's offset for it (a CSS custom property).
    function gutterX(sc, b, prop, dflt) {
      const v = parseFloat(getComputedStyle(sc).getPropertyValue(prop));
      return (b === sc ? 0 : b.getBoundingClientRect().left - sc.getBoundingClientRect().left + sc.scrollLeft) + (Number.isFinite(v) ? v : dflt);
    }

    // drawPlus shows the gutter's + at the block under the pointer or at the cursor, and the
    // selection's at its first line, which hides the pointer's.
    function drawPlus() {
      const sc = scroller(), b = body(), d = opts.doc();
      if (!sc || !b) return;
      const on = !!d && !offReason(d.key) && sc.offsetParent;
      if (!plus) { plus = plusEl(false); selPlus = plusEl(true); }
      for (const el of [plus, selPlus]) if (el.parentElement !== sc) sc.append(el);
      const s = getSelection(), sel = on && selecting() ? s.getRangeAt(0).cloneRange() : null;
      let selTop = null;
      if (sel) {
        if (!b.contains(sel.startContainer)) sel.setStart(b, 0);
        if (!b.contains(sel.endContainer)) sel.setEnd(b, b.childNodes.length);
        const t = covered(b, sel)[0];
        if (t) { const r = document.createRange(); r.setStart(t.n, t.from); r.setEnd(t.n, t.to); selTop = firstTop(r); }
      }
      const base = sc.getBoundingClientRect().top - sc.scrollTop, x = gutterX(sc, b, '--dc-plus-x', 0);
      selPlus.classList.toggle('hidden', selTop == null);
      if (selTop != null) Object.assign(selPlus.style, { left: `${x}px`, top: `${selTop - base}px` });
      const block = on && selTop == null && hoverBlock && hoverBlock.isConnected && b.contains(hoverBlock) ? hoverBlock : null;
      plus.classList.toggle('hidden', !block);
      if (!block) return;
      const lines = docLines(d.markdown), [a, e] = blockLines(block, lines);
      plus.title = `Comment on ${R.lineLabel(a + 1, e + 1)} (C)`;
      plus.setAttribute('aria-label', plus.title);
      Object.assign(plus.style, { left: `${x}px`, top: `${blockTop(block).getBoundingClientRect().top - base}px` });
    }

    // firstTop is the top of a range's first line box with text, null when it has none.
    function firstTop(range) {
      const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
      return rects.length ? rects[0].top : null;
    }

    function plusEl(sel) {
      const el = document.createElement('button');
      el.className = 'dc-plus hidden' + (sel ? ' sel' : '');
      el.dataset.derived = '';
      el.tabIndex = -1;
      el.innerHTML = ICON.plus;
      if (sel) { el.title = 'Comment on the selection (C)'; el.setAttribute('aria-label', el.title); }
      // a press keeps the selection it comments on
      el.addEventListener('mousedown', e => e.preventDefault());
      el.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const d = opts.doc();
        if (d && offReason(d.key)) { notify(offReason(d.key), 5000); return; }
        if (sel) { const p = selectionPassage(); if (p) openBox(p); return; }
        if (hoverBlock && hoverBlock.isConnected) openBox(blockPassage(hoverBlock));
      });
      return el;
    }

    // ---- decorate

    // decorate brings the decorations of the document shown in line with the review (§5.6): its
    // comments placed in the text it shows, their threads, the box, the strip, the highlights and the
    // bars, and the counts the view shows. Idempotent; what stays is not moved.
    function decorate() {
      const b = body(), sc = scroller(), d = opts.doc();
      if (!b || !sc) return;
      wire(b, sc);
      before();
      if (!d || !d.key) {
        for (const t of threads.values()) t.remove();
        threads.clear();
        for (const el of bars.values()) el.remove();
        bars.clear();
        ranges.clear();
        if (strip) strip.classList.add('hidden');
        shown = null;
        if (HL) { CSS.highlights.delete(`dc-draft-${view}`); CSS.highlights.delete(`dc-cur-${view}`); }
        drawPlus();
        report(null);
        giveBack();
        return;
      }
      const space = spaceOf(d.key), st = space && CB.reviews ? CB.reviews.state(space) : null;
      const comments = st ? list(st.comments).filter(c => R.isDoc(c) && c.doc && c.doc.key === d.key) : [];
      const lines = docLines(d.markdown), p = D.placed(comments, d.key, d.name, lines, { resolved });
      const box = boxes.get(boxKey(d)) || null;
      if (box && box.markdown !== d.markdown) relocate(box, lines, d.markdown);
      if (pending && comments.some(c => c.id === pending && c.doc.name === d.name)) { picked = pending; pending = ''; }
      if (picked && !comments.some(c => c.id === picked)) picked = '';
      const boxed = drawThreads(b, p.placed, box);
      if (box && !box.id && !boxed) box.lost = true;
      const docs = list(opts.docs()), listed = new Set(docs.map(x => x.name));
      const aside = [...boxes.values()].filter(x => x !== box && x.key === d.key && !listed.has(x.name) && x.name !== d.name).map(x => ({ ...x, text: textOf(x) }));
      const stripRows = D.stripRows(comments, d, docs, { outdated: p.outdated, resolved, roles, boxes: aside });
      for (const r of stripRows) if (r.box) r.box = boxes.get(boxKey(r.box)) || r.box;
      drawStrip(b, d, stripRows, box && !boxed ? box : null);
      ranges.clear();
      for (const x of p.placed) { const r = wordsOf(b, x.start, x.end, x.c.doc && x.c.doc.quote); if (r) ranges.set(x.c.id, r); }
      shown = { d, lines, placed: p.placed, outdated: p.outdated, rows: stripRows, comments, space };
      if (cursor && offReason(d.key)) clearCursor(); // comments off: no cursor, as no +
      if (cursor && !cursor.isConnected) {
        const again = cursorAt ? blocksOf(b).find(el => `${el.tagName}:${el.dataset.line}` === cursorAt) : null;
        cursor = null;
        if (again) { cursor = again; again.classList.add('dc-at'); } else cursorAt = '';
      }
      widen(b);
      marks();
      drawPlus();
      report(comments.filter(c => roles.includes(c.doc.role)));
      giveBack();
    }

    // report tells the view what the head's chip, the outline, the picker and the strip's button show.
    function report(comments) {
      const d = shown && shown.d;
      const open = c => c.status === 'draft' || c.status === 'submitted', byName = new Map();
      for (const c of list(comments)) {
        if (!open(c)) continue;
        const n = byName.get(c.doc.name) || { open: 0, drafts: 0 };
        n.open++;
        if (c.status === 'draft') n.drafts++;
        byName.set(c.doc.name, n);
      }
      const here = { open: shown ? shown.placed.filter(x => open(x.c)).length : 0, drafts: shown ? shown.placed.filter(x => x.c.status === 'draft').length : 0 };
      const outdated = shown ? shown.rows.filter(r => r.kind === 'outdated').length : 0;
      const counts = { ...here, outdated, any: list(comments).length > 0, byName, total: [...byName.values()].reduce((n, x) => n + x.open, 0), placed: shown ? shown.placed : [],
        title: chipTitle(d, here, outdated, byName) };
      last = counts;
      if (typeof opts.onCounts === 'function') opts.onCounts(counts);
    }

    function chipTitle(d, here, outdated, byName) {
      if (!d) return '';
      const noun = view === 'plan' ? `this ${/-brief\.md$/.test(d.name) ? 'brief' : 'plan'}` : /-review\.md$/.test(d.name) ? 'the hand-off' : 'this report';
      const docs = list(opts.docs()), label = name => (docs.find(x => x.name === name) || {}).label || name;
      const parts = [`${plural(here.open, 'comment')} on ${noun}${here.drafts ? `, ${here.drafts === 1 ? '1 a draft' : `${here.drafts} drafts`}` : ''}`];
      if (outdated) parts.push(`${outdated.toLocaleString()} outdated`);
      for (const [name, n] of byName) if (name !== d.name) parts.push(`${n.open.toLocaleString()} on ${label(name)}`);
      return `${parts.join('; ')}: N for the next, Shift+N the previous`;
    }

    // chip is the head's chip of the document's open comments: the talk icon and their count, in the
    // warning colour while one is a draft, dimmed reading 0 with none open; '' while the view's
    // documents have no comment, resolved ones included: then it keeps its place, off, reading 0 (w127e).
    // A click picks the next one, its context menu holds Next, Previous and Show Resolved.
    function chip() {
      if (!last.any) return `<button class="dc-chip none" data-dc-chip="${view}" disabled title="No comments on these documents">${ICON.talk}0</button>`;
      return `<button class="dc-chip${last.drafts ? ' draft' : ''}${last.open ? '' : ' none'}" data-dc-chip="${view}" title="${escHtml(last.title)}" aria-haspopup="menu" aria-expanded="false">${ICON.talk}${last.open.toLocaleString()}</button>`;
    }

    function chipMenu(anchor) {
      if (typeof showMenu !== 'function') return;
      showMenu(anchor, [
        { html: '<span class="mcheck"></span><span>Next comment</span><span class="mhint">N</span>', action: () => next(1) },
        { html: '<span class="mcheck"></span><span>Previous comment</span><span class="mhint">Shift+N</span>', action: () => next(-1) },
        'sep',
        { html: `<span class="mcheck">${resolved ? '✓' : ''}</span><span>Show Resolved</span>`, action: () => setResolved(!resolved) },
      ]);
    }

    function setResolved(on) {
      resolved = !!on;
      pref.set(`dc.resolved.${view}`, resolved);
      decorate();
    }

    // ---- input

    // act runs a button of a card or a strip row.
    function act(c, action) {
      const space = shown && shown.space;
      if (!c || !space) return;
      if (action === 'show') { pending = c.id; opts.show(c.doc.name); return; }
      if (action === 'edit') { editBox(c); return; }
      CB.reviews.act(space, c, action, x => editBox(x));
    }

    function onClick(e) {
      const sc = scroller(), b = body();
      if (!sc || !b) return;
      const t = e.target;
      const cardAct = t.closest('.dc-thread .cb-cm-act[data-c], .dc-row .cb-cm-act[data-c]');
      if (cardAct) { act(commentOf(cardAct.closest('.cb-cm[data-id]').dataset.id), cardAct.dataset.c); return; }
      const stripAct = t.closest('.dc-row [data-dc]');
      if (stripAct) {
        const row = stripAct.closest('.dc-row'), r = shown && shown.rows.find(x => (x.c ? x.c.id === row.dataset.id : String(x.box.seq) === row.dataset.seq));
        if (stripAct.dataset.dc === 'copy' && r && r.box) { copy(textOf(r.box), 'the comment you were writing'); return; }
        if (stripAct.dataset.dc === 'discard' && r && r.box) { discard(r.box); return; }
        act(commentOf(row.dataset.id), stripAct.dataset.dc);
        return;
      }
      if (t.closest('[data-dc="others"]')) { othersOpen = !othersOpen; decorate(); return; }
      if (t.closest('[data-dc="resolved"]')) return;
      const row = t.closest('.dc-row[data-id]');
      if (row && !t.closest('a, button, .cb-cm-body')) {
        const id = row.dataset.id, r = shown && shown.rows.find(x => x.c && x.c.id === id);
        if (r && r.kind !== 'other') { if (opened.has(id)) opened.delete(id); else opened.add(id); decorate(); headingOf(r.c); }
        pick(id, { scroll: false });
        return;
      }
      const card = t.closest('.dc-thread .cb-cm[data-id]');
      if (card && !t.closest('a, button, textarea')) { pick(card.dataset.id, { scroll: false }); return; }
      if (t.closest('a, button, input, textarea, .dc-thread, .dc-strip, figure, .af-fig') || !b.contains(t) || selecting()) return;
      const at = pointAt(e.clientX, e.clientY);
      if (!at) return;
      for (const [id, r] of ranges) {
        try { if (r.isPointInRange(at.node, at.offset)) { pick(id, { scroll: false }); return; } } catch { /* a point elsewhere */ }
      }
      if (picked) clearPick();
    }

    // headingOf scrolls to the heading a comment shown in the strip sits under, when the document
    // still has it.
    function headingOf(c) {
      const b = body(), sc = scroller(), d = shown && shown.d;
      if (!b || !d || !c.doc.heading) return;
      const heads = D.headingsAt(shown.lines), parts = c.doc.heading.split(D.HEADING_SEP);
      for (let n = parts.length; n > 0; n--) {
        const want = parts.slice(0, n).join(D.HEADING_SEP), line = heads.findIndex((h, i) => h === want && /^ {0,3}#{1,6}(\s|$)/.test(shown.lines[i]));
        const el = line >= 0 ? b.querySelector(`[data-line="${line}"]`) : null;
        if (el) { if (typeof reveal === 'function') reveal(el, sc); return; }
      }
    }

    function pointAt(x, y) {
      if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p ? { node: p.offsetNode, offset: p.offset } : null; }
      if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r ? { node: r.startContainer, offset: r.startOffset } : null; }
      return null;
    }

    // onMove shows the + at the block under the pointer. The pointer moved into another block takes
    // over from the block cursor, so that C comments on the block whose + it draws; a move that is no
    // move of the pointer's (the document scrolled under it) leaves the cursor.
    function onMove(e) {
      const b = body();
      if (!b || e.target.closest('.dc-plus')) return;
      const block = blockAt(b, e.target);
      if (cursor && block !== cursor) {
        if (!block || !(e.movementX || e.movementY)) return;
        clearCursor();
      }
      if (block === hoverBlock) return;
      hoverBlock = block;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; drawPlus(); });
    }

    function onHover(e, on) {
      const card = e.target.closest('.dc-thread .cb-cm[data-id], .dc-row[data-id]');
      if (!card || (e.relatedTarget && card.contains(e.relatedTarget))) return;
      const id = on ? card.dataset.id : '';
      if (hover === id) return;
      hover = id;
      marks();
    }

    // wire listens to a body and its scroller once each, as a view may draw them anew.
    function wire(b, sc) {
      if (!wiredScrollers.has(sc)) {
        wiredScrollers.add(sc);
        sc.addEventListener('click', onClick);
        sc.addEventListener('mouseover', e => onHover(e, true));
        sc.addEventListener('mouseout', e => onHover(e, false));
        sc.addEventListener('mouseleave', () => { if (!cursor) { hoverBlock = null; drawPlus(); } });
        sc.addEventListener('change', e => { if (e.target.matches('[data-dc="resolved"]')) setResolved(e.target.checked); });
        sc.addEventListener('focusout', () => setTimeout(release));
        sc.addEventListener('input', () => setTimeout(release));
        // the view may show no document by then (the Gallery in place of the Report): nothing to fit
        new ResizeObserver(() => { const b = body(); if (shown && b) { widen(b); marks(); drawPlus(); } }).observe(sc);
      }
      if (!wiredBodies.has(b)) {
        wiredBodies.add(b);
        b.addEventListener('mousemove', onMove, { passive: true });
        new ResizeObserver(() => { if (shown) { marks(); drawPlus(); } }).observe(b);
      }
    }

    // key runs the keys of the document (focus in it, not in a field or a box): C, J and K, N and
    // Shift+N, E or Enter, Delete or Backspace; true when it took the key.
    function key(e) {
      const sc = scroller();
      if (!sc || !sc.contains(e.target) || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest(FIELD))) return false;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === 'c' && !e.shiftKey) { comment(); return true; }
      if ((k === 'j' || k === 'k') && !e.shiftKey) {
        const d = opts.doc(), off = d && d.key ? offReason(d.key) : '';
        if (off) { clearCursor(); notify(off, 5000); return true; }
        moveCursor(k === 'j' ? 1 : -1);
        return true;
      }
      if (k === 'n') { next(e.shiftKey ? -1 : 1); return true; }
      if ((k === 'e' && !e.shiftKey) || (k === 'Enter' && !e.shiftKey && !e.target.closest('a, button, figure, summary, .af-fig'))) {
        const c = picked && commentOf(picked);
        if (!c) { if (k === 'e') { notify('Press N to pick a comment, then E to edit it', 2500); return true; } return false; }
        const r = shown.rows.find(x => x.c && x.c.id === c.id);
        if (r && r.kind === 'other') { act(c, 'show'); return true; }
        picked = '';
        editBox(c);
        return true;
      }
      if ((k === 'Delete' || k === 'Backspace') && picked) {
        const c = commentOf(picked);
        if (c && !c.round && shown) { CB.reviews.act(shown.space, c, 'discard'); return true; }
        if (c) { notify('Only a draft never sent can be deleted: resolve this one instead', 2500); return true; }
      }
      return false;
    }

    // Esc clears the pick and the block cursor while either is set and the focus is in the document,
    // in no field or box (which keep their Esc), before app.js's Esc sends the keyboard to the editor
    CB.chords.push({
      match: e => e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (!!picked || !!cursor) && !document.querySelector('.modal')
        && !!scroller() && scroller().contains(e.target) && !(e.target.closest && e.target.closest(FIELD)) && document.getElementById('menu').classList.contains('hidden'),
      run: () => { clearPick(); clearCursor(); },
    });

    // the head's chip, wherever the view draws it: a click picks the next comment, the context menu
    // (or Shift+F10) holds Next, Previous and Show Resolved
    document.addEventListener('click', e => { const c = e.target.closest && e.target.closest(`[data-dc-chip="${view}"]`); if (c && !c.disabled) { e.preventDefault(); next(1); } });
    document.addEventListener('contextmenu', e => { const c = e.target.closest && e.target.closest(`[data-dc-chip="${view}"]`); if (c && !c.disabled) { e.preventDefault(); chipMenu(c); } });
    document.addEventListener('keydown', e => {
      const c = e.target.closest && e.target.closest(`[data-dc-chip="${view}"]`);
      if (c && e.key === 'F10' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); chipMenu(c); }
    });
    // a selection made or gone in the document shows its + or hides it, and may let a held re-render go
    document.addEventListener('selectionchange', () => {
      if (selFrame) return;
      selFrame = requestAnimationFrame(() => { selFrame = 0; if (shown) drawPlus(); release(); });
    });
    // the review changed: the threads, the marks and the counts
    CB.on('reviews', ev => { const d = opts.doc(); if (d && d.key && ev && (ev.off || ev.workspace === spaceOf(d.key))) decorate(); });

    return {
      decorate, before, keep, key, comment, next, holds, held, pick,
      counts: () => last,
      composing: () => [...boxes.values()].some(b => !!textOf(b).trim()),
      chip,
      // f22plan/plan: for a view that lists its document's comments beside it as rows: the review's
      // workspace, a comment picked and shown in the document, a card's action run by its id, and
      // Show Resolved
      space: () => (shown ? shown.space : ''),
      pick: id => pick(id),
      act: (id, action) => act(commentOf(id), action),
      resolved: () => resolved,
      setResolved,
    };
  }

  // ---- the review bar

  // bar draws a review bar (the Plan tab's and the Artifacts tab's, as the Changes view draws its
  // own) into el for the review of workspace ws, the ticket key's: the round and the comments
  // (reviewutil.barText; its title the rounds and the comments of each kind; a click on it opens the
  // Rounds tab, rounds.js), Send Now while a round
  // is queued (its title the answer that hands the round to a session waiting at its gate), and the
  // count of new comments of every kind. It has no Submit button: the round goes from the header's
  // primary (one action, one place). Comments on documents off, it says why instead.
  function bar(el, ws, key = '') {
    if (!el) return;
    if (!el.dataset.dcRv) {
      el.dataset.dcRv = '1';
      el.classList.add('dc-rv');
      el.addEventListener('click', e => {
        if (e.target.closest('.dc-rv-text.rd-opens') && CB.rounds) { CB.rounds.show(); return; }
        const b = e.target.closest('[data-dc-act]');
        if (!b || b.disabled || !CB.reviewMode) return;
        if (b.dataset.dcAct === 'sendnow') CB.reviewMode.sendNow(el.dataset.ws);
      });
    }
    el.dataset.ws = ws || '';
    const off = key ? offReason(key) : ws ? '' : 'Comments on documents go to the review of the ticket\'s space, which the board does not name yet. Reading works as usual.';
    let html;
    if (off) html = `<span class="dc-rv-text dc-rv-off" title="${escHtml(off)}">${escHtml(off)}</span>`;
    else {
      const st = CB.reviews.state(ws), queued = st ? R.queuedRounds(st) : [], k = (st && st.key) || key;
      const nx = st && (queued.length ? { n: Math.max(1, st.round || 1), again: false } : R.nextRound(st)), n = st ? R.commentCounts(st.comments) : null;
      const rounds = !!(CB.rounds && CB.rounds.offered() && CB.reviews.workspace() === ws);
      const tip = st ? [R.roundsTip(st, r => r || baseName(ws)), R.kindsText(n), rounds ? 'Click to see every round, its comments and what changed after it' : ''].filter(Boolean).join('\n') : '';
      const sb = R.submitButton(st, k);
      html = `<span class="dc-rv-text${rounds ? ' rd-opens' : ''}" title="${escHtml(tip)}">${escHtml(st ? R.barText(nx.n, n, nx.again, queued.map(r => r.n)) : 'Review')}</span>`
        + (sb.badge ? `<span class="dc-rv-new" title="${escHtml(sb.title.replace(/ \(Send round… opens on them\)/, ''))}">${sb.badge.toLocaleString()} new</span>` : '')
        + (queued.length ? `<button class="tbtn" data-dc-act="sendnow" title="${escHtml(R.sendNowTitle(st, k, waiting(ws)))}">Send now</button>` : '');
    }
    if (el._dcHtml === html) return;
    const a = document.activeElement, act = a && el.contains(a) ? a.dataset.dcAct : '';
    el._dcHtml = html;
    el.innerHTML = html;
    if (act) { const b = el.querySelector(`[data-dc-act="${act}"]`); if (b) b.focus({ preventScroll: true }); }
  }

  CB.help.push(
    ['C in the Plan tab and the Report', 'Comment on the selection or the block (on a capture of the Report: compare its before and its after)'],
    ['J / K, N / Shift+N, E in the Plan tab and the Report', 'Next / previous block; next / previous comment; edit the comment picked'],
  );

  window.CB.docComments = {
    spaceOf, offReason, waiting, mount, bar, writing,
    // writer adds a source of comments being written (writing): f(key) answers [{name, focus}]
    writer: f => writers.add(f),
    // for the browser tests (test/browser): the passage a range of a document rendered with lines
    // selects, and whether a node of it is the document's text (its owner)
    passage: (root, markdown, range) => passageOf(root, D.linesOf(markdown), range),
    owns: (root, node) => !!owner(node, root),
  };
})();
