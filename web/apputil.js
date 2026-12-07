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
  // scope are the app's (Go to File and Recent Files: 'files' and 'recent'; Go to Symbol: 'symbols'),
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

  // linkRanges is the lines Copy Link names, 0-based: a selection's (one ending at the start of a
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
  const mdModeOf = (kind, picked, stored, shown = '') => [picked, shown, stored].find(m => MD_MODE_IDS.includes(m)) || MD_FIRST[mdKind(kind)];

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

  // RP_PLACES are the tabs the right panel may show in each place: beside the editor the workspace's
  // tools, the Ticket tab while the workspace has a ticket, the Rounds tool where its review has rounds
  // or comments (rounds.js offers it), the PRs tool where the workspace has pull requests (prs.js
  // offers it), the Plan tab where its ticket has a plan (plan.js offers it), the
  // Artifacts tool where its ticket has QA captures or reports (artifacts.js offers it), the Stacks tool
  // where its ticket's work is split into a stack (stacks.js offers it), the Env tool beside any
  // workspace (env.js), beside the board the Agent,
  // and the Terminal once a session showed there (placeTabs).
  const TICKET_TAB = 'ticket';
  const RP_PLACES = {
    editor: [
      'terminal', 'walkthrough', 'agent', TICKET_TAB, 'rounds', 'prs',
      'plan',
      'artifacts',
      'stacks',
      'env',
    ],
    board: ['agent', 'terminal'],
  };

  // placeTabs are the tabs the right panel offers in a place ('editor' or 'board'): beside the board
  // the Agent, and the Terminal once a session showed there (beside); beside the editor the
  // workspace's tools, the Ticket tab only while the workspace has a ticket (ticket).
  function placeTabs(place, { beside = false, ticket = false } = {}) {
    if (place === 'board') return beside ? RP_PLACES.board : ['agent'];
    return ticket ? RP_PLACES.editor : RP_PLACES.editor.filter(t => t !== TICKET_TAB);
  }

  // FRAME is how a workspace not seen yet lays out the panes around the editor: the sidebar on the
  // Project view, 340 px wide, the bottom panel closed, 280 px high. SIDE_VIEWS are the sidebar's
  // views ('' hides it); BOTTOM_KEPT the bottom panel's tabs that come back with their place: Find,
  // whose query is searched again; the others show the results of a search or a file that went.
  const FRAME = { side: 'project', sideW: 340, bot: false, botTab: null, botH: 280 };
  const SIDE_VIEWS = ['', 'project', 'changes'];
  const BOTTOM_KEPT = ['find'];

  // cleanFrame cleans the panes a place left around the editor ({side, sideW, bot, botTab, botH}),
  // what is missing or makes no sense taken from fallback.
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

  // cleanPlaces cleans the stored states the places left the right panel and the panes around the
  // editor in (rp.places): {tab, shown, w, max, at} and the frame (cleanFrame) by place ('board',
  // 'ws:<directory>' or 'editor'), each with a tab its place may show. legacy, given once for places
  // stored before each kept its own frame, is the frame and width every place had then: those places
  // keep the look they had.
  function cleanPlaces(stored, legacy = null) {
    const out = {};
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return out;
    const old = legacy ? cleanFrame(legacy) : FRAME, oldW = legacy && Number.isFinite(legacy.w) ? legacy.w : 0;
    for (const [k, v] of Object.entries(stored)) {
      if (v && RP_PLACES[k === 'board' ? 'board' : 'editor'].includes(v.tab) && typeof v.shown === 'boolean') {
        out[k] = { tab: v.tab, shown: v.shown, w: Number.isFinite(v.w) && v.w > 0 ? v.w : oldW, max: v.max === true, at: Number.isFinite(v.at) ? v.at : 0, ...cleanFrame(v, old) };
      }
    }
    return out;
  }

  // placeState is the state the place named key left the right panel and the panes around the editor
  // in, of places (cleanPlaces). Until it has left them, the board shows its Agent tab hidden, and a
  // workspace, or the editor of no workspace, the defaults: the Terminal beside it at the default
  // width, not maximized, and FRAME.
  function placeState(places, key) {
    if (places[key]) return places[key];
    if (key === 'board') return { tab: 'agent', shown: false, w: 0, max: false, ...FRAME };
    return { tab: 'terminal', shown: key !== 'editor', w: 0, max: false, ...FRAME };
  }

  // placeEntry is what the right panel shows as it enters a place ('editor' or 'board'), given how
  // the place left it (st, {tab, shown}), whether a session showed beside the board already (beside)
  // and whether the workspace beside the editor has a ticket (ticket): {tab, shown, beside}. The
  // board offers the Terminal once a session showed there, or when the page left it showing one, as
  // a reload or a crash does; a tab the place does not offer leaves the panel hidden on the place's
  // first.
  function placeEntry(place, st, beside, ticket = false) {
    const termBeside = place === 'board' && (!!beside || (st.tab === 'terminal' && !!st.shown));
    const tabs = placeTabs(place, { beside: termBeside, ticket });
    return tabs.includes(st.tab) ? { tab: st.tab, shown: st.shown, beside: termBeside } : { tab: tabs[0], shown: false, beside: termBeside };
  }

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

  return { appKey, linkRanges, eolLabel, indentLabel, enclosing, crumbLabel, MD_MODE_IDS, mdModeList, mdModeKey, mdModeOf, mdStep, mdAsideMode, mdScrolls, mdAlign, mdTrim, mdBlocksOf,
    scrollLine, scrollMap, mermaidCopy, codeHTML, markHTML, ownLink, reloadLink, RP_PLACES, TICKET_TAB, placeTabs, FRAME, SIDE_VIEWS, BOTTOM_KEPT, cleanFrame, cleanPlaces, placeState, placeEntry, walkTitle, structureBest };
})();

if (typeof module !== 'undefined') module.exports = apputil;
