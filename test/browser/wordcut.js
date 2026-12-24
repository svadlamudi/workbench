'use strict';
// wordcut.js: the guard of W117 K5's ruling, a cut lands where a word ends, never inside one. Chrome
// draws text-overflow: ellipsis, and a line clamp's on its last line, after the last letter whose
// right edge leaves room for the "…";
// WORDCUT.shown(el) is what an element so cut shows (its words up to there, and "…"), '' for one not
// cut or gone (W119f), and WORDCUT.mid(root) lists what root and each element under it, cut inside a word or with a
// space or a word's punctuation left before its "…" (W119e), shows. A cut before a space, after a
// hyphen or a slash, or before the punctuation ending a word, ends a word; a first word
// wider than its box, with no end to cut at, is not counted. WORDCUT.fill(root, el, words) reads how a
// name or title cuts words too long for it, its own put back.
(() => {
  // dotsWidth is the width of an ellipsis in cs's font, drawn in a hidden span of the page's own (a
  // canvas resolves a system font such as -apple-system to another one)
  const DOTS = new Map();
  let probe = null;
  function dotsWidth(cs) {
    const font = [cs.fontStyle, cs.fontVariant, cs.fontWeight, cs.fontStretch, cs.fontSize, cs.fontFamily, cs.letterSpacing].join('|');
    if (DOTS.has(font)) return DOTS.get(font);
    if (!probe) { probe = document.createElement('span'); probe.setAttribute('aria-hidden', 'true'); probe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre'; probe.textContent = '\u2026'; }
    if (!probe.isConnected) document.body.append(probe);
    Object.assign(probe.style, { fontStyle: cs.fontStyle, fontVariant: cs.fontVariant, fontWeight: cs.fontWeight, fontStretch: cs.fontStretch, fontSize: cs.fontSize, fontFamily: cs.fontFamily, letterSpacing: cs.letterSpacing });
    const w = probe.getBoundingClientRect().width;
    DOTS.set(font, w);
    return w;
  }
  const SPACE = /\s/, AFTER = /[-/]/, ID_AFTER = /[./\-+_:@]/, TRAIL = /[,;:·.!?]/;
  function shown(el) {
    const cs = getComputedStyle(el), lines = parseInt(cs.webkitLineClamp, 10) || 0;
    // a row that gave way (wordclip's data-wclip="gone", W119d) draws nothing, so shows no cut
    if (!el.getClientRects().length || el.dataset.wclip === 'gone') return '';
    // a line overflows by a fraction of a pixel as surely as by one: scrollWidth, rounded, misses it
    if (lines ? el.scrollHeight <= el.clientHeight + 0.5 : cs.textOverflow !== 'ellipsis') return '';
    // the content box unrounded, from the computed width (clientWidth rounds, and a box whose words fit
    // exactly in 44.08px would read as cut in 44), on screen: times the scale a transform puts on it,
    // as the letters' rects and the "…" are
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    const bl = parseFloat(cs.borderLeftWidth) || 0, br = parseFloat(cs.borderRightWidth) || 0, w = parseFloat(cs.width);
    const border = !Number.isFinite(w) ? el.offsetWidth : cs.boxSizing === 'border-box' ? w : w + padL + padR + bl + br;
    const r = el.getBoundingClientRect(), sx = border > 0 && r.width > 0 ? r.width / border : 1, dots = dotsWidth(cs) * sx;
    // a float on a one-line row's right (its ::before: wordclip's room) shortens its line, and Chrome's
    // "…" ends before it; a clamp's float is shaped to its last line, which wraps short of it
    const before = lines ? null : getComputedStyle(el, '::before'), aside = before && before.content !== 'none' && before.float === 'right' ? parseFloat(before.width) || 0 : 0;
    const left = r.left + (bl + padL) * sx, right = left + (border - bl - br - padL - padR - aside) * sx;
    const range = document.createRange(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), tops = [];
    let text = '', cut = 0, from = 0;
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      for (let i = 1; i <= n.data.length; i++) {
        range.setStart(n, i - 1); range.setEnd(n, i);
        const b = range.getBoundingClientRect(), top = Math.round(b.top);
        // a clamp is cut on its last line: the letters of the lines before it are drawn whole
        if (lines && !tops.includes(top)) { tops.push(top); if (tops.length === lines) from = text.length + i - 1; }
        if (lines && tops.length !== lines) continue;
        if (b.right + dots <= right + 0.01) cut = text.length + i;
      }
      text += n.data;
    }
    if (!lines && (!text || range.getBoundingClientRect().right <= right + 0.01)) return '';
    // a clamp's last line wraps at a space, which hangs past its end, not drawn: its "…" follows the word
    while (lines && cut > from && SPACE.test(text[cut - 1])) cut--;
    // a path that gave up its middle (wclip-path, W118a) and still runs past its box shows "…/" and its
    // last folder cut by CSS: that folder is its first word
    if (!lines && el.classList.contains('wclip-path') && text.startsWith('\u2026/')) from = 2;
    return { text, cut, from, id: el.classList.contains('wclip-id'), words: `${text.slice(0, cut)}\u2026` };
  }
  // a first word wider than its box (or than a clamp's last line) has no end to cut at, the one cut
  // inside a word that is allowed; an identifier's (wclip-id, W118a) tokens end after . / - + _ : @ too
  // a cut before the punctuation ending a word (one followed by a space, or an identifier's separator)
  // ends a word: its "…" stands in for it
  const beforeTrail = (text, cut, id) => { let j = cut; while (j < text.length && TRAIL.test(text[j])) j++; return j > cut && (j === text.length || SPACE.test(text[j]) || (id && ID_AFTER.test(text[j - 1]))); };
  const midWord = ({ text, cut, from, id }) => cut > 0 && cut < text.length && !SPACE.test(text[cut - 1]) && !SPACE.test(text[cut]) && !(id ? ID_AFTER : AFTER).test(text[cut - 1]) && !beforeTrail(text, cut, id)
    && (id ? /[\s./\-+_:@]/ : /[\s/-]/).test(text.slice(from, cut));
  // dangling is a cut that leaves a space or a word's punctuation before its "…" ("the …", "end.…",
  // W119e): the "…" follows a word, a hyphen or slash it ends after the only mark kept
  const dangling = ({ text, cut }) => cut > 0 && cut < text.length && (SPACE.test(text[cut - 1]) || TRAIL.test(text[cut - 1]));
  const mid = root => [root, ...root.querySelectorAll('*')].map(shown).filter(s => s && (midWord(s) || dangling(s))).map(s => s.words);
  // fill puts words too long for it in el, a name or title under root (the root wordclip watches), waits
  // until wordclip has fitted root as it now is, reads it, and puts el's own words back: whether el
  // is fitted (class wclip), what of it is cut inside a word, and whether it is cut at all
  async function fill(root, el, words) {
    if (!el) return { wclip: false, mid: ['no element'], cut: false };
    const was = [...el.childNodes], t0 = performance.now();
    el.textContent = words;
    // settled is true at once of a root with no row of class wclip: the next frames have fitted the rest
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    while (window.wordclip && !wordclip.settled(root)) {
      if (performance.now() - t0 > 4000) { el.replaceChildren(...was); return { wclip: el.classList.contains('wclip'), mid: ['a wait for wordclip timed out'], cut: false }; }
      await new Promise(r => setTimeout(r, 16));
    }
    const got = { wclip: el.classList.contains('wclip'), mid: mid(el), cut: !!shown(el) };
    el.replaceChildren(...was);
    return got;
  }
  window.WORDCUT = { shown: el => (s => (s ? s.words : ''))(shown(el)), mid, fill };
})();
