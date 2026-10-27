// minidom.js: a tiny DOM for the node tests of web/markdown.js's sanitizer, which needs a document:
// an HTML parser good enough for what renderMarkdownDoc writes and for what an untrusted comment may
// hold (tags, attributes quoted or bare, comments, raw text and void elements), the few methods of
// elements that sanitizeMarkdownHTML, dropForeignClasses and mdCommentFragment use, and outerHTML to
// look at the result. Not a browser: broken HTML parses otherwise there, but the sanitizer walks the
// tree whatever parsed it, and that walk is what the tests hold. install() sets it as document.
'use strict';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
const OPEN = /^<([A-Za-z][\w-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/;
const ATTR = /\s+([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const CLOSE = /^<\/([A-Za-z][\w-]*)\s*>/;
const escText = s => s.replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

class Node {
  constructor() { this.parent = null; this.kids = []; }
  get childNodes() { return [...this.kids]; }
  get children() { return this.kids.filter(k => k instanceof Element); }
  get textContent() { return this.kids.map(k => k.textContent).join(''); }
  append(...nodes) { for (const n of nodes) { const k = typeof n === 'string' ? new Text(n) : n; if (k.parent) k.remove(); k.parent = this; this.kids.push(k); } }
  remove() { if (this.parent) { this.parent.kids.splice(this.parent.kids.indexOf(this), 1); this.parent = null; } }
  replaceWith(...nodes) {
    const p = this.parent;
    if (!p) return;
    const ks = nodes.map(n => (typeof n === 'string' ? new Text(n) : n));
    for (const k of ks) if (k.parent) k.remove();
    p.kids.splice(p.kids.indexOf(this), 1, ...ks);
    this.parent = null;
    for (const k of ks) k.parent = p;
  }
  // querySelectorAll takes a selector of a tag, attributes ([a] or [a="v"]) or both, or a list of them.
  querySelectorAll(sel) {
    const tests = sel.split(',').map(s => {
      const m = /^\s*([a-z0-9]*)((?:\[[^\]]+\])*)\s*$/i.exec(s);
      const attrs = [...m[2].matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)].map(a => [a[1], a[2]]);
      return el => (!m[1] || el.tagName === m[1].toUpperCase()) && attrs.every(([n, v]) => el.hasAttribute(n) && (v === undefined || el.getAttribute(n) === v));
    });
    const out = [];
    const walk = n => { for (const k of n.children) { if (tests.some(t => t(k))) out.push(k); walk(k); } };
    walk(this);
    return out;
  }
  get innerHTML() { return this.kids.map(k => k.outerHTML).join(''); }
}

class Text extends Node {
  constructor(text) { super(); this.text = text; }
  get textContent() { return this.text; }
  get outerHTML() { return escText(this.text); }
}

class Element extends Node {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.attrs = []; }
  get attributes() { return this.attrs.map(a => ({ ...a })); }
  getAttribute(n) { const a = this.attrs.find(x => x.name === n.toLowerCase()); return a ? a.value : null; }
  hasAttribute(n) { return this.attrs.some(x => x.name === n.toLowerCase()); }
  setAttribute(n, v) { const a = this.attrs.find(x => x.name === n.toLowerCase()); if (a) a.value = String(v); else this.attrs.push({ name: n.toLowerCase(), value: String(v) }); }
  removeAttribute(n) { this.attrs = this.attrs.filter(x => x.name !== n.toLowerCase()); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get classList() { return { contains: c => this.className.split(/\s+/).includes(c) }; }
  get outerHTML() {
    const tag = this.tagName.toLowerCase(), attrs = this.attrs.map(a => ` ${a.name}="${escAttr(a.value)}"`).join('');
    return VOID.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
}
for (const name of ['target', 'rel', 'title', 'alt', 'href', 'src']) {
  Object.defineProperty(Element.prototype, name, { get() { return this.getAttribute(name) || ''; }, set(v) { this.setAttribute(name, v); } });
}

// parse builds the nodes of html under root: comments are dropped, a raw text element takes what
// comes up to its end tag as text, an end tag closes the open element of its name and those in it.
function parse(html, root) {
  const open = [root];
  const top = () => open[open.length - 1];
  let i = 0;
  while (i < html.length) {
    const rest = html.slice(i);
    if (rest.startsWith('<!--')) { const end = html.indexOf('-->', i + 4); i = end < 0 ? html.length : end + 3; continue; }
    const c = CLOSE.exec(rest);
    if (c) {
      const at = open.map(e => e.tagName).lastIndexOf(c[1].toUpperCase());
      if (at > 0) open.length = at;
      i += c[0].length;
      continue;
    }
    const o = OPEN.exec(rest);
    if (o) {
      const el = new Element(o[1]);
      for (const a of o[2].matchAll(ATTR)) if (!el.hasAttribute(a[1])) el.setAttribute(a[1], a[2] ?? a[3] ?? a[4] ?? '');
      top().append(el);
      i += o[0].length;
      const tag = o[1].toLowerCase();
      if (RAW.has(tag)) {
        const end = html.toLowerCase().indexOf(`</${tag}`, i), stop = end < 0 ? html.length : end;
        el.append(html.slice(i, stop));
        i = end < 0 ? stop : html.indexOf('>', end) + 1;
      } else if (!VOID.has(tag) && !o[0].endsWith('/>')) open.push(el);
      continue;
    }
    const next = html.indexOf('<', i + 1);
    top().append(html.slice(i, next < 0 ? html.length : next));
    i = next < 0 ? html.length : next;
  }
}

class Template extends Element {
  constructor() { super('template'); this.content = new Node(); }
  set innerHTML(html) { this.content = new Node(); parse(String(html), this.content); }
}

const document = { createElement: tag => (tag.toLowerCase() === 'template' ? new Template() : new Element(tag)) };

// install sets the tiny document as the global one, and answers a function taking it back.
function install() {
  const was = global.document;
  global.document = document;
  return () => { global.document = was; };
}

module.exports = { install, document };
