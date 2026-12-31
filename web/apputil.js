'use strict';
// apputil.js: pure helpers of app.js: the keyboard policy of its window key handler, the lines a
// link names, what a reload's address brings back, the right panel's places, the title of the right
// strip's Walkthrough button, the status bar's file details, the breadcrumbs, the Markdown preview's
// modes, scrolling, blocks and diagrams' copies, and coloured code (a line's own text put back into
// Monaco's HTML, a match marked in it). No DOM or app.js state, so the node tests load it; the
// browser sees it as the global apputil.

const apputil = (() => {
  const ARROWS = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 };

  // appKey is the action app.js's window key handler runs for a keydown outside terminals and the
  // dashboard (CB.chords and double Shift had their turn), '' for a key it leaves alone. scope is
  // CB.editor.keyScope of the target: in an editor ('edit') only the keys that open the palette on a
  // scope are the app's (Go to file and Recent Files: 'files' and 'recent'; Go to symbol: 'symbols'),
  // Monaco and the editor actions take the rest; in the text of a read-only editor ('read') the
  // single-letter review keys work as well, as nothing types there. input: the target is a field
  // that types; modal: a dialog is open; tour: a walkthrough shows; preview: the focus is in a
  // Markdown preview; doc: the focus is in a document of the Plan tab or the Report, whose own
  // letters (C, J, K, N, E) comment on it, where the review letters would act unseen on the editor's
  // review tab, so they are left alone. Letters outside editors go by e.key, in editors by e.code
  // (Option+X types ≈).
  function appKey(e, { scope = '', input = false, modal = false, tour = false, preview = false, doc = false } = {}) {
    const mod = !!(e.ctrlKey || e.metaKey), alt = !!e.altKey, shift = !!e.shiftKey;
    const key = String(e.key || ''), k = key.toLowerCase(), dir = ARROWS[key];
    const palette = !mod || alt ? '' : k === 'p' ? 'files' : shift && k === 'n' ? 'symbols' : !shift && k === 'e' ? 'recent' : '';
    if (scope) {
      if (palette) return palette;
      if (scope !== 'read' || mod || alt || modal) return '';
      if (e.code === 'KeyX' || e.code === 'KeyY') return shift ? 'toggleFileReviewed' : 'toggleReviewed';
      if (!shift && e.code === 'KeyU') return 'filter';
      if (!shift && e.code === 'KeyD') return 'oldCode';
      return '';
    }
    if (input) return '';
    if (mod && !shift && !alt && k === 'g') return 'usages';
    if (mod && alt && k === 'b') return 'implementation';
    if (mod && shift && k === 'b') return 'typeDefinition';
    if (mod && k === 'b') return 'declaration';
    if (palette) return palette;
    if (mod && !alt && !shift && k === 's') return 'save';
    if (mod && key === 'F12') return 'structure';
    if (key === 'F8' && !mod && !alt && tour) return shift ? 'prevStep' : 'nextStep';
    if (alt && shift && !mod && e.code === 'KeyC') return 'copyLink';
    if (key === 'F7' && !mod && !alt) return shift ? 'prevChange' : 'nextChange';
    if (alt && !mod && !shift && (key === 'ArrowDown' || key === 'ArrowUp')) return dir < 0 ? 'prevChange' : 'nextChange';
    if (!mod && !alt && (k === 'x' || k === 'y') && !modal && !doc) return shift ? 'toggleFileReviewed' : 'toggleReviewed';
    if (!mod && !alt && !shift && k === 'd' && !modal && !doc) return 'oldCode';
    if (!mod && !alt && !shift && k === 'u' && !modal && !doc) return 'filter';
    if (mod && alt && shift && (key === 'ArrowDown' || key === 'ArrowUp')) return dir < 0 ? 'prevFileChange' : 'nextFileChange';
    if (alt && !mod && key === 'F1') return 'locate';
    if (mod && !alt && !shift && key === '0' && preview) return 'zoomReset';
    if (alt && !mod && !shift && e.code === 'Digit1') return 'tree';
    if (alt && (key === 'ArrowLeft' || key === 'ArrowRight')) return dir < 0 ? 'back' : 'forward';
    if (key === 'Escape') return 'escape';
    return '';
  }

  // linkRanges is the lines Copy link names, 0-based: a selection's (one ending at the start of a
  // line leaves that line out), else the marked lines, else the caret line. sel is a Monaco
  // selection, marks the file's marked ranges.
  function linkRanges(sel, marks, caretLine) {
    if (sel && (sel.startLineNumber !== sel.endLineNumber || sel.startColumn !== sel.endColumn)) {
      const a = sel.startLineNumber, b = sel.endLineNumber > a && sel.endColumn === 1 ? sel.endLineNumber - 1 : sel.endLineNumber;
      return [[a - 1, b - 1]];
    }
    return marks && marks.length ? marks : [[caretLine, caretLine]];
  }

  // eolLabel names a model's line separator ('\n' or '\r\n') as the status bar shows it.
  const eolLabel = eol => (eol === '\r\n' ? 'CRLF' : 'LF');

  // indentLabel names the indentation the editor detected (a model's options).
  const indentLabel = o => (!o ? '' : o.insertSpaces ? `${o.indentSize || o.tabSize} spaces` : 'Tab');

  const CONTAINER_KINDS = new Set([5, 6, 9, 10, 11, 12, 23]); // class, method, constructor, enum, interface, function, struct

  // enclosing is the symbols around a 0-based line that the breadcrumbs show, outermost first, from
  // gopls's flat outline (GET /api/symbols: kind, start and end lines).
  const enclosing = (symbols, line) => (symbols || []).filter(s => CONTAINER_KINDS.has(s.kind) && s.start <= line && s.end >= line).sort((a, b) => a.start - b.start);

  // crumbLabel is a breadcrumb's text: a method's or function's name with the signature gopls
  // details it with, else the name.
  function crumbLabel(s) {
    const detail = s.detail ? s.detail.replace(/^func/, '') : '';
    return (s.kind === 6 || s.kind === 12) && detail.startsWith('(') ? s.name + detail : s.name;
  }

  // The Markdown preview's modes, by the ids the layout and the store keep: the file alone, side by
  // side with its preview, or the preview alone. A file tab names them as GoLand does; a review tab
  // shows its diff where a file tab shows the editor.
  const MD_MODE_IDS = ['source', 'split', 'preview'];
  const MD_TITLES = { file: ['Editor', 'Editor and Preview', 'Preview'], review: ['Diff', 'Diff and Preview', 'Preview'] };
  const MD_FIRST = { file: 'split', review: 'source' }; // until a mode is picked: a review starts on its diff
  const mdKind = kind => (kind === 'review' ? 'review' : 'file');

  // mdModeList is the mode buttons of a kind of tab ('file' or 'review'), in order: [{id, title}].
  const mdModeList = kind => MD_MODE_IDS.map((id, i) => ({ id, title: MD_TITLES[mdKind(kind)][i] }));

  // mdModeKey is the store key of the mode picked last in a kind of tab, the one files shown there
  // later open in.
  const mdModeKey = kind => (mdKind(kind) === 'review' ? 'mdReviewMode' : 'mdMode');

  // mdModeOf is the mode a Markdown file shows in a kind of tab: the one picked for it there, else
  // the one the tab shows it in already (shown: its preview's, 'source' while the buttons sit over
  // its editor or diff, '' before it shows the file), else the one picked last in that kind of tab
  // (stored), else the kind's first. A pick is thus the default for the files tabs show later, and
  // leaves alone the other files they show now.
  // narrow (the editor under MD_SPLIT_MIN px) makes a file tab's first mode Preview: side by side
  // there, the preview is too thin for a table.
  const MD_SPLIT_MIN = 1100;
  const mdModeOf = (kind, picked, stored, shown = '', width = 0) => [picked, shown, stored].find(m => MD_MODE_IDS.includes(m))
    || (mdKind(kind) === 'file' && width > 0 && width < MD_SPLIT_MIN ? 'preview' : MD_FIRST[mdKind(kind)]);

  // mdStep is what brings a Markdown file's tab to a mode: 'close' its preview (Editor or Diff mode),
  // 'set' the mode of the preview it has, 'open' one, or '' as it is. view is the mode its preview
  // shows ('' without one); stale tells that the preview renders other text than the tab shows (the
  // file a review tab showed before, while the next one loads), which a new preview replaces.
  const mdStep = (mode, view, stale = false) => (mode === 'source' ? (view ? 'close' : '') : !view || stale ? 'open' : view === mode ? '' : 'set');

  // mdAsideMode is how a mode lays the preview by its tab (CB.groups.aside's mode): 'split' beside
  // the editor or diff, 'only' over it, '' not at all.
  const mdAsideMode = mode => (mode === 'split' ? 'split' : mode === 'preview' ? 'only' : '');

  // mdScrolls is how a preview keeps up with its tab's editor or diff in a mode: 'both' side by side,
  // either one scrolling the other; 'caret' for a review's preview shown alone, which puts the block
  // of every change its hidden diff steps to a third of the way down, where the diff's own scroll
  // position (collapsed, at its end, the preview zoomed) would leave it off screen; '' not at all.
  const mdScrolls = (kind, mode) => (mode === 'split' ? 'both' : mode === 'preview' && mdKind(kind) === 'review' ? 'caret' : '');

  // mdAlign is the side a preview takes its scroll position from as its tab goes from mode was to
  // mode, the one seen before: side by side, the editor or diff ('source'), but the preview after a
  // review's Preview, whose hidden diff did not follow it; a review's preview shown alone, the diff
  // it covers after the Diff. '' leaves the preview where it is.
  function mdAlign(kind, was, mode) {
    const review = mdKind(kind) === 'review';
    if (mode === was) return '';
    if (mode === 'split') return review && was === 'preview' ? 'preview' : 'source';
    return mode === 'preview' && review && was === 'source' ? 'source' : '';
  }

  // mdTrim leaves the blank lines (blank(line), 0-based) out of the ends of a line range [a, b),
  // which no block of a preview shows; a range of blank lines alone is left empty where it starts.
  function mdTrim([a, b], blank) {
    let i = a, j = b;
    while (i < j && blank(i)) i++;
    while (j > i && blank(j - 1)) j--;
    return i < j ? [i, j] : [a, a];
  }

  // mdBlocksOf places line ranges of a Markdown file on its preview's blocks, given their source
  // lines (data-line, in document order): a block holds the lines from its own to the next block's.
  // For each range [a, b) (0-based, half-open) it gives first, the block holding its first line (an
  // empty range's: the line above it), and own, the blocks holding its lines (none for an empty
  // range); -1 and [] without blocks.
  function mdBlocksOf(lines, ranges) {
    const holding = line => (lines.length ? Math.max(0, lines.reduce((k, l, i) => (l <= line ? i : k), -1)) : -1);
    const end = i => (i + 1 < lines.length ? lines[i + 1] : Infinity);
    return ranges.map(([a, b]) => ({
      first: holding(a < b ? a : Math.max(a - 1, 0)),
      own: a < b ? lines.map((_, i) => i).filter(i => lines[i] < end(i) && lines[i] < b && end(i) > a) : [],
    }));
  }

  // scrollLine is the (fractional, 0-based) line at the top of an editor scrolled to scrollTop, whose
  // first visible line (1-based) starts at top: a view zone above that line (a diff's padding, the
  // old code, a comment) counts as the line's start.
  const scrollLine = (first, scrollTop, top, lineHeight) => first - 1 + Math.max(0, (scrollTop - top) / lineHeight);

  // scrollMap maps a scroll position between a Markdown file and its preview in side-by-side mode,
  // interpolating between the points [source line, preview px] of the rendered blocks: v is a
  // (fractional) line going to the preview, else preview pixels going to a line.
  function scrollMap(pts, v, toPreview) {
    const [a, b] = toPreview ? [0, 1] : [1, 0];
    let i = 0;
    while (i < pts.length - 2 && pts[i + 1][a] <= v) i++;
    const p = pts[i], q = pts[i + 1] || p;
    return p[b] + (q[a] > p[a] ? (v - p[a]) / (q[a] - p[a]) : 0) * (q[b] - p[b]);
  }

  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const SVG_IDS = /\sid="([^"]+)"/g; // the ids an SVG gives its elements

  // mermaidCopy is a copy of a diagram Mermaid rendered (svg, rendered as id) with ids of its own,
  // to: a reference to an id goes to the page's first element of it, so two copies of a diagram
  // would both draw with the markers and gradients of the one first in the page, which draw nothing
  // while it is hidden. Mermaid starts the ids it makes, the references to them and its style's
  // selectors with the render's id, which to replaces; an id made without it (a Sankey diagram's
  // gradients) takes to as a suffix, and so do the references to it.
  function mermaidCopy(svg, id, to) {
    let out = String(svg).replace(new RegExp(reEsc(id) + '(?![0-9])', 'g'), to);
    for (const own of new Set([...out.matchAll(SVG_IDS)].map(m => m[1]).filter(x => !x.includes(to)))) {
      out = out.replace(new RegExp(`(\\sid="|url\\(#|href="#)${reEsc(own)}(?=["')])`, 'g'), `$1${own}-${to}`);
    }
    return out;
  }

  // A token of Monaco's colorize HTML: a tag, an entity, or one character.
  const TOKENS = /<[^>]*>|&#?\w+;|[^<&]|&/g;
  const escChar = c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c);

  // codeHTML puts a line's own text back into Monaco's colorize HTML of it, keeping the colours:
  // Monaco writes spaces as no-break spaces and expands tabs to the next tab stop, which a copy from
  // a <pre> would keep. null when the HTML is not what the line renders to.
  function codeHTML(html, text, tabSize = 4) {
    let out = '', i = 0, col = 0, owe = 0;
    for (const [tok] of String(html).matchAll(TOKENS)) {
      if (tok.length > 1 && tok[0] === '<') { out += tok; continue; }
      if (owe) { owe--; continue; }
      if (i >= text.length) return null;
      const c = text[i++];
      if (c === '\t') { const w = tabSize - (col % tabSize); owe = w - 1; col += w; out += '\t'; } else { out += escChar(c); col++; }
    }
    return i === text.length && !owe ? out : null;
  }

  // markHTML wraps the characters start..end (UTF-16 offsets, as gopls counts) of coloured code in
  // <mark>, closed and opened again around tags so the result nests.
  function markHTML(html, start, end) {
    if (!(end > start)) return String(html);
    let out = '', n = 0, open = false;
    const put = (s, len) => {
      const inside = n >= start && n < end;
      if (inside !== open) { out += inside ? '<mark>' : '</mark>'; open = inside; }
      out += s;
      n += len;
    };
    for (const [tok] of String(html).matchAll(TOKENS)) {
      if (tok.length > 1 && tok[0] === '<') { if (open) { out += '</mark>'; open = false; } out += tok; continue; }
      put(tok, 1);
    }
    if (open) out += '</mark>';
    return out;
  }

  // ownLink reports whether a deep link at boot is only where the page was: the caret line (c=) of
  // the file the saved layout shows (spot, grouputil.savedSpot), no highlighted lines or walkthrough.
  // The layout puts back its caret, selection and scroll then, which opening the link would reset.
  const ownLink = (link, spot) => !!link && !!spot && !!link.path && !link.tour && !(link.ranges && link.ranges.length) &&
    link.path === spot.path && spot.line != null && link.caret === spot.line;

  // reloadLink splits the walkthrough off a page's address (link, as resolveLink reads it) when the
  // page was reloaded or brought back by Back or Forward (nav, the navigation's type): its tour= and
  // step= are then the walkthrough it showed, which comes back without showing the right panel, whose
  // place keeps the tab it showed, hidden or not. It answers {link, tour}: the rest of the link, null
  // when that names no file, and the walkthrough, {raw, step}, else null. A link followed keeps its
  // walkthrough, which shows.
  function reloadLink(link, nav) {
    if (!link || !link.tour || (nav !== 'reload' && nav !== 'back_forward')) return { link, tour: null };
    return { link: link.path ? { ...link, tour: null } : null, tour: { raw: link.tour, step: link.step } };
  }

  // The panes sit in three slots: left (the sidebar's Project and Changes, and the Find group),
  // right (RP_PLACES's tools, each offered by its script) and bottom (the Agent and the Terminals,
  // one at a time). RP_PLACES are the right slot's tools in each place: beside the editor the
  // workspace's, the Ticket tab while the workspace has a ticket (placeTabs); a top-tab view (the
  // board place) has no right slot. Panes registered later (CB.panes) join RP_PLACES.editor.
  const TICKET_TAB = 'ticket';
  const RP_PLACES = {
    editor: ['walkthrough', 'comments', TICKET_TAB, 'rounds', 'prs', 'plan', 'artifacts', 'stacks', 'env'],
    board: [],
  };
  const LEFT_TABS = ['project', 'changes', 'find'];
  const BOTTOM_TABS = ['agent', 'terminal'];
  const PANE_ID = /^[a-z][a-z0-9-]{0,31}$/;
  const PLACES_V = 3;

  function placeTabs(place, { ticket = false } = {}) {
    if (place === 'board') return RP_PLACES.board;
    return ticket ? RP_PLACES.editor : RP_PLACES.editor.filter(t => t !== TICKET_TAB);
  }

  // slotOf is the slot a pane id lives in.
  const slotOf = id => (LEFT_TABS.includes(id) ? 'left' : BOTTOM_TABS.includes(id) ? 'bottom' : 'right');

  // FRAME is the v1/v2 frame (the sidebar's view and width, the old bottom panel), read when an
  // older place is migrated. SIDE_VIEWS are the sidebar's views ('' hides it); BOTTOM_KEPT the Find
  // group's tabs that come back with their place: Find, whose query is searched again.
  const FRAME = { side: 'project', sideW: 340, bot: false, botTab: null, botH: 280 };
  const SIDE_VIEWS = ['', 'project', 'changes'];
  const BOTTOM_KEPT = ['find'];

  // SLOTS is how a workspace not seen yet lays out its slots: Project on the left at 340 px, the
  // right slot hidden, the Terminals at the bottom, 280 px high (the agent runs in a terminal; the
  // Agent pane is a tab beside it).
  const SLOTS = {
    left: { tab: 'project', shown: true, w: 340, max: false },
    right: { tab: 'comments', shown: false, w: 0, max: false },
    bottom: { tab: 'terminal', shown: true, h: 280, max: false },
  };

  function cleanFrame(v, fallback = FRAME) {
    const size = (n, min, def) => (Number.isFinite(n) && n >= min ? Math.round(n) : def);
    const tab = typeof v.botTab === 'string' && /^[a-z]{1,20}$/.test(v.botTab) ? v.botTab : null;
    return {
      side: SIDE_VIEWS.includes(v.side) ? v.side : fallback.side,
      sideW: size(v.sideW, 160, fallback.sideW),
      bot: typeof v.bot === 'boolean' ? v.bot : fallback.bot,
      botTab: typeof v.bot === 'boolean' ? tab : fallback.botTab,
      botH: size(v.botH, 80, fallback.botH),
    };
  }

  const size = (n, min, def) => (Number.isFinite(n) && n >= min ? Math.round(n) : def);
  const bool = (b, def) => (typeof b === 'boolean' ? b : def);

  // cleanSlot keeps what makes sense of a stored slot, the rest from fallback. With docked, a slot
  // may hold any pane (the dock layout says which, as the place comes: app.js's dockedEntry).
  function cleanSlot(slot, v, fb, docked = false) {
    const o = v && typeof v === 'object' ? v : {};
    const ok = typeof o.tab === 'string' && PANE_ID.test(o.tab) && (docked || slotOf(o.tab) === slot);
    const out = { tab: ok ? o.tab : fb.tab, shown: bool(o.shown, fb.shown) };
    if (slot === 'bottom') out.h = size(o.h, 80, fb.h); else out.w = slot === 'left' ? size(o.w, 160, fb.w) : size(o.w, 1, fb.w);
    out.max = o.max === true;
    return out;
  }

  // defaultPlace is the slots of a place not left yet: the board with its Agent hidden at the
  // bottom, a workspace SLOTS, the editor of no workspace SLOTS with its Terminals hidden.
  function defaultPlace(key) {
    const p = { left: { ...SLOTS.left }, right: { ...SLOTS.right }, bottom: { ...SLOTS.bottom } };
    if (key === 'board') p.bottom = { ...p.bottom, tab: 'agent', shown: false };
    if (key === 'editor') p.bottom = { ...p.bottom, tab: 'terminal', shown: false };
    return p;
  }

  const V2_TABS = { editor: ['terminal', 'walkthrough', 'agent', TICKET_TAB, 'rounds', 'prs', 'plan', 'artifacts', 'stacks', 'env'], board: ['agent', 'terminal'] };

  // migratePlace turns a v1/v2 place ({tab, shown, w, max} of the one right panel and its frame)
  // into slots: a Terminal or Agent tab goes to the bottom, the sidebar's view and width to the
  // left, a bottom panel left on Find to the left's Find.
  function migratePlace(v, legacy, oldW) {
    const f = cleanFrame(v, legacy), w = Number.isFinite(v.w) && v.w > 0 ? v.w : oldW, max = v.max === true;
    const find = f.bot && f.botTab === 'find';
    const below = BOTTOM_TABS.includes(v.tab);
    return {
      left: { tab: find ? 'find' : f.side || 'project', shown: find || !!f.side, w: f.sideW, max: false },
      right: below ? { ...SLOTS.right, w } : { tab: v.tab, shown: v.shown, w, max },
      bottom: below ? { tab: v.tab, shown: v.shown, h: f.botH, max } : { tab: 'terminal', shown: false, h: f.botH, max: false },
    };
  }

  // cleanPlaces cleans the stored slots of each place (rp.places) by place ('board', 'ws:<dir>' or
  // 'editor'), at PLACES_V: {left, right, bottom, kept?, at}, kept the side slot the place kept
  // ('left' or 'right': app.js's kept, its fold in a narrow window). Places stored at v1 or v2 migrate
  // (migratePlace); legacy, given for v1 places, is the frame and width every place had then.
  function cleanPlaces(stored, legacy = null, { docked = false } = {}) {
    const out = {};
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return out;
    const old = legacy ? cleanFrame(legacy) : FRAME, oldW = legacy && Number.isFinite(legacy.w) ? legacy.w : 0;
    for (const [k, v] of Object.entries(stored)) {
      if (!v || typeof v !== 'object') continue;
      const at = Number.isFinite(v.at) ? v.at : 0, fb = defaultPlace(k);
      if (v.left || v.right || v.bottom) {
        out[k] = { left: cleanSlot('left', v.left, fb.left, docked), right: cleanSlot('right', v.right, fb.right, docked), bottom: cleanSlot('bottom', v.bottom, fb.bottom, docked), ...(v.kept === 'left' || v.kept === 'right' ? { kept: v.kept } : {}), at };
      } else if (V2_TABS[k === 'board' ? 'board' : 'editor'].includes(v.tab) && typeof v.shown === 'boolean') {
        out[k] = { ...migratePlace(v, old, oldW), at };
      }
    }
    return out;
  }

  // placeState is the slots the place named key left, else its defaults (defaultPlace).
  function placeState(places, key) {
    return places[key] || { ...defaultPlace(key), at: 0 };
  }

  // placeEntry is what the slots show as a place ('editor' or 'board') comes, given how it left them
  // (st) and whether the workspace has a ticket: a right tool the place does not offer leaves the
  // right slot hidden; the board shows no right slot.
  function placeEntry(place, st, ticket = false) {
    const tabs = placeTabs(place, { ticket });
    const right = tabs.includes(st.right.tab) ? { ...st.right } : { ...st.right, tab: tabs.includes(SLOTS.right.tab) ? SLOTS.right.tab : tabs[0] || st.right.tab, shown: false, max: false };
    return { left: { ...st.left }, right, bottom: { ...st.bottom } };
  }

  // The slots' sizes. A side slot is never narrower than its minimum, and both together leave the
  // editor EDITOR_MIN px, the width its toolbars, a diff and the bottom slot's tabs read at:
  // fitWidths shrinks what is over, first the slot not named by keep (the one being dragged or
  // opened keeps its width while the other can give). Only a window too narrow for both minimums
  // takes the editor under it, and one too narrow for both minimums side by side (a phone's, a
  // 412px window) folds the slot not kept (fold: 'left' or 'right', 0 wide; the caller hides it
  // while it is folded), with none kept the left (the sidebar is there by default, a right pane is
  // opened for the work), the one kept taking at most the room, under its minimum if it must: nothing
  // passes the window. room is the width the two slots and the editor share; a hidden slot is 0
  // wide. The widths asked are kept by the caller, so a wider window gives them back.
  const SIDE_MIN = 160, RIGHT_MIN = 280, EDITOR_MIN = 480, EDITOR_ROWS = 160, BOTTOM_MIN = 80;
  // Each slot gives down to the width its panes still read well at (SIDE_EASY) before either goes
  // to its minimum.
  const SIDE_FLOOR = { left: SIDE_MIN, right: RIGHT_MIN }, SIDE_EASY = { left: 240, right: 380 };
  function fitWidths({ room, left = 0, right = 0, keep = '' }) {
    const cap = Math.max(RIGHT_MIN, Math.round(room * 0.7));
    const w = { left: left > 0 ? Math.min(cap, Math.max(SIDE_MIN, Math.round(left))) : 0, right: right > 0 ? Math.min(cap, Math.max(RIGHT_MIN, Math.round(right))) : 0 };
    let over = w.left + w.right - Math.max(0, room - EDITOR_MIN);
    const order = keep === 'right' ? ['left', 'right'] : ['right', 'left'];
    for (const floor of [SIDE_EASY, SIDE_FLOOR]) {
      for (const slot of order) {
        if (over <= 0 || w[slot] <= floor[slot]) continue;
        const cut = Math.min(over, w[slot] - floor[slot]);
        w[slot] -= cut;
        over -= cut;
      }
    }
    if (w.left + w.right > room) {
      const give = keep === 'left' ? 'right' : 'left', hold = give === 'left' ? 'right' : 'left';
      if (w[give] && w[hold]) { w[give] = 0; w.fold = give; }
      for (const slot of ['left', 'right']) if (w[slot]) w[slot] = Math.max(0, Math.min(w[slot], Math.floor(room)));
      // the left slot alone has no room under its minimum (its panes' heads do not fit, and its CSS
      // keeps it from narrowing past it): it folds, the room the editor's
      if (w.left && !w.right && !w.fold && w.left < SIDE_MIN) { w.left = 0; w.fold = 'left'; }
    }
    return w;
  }

  // leftDrawer says whether a window is too narrow for the sidebar beside a usable editor: room (the
  // width the side slots and the editor share between both strips) less the sidebar's minimum leaves
  // the editor under NARROW_CENTER px. There the sidebar leaves the grid and opens over the editor as a
  // drawer, and the left strip stacks over the right one, so the editor has the window's width (app.js).
  const NARROW_CENTER = 240;
  const leftDrawer = room => room - SIDE_MIN < NARROW_CENTER;

  // squeezed says whether fitting takes more than a fifth of the width asked of the side slots: the
  // point where the workspace Tree folds to its rail before the panes give more (app.js fitTree).
  const SQUEEZE = 0.8;
  function squeezed({ room, left = 0, right = 0 }) {
    const asked = fitWidths({ room: Infinity, left, right }), got = fitWidths({ room, left, right });
    return got.left + got.right < (asked.left + asked.right) * SQUEEZE;
  }

  // rightDefault is the right slot's width until the user drags it: wide enough for the Ticket, QA
  // and Rounds panes on a desktop window, narrower on a laptop's.
  const rightDefault = winW => Math.round(Math.max(380, Math.min(600, winW * 0.38)));

  // fitBottom keeps the bottom slot between BOTTOM_MIN and what leaves the editor EDITOR_ROWS px of
  // the rows they share.
  const fitBottom = (h, rows) => Math.round(Math.max(BOTTOM_MIN, Math.min(rows - EDITOR_ROWS, h)));

  // walkTitle is the right strip's Walkthrough button's title: with a walkthrough loaded (app.js's
  // S.tour), its title and the step shown, "Walkthrough: How a request is handled · 3/7", else the
  // tab's name. An untitled walkthrough, which loadTour names Walkthrough, gives its step alone.
  function walkTitle(tour) {
    if (!tour || !Array.isArray(tour.steps) || !tour.steps.length) return 'Walkthrough';
    const at = `${tour.step + 1}/${tour.steps.length}`, title = String(tour.title || '').trim();
    return title && title !== 'Walkthrough' ? `Walkthrough: ${title} · ${at}` : `Walkthrough · ${at}`;
  }

  // structureBest is the entry of the File Structure list (the palette's @ scope) a query selects,
  // names being those it shows, in outline order: the name typed, or a method's name after its
  // receiver, in the case typed, then in any case; then a name it starts, alike; the first of the
  // best, else the first.
  function structureBest(names, query) {
    const q = String(query || ''), ql = q.toLowerCase();
    let best = 0, top = 0;
    (Array.isArray(names) ? names : []).forEach((name, i) => {
      const n = String(name || ''), short = n.slice(n.lastIndexOf('.') + 1), lower = [n.toLowerCase(), short.toLowerCase()];
      const score = q && (n === q || short === q ? 4 : lower.includes(ql) ? 3 : n.startsWith(q) || short.startsWith(q) ? 2 : lower.some(x => x.startsWith(ql)) ? 1 : 0);
      if (score > top) { top = score; best = i; }
    });
    return best;
  }

  // sharedBranch is the branch the Files tree names once, on its root row, from the root's entries:
  // with two or more repos (folders that carry a branch) on one branch, and no branch of the root's
  // own (rootBranch), {branch} is theirs and except (the repos that keep their own badge) is empty;
  // a repo on another branch keeps its badge, the most repos' branch is hoisted when it is held by
  // more than half of them; else nothing is hoisted and every repo keeps its badge.
  function sharedBranch(entries, rootBranch = '') {
    const repos = (Array.isArray(entries) ? entries : []).filter(e => e && e.dir && e.branch);
    const all = repos.map(e => e.name);
    if (rootBranch || repos.length < 2) return { branch: '', except: all };
    const counts = new Map();
    for (const e of repos) counts.set(e.branch, (counts.get(e.branch) || 0) + 1);
    const [branch, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (n * 2 <= repos.length) return { branch: '', except: all };
    return { branch, except: repos.filter(e => e.branch !== branch).map(e => e.name) };
  }

  // changeTitle is what a tree row's change colour means (changeClass's class), its tooltip: '' for
  // none.
  const CHANGE_TITLES = { 'chg-M': 'Modified, not reviewed yet', 'chg-A': 'Added, not reviewed yet', 'chg-done': 'Changed, reviewed' };
  const changeTitle = cls => CHANGE_TITLES[cls] || '';
  // changeMark is the one-letter mark a tree row of a changed file carries (a Changes row's letter):
  // its status, or a tick once reviewed whole.
  const changeMark = cls => (cls === 'chg-done' ? '✓' : (/^chg-([A-Z])$/.exec(cls || '') || [])[1] || '');

  // indexedOnly reports whether a status poll's new tree version (st, after prev, the version kept
  // being was) is only the project's first index finishing, which bumps it once: the changes read
  // by the switch stand then, unless they came back while it indexed (perf-r21 item 9).
  function indexedOnly(prev, st, was, changes) {
    return !!prev && !!st && !!prev.index && prev.index !== 'ready' && st.index === 'ready' && st.version === was + 1 && !!changes && !changes.indexing;
  }

  return { sharedBranch, changeTitle, changeMark, appKey, linkRanges, eolLabel, indentLabel, enclosing, crumbLabel, MD_MODE_IDS, MD_SPLIT_MIN, mdModeList, mdModeKey, mdModeOf, mdStep, mdAsideMode, mdScrolls, mdAlign, mdTrim, mdBlocksOf,
    scrollLine, scrollMap, mermaidCopy, codeHTML, markHTML, ownLink, reloadLink, RP_PLACES, TICKET_TAB, LEFT_TABS, BOTTOM_TABS, PLACES_V, SLOTS, slotOf, placeTabs, FRAME, SIDE_VIEWS, BOTTOM_KEPT, cleanFrame, cleanPlaces, defaultPlace, placeState, placeEntry, fitWidths, squeezed, leftDrawer, NARROW_CENTER, fitBottom, rightDefault, SIDE_MIN, RIGHT_MIN, EDITOR_MIN, walkTitle, structureBest, indexedOnly };
})();

if (typeof module !== 'undefined') module.exports = apputil;
