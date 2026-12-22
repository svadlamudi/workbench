// lens.js: the accessibility lenses (D50), run in the page by lens.html (lenscases.js) and by a full
// audit's driver. window.__lens.contrast(), .motion(), .targets() and .names() return findings,
// grouped by the CSS rule they come from where one does, so a finding names its source. contrast is
// WCAG 1.4.3 and 1.4.11 (text 4.5:1, large text 3:1, icons 3:1; raw is the ratio without the
// element's own opacity; a disabled control is skipped, WCAG exempts it; a control shown only on
// hover or focus is measured at the opacity its :hover/:focus rule gives it, and one no rule shows is
// skipped and listed); motion is what still moves with reduced motion asked for (G-23); targets is
// WCAG 2.5.8 (24x24, or a 24px circle that reaches no other target); names is a control with no
// accessible name (WCAG 4.1.2).
(() => {
  const SKIP = '.monaco-editor, .xterm, .monaco-aria-container';
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
  // shownOf is the opacity a :hover or :focus rule gives x (the most of them), or null when none does:
  // the rule's selector, those pseudo-classes left out, matches x
  const REVEAL = /:(hover|focus-visible|focus-within|focus)(?![\w-])/g, REVEALS = new RegExp(REVEAL.source);
  const shownOf = x => {
    let best = null;
    for (const { r, media } of rules()) {
      if (!live(media) || !r.style.opacity || !REVEALS.test(r.selectorText)) continue;
      for (const one of r.selectorText.split(/,(?![^(]*\))/)) {
        if (!REVEALS.test(one) || /::/.test(one)) continue;
        const bare = one.replace(REVEAL, '').trim() || '*';
        let m = false; try { m = x.matches(bare); } catch {}
        const v = parseFloat(r.style.opacity);
        if (m && v > 0 && (best == null || v > best)) best = v;
      }
    }
    return best;
  };
  // opacityOf is e's opacity with its ancestors': {o, shown} where shown is true when an opacity of 0
  // was taken at its :hover/:focus value; o is 0 when nothing shows it
  const opacityOf = e => {
    let o = 1, shown = false;
    for (let x = e; x && x.nodeType === 1; x = x.parentElement) {
      let v = parseFloat(getComputedStyle(x).opacity);
      if (v === 0) { const w = shownOf(x); if (w != null) { v = w; shown = true; } }
      o *= v;
    }
    return { o, shown };
  };
  const DISABLED = ':disabled, [aria-disabled="true"]';
  const desc = e => { const c = typeof e.className === 'string' ? e.className : (e.className && e.className.baseVal) || ''; return (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (c.trim() ? '.' + c.trim().split(/\s+/).slice(0, 2).join('.') : '')).slice(0, 70); };

  // rules: every style rule of the page's own sheets, flattened out of @media/@supports/@layer,
  // with the media it sits under, in cascade order.
  let RULES = null;
  const rules = () => {
    if (RULES) return RULES;
    RULES = [];
    const walk = (list, href, media) => { for (const r of list) {
      if (r.selectorText !== undefined && r.style) RULES.push({ r, href, media });
      else if (r.cssRules) walk(r.cssRules, href, r.media ? (media ? media + ' and ' : '') + r.media.mediaText : (r.conditionText ? (media ? media + ' and ' : '') + r.conditionText : media));
    } };
    for (const s of document.styleSheets) { let list; try { list = s.cssRules; } catch { continue; } if (!s.href || /vendor|monaco|xterm/.test(s.href)) continue; walk(list, s.href.split('/').pop(), ''); }
    return RULES;
  };
  const spec = sel => { const s = sel.replace(/:not\(([^)]*)\)|:is\(([^)]*)\)|:where\([^)]*\)/g, ' $1$2 '); return [(s.match(/#[\w-]+/g) || []).length, (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length, (s.match(/(^|[\s>+~(])[a-z][\w-]*/gi) || []).length]; };
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const live = m => !m || matchMedia(m).matches;
  // origin is the winning rule that sets one of props on e (or the nearest ancestor that has one
  // when inherit): {sel, file, value, at} with at the element the rule matched.
  const MEMO = new Map();
  function origin(e, props, inherit = true, pseudo = '') {
    const mk = desc(e) + '|' + (e.parentElement ? desc(e.parentElement) : '') + '|' + props.join() + '|' + inherit + '|' + pseudo;
    if (!MEMO.has(mk)) MEMO.set(mk, origin0(e, props, inherit, pseudo));
    return MEMO.get(mk);
  }
  function origin0(e, props, inherit = true, pseudo = '') {
    for (let n = e; n && n.nodeType === 1; n = inherit ? n.parentElement : null) {
      let best = null, bs = null, bi = -1;
      rules().forEach(({ r, href, media }, i) => {
        if (!live(media)) return;
        const v = props.map(p => r.style.getPropertyValue(p)).find(Boolean); if (!v) return;
        for (const one of r.selectorText.split(/,(?![^(]*\))/)) {
          const sel = one.trim(); const want = pseudo && sel.includes('::' + pseudo.replace(/^:+/, '')) ? sel.replace(/::?[\w-]+$/, '') : (pseudo ? null : sel);
          if (!want || /::/.test(want)) continue;
          let m = false; try { m = n.matches(want); } catch {} if (!m) continue;
          const imp = props.some(p => r.style.getPropertyPriority(p) === 'important') ? 1 : 0;
          const s = [imp, ...spec(sel)];
          if (!bs || cmp(s, bs) > 0 || (cmp(s, bs) === 0 && i > bi)) { best = { sel, file: href, value: v.trim(), media: media || '' }; bs = s; bi = i; }
        }
      });
      if (best) return { ...best, at: n === e ? '' : desc(n) };
      if (!inherit) break;
    }
    return { sel: '(user agent)', file: '', value: '', at: '' };
  }

  const parse = c => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[, /]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  const pageBg = () => parse(getComputedStyle(document.body).backgroundColor) || parse(getComputedStyle(document.documentElement).backgroundColor) || { r: 33, g: 33, b: 33, a: 1 };
  function bgOf(e) {
    const stack = []; let src = null;
    for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { stack.push(c); if (!src) src = n; if (c.a >= 1) break; } }
    let bg = pageBg(); for (const c of stack.reverse()) bg = over(c, bg); return { bg, el: src };
  }
  // tokens maps a colour (#RRGGBB) to the custom properties of :root/html that hold it.
  let TOKENS = null;
  const tokens = () => {
    if (TOKENS) return TOKENS; TOKENS = {};
    const names = new Set(); for (const { r } of rules()) if (/^(:root|html)/.test(r.selectorText)) for (const p of r.style) if (p.startsWith('--')) names.add(p);
    const probe = document.createElement('i'); document.body.appendChild(probe);
    for (const n of names) { probe.style.color = ''; probe.style.color = `var(${n})`; const c = parse(getComputedStyle(probe).color); if (c && getComputedStyle(document.documentElement).getPropertyValue(n).trim()) (TOKENS[hex(c)] = TOKENS[hex(c)] || []).push(n); }
    probe.remove(); return TOKENS;
  };

  // contrast: text under 4.5:1 (3:1 when large: 24px, or 18.66px bold), icons under 3:1.
  function contrast(root = document.body) {
    const out = {}, hidden = {}; let texts = 0, icons = 0, disabled = 0;
    // seen is whether e is measured: not when disabled, nor when nothing shows it (hidden lists it)
    const seen = (e, op) => {
      if (e.closest(DISABLED)) { disabled++; return false; }
      if (op.o === 0) { const d = desc(e); hidden[d] = (hidden[d] || 0) + 1; return false; }
      return true;
    };
    const add = (kind, e, fg, bg, need, sample, prop, raw = fg, shown = false) => {
      const r = ratio(fg, bg); if (r >= need) return;
      const o = origin(e, prop === 'color' ? ['color'] : [prop, 'color']);
      const b = bgOf(e); const ob = b.el ? origin(b.el, ['background-color', 'background'], false) : { sel: '(page)', file: '', value: '' };
      const k = kind + '|' + o.file + '|' + o.sel + '|' + hex(fg) + '|' + hex(bg);
      if (!out[k]) out[k] = { kind, ratio: +r.toFixed(2), need, fg: hex(fg), bg: hex(bg), fgTokens: tokens()[hex(fg)] || [], bgTokens: tokens()[hex(bg)] || [], rule: o, bgRule: ob, el: desc(e), sample: sample.slice(0, 40), size: parseFloat(getComputedStyle(e).fontSize), shown, raw: +ratio(raw, bg).toFixed(2), n: 0 };
      out[k].n++; if (r < out[k].ratio) out[k].ratio = +r.toFixed(2);
    };
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const s = t.textContent.trim(); if (s.length < 1 || !/[\p{L}\p{N}]/u.test(s)) continue;
      const e = t.parentElement; if (!e || e.closest(SKIP) || e.closest('svg') || !vis(e)) continue;
      const cs = getComputedStyle(e); const fg0 = parse(cs.color); if (!fg0) continue;
      const op = opacityOf(e); if (!seen(e, op)) continue;
      const { bg } = bgOf(e); const fg = over({ ...fg0, a: fg0.a * op.o }, bg);
      const px = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
      texts++; add('text', e, fg, bg, px >= 24 || (bold && px >= 18.66) ? 3 : 4.5, s, 'color', over(fg0, bg), op.shown);
    }
    for (const svg of root.querySelectorAll('svg')) {
      if (svg.closest(SKIP) || !vis(svg)) continue; const r = svg.getBoundingClientRect(); if (r.width > 64 || r.height > 64) continue;
      const shape = svg.querySelector('path, circle, rect, line, polyline, polygon, use') || svg; const cs = getComputedStyle(shape);
      const paint = cs.stroke && cs.stroke !== 'none' && parse(cs.stroke) ? cs.stroke : cs.fill;
      const fg0 = parse(paint); if (!fg0 || fg0.a === 0) continue;
      const op = opacityOf(shape); if (!seen(svg, op)) continue;
      const { bg } = bgOf(svg); const fg = over({ ...fg0, a: fg0.a * op.o * (parseFloat(cs.strokeOpacity || 1)) }, bg);
      icons++; add('icon', shape, fg, bg, 3, (svg.closest('[aria-label],[title]') || svg).getAttribute('aria-label') || (svg.closest('[title]') || svg).getAttribute('title') || desc(svg.parentElement), cs.stroke !== 'none' ? 'stroke' : 'fill', over(fg0, bg), op.shown);
    }
    return { texts, icons, disabled, hidden: Object.entries(hidden).map(([el, n]) => ({ el, n, note: 'opacity 0 and no :hover/:focus rule shows it: not measured' })), findings: Object.values(out).sort((a, b) => a.ratio - b.ratio) };
  }

  // motion: with reduced motion asked for, every element whose transition or animation still lasts
  // over 0.01s, and the rule that gives it, plus the animations running now.
  const secs = v => Math.max(0, ...String(v || '0s').split(',').map(x => (x.trim().endsWith('ms') ? parseFloat(x) / 1000 : parseFloat(x)) || 0));
  function motion(root = document.body) {
    const out = {};
    const add = (e, pseudo) => {
      const cs = getComputedStyle(e, pseudo || null);
      const td = secs(cs.transitionDuration) + 0, ad = cs.animationName && cs.animationName !== 'none' ? secs(cs.animationDuration) : 0;
      if (td <= 0.01 && ad <= 0.01) return;
      const kind = ad > 0.01 ? 'animation' : 'transition';
      const o = origin(e, kind === 'animation' ? ['animation', 'animation-name', 'animation-duration'] : ['transition', 'transition-duration'], false, pseudo);
      const k = kind + '|' + o.file + '|' + o.sel;
      if (!out[k]) out[k] = { kind, secs: kind === 'animation' ? ad : td, what: kind === 'animation' ? cs.animationName + (cs.animationIterationCount === 'infinite' ? ' (infinite)' : '') : cs.transitionProperty, rule: o, el: desc(e) + (pseudo || ''), n: 0, running: 0 };
      out[k].n++;
    };
    for (const e of root.querySelectorAll('*')) { if (e.closest(SKIP) || !vis(e)) continue; add(e); add(e, '::before'); add(e, '::after'); }
    const running = document.getAnimations().filter(a => a.playState === 'running' && !(a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest(SKIP))).map(a => { const t = a.effect.target; const tm = a.effect.getComputedTiming(); return { name: a.animationName || a.transitionProperty || a.id || 'animation', el: t ? desc(t) : '', ms: tm.duration, infinite: tm.iterations === Infinity }; });
    return { findings: Object.values(out).sort((a, b) => b.secs - a.secs), running };
  }

  // targets: things you click under 24x24 whose 24px circle reaches another target (WCAG 2.5.8), and
  // (small) every one under 24x24,
  // inline links in a sentence left out. A target's size is what takes its clicks: its box, grown by
  // the larger area its ::after draws around it (.hit, app.css).
  const areaOf = e => {
    // a box or a radio in a label takes the label's clicks too (WCAG 2.5.8 counts the label), its
    // larger area included
    const lab = e.matches('input[type=checkbox], input[type=radio]') ? e.closest('label') : null;
    if (lab) { const r = e.getBoundingClientRect(), l = areaOf(lab), left = Math.min(r.left, l.left), top = Math.min(r.top, l.top), right = Math.max(r.right, l.right), bottom = Math.max(r.bottom, l.bottom); return { left, top, right, bottom, width: right - left, height: bottom - top }; }
    const r = e.getBoundingClientRect(), a = getComputedStyle(e, '::after');
    if (a.content === 'none' || a.position !== 'absolute') return r;
    const out = v => Math.max(0, -(parseFloat(v) || 0)), [l, t, rt, b] = [a.left, a.top, a.right, a.bottom].map(out);
    return { left: r.left - l, top: r.top - t, right: r.right + rt, bottom: r.bottom + b, width: r.width + l + rt, height: r.height + t + b };
  };
  const CLICK = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=radio], [role=switch], [tabindex]:not([tabindex="-1"])';
  function targets(root = document.body) {
    const all = [...root.querySelectorAll(CLICK)].filter(e => !e.closest(SKIP) && vis(e) && !e.disabled && getComputedStyle(e).pointerEvents !== 'none' && !(/^(div|section|main|aside|ul|ol|nav)$/i.test(e.tagName) && e.getBoundingClientRect().width > 120));
    const inline = e => e.tagName === 'A' && e.parentElement && getComputedStyle(e).display === 'inline' && [...e.parentElement.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 2);
    const box = all.map(e => ({ e, r: areaOf(e) }));
    const out = {}, small = {};
    const distToRect = (x, y, r) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    for (const a of box) {
      const { r } = a; if ((r.width >= 23.95 && r.height >= 23.95) || inline(a.e)) continue; // 23.95: a sub-pixel short of 24 is 24
      { const k = desc(a.e) + '|' + Math.round(r.width) + 'x' + Math.round(r.height); if (!small[k]) small[k] = { w: Math.round(r.width), h: Math.round(r.height), el: desc(a.e), n: 0 }; small[k].n++; }
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const hit = box.find(b => b !== a && !b.e.contains(a.e) && !a.e.contains(b.e) && ((b.r.width < 24 || b.r.height < 24) ? Math.hypot(cx - (b.r.left + b.r.width / 2), cy - (b.r.top + b.r.height / 2)) < 24 : distToRect(cx, cy, b.r) < 12));
      if (!hit) continue;
      const o = origin(a.e, ['height', 'width', 'min-height', 'block-size', 'padding', 'line-height'], false);
      const k = o.file + '|' + o.sel + '|' + Math.round(r.width) + 'x' + Math.round(r.height);
      if (!out[k]) out[k] = { w: Math.round(r.width), h: Math.round(r.height), rule: o, el: desc(a.e), name: (a.e.getAttribute('aria-label') || a.e.getAttribute('title') || a.e.innerText || '').trim().slice(0, 30), near: desc(hit.e), icon: !!a.e.querySelector('svg') && !(a.e.innerText || '').trim(), n: 0 };
      out[k].n++;
    }
    // small: every target under 24x24, near another or not: the app's own rule is 24px for all (G-34)
    return { targets: all.length, findings: Object.values(out).sort((a, b) => a.w * a.h - b.w * b.h), small: Object.values(small).sort((a, b) => a.w * a.h - b.w * b.h) };
  }
  // names: every control on screen that a screen reader cannot name (WCAG 4.1.2): no aria-label, no
  // aria-labelledby with text, no <label>, no text of its own, no title (a field's placeholder, a
  // button input's value and an image's alt count too). Inside aria-hidden it is not read at all.
  const NAMED = 'button, [role=button], a[href], input:not([type=hidden]), select, textarea';
  const nameOf = e => {
    const t = s => (s || '').replace(/\s+/g, ' ').trim();
    const by = e.getAttribute('aria-labelledby');
    return t(e.getAttribute('aria-label'))
      || (by ? t(by.split(/\s+/).map(id => { const x = document.getElementById(id); return x ? x.textContent : ''; }).join(' ')) : '')
      || t([...(e.labels || [])].map(l => l.textContent).join(' '))
      || (/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) ? '' : t(e.textContent))
      || t([...e.querySelectorAll('img[alt], svg[aria-label]')].map(x => x.getAttribute('alt') || x.getAttribute('aria-label')).join(' '))
      || t(e.getAttribute('title')) || t(e.getAttribute('placeholder'))
      || (e.tagName === 'INPUT' && /^(button|submit|reset)$/.test(e.type) ? t(e.value) : '');
  };
  // placeholder is a field a screen reader would name by its placeholder alone, which goes as soon as
  // something is typed (Z8-16)
  const FIELD = 'input:not([type=hidden], [type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=range], [type=file]), textarea';
  function names(root = document.body) {
    const out = {}, byHint = {}; let controls = 0;
    for (const e of root.querySelectorAll(NAMED)) {
      if (e.closest(SKIP) || e.closest('[aria-hidden="true"]') || !vis(e)) continue;
      controls++;
      const name = nameOf(e);
      if (name && e.matches(FIELD) && (e.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim() === name && !(e.getAttribute('title') || '').trim()) { const k = desc(e); (byHint[k] = byHint[k] || { el: k, n: 0 }).n++; }
      if (name) continue;
      const k = desc(e);
      (out[k] = out[k] || { el: k, n: 0 }).n++;
    }
    return { controls, findings: Object.values(out), placeholder: Object.values(byHint) };
  }

  // pair is the contrast of a colour (a CSS colour string) on what el sits on, or on a second colour
  // drawn over that: a state mark against its tile, a ring against the rail (WCAG 1.4.11)
  const pair = (colour, el, under = null) => {
    const base = bgOf(el).bg, below = under ? over(parse(under), base) : base, fg = parse(colour);
    return fg ? +ratio(over(fg, below), below).toFixed(2) : null;
  };
  window.__lens = { contrast, motion, targets, names, pair, origin, reset: () => { RULES = null; TOKENS = null; MEMO.clear(); } };
})();
