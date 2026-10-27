'use strict';
// planutil.js: pure helpers of the Plan tab (plan.js), the plan of a workspace's ticket in the right
// panel: the plans GET /api/tickets/plans lists, in the picker's order, the one to show and whether
// it changed on disk since it was read, whether the tab is offered and its strip button's title, the
// outline of a plan's headings, the entry a heading is under and the one a scroll position or a jump
// marks, the counterpart of a control once the plan is drawn again, where a link or an image of a
// plan leads, and a size in words. No DOM or plan.js state, so the node tests load it; the browser
// sees it as the global planutil.

const planutil = (() => {
  const SHORTCUT = 'Alt+3';  // shows and hides the Plan tab (plan.js's chord)
  const READ_MAX = 2 << 20;  // bytes of a plan the tab reads whole, as jira.go's maxPlanDoc
  const OUTLINE_LEVELS = 3;  // the deepest level of heading the outline lists
  const HEADING_SLACK = 12;  // px under a pane's top a heading counts as reached, as a jump leaves it there
  const JUMP_SLACK = 1;      // px a pane or a heading may move and still be where a jump left it
  const KB = 1024, MB = 1024 * 1024;

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const time = p => Date.parse(p.modified) || 0;
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

  // plansOf is the plans of GET /api/tickets/plans' answer as the picker lists them, newest first,
  // then by name: [{name, path, modified, size, brief}], brief for a no-ticket item's brief; [] for
  // an answer without them.
  function plansOf(answer) {
    return list(answer && answer.plans).filter(p => p && typeof p.name === 'string' && p.name)
      .map(p => ({ name: p.name, path: str(p.path), modified: str(p.modified), size: Math.max(0, +p.size || 0), brief: !!p.brief }))
      .sort((a, b) => time(b) - time(a) || byName(a, b));
  }

  // pick is the plan of plans to show: the one picked (by name) while it is there, else the newest;
  // null for none.
  const pick = (plans, name = '') => list(plans).find(p => p.name === name) || list(plans)[0] || null;

  // sig is what a plan's version on disk is known by, its time and size, as the listing gives them
  // and as its read answered them; '' for none.
  const sig = p => (p ? `${str(p.modified)}|${+p.size || 0}` : '');

  // stale reports whether the pane must read a plan (p, of the listing) again: it shows another
  // (shown: {name, sig} of what it shows, null for nothing), or that one changed on disk since.
  const stale = (shown, p) => !!p && (!shown || shown.name !== p.name || shown.sig !== sig(p));

  // offered reports whether the right strip offers the Plan tab beside a workspace: while its ticket
  // has a plan or a brief (plans, null before they were listed), and while the tab shows (open), so
  // that one whose plans went keeps its button.
  const offered = (plans, open = false) => open || list(plans).length > 0;

  // title is the strip button's: "Plan: <file name> (Alt+3)", the plan shown or else the newest, with
  // the open comments on the ticket's plans and brief (n): "Plan: <file name> · 2 comments (Alt+3)".
  function title(plans, name = '', n = 0) {
    const p = pick(plans, name), count = n > 0 ? ` · ${n.toLocaleString()} comment${n === 1 ? '' : 's'}` : '';
    return p ? `Plan: ${p.name}${count} (${SHORTCUT})` : `Plan (${SHORTCUT})`;
  }

  // outlineOf is the outline of a plan's headings ([{level, text}], in the document's order): those
  // of OUTLINE_LEVELS and above, but for a first heading that is the only one of level 1, the
  // plan's title, which its top shows. Each is {i (its index among headings), depth (0 for the
  // shallowest listed), text}.
  function outlineOf(headings, levels = OUTLINE_LEVELS) {
    const hs = list(headings).map((h, i) => ({ i, level: +(h && h.level) || 1, text: str(h && h.text).replace(/\s+/g, ' ').trim() }));
    const titled = hs.length > 1 && hs[0].level === 1 && !hs.slice(1).some(h => h.level === 1);
    const listed = hs.filter((h, k) => h.text && h.level <= levels && !(titled && k === 0));
    const top = Math.min(...listed.map(h => h.level));
    return listed.map(h => ({ i: h.i, depth: h.level - top, text: h.text }));
  }

  // entryOf is the entry of an outline that heading i (its index among headings) is under: its own,
  // or for one the outline leaves out, the entry of the section it is in; -1 above the first listed.
  function entryOf(outline, i) {
    let at = -1;
    list(outline).forEach((e, k) => { if (e.i <= i) at = k; });
    return at;
  }

  // currentOf is the entry of an outline a pane scrolled to y shows: the one jumped to while the pane
  // and its heading stay where the jump left them (jumped: {k, text, y, top}, the entry and its text,
  // the pane's scroll position and the heading's top then), as a heading near the end cannot reach
  // the pane's top; else the last whose heading's top (tops, by heading index, px from the document's
  // top; Infinity for one folded away) it has reached; -1 above the first.
  function currentOf(outline, tops, y, jumped = null) {
    const o = list(outline), t = list(tops), j = jumped && o[jumped.k];
    if (j && j.text === jumped.text && Math.abs(y - jumped.y) <= JUMP_SLACK && Math.abs(t[j.i] - jumped.top) <= JUMP_SLACK) return jumped.k;
    let at = -1;
    o.forEach((e, k) => { if (t[e.i] <= y + HEADING_SLACK) at = k; });
    return at;
  }

  // counterpart is the index, among texts (those of a plan's links, folds or outline entries drawn
  // again), of the one standing for the one at index at whose text was text before: the one there
  // while it has that text, else the first with it; -1 for none.
  function counterpart(texts, at, text) {
    const t = list(texts);
    return t[at] === text ? at : t.indexOf(text);
  }

  const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };
  const dirOf = path => path.slice(0, path.lastIndexOf('/')) || '/';

  // resolve is where a relative link of a file in folder dir goes, '..' and '.' taken out; one that
  // starts with "/" is absolute.
  function resolve(dir, rel) {
    const out = [];
    for (const seg of (rel.startsWith('/') ? rel : `${dir}/${rel}`).split('/')) {
      if (seg === '..') out.pop();
      else if (seg && seg !== '.') out.push(seg);
    }
    return '/' + out.join('/');
  }

  // linkOf is where a link of a plan in folder dir leads, by its href: {kind, to}, kind 'anchor' a
  // heading of the plan (to: its anchor), 'web' a page or a mail (http, https, mailto: a new tab),
  // 'doc' a Markdown file right in dir, another plan or the hand-off, which opens in the editor as
  // the plan does (to: its path); else 'none', which shows as text (to: where it points, if
  // anywhere): another scheme, or a relative link elsewhere, which nothing serves.
  function linkOf(href, dir) {
    const h = str(href).trim();
    if (h.startsWith('#')) return { kind: 'anchor', to: decode(h.slice(1)) };
    if (/^(https?:|mailto:)/i.test(h)) return { kind: 'web', to: h };
    if (!h || /^([a-z][\w+.-]*:|\/\/)/i.test(h) || !dir) return { kind: 'none', to: '' };
    const path = resolve(dir, decode(h.split(/[?#]/)[0]));
    return { kind: dirOf(path) === dir && /\.md$/i.test(path) ? 'doc' : 'none', to: path };
  }

  // imageOf is where an image of a plan in folder dir loads from, by its src: {kind, to}, 'web' an
  // address on the web, which loads as the drawer's do, else 'file' a file it names (to: its path),
  // which shows only from the attachments folder of pasted images; 'none' for another scheme.
  function imageOf(src, dir) {
    const s = str(src).trim();
    if (/^https?:/i.test(s)) return { kind: 'web', to: s };
    if (!s || /^([a-z][\w+.-]*:|\/\/)/i.test(s) || (!dir && !s.startsWith('/'))) return { kind: 'none', to: '' };
    return { kind: 'file', to: resolve(dir || '/', decode(s.split(/[?#]/)[0])) };
  }

  // sizeText words a size in bytes: "812 B", "61 KB", "3.4 MB".
  function sizeText(n) {
    const b = Math.max(0, +n || 0);
    if (b < KB) return `${b} B`;
    if (b < MB) return `${Math.round(b / KB)} KB`;
    return `${(b / MB).toFixed(1).replace(/\.0$/, '')} MB`;
  }

  return { SHORTCUT, READ_MAX, OUTLINE_LEVELS, plansOf, pick, sig, stale, offered, title, outlineOf, entryOf, currentOf, counterpart, resolve, linkOf, imageOf, sizeText };
})();

if (typeof module !== 'undefined') module.exports = planutil;
