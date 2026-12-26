'use strict';
// paneutil.js: the one pane anatomy's markup (D39, D42), built on the Ticket pane's classes (tp-*,
// ticketpane.css) with pane.css's own (pa-*). Every pane draws its head, tabs, toolbar, rows, states
// and high-level visuals (Rule 0.8) with these builders, so the same thing looks the same everywhere
// (Rule 0.7): the state glyph (glyph), the outcome bar and its label line (stack, lbl, tally), the
// progress bar (seg), the check chip (ck), the change-size bar (diff), the convergence head (conv),
// the grid cell (cell), the spark (spark), and the parts of a pane (head, tabs, bar, sectionHead, row,
// detail, mediaRow, kv, fold, crumb, btn, note, err, empty, skeleton). The key helpers (rowKey, move,
// tabStep) are what pane.js's shared row runs on. No DOM, so the node tests load it; the browser sees
// the global paneutil.

const paneutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const attrs = o => Object.entries(o || {}).filter(([, v]) => v != null && v !== false).map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`)).join('');

  // One icon names one thing app-wide (the design page's legend).
  const ICONS = {
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>',
    hist: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
    comment: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    reply: '<path d="m9 14-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    play: '<path d="M6 3l14 9-14 9z"/>',
    chevl: '<path d="m15 18-6-6 6-6"/>',
    chevr: '<path d="m9 18 6-6-6-6"/>',
    chevd: '<path d="m6 9 6 6 6-6"/>',
    caret: '<path d="m7 10 5 5 5-5z" fill="currentColor" stroke="none"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    max: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    commit: '<circle cx="12" cy="12" r="3"/><path d="M3 12h6"/><path d="M15 12h6"/>',
    down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12"/><circle cx="12" cy="12" r="3"/>',
    bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    filter: '<path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/>',
  };
  const ic = (name, size = 14, cls = '') => `<svg class="pa-ic${cls ? ' ' + esc(cls) : ''}" width="${+size || 14}" height="${+size || 14}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  const kbd = k => (k ? `<kbd>${esc(k)}</kbd>` : '');

  // ---- the state glyphs: one glyph and one word each

  const STATES = ['ok', 'fail', 'run', 'you', 'wait', 'open', 'draft', 'skip', 'old', 'none'];
  const STATE_WORDS = { ok: 'Done, verified, passing', fail: 'Failed', run: 'The agent is on it', you: 'Waits on you', wait: 'Waits on someone else', open: 'Not started, open',
    draft: 'Your draft, not sent', skip: 'Skipped, declined', old: 'Outdated: its line moved', none: '' };
  const GLYPH_ICON = { ok: ['check', 13], fail: ['x', 13], skip: ['ban', 12], old: ['hist', 12] };
  const stateOf = st => (STATES.includes(st) ? st : 'open');

  function glyph(st, tip) {
    const s = stateOf(st), icon = GLYPH_ICON[s], title = tip == null ? STATE_WORDS[s] : tip;
    return `<i class="pa-g" data-st="${s}"${title ? ` title="${esc(title)}"` : ''}>${icon ? ic(icon[0], icon[1]) : s === 'none' ? '' : '<b></b>'}</i>`;
  }
  // num is a numbered pin's glyph (a comment's number): on = the one picked, ok = resolved.
  const num = (n, tone = '') => `<i class="pa-g pa-num"${tone ? ` data-tone="${esc(tone)}"` : ''}>${esc(n)}</i>`;

  // ---- the high-level visuals (Rule 0.8)

  // KINDS are an outcome bar's parts: pattern as well as colour (solid green ok, solid grey answered,
  // hatched skipped, solid blue running, yellow outline waiting, grey outline open, solid red failed).
  const KINDS = ['ok', 'rp', 'skp', 'run', 'wait', 'open', 'fail'];
  const partsOf = parts => list(parts).map(p => (Array.isArray(p) ? { kind: p[0], n: +p[1] || 0, word: p[2] } : { kind: p.kind, n: +p.n || 0, word: p.word }))
    .filter(p => KINDS.includes(p.kind) && p.n > 0);
  const total = parts => partsOf(parts).reduce((s, p) => s + p.n, 0);

  // stack is the outcome bar: a part's width is its count, the bar's width its total over the largest
  // total in the list (of), so the bars of a list share one scale. small is the 6px inline bar.
  function stack(parts, { of = 0, small = false, width = '' } = {}) {
    const ps = partsOf(parts), sum = ps.reduce((s, p) => s + p.n, 0);
    const w = width || `${of > 0 ? Math.max(4, Math.min(100, Math.round(sum / of * 100))) : 100}%`;
    return `<span class="pa-stack${small ? ' s' : ''}" style="width:${esc(w)}" role="img" aria-label="${esc(ps.map(p => `${p.n} ${p.word || p.kind}`).join(', '))}">`
      + ps.map(p => `<i class="${p.kind}" style="flex:${p.n}"></i>`).join('') + '</span>';
  }
  const KIND_GLYPH = { ok: 'ok', rp: 'none', skp: 'skip', run: 'run', wait: 'wait', open: 'open', fail: 'fail' };
  // lbl is the label line that always follows an outcome bar: glyph + count + word per part.
  function lbl(parts) {
    return '<div class="pa-lbl">' + partsOf(parts).map(p => `<span>${p.kind === 'rp' ? `<i class="pa-g" data-st="none">${ic('reply', 12)}</i>` : glyph(KIND_GLYPH[p.kind], '')}<b>${p.n}</b> ${esc(p.word || p.kind)}</span>`).join('') + '</div>';
  }
  const tally = (parts, opts) => (total(parts) ? `<div class="pa-tally">${stack(parts, opts)}${lbl(parts)}</div>` : '');

  // seg is the Ticket pane's progress bar: one equal segment per item, each a thing to click.
  function seg(items, attr = 'data-pa-seg') {
    return '<span class="tp-seg">' + list(items).map(it => `<i class="tp-segi" data-st="${esc(stateOf(it.state))}"${it.id != null ? ` ${attr}="${esc(it.id)}"` : ''}${it.tip ? ` title="${esc(it.tip)}"` : ''}></i>`).join('') + '</span>';
  }

  // ck is the check chip: a state glyph, then the check's name; failed takes the red outline.
  const ck = (st, name, tip = '') => `<span class="pa-ck" data-st="${stateOf(st)}"${tip ? ` title="${esc(tip)}"` : ''}>${glyph(st, '')}${esc(name)}</span>`;

  // diff is the change-size bar: added solid grey, removed hatched, its width the lines over the
  // largest in the list (of), then the numbers.
  function diff(added, removed, { of = 0, width = 120, files = 0 } = {}) {
    const a = Math.max(0, +added || 0), r = Math.max(0, +removed || 0), sum = a + r;
    const w = Math.round(of > 0 ? Math.max(sum ? 6 : 0, Math.min(1, sum / of) * width) : width);
    const stat = `+${a} −${r}${files ? ` · ${files} file${files === 1 ? '' : 's'}` : ''}`;
    return `<span class="pa-diff" style="width:${w}px" role="img" aria-label="${esc(stat)}">${a ? `<i style="flex:${a}"></i>` : ''}${r ? `<i class="rm" style="flex:${r}"></i>` : ''}</span><span class="pa-stat">${esc(stat)}</span>`;
  }

  const CONV_H = 24;
  // conv is the convergence head: a column per round, at most 24px high on one scale, its count above
  // and its label below, the live one blue; then only what the columns cannot say (Rule 0.8: a fact
  // once per view): the trend's word and the change since the first round. The counts in a row are
  // the picture's label for a screen reader and its tooltip, never text beside it. A chart of many
  // rounds draws a window of them: text is then the whole run's sequence for the tooltip, and lead and
  // trail ("+33") count the rounds left and right of the window.
  function conv(rounds, { unit = 'comments', word = '', text = '', lead = '', leadTip = '', trail = '' } = {}) {
    const rs = list(rounds).map(r => ({ label: str(r.label), n: Math.max(0, +r.n || 0), live: !!r.live })), most = Math.max(1, ...rs.map(r => r.n)), ns = rs.map(r => r.n);
    const cols = rs.map(r => `<span><em>${r.n}</em><i${r.live ? ' class="run"' : ''} style="height:${r.n ? Math.max(2, Math.round(r.n / most * CONV_H)) : 0}px"></i><u>${esc(r.label)}</u></span>`).join('');
    const more = (m, tip) => (m ? `<span class="pa-conv-more"${tip ? ` title="${esc(tip)}"` : ''}>${esc(m)}</span>` : '');
    const said = convSays(ns, { word, since: rs.length ? rs[0].label : '' }), tip = text || `${ns.join(' → ')} ${unit}`;
    return `<div class="pa-conv" role="img" aria-label="${esc(tip)}" title="${esc(tip)}">${more(lead, leadTip)}${cols}${more(trail)}${said.word || said.delta ? `<div>${said.word ? `<b>${esc(said.word)}</b>` : ''}${said.delta ? `${said.word ? '<br>' : ''}${esc(said.delta)}` : ''}</div>` : ''}</div>`;
  }
  // convSays is the reading beside the columns: {word, delta}: "Converging", "−13 since R1"; the
  // delta is left out under two rounds and when nothing changed.
  function convSays(ns, { word = '', since = '' } = {}) {
    const w = word || convWord(ns), d = ns.length > 1 ? ns[ns.length - 1] - ns[0] : 0;
    return { word: w ? w[0].toUpperCase() + w.slice(1) : '', delta: d ? `${d < 0 ? '−' : '+'}${Math.abs(d)}${since ? ` since ${since}` : ''}` : '' };
  }
  // convWord names the trend of the counts: converging, growing, steady; '' under two rounds.
  function convWord(ns) {
    if (ns.length < 2) return '';
    const first = ns[0], last = ns[ns.length - 1];
    return last < first ? 'converging' : last > first ? 'growing' : 'steady';
  }

  const cell = (st, n, { sel = false } = {}) => `<span class="pa-cell${sel ? ' sel' : ''}" data-st="${st ? stateOf(st) : ''}">${st ? `${glyph(st, '')}${n == null ? '' : esc(n)}` : '<i class="dot"></i>'}</span>`;
  const spark = (inWord, parts, outWord) => `<span class="pa-spark"><span>${esc(inWord)}</span>${stack(parts, { small: true, width: '56px' })}<span>${esc(outWord)}</span></span>`;
  const cmt = n => (n ? `<span class="pa-cmt">${ic('comment', 11)}${esc(n)}</span>` : '');
  const count = (icon, n) => (n ? `<span class="pa-cmt">${ic(icon, 11)}${esc(n)}</span>` : '');

  // ---- the parts of a pane

  // head is the pane head (34): key or name, one grey chip, a state word, freshness at the right.
  // menu puts the small filled caret after the name, which then is a button (act). keyShort is the
  // key's compact form ("2 PRs"), which CB.pane.tabsFit shows before the key would be cut.
  function head({ key = '', keyShort = '', ui = false, icon = '', menu = false, act = '', chip = '', status = '', tone = '', right = '', tip = '' } = {}) {
    const inner = `${icon ? ic(icon, 13) : ''}<span class="pa-keyt"${keyShort && keyShort !== key ? ` data-s="${esc(keyShort)}"` : ''}>${esc(key)}</span>${menu ? ic('caret', 12) : ''}`;
    const k = menu || act ? `<button class="tp-key${ui ? ' ui' : ''}" data-pa="${esc(act || 'menu')}" aria-haspopup="menu" aria-expanded="false"${tip ? ` title="${esc(tip)}"` : ''}>${inner}</button>` : `<span class="tp-key${ui ? ' ui' : ''}"${tip ? ` title="${esc(tip)}"` : ''}>${inner}</span>`;
    return `<div class="tp-head">${k}${chip ? `<span class="tp-chip" title="${esc(chip)}">${esc(chip)}</span>` : ''}${status ? `<span class="tp-status" data-tone="${esc(tone)}">${esc(status)}</span>` : ''}<span class="tp-sp"></span>${right}</div>`;
  }

  // age is the head's freshness: "20s ago"; stale, grey with its age: "read 14m ago".
  const age = (words, { stale = false, tip = '' } = {}) => (words ? `<span class="pa-age${stale ? ' stale' : ''}"${tip ? ` title="${esc(tip)}"` : ''}>${stale ? 'read ' : ''}${esc(words)}</span>` : '');

  // tabs are a pane's two to four views: [{id, label, count, on, st, stTip, short, countShort}]; st
  // puts a state glyph before the label (a stage's mark: done, yours, waiting), stTip its tooltip.
  // short and countShort are the compact forms ("PRs", "1/7") CB.pane.tabsFit shows before a label
  // would be cut.
  function tabs(items, { attr = 'data-pa-tab', label = 'Views' } = {}) {
    const words = (text, short) => (short ? `<span data-s="${esc(short)}">${esc(text)}</span>` : esc(text));
    return `<div class="tp-tabs" role="tablist" aria-label="${esc(label)}">` + list(items).map(t =>
      `<button class="tp-tab" role="tab" ${attr}="${esc(t.id)}" aria-selected="${!!t.on}" tabindex="${t.on ? 0 : -1}"${t.tip ? ` title="${esc(t.tip)}"` : ''}>${t.st ? `<span class="tp-tl">${glyph(t.st, t.stTip == null ? null : t.stTip)}${words(t.label, t.short)}</span>` : words(t.label, t.short)}${t.count != null && t.count !== '' ? `<span class="tp-c">${words(String(t.count), t.countShort)}</span>` : ''}</button>`).join('') + '</div>';
  }

  // bar is the toolbar (32): one line that never wraps, filter chips left, icons right. Narrow, the
  // chips fold into one Filter menu (pane.css, pane.js); search is an icon that opens a field.
  function bar({ chips = [], search = null, right = '', attr = 'data-pa-fc' } = {}) {
    const cs = list(chips), on = cs.find(c => c.on);
    const fold = cs.length > 1 ? `<button class="pa-fc pa-fcm" data-pa="filters" aria-haspopup="menu" aria-expanded="false" title="Filter">${esc(on ? on.label : 'Filter')}${ic('caret', 12)}</button>` : '';
    const field = search ? `<span class="pa-in"><span class="pa-ic-w">${ic('search', 13)}</span><input type="search" data-pa="search-field" placeholder="${esc(search.placeholder || 'Filter')}" aria-label="${esc(search.label || search.placeholder || 'Filter')}" value="${esc(search.value || '')}" spellcheck="false" autocomplete="off"></span>`
      + `<button class="pa-ib hit" data-pa="search" title="${esc(search.placeholder || 'Filter')} (/)" aria-label="${esc(search.label || 'Filter')}">${ic('search', 13)}</button>` : '';
    return `<div class="pa-bar"${search && search.value ? ' data-search' : ''}>` + cs.map(c => `<button class="pa-fc" ${attr}="${esc(c.id)}" aria-pressed="${!!c.on}"${c.tip ? ` title="${esc(c.tip)}"` : ''}>${esc(c.label)}${c.count != null && c.count !== '' ? `<em>${esc(c.count)}</em>` : ''}</button>`).join('')
      + `${fold}<span class="tp-sp"></span>${right}${field}</div>`;
  }

  const sectionHead = (label, n = '', link = '') => `<div class="tp-h pa-h">${esc(label)}${n !== '' && n != null ? `<span class="n">${esc(n)}</span>` : ''}${link}</div>`;

  // row is the one row (26): glyph, id, one line of text, a word or counts. It opens in place: detail
  // is what shows under it while open. data is its data-* (id, …), ev its right end (html), evTone
  // the tone of that word (run, you, fail).
  function row({ id = '', st = 'open', glyph: g = null, label = '', text = '', html = '', tag = '', ev = '', evTone = '', open = false, detail = '', data = {}, tip = '', cls = '' } = {}) {
    const d = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v]));
    return `<div class="pa-row${cls ? ' ' + esc(cls) : ''}" data-st="${stateOf(st)}"${attrs({ 'data-id': id || null, ...d, 'data-open': open })}>`
      + `<button class="tp-cr" data-pa="row" aria-expanded="${!!open}"${tip ? ` title="${esc(tip)}"` : ''}>${g == null ? glyph(st) : g}${label ? `<span class="tp-id">${esc(label)}</span>` : ''}<span class="tp-tx wclip">${html || esc(text)}</span>${tagChip(tag)}${ev ? `<span class="tp-ev"${evTone ? ` data-st="${esc(evTone)}"` : ''}>${ev}</span>` : ''}</button>`
      + `${open && detail ? `<div class="tp-crx">${detail}</div>` : ''}</div>`;
  }

  // mediaRow is the row of a thing that is a picture (48): thumbs at the capture's own shape, a name
  // line and a dim line.
  function mediaRow({ thumbs = '', one = false, name = '', meta = '', comments = 0, sel = false, data = {}, cls = '', tip = '' } = {}) {
    const d = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v]));
    return `<div class="pa-mr${cls ? ' ' + esc(cls) : ''}${sel ? ' sel' : ''}" role="button" tabindex="-1"${attrs({ ...d, title: tip || null })}><span class="th${one ? ' one' : ''}">${thumbs}</span>`
      + `<span class="tt"><span class="l1"><span>${esc(name)}</span>${cmt(comments)}</span><span class="l2">${meta}</span></span></div>`;
  }

  // clip 'id' or 'path' cuts the value as wordclip.js cuts an identifier or a path (W118a)
  const kv = (k, v, { mono = false, action = '', clip = '' } = {}) => `<div class="pa-kv"><span class="k">${esc(k)}</span><span class="v${mono ? ' mono' : ''}${clip ? ` wclip wclip-${clip}` : ''}">${v}</span>${action ? `<span class="a">${action}</span>` : ''}</div>`;
  // fold is the fold line (28): the chevron only folds (closed ›, open ⌄), a bold name, a dim summary.
  const fold = (label, meta = '', { open = false, body = '', id = '', tip = '' } = {}) => `<details class="tp-fold pa-fold"${attrs({ open, 'data-fold': id || null })}><summary${tip ? ` title="${esc(tip)}"` : ''}>${ic('chevr', 13, 'tp-ic')}<b>${esc(label)}</b><span class="m">${meta}</span></summary><div class="tp-folded">${body}</div></details>`;
  const btn = (label, { key = '', quiet = false, icon = '', act = '', data = {}, tip = '', disabled = false } = {}) => {
    const d = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v]));
    return `<button class="tp-btn${quiet ? ' tp-quiet' : ''}"${attrs({ 'data-pa': act || null, ...d, title: tip || null, disabled })}>${icon ? ic(icon, 12) : ''}${esc(label)}${kbd(key)}</button>`;
  };
  // ask is the one card of a question for you, wherever it opens in place (the Ticket pane's
  // criteria, the Plan pane's outline): its head, the question (html, already safe), its answers
  // ({label, data, tip}: each a button a whole line of the card wide whose words wrap, never cut), then
  // more (the way to answer in your own words, a hint), one row.
  const ask = ({ html = '', options = [], more = '' } = {}) => {
    const opt = o => `<button class="tp-btn tp-opt hit"${attrs({ ...Object.fromEntries(Object.entries(o.data || {}).map(([k, v]) => [`data-${k}`, v])), title: o.tip || null })}>${esc(o.label)}</button>`;
    return `<div class="tp-ask"><div class="tp-qh">Question for you</div><p>${html}</p>${options.length ? `<div class="tp-opts">${options.map(opt).join('')}</div>` : ''}`
      + (more ? `<div class="tp-btns">${more}</div>` : '') + '</div>';
  };
  const iconBtn = (icon, { act = '', tip = '', size = 14, data = {} } = {}) => {
    const d = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v]));
    return `<button class="pa-ib hit"${attrs({ 'data-pa': act || null, ...d, title: tip || null, 'aria-label': tip || null })}>${ic(icon, size)}</button>`;
  };

  // crumb is a pushed view's back line (30): ‹ the list's name · the item · n of m · ‹ ›.
  function crumb({ back = 'Back', name = '', pos = '', nav = true, attr = 'data-pa' } = {}) {
    return `<div class="pa-crumb"><button class="bk" ${attr}="back" title="Back to ${esc(back)} (Esc)">${ic('chevl', 14)}${esc(back)}</button><span class="nm" title="${esc(name)}">${esc(name)}</span>${pos ? `<span class="pa-q">${esc(pos)}</span>` : ''}`
      + `${nav ? `<button class="pa-ib hit" ${attr}="prev" title="Previous (K)" aria-label="Previous">${ic('chevl', 14)}</button><button class="pa-ib hit" ${attr}="next" title="Next (J)" aria-label="Next">${ic('chevr', 14)}</button>` : ''}</div>`;
  }

  const note = (html, action = '') => `<div class="pa-note"><span class="t wclip">${html}</span>${action}</div>`;
  // err is a failure: what failed in words, the cause in mono, grey actions; the stale content stays.
  const err = ({ title = '', why = '', actions = '' } = {}) => `<div class="pa-err" role="alert"><div class="l1">${glyph('fail', '')}<b>${esc(title)}</b></div>${why ? `<div class="why">${esc(why)}</div>` : ''}${actions ? `<div class="tp-btns">${actions}</div>` : ''}</div>`;
  // empty is the empty state that teaches: a title, up to three rows (an icon or a key cap + what to
  // do), one grey button, one dim sentence.
  function empty({ title = '', rows = [], action = '', foot = '' } = {}) {
    const r = list(rows).map(x => `<div class="tr"><span class="tk">${x.key ? kbd(x.key) : ic(x.icon || 'arrow', 14)}</span><span>${esc(x.text)}</span></div>`).join('');
    return `<div class="pa-empty">${title ? `<div class="eh">${esc(title)}</div>` : ''}${r}${action ? `<div class="tp-btns">${action}</div>` : ''}${foot ? `<p class="tnote">${esc(foot)}</p>` : ''}</div>`;
  }
  // placeCell is where a row is: the file's name, which gives way when the column is short, and its
  // line, which never does ("TenantEdit.tsx:120" cuts as "TenantEd…:120").
  // The whole place is its tooltip.
  // A long name gives way in its middle: its last PLACE_TAIL characters (the extension and what is
  // just before it) stay, so "account_graph.go" is "ac…aph.go" in a short column, not "mi…"
  // (r20fable-5).
  const PLACE_TAIL = 6;
  // A passage's heading is no file: it gives way in its middle only between words, its last word kept
  // ("Build and deploy" → "Build… deploy", "Criteria › R-03" → "Crit… R-03"), and only where both
  // halves have PLACE_HALF characters or more; else it is cut at its end ("Recommendation" →
  // "Recommend…"). The head shows PLACE_HALF characters before its ellipsis (pane.css .fw).
  const PLACE_HALF = 4, PLACE_WORD = 12;
  const isFile = f => !/\s/.test(f) && /\.[A-Za-z0-9]{1,6}$/.test(f);
  // a space at a part's edge is a no-break space: a flex item's edge space is dropped
  const edge = (s, re) => esc(s).replace(re, '&nbsp;');
  const split = (h, t, cls = '') => `<span class="f${cls}"><span class="fh">${edge(h, / $/)}</span><span class="ft">${edge(t, /^ /)}</span></span>`;
  // Two files of a list that begin alike (shared, from placeSplits) give way in what they share
  // instead: "service_m365_group_site_test.go" and "service_m365_test.go" read "serv…group_site_test.go"
  // and "serv…test.go", never both "service_…est.go" (a3-64); the part that tells them apart is cut
  // from its front only where even it has no room.
  function fileCell(f, shared = 0) {
    if (f.length <= PLACE_TAIL + 2) return `<span class="f">${esc(f)}</span>`;
    if (isFile(f) && shared > PLACE_HALF && shared < f.length - PLACE_TAIL) return `<span class="f fd"><span class="fh">${esc(f.slice(0, shared))}</span><span class="ft"><span>${esc(f.slice(shared))}</span></span></span>`;
    if (isFile(f)) return split(f.slice(0, -PLACE_TAIL), f.slice(-PLACE_TAIL));
    const at = f.trimEnd().lastIndexOf(' '), head = at > 0 ? f.slice(0, at).trimEnd() : '', tail = at > 0 ? f.slice(at).trimEnd() : '';
    return head.length >= PLACE_HALF && tail.trim().length >= PLACE_HALF && tail.trim().length <= PLACE_WORD ? split(head, tail, ' fw') : `<span class="f">${esc(f)}</span>`;
  }
  const LINE_AT = /^(.*?)(:\d+(?:[-:]\d+)?)$/;
  const placeCell = (place, shared = 0) => { const m = LINE_AT.exec(str(place)), t = ` title="${esc(place)}"`; return m ? `<span class="pa-pl"${t}>${fileCell(m[1], shared)}<span class="n">${esc(m[2])}</span></span>` : `<span class="pa-pl"${t}>${fileCell(str(place), shared)}</span>`; };
  // placeSplits is, for a list's places, how much of each file's name another file of the list
  // begins with too (Map place → characters): where its cell gives way (fileCell).
  function placeSplits(places) {
    const fileOf = p => { const m = LINE_AT.exec(str(p)); return m ? m[1] : str(p); };
    // the longest prefix a name shares with any other is the one it shares with a neighbour in sort order
    const names = [...new Set(list(places).map(fileOf).filter(isFile))].sort(), most = new Map(), out = new Map();
    const common = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
    names.forEach((f, i) => most.set(f, Math.max(i ? common(f, names[i - 1]) : 0, i + 1 < names.length ? common(f, names[i + 1]) : 0)));
    for (const p of list(places)) out.set(p, most.get(fileOf(p)) || 0);
    return out;
  }
  // placeCols is the place column's width in characters for a list's places: its longest, 8 to 44;
  // 17 for none (the column's old 112px). A pane sets it as --pa-pl on the list (pane.css).
  const placeCols = places => { const ns = list(places).map(p => str(p).length); return ns.length ? Math.max(8, Math.min(44, Math.max(...ns))) : 17; };
  // ---- the one answer state (Rule 0.7): what a pane shows for what it asked the server. A pane is
  // empty only once the server answered with nothing; before any answer it is loading (the skeleton,
  // drawn after 300ms so a fast answer never flashes it), and a call that could not reach Workbench
  // is one sentence and Try again, the same in every pane, with the cause kept out of the words.
  // answerOf({answered, error, rows}) names the state: 'down', 'error', 'loading', 'empty', 'ready'.
  const LOADING_AFTER = 300;
  const unreached = e => { const m = str(e && (e.message || e)); return !!e && (e.name === 'TypeError' || e.name === 'AbortError' || /failed to fetch|networkerror|load failed|network request failed|timed? ?out|ECONNREFUSED/i.test(m)); };
  const answerOf = ({ answered = false, error = null, rows = 0 } = {}) => (error && unreached(error) ? 'down' : error ? 'error' : !answered ? 'loading' : !(+rows > 0) ? 'empty' : 'ready');
  // unreachable is the 'down' state: [data-pa="retry"] is its one action. stale says the pane keeps
  // showing what it had.
  const CONN = typeof connutil !== 'undefined' ? connutil : (typeof require !== 'undefined' ? require('./connutil.js') : null);
  const unreachable = ({ stale = false } = {}) => { const w = CONN.WORDS; return `<div class="pa-err pa-down" role="alert"><div class="l1">${glyph('fail', '')}<b>${esc(w.title)}</b></div><div class="tnote">${stale ? esc(w.detail) : 'It may be restarting.'}</div><div class="tp-btns">${btn(w.retry, { act: 'retry', tip: w.retryTip })}</div></div>`; };

  const SKELETON = [[52, 12], [44, 18], [58, 10], [36, 14]];
  // skeleton is a first load's rows; later loads keep the old content under the loading bar (data-busy).
  // kind 'dot' is the rail's: n circles in a column. late: drawn at once, it shows past LOADING_AFTER
  // (app.css ld-late), for a body that has no wait of its own to keep.
  const skeleton = (n = 4, { kind = '', late = false } = {}) => {
    const open = `<div class="pa-sks"${kind ? ` data-kind="${esc(kind)}"` : ''}${late ? ' data-late' : ''} aria-busy="true" aria-label="Loading">`;
    return kind === 'dot' ? `${open}${'<i></i>'.repeat(n)}</div>`
      : `${open}${Array.from({ length: n }, (_, i) => SKELETON[i % SKELETON.length]).map(([w, r]) => `<div class="pa-sk"><i></i><i style="width:${w}%"></i><i style="width:${r}%;margin-left:auto"></i></div>`).join('')}</div>`;
  };

  // A wait, by how long the view has asked without an answer (D-help-1): nothing until the skeleton
  // shows, the skeleton, then one "Still loading…" line under it, then that line with Try again.
  // CB.pane.waiting keeps the time and repaints at each stage; a view draws loading({rows, waited}).
  const WAIT = { skeleton: LOADING_AFTER, still: 3000, slow: 8000 };
  const waitOf = ms => (ms < WAIT.skeleton ? 'quiet' : ms < WAIT.still ? 'skeleton' : ms < WAIT.slow ? 'still' : 'slow');
  // The switch's loading bar (wsheader.js): it shows once a wait passes LOADING_AFTER and BAR.grace
  // more, so an answer landing just past LOADING_AFTER never flashes it; once shown it stays BAR.min
  // at least, then fades over BAR.fade. barAt is what it is t ms into a wait that ended at ready
  // (null: not yet): 'hidden', 'shown' or 'fading'.
  const BAR = { grace: 80, min: 300, fade: 120 };
  BAR.after = LOADING_AFTER + BAR.grace;
  function barAt(t, ready = null) {
    if (t < BAR.after || (ready != null && ready < BAR.after)) return 'hidden';
    if (ready == null) return 'shown';
    const end = Math.max(ready, BAR.after + BAR.min);
    return t < end ? 'shown' : t < end + BAR.fade ? 'fading' : 'hidden';
  }
  // A long job's line (load.js job): from JOB.clockAfter it shows the time so far ("0:42") and what is
  // usual. jobClock is that time t ms in, '' before.
  const JOB = { clockAfter: 10000 };
  const jobClock = t => (t < JOB.clockAfter ? '' : `${Math.floor(t / 60000)}:${String(Math.floor(t / 1000) % 60).padStart(2, '0')}`);
  const STILL = 'Still loading…';
  function loading({ rows = 4, waited = 0, kind = '' } = {}) {
    const stage = waitOf(+waited || 0);
    if (stage === 'quiet') return '';
    const sk = skeleton(rows, { kind });
    if (stage === 'skeleton') return sk;
    const retry = stage === 'slow' ? btn('Try again', { act: 'retry', tip: 'Asks the server again now' }) : '';
    return `${sk}<div class="pa-still" role="status">${STILL}${retry}</div>`;
  }

  // ---- the one time format (Rule 0.7): every pane says a time the same way

  // when is a moment in words: "now" under a minute, "22m ago" under an hour, "3h ago" under a day,
  // then the day and the time ("Thu 23:20") under a week, then the date ("Dec 16", with the year once
  // it is another). A moment to come reads "in 5m", "in 3h", "in 2d". whenTip is the whole of it for
  // the tooltip. t is a Date, epoch milliseconds or an ISO string; '' for none.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dateOf = t => { const d = t instanceof Date ? t : t == null || t === '' ? null : new Date(t); return d && !Number.isNaN(d.getTime()) ? d : null; };
  const two = n => String(n).padStart(2, '0');
  function when(t, now = Date.now()) {
    const d = dateOf(t), n = dateOf(now);
    if (!d || !n) return '';
    const ms = n - d, a = Math.abs(ms), min = Math.floor(a / 60000), hr = Math.floor(a / 3600000), day = Math.floor(a / 86400000);
    if (ms < 0) return min < 1 ? 'now' : min < 60 ? `in ${min}m` : hr < 24 ? `in ${hr}h` : `in ${day}d`;
    if (min < 1) return 'now';
    if (min < 60) return `${min}m ago`;
    if (hr < 24) return `${hr}h ago`;
    if (day < 7) return `${DAYS[d.getDay()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
    return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== n.getFullYear() ? ` ${d.getFullYear()}` : ''}`;
  }
  // stamp is a full time in one 24-hour form for tooltips and details: "Dec 18, 14:19", with the year
  // once it is another ("Dec 18 2025, 14:19"); clock is its time alone, "14:19"; '' for none.
  const clock = t => { const d = dateOf(t); return d ? `${two(d.getHours())}:${two(d.getMinutes())}` : ''; };
  const stamp = (t, now = Date.now()) => { const d = dateOf(t), n = dateOf(now) || new Date(); return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== n.getFullYear() ? ` ${d.getFullYear()}` : ''}, ${clock(d)}` : ''; };
  const whenTip = t => stamp(t);
  // took is a length of time in one unit, floored as a bare age is (chiputil.age): "40s", "19m",
  // "36h", then days from 48h, "2d"; '' for none.
  const took = ms => { const s = Math.floor((+ms || 0) / 1000); return !(s > 0) ? '' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 172800 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };

  // ---- the keys of the shared row (Rule 0.7)

  // rowKey is what a key does on a list of rows: next / prev (J / K and the arrows), first / last,
  // open (Enter, Space), close (Esc), action (⌘↵), prevTab / nextTab ([ ]), filter (/), menu (the
  // context-menu key, Shift+F10); '' for a key that is not the list's, and for any key in a field
  // but Esc.
  function rowKey(e, { field = false } = {}) {
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (k === 'Escape' && !mod && !e.altKey) return 'close';
    if (field) return '';
    if (k === 'Enter' && mod) return 'action';
    if (e.altKey || mod) return '';
    if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) return 'menu';
    if (e.shiftKey && k !== '?') return '';
    return { j: 'next', J: 'next', ArrowDown: 'next', k: 'prev', K: 'prev', ArrowUp: 'prev', Home: 'first', End: 'last', Enter: 'open', ' ': 'open', '[': 'prevTab', ']': 'nextTab', '/': 'filter' }[k] || '';
  }

  // move is the index a step lands on in a list of n: clamped, the first from nowhere.
  function move(n, at, how) {
    if (n <= 0) return -1;
    if (how === 'first') return 0;
    if (how === 'last') return n - 1;
    if (at < 0) return how === 'prev' ? n - 1 : 0;
    return Math.max(0, Math.min(n - 1, at + (how === 'prev' ? -1 : 1)));
  }

  // tabStep is the tab [ or ] goes to, wrapping.
  function tabStep(ids, cur, dir) {
    const all = list(ids), at = all.indexOf(cur);
    return all.length ? all[((at < 0 ? 0 : at + dir) + all.length) % all.length] : '';
  }

  // ---- pa-scale (D43, f22plan): every pane scales by one mechanism, feedback/pa-scale.md

  // TIER are the breakpoints, of a pane's own width and height (never the window's or the slot's):
  // one column to narrow, columns from cols, a third (context) column from ctx; a pane under tall is
  // low (docked bottom), and a low pane takes its columns from low already: beside the tree and a
  // right pane a laptop's bottom slot is 480 wide. pane.css's /* pa-scale */ block and each pane's
  // own stylesheet use these numbers and no other (test/paneutil.test.js reads them out of the CSS).
  const TIER = { narrow: 420, low: 480, cols: 760, ctx: 1100, tall: 420 };
  const TIERS = ['narrow', 'medium', 'short', 'wide'];
  // tierOf is a pane's tier from its own width and height: narrow (w ≤ 420), short (w ≥ 480 and under
  // 420 high: docked bottom), medium (the other widths under 760), wide (w ≥ 760, 420 high or more:
  // maximized).
  const tierOf = (w, h) => (!(+w > TIER.narrow) ? 'narrow' : +h < TIER.tall && +w >= TIER.low ? 'short' : +w < TIER.cols ? 'medium' : 'wide');
  // colsAt says whether a tier lays its detail out as a column (short, wide) instead of pushing it.
  const colsAt = tier => tier === 'short' || tier === 'wide';
  // ctxAt says whether a pane w wide gives its context a third column of its own (from 1100).
  const ctxAt = w => +w >= TIER.ctx;
  // summaries is the collapsed-line registry: summary(name, fn) registers a pane's one line (at most
  // SUMMARY_MAX chars: "2 PRs · CI 3/4"), summaryOf(name, data) answers it, '' for a pane with none,
  // with nothing to say, or whose fn throws. The strip icon's tooltip and a collapsed head read it.
  const SUMMARY_MAX = 24;
  const summaries = new Map();
  const summary = (name, fn) => { if (typeof fn === 'function') summaries.set(str(name), fn); else summaries.delete(str(name)); };
  const summaryOf = (name, data) => { const fn = summaries.get(str(name)); let s = ''; try { s = fn ? str(fn(data)).replace(/\s+/g, ' ').trim() : ''; } catch { s = ''; } return s.length > SUMMARY_MAX ? s.slice(0, SUMMARY_MAX - 1).trimEnd() + '…' : s; };
  // collapsedLine is a pane hidden to its strip icon in one line: its name, then its summary, which
  // may carry the name itself ("Plan · 4 comments"); the name alone for a pane with nothing to say.
  const collapsedLine = (title, line) => { const t = str(title).trim(), l = str(line).trim(); return !l ? t : !t || l.toLowerCase().startsWith(t.toLowerCase()) ? l : `${t} · ${l}`; };


  // ---- the shared comment row and the round line (D39, f22rounds): what Comments draws a thread
  // and a round with, for Plan, QA and PRs to draw their own threads the same way.

  // ---- a comment's one line (D-panesA-2): what its row in Comments, Rounds, Plan and the document
  // strip leads with, and its tag apart, decided here once.

  // plainLine is a line of Markdown as words: a link or image is its label, a code span what it holds
  // (as typed), the marks of emphasis and strike gone (a star between spaces is a word: "a * b"), an
  // underscore inside a name left alone (issued_at, a_file.png).
  const plainMarks = t => t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/~~/g, '').replace(/\*+(?=\S)|(?<=\S)\*+/g, '').replace(/(^|[^\w])_+(?=\S)/g, '$1').replace(/(\S)_+(?=[^\w]|$)/g, '$1');
  const plainLine = l => str(l).split(/(`[^`]*`)/).map(part => (/^`[^`]*`$/.test(part) ? part.slice(1, -1) : plainMarks(part.replace(/`/g, '')))).join('');
  // sentence starts a row's words with a capital, except where they open with a reviewer's prefix
  // ("Bot: …", shown as typed) or a name from the code (exportColumns, issued_at, rows.Err()).
  const TAG_PREFIX = /^[\w-]{1,12}:(\s|$)/;
  const CODE_NAME = /^[a-z][a-z0-9]+(?:[A-Z_]\w|\.[A-Za-z]\w|\()/;
  const sentence = v => { const t = str(v); return !t || TAG_PREFIX.test(t) || CODE_NAME.test(t) ? t : t[0].toUpperCase() + t.slice(1); };
  // A severity prefix ("Bot: Blocking", "Q:", "nit:") is not words, unless it is a tag line's start.
  const LEAD_PREFIX = /^\s*(?:[\w-]+\s*:\s*blocking\b[:.]?(?!\s*·)|blocking\s*:|(?:[\w-]+\s+)?(?:q|nit)\s*:|[\w-]+\s*:(?=\s*\n))\s*/i;
  // A tag line is a category on a line of its own over the words ("Bot: Disagreement · rules"). Only
  // "·" separates a tag (D-panesA-1).
  const TAG_LINE = /^(?:[\w-]{1,12}:\s+)?([A-Z][\w-]*(?: [\w-]+){0,2}\s*·\s*\S.{0,78})$/;
  // unprefixed is a comment's body without its writer's prefix on its tag line ("sAI: Disagreement ·
  // product" → "Disagreement · product"): its card names who wrote it, as the row's chip does.
  const unprefixed = body => { const t = str(body), m = /^(\s*)([\w-]{1,12}:\s+)(.*)/.exec(t); return m && TAG_LINE.test(m[3].split('\n')[0].trim()) ? m[1] + t.slice(m[1].length + m[2].length) : t; };
  const FENCE = /^(`{3,}|~{3,})/, RULE = /^(?:\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?|(?:\*\s*){3,}|(?:_\s*){3,})$/, HEAD = /^#{1,6}\s+(.*?)(?:\s+#+)?$/, CELLS = /^\|.*\|$/, ITEM = /^(?:[-*+]|\d+[.)])\s+(.*)$/;
  const LEAD_MAX = 200;
  // leadLine is a comment's one line: {text, raw, tag}. The words are the first paragraph after the
  // tag line (its lines joined, a list item or a table row each one of its own); with none, the first
  // heading's; with neither, the first fenced block's (a body that is only code: its first line, a
  // suggestion's as the change it suggests, "Code suggestion" for an empty one), never the tag alone.
  // raw is them as typed, text with a capital (sentence; a line of code as typed), tag the category or ''.
  function leadLine(body) {
    const blocks = [], heads = [];
    let cur = null, fence = false, code = null; // code: the first fenced block, {lang, line}
    const close = () => { if (cur) blocks.push(cur); cur = null; };
    for (const line of str(body).replace(LEAD_PREFIX, '').split('\n')) {
      const t = line.trim();
      if (FENCE.test(t)) { fence = !fence; close(); if (fence && !code) code = { lang: t.replace(FENCE, '').trim().toLowerCase(), line: '' }; continue; }
      if (fence) { if (code && !code.line && t) code.line = t; continue; }
      const q = t.replace(/^(?:>\s?)+/, '').trim();
      if (!q || RULE.test(q)) { close(); continue; }
      const h = HEAD.exec(q);
      if (h) { close(); const w = plainLine(h[1]).trim(); if (w) heads.push(w); continue; }
      if (CELLS.test(q)) { close(); blocks.push({ kind: 'row', lines: [q.slice(1, -1).split('|').map(c => plainLine(c).trim()).filter(Boolean).join(' · ')] }); continue; }
      const li = ITEM.exec(q);
      if (li) { close(); const w = plainLine(li[1]).trim(); if (w) blocks.push({ kind: 'item', lines: [w] }); continue; }
      const w = plainLine(q).trim();
      if (!w) continue;
      if (!cur) cur = { kind: 'para', lines: [] };
      cur.lines.push(w);
    }
    close();
    const first = blocks[0], words = b => (b ? b.lines.join(' ') : '');
    let tag = '', raw = '';
    const fenced = !code ? '' : code.lang.startsWith('suggestion') ? (code.line ? `Suggested change: ${code.line}` : 'Suggests removing these lines') : code.line || 'Code suggestion';
    // a tag line over nothing but a heading or a fenced block takes its words from them
    const alone = first && first.kind === 'para' && first.lines.length === 1 && blocks.length === 1 && (heads.length || code);
    if (first && first.kind === 'para' && (first.lines.length > 1 || blocks.length > 1 || alone) && !/[.?!]$/.test(first.lines[0])) {
      const m = TAG_LINE.exec(first.lines[0]);
      if (m) { tag = m[1].replace(/\s*·\s*/g, ' · '); raw = first.lines.length > 1 ? first.lines.slice(1).join(' ') : blocks.length > 1 ? words(blocks[1]) : heads[0] || fenced; }
    }
    if (!tag) raw = first ? words(first) : heads[0] || fenced;
    const asCode = raw === fenced && code && code.line && !code.lang.startsWith('suggestion');
    if (raw.length > LEAD_MAX) raw = raw.slice(0, LEAD_MAX - 1).trimEnd() + '…';
    return { text: asCode ? raw : sentence(raw), raw, tag };
  }
  // tagChip is a comment's tag as a small chip after its words: the category bold, the rest dim (gone
  // in a narrow pane), the whole tag its tooltip.
  // TAG_KINDS colour a tag by its category's first word: its dot shows the kind even where the chip
  // has no room for its words (pane.js fitTags). Any other category is plain.
  // Only a blocker is coloured (red, it stops the change); every other kind is grey, as colour means
  // the same app-wide: yellow waits, blue is the agent at work, green is done (Z6-19).
  const TAG_KINDS = { blocking: 'fail', blocker: 'fail', bug: 'fail', disagreement: 'skp', concern: 'skp', risk: 'skp', question: 'skp', q: 'skp', praise: 'skp', nit: 'skp', fyi: 'skp', style: 'skp' };
  const tagKind = category => TAG_KINDS[(/[a-z]+/i.exec(str(category)) || [''])[0].toLowerCase()] || 'open';
  function tagChip(tag) {
    const t = str(tag).trim(), at = t.indexOf(' · ');
    if (!t) return '';
    const category = at < 0 ? t : t.slice(0, at);
    return `<span class="pa-tag" data-k="${tagKind(category)}" title="${esc(t)}" role="img" aria-label="${esc(t)}"><i class="pa-tag-dot"></i><b>${esc(category)}</b>${at < 0 ? '' : `<span class="r">${esc(t.slice(at))}</span>`}</span>`;
  }

  // avatar is who wrote a thing, 16px: the bot for an agent, else initials.
  // GH_MARK is GitHub's mark, filled with the text's colour: a row from GitHub shows it with its author.
  const GH_MARK = '<svg class="pa-gh" width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
  // avatar is whose a row is: the bot for an agent's, "gh:<login>" GitHub's mark and the reviewer.
  const avatar = who => (who === 'bot' ? `<span class="pa-av bot" title="An agent's">${ic('bot', 11)}</span>`
    : str(who).startsWith('gh:') ? `<span class="pa-av pa-av-gh" title="${esc(str(who).slice(3))} on GitHub">${GH_MARK}<span class="pa-avn">${esc(str(who).slice(3))}</span></span>`
      : who ? `<span class="pa-av">${esc(who)}</span>` : '');
  // commentRow is a comment as one row (26) that opens in place: state glyph, where it is (mono),
  // its lead line (leadLine's text, cut where a word ends: wclip, its pane watched, w123c), its tag
  // as a chip, the bot's avatar on an agent's, one state word, and the row's ⋯ (the same menu as a
  // right click, pane.js). out is a draft left out of its round (dim, struck).
  function commentRow({ id = '', st = 'open', glyph: g = null, place = '', shared = 0, text = '', tag = '', who = '', word = '', tone = '', open = false, detail = '', out = false, menu = true, data = {}, tip = '' } = {}) {
    const d = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, v]));
    return `<div class="pa-row pa-cr${out ? ' out' : ''}" data-st="${stateOf(st)}"${attrs({ 'data-id': id || null, ...d, 'data-open': open })}>`
      + `<button class="tp-cr" data-pa="row" aria-expanded="${!!open}"${tip ? ` title="${esc(tip)}"` : ''}>${g == null ? glyph(st) : g}${placeCell(place, shared)}<span class="tp-tx wclip">${esc(text)}</span>${tagChip(tag)}${avatar(who)}${word ? `<span class="tp-ev"${tone ? ` data-st="${esc(tone)}"` : ''}>${esc(word)}</span>` : ''}</button>`
      + `${menu ? `<button class="pa-ib pa-more hit" data-pa="more" tabindex="-1" aria-haspopup="menu" aria-expanded="false" title="More (or right-click)" aria-label="More">${ic('more', 14)}</button>` : ''}`
      + `${open && detail ? `<div class="tp-crx">${detail}</div>` : ''}</div>`;
  }
  // codeLine is the line a comment is on: its number and one mono line.
  const codeLine = (ln, code) => (code ? `<div class="pa-snb">${ln ? `<span class="ln">${esc(ln)}</span>` : ''}<code>${esc(code)}</code></div>` : '');
  // replyBox is the one-line reply of an open row: a button showing its key until picked, then a field.
  const replyBox = ({ placeholder = 'Reply…', key = 'R', editing = false } = {}) => (editing
    ? `<div class="pa-rbox on"><textarea data-pa="reply-field" rows="2" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" spellcheck="true"></textarea><span class="pa-q">${kbd('⌘↵')} adds it · ${kbd('Esc')}</span></div>`
    : `<button class="pa-rbox" data-pa="reply">${esc(placeholder)}${kbd(key)}</button>`);
  // foldLine is the round line (28): the chevron only folds, then the round's glyph, its name, a dim
  // summary and at the right its small outcome bar or a hint. The summary, under a watched pane, is
  // cut where a word ends, or gives way where not even its first word fits ("sent…", never "sent Th…"
  // or "s…": wclip wclip-gone, w123d); tip, the line's tooltip, then still has its words. dim is an
  // older round's. keys is the shortcut the hint names, as aria-keyshortcuts takes it, for a screen
  // reader.
  function foldLine({ id = '', st = '', label = '', meta = '', right = '', open = false, body = '', dim = false, keys = '', tip = '' } = {}) {
    return `<details class="tp-fold pa-fold pa-rf${dim ? ' dim' : ''}"${attrs({ open, 'data-fold': id || null })}><summary${keys ? ` aria-keyshortcuts="${esc(keys)}"` : ''}${tip ? ` title="${esc(tip)}"` : ''}>${ic('chevr', 12, 'tp-ic')}${st ? glyph(st) : ''}<b>${esc(label)}</b><span class="m wclip wclip-gone"${meta ? ` title="${esc(meta)}"` : ''}>${esc(meta)}</span><span class="pa-sp"></span>${right}</summary>`
      + `<div class="pa-rfb">${body}</div></details>`;
  }

  // ---- pa-drill (D42, f22rounds): a list whose rows push one detail view inside the pane. Shared by
  // Rounds (round → its detail), and for PRs (PR → threads and checks), Stacks (group → files) and
  // QA (capture → viewer) to adopt. The behaviour is pane.js's CB.pane.drill; these are its pure
  // parts: the layout a width takes (drillMode), the item before and after (drillStep, drillPos),
  // the state it keeps (drillReduce), its back line (drillCrumb), its view chips (drillChips) and the
  // small convergence with one column lit (convMini).

  // drillMode is how a detail shows in a pane w by h: beside the list where the tier has columns
  // (short: docked bottom, wide: maximized), pushed over it under a back line otherwise.
  const drillMode = (w, h) => (colsAt(tierOf(w, h == null ? TIER.tall : h)) ? 'split' : 'push');
  // drillStep is the item dir (-1 before, 1 after) from cur in ids; '' at either end: ← → never wrap.
  function drillStep(ids, cur, dir) {
    const all = list(ids), at = all.indexOf(cur), to = at + (dir < 0 ? -1 : 1);
    return at < 0 || to < 0 || to >= all.length ? '' : all[to];
  }
  // drillPos is an item's place for the back line: "2 of 3", and whether one is before and after it.
  function drillPos(ids, cur) {
    const all = list(ids), at = all.indexOf(cur);
    return at < 0 ? null : { at: at + 1, n: all.length, prev: at > 0, next: at < all.length - 1, text: `${at + 1} of ${all.length}` };
  }
  // drillReduce is a drill's state: the item open ('' none), whether it opened itself (auto: a split
  // shows one without being asked, and narrowing closes that one), the list's scroll and cursor to
  // restore on back, and per item its view chip and scroll (memo). Actions: open {id, scroll, auto,
  // view}, step {id} (keeps the view chip), view {view}, scroll {scroll}, close, items {ids} (an open
  // item that is gone closes), mode {mode}.
  const DRILL0 = Object.freeze({ open: '', auto: false, mode: 'push', list: Object.freeze({ scroll: 0, cursor: '' }), memo: Object.freeze({}) });
  function drillReduce(s = DRILL0, a = {}) {
    const memo = (id, patch) => ({ ...s.memo, [id]: { view: '', scroll: 0, ...s.memo[id], ...patch } });
    switch (a.type) {
      case 'open': {
        if (!a.id) return s;
        const fresh = !s.open, m = s.memo[a.id] || {};
        return { ...s, open: a.id, auto: !!a.auto, list: fresh ? { scroll: +a.scroll || 0, cursor: a.id } : { ...s.list, cursor: a.id }, memo: memo(a.id, { view: a.view || m.view || '' }) };
      }
      case 'step': {
        if (!a.id || !s.open || a.id === s.open) return s;
        const view = (s.memo[s.open] || {}).view || '';
        return { ...s, open: a.id, auto: false, list: { ...s.list, cursor: a.id }, memo: memo(a.id, view ? { view } : {}) };
      }
      case 'view': return s.open && a.view ? { ...s, auto: false, memo: memo(s.open, { view: a.view, scroll: 0 }) } : s;
      case 'scroll': return s.open ? { ...s, memo: memo(s.open, { scroll: +a.scroll || 0 }) } : s;
      case 'close': return s.open ? { ...s, open: '', auto: false } : s;
      case 'items': return s.open && !list(a.ids).includes(s.open) ? { ...s, open: '', auto: false } : s;
      case 'mode': return a.mode === s.mode || !['push', 'split'].includes(a.mode) ? s : { ...s, mode: a.mode };
      default: return s;
    }
  }
  // drillCrumb is a pushed detail's back line (pa-crumb, 30): ‹ and where it came from · the item's
  // glyph and name · "2 of 3" · ‹ › for the one before and after (← →), off at the ends.
  function drillCrumb({ back = 'Back', glyph: g = '', name = '', extra = '', pos = null } = {}) {
    const nav = (act, icon, on, tip) => `<button class="pa-ib hit" data-pa-drill="${act}" title="${esc(tip)}" aria-label="${esc(tip)}"${on ? '' : ' disabled'}>${ic(icon, 14)}</button>`;
    return `<div class="pa-crumb"><button class="bk" data-pa-drill="back" title="Back to ${esc(back)} (Esc)">${ic('chevl', 13)}${esc(back)}</button>${g}<span class="nm" title="${esc(name)}">${esc(name)}</span>${extra}`
      + `${pos ? `<span class="pa-q">${esc(pos.text)}</span>${nav('prev', 'chevl', pos.prev, 'The one before (←)')}${nav('next', 'chevr', pos.next, 'The one after (→)')}` : ''}</div>`;
  }
  // drillChips are a detail's views as the toolbar's chips (pa-bar + pa-fc): [{id, label, count, st,
  // on}]; st puts a state glyph before the name (a failing check).
  function drillChips(items, right = '') {
    return '<div class="pa-bar pa-drill-bar">' + list(items).map(c => `<button class="pa-fc" data-pa-dv="${esc(c.id)}" aria-pressed="${!!c.on}">${c.st ? glyph(c.st, '') : ''}${esc(c.label)}${c.count != null && c.count !== '' ? `<em>${esc(c.count)}</em>` : ''}</button>`).join('')
      + `<span class="pa-sp"></span>${right}</div>`;
  }
  const CONV_MINI_H = 20;
  // convMini is the convergence small, one column lit: where an item sits among the rest. cols:
  // [{label, n, st, cur}], oldest first.
  function convMini(cols) {
    const cs = list(cols).map(c => ({ label: str(c.label), n: Math.max(0, +c.n || 0), st: str(c.st), cur: !!c.cur })), most = Math.max(1, ...cs.map(c => c.n));
    return '<span class="pa-conv pa-conv-mini" role="img" aria-label="' + esc(cs.map(c => `${c.label}: ${c.n}`).join(', ')) + '">'
      + cs.map(c => `<span${c.cur ? ' class="cur"' : ''}><em>${c.n}</em><i${c.st ? ` class="${esc(c.st)}"` : ''} style="height:${c.n ? Math.max(2, Math.round(c.n / most * CONV_MINI_H)) : 0}px"></i><u>${esc(c.label)}</u></span>`).join('') + '</span>';
  }


  return { stamp, clock, esc, ic, kbd, ICONS, STATES, STATE_WORDS, KINDS, glyph, num, stack, lbl, tally, total, seg, ck, diff, conv, convSays, convWord, cell, spark, cmt, count, head, age, tabs, bar, sectionHead, row, mediaRow, kv, fold, btn, ask, iconBtn, crumb, note, err, empty, skeleton, LOADING_AFTER, WAIT, waitOf, loading, unreached, answerOf, unreachable, when, whenTip, took, rowKey, move, tabStep, TIER, TIERS, tierOf, colsAt, ctxAt, SUMMARY_MAX, summary, summaryOf, collapsedLine, drillMode, drillStep, drillPos, drillReduce, drillCrumb, drillChips, convMini, avatar, commentRow, codeLine, replyBox, foldLine, leadLine, plainLine, sentence, tagChip, tagKind, placeCols, placeSplits, unprefixed, BAR, barAt, JOB, jobClock };
})();

if (typeof module !== 'undefined') module.exports = paneutil;
