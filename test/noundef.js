'use strict';
// noundef.js: every name a web/*.js reads or writes that nothing declares (w129h: a capture gone
// from disk threw "goneWords is not defined" and Home's QA gallery drew nothing, the helper's
// definition dropped in a rewrite; node --check reads syntax only, so the gates passed it). Run as
// node --expose-internals test/noundef.js [files…]: Node's own acorn parses each file (the parser
// it ships for its REPL, so the check needs no package); it prints, as JSON, [{file, line, name}]
// for each name used that no scope around it declares, no web/*.js declares at its top (the pages
// load them all as classic scripts, which share their top-level names), no file sets on window, and
// neither the browser has (BROWSER) nor web/vendor's scripts set (VENDOR). A name under typeof is left: that reads one that may be
// missing on purpose. noundef.test.js runs it on the whole of web/.
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('internal/deps/acorn/acorn/dist/acorn');

// BROWSER is the browser's and the language's globals the web/ scripts use.
const BROWSER = new Set(`window document navigator location history localStorage sessionStorage console
  fetch Request Response Headers URL URLSearchParams FormData Blob File FileReader AbortController AbortSignal
  setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback queueMicrotask structuredClone
  addEventListener removeEventListener dispatchEvent getComputedStyle matchMedia getSelection scrollTo scrollBy open close print alert confirm prompt
  innerWidth innerHeight outerWidth outerHeight devicePixelRatio scrollX scrollY screen visualViewport performance crypto caches indexedDB isSecureContext origin name parent top self frames opener
  Event CustomEvent KeyboardEvent MouseEvent PointerEvent FocusEvent InputEvent WheelEvent DragEvent ClipboardEvent ErrorEvent PopStateEvent MessageEvent EventTarget EventSource WebSocket BroadcastChannel MessageChannel Worker SharedWorker
  Node Element HTMLElement HTMLInputElement HTMLTextAreaElement HTMLSelectElement HTMLButtonElement HTMLAnchorElement HTMLImageElement HTMLVideoElement HTMLCanvasElement HTMLDialogElement HTMLTemplateElement SVGElement SVGSVGElement Text Range Selection DocumentFragment ShadowRoot DOMParser XMLSerializer DOMRect DOMMatrix Image Audio Option
  MutationObserver ResizeObserver IntersectionObserver PerformanceObserver CSS CSSStyleSheet Highlight NodeFilter TreeWalker XPathResult
  TextEncoder TextDecoder Intl atob btoa escape unescape encodeURIComponent decodeURIComponent encodeURI decodeURI
  Object Array String Number Boolean Symbol BigInt Math Date JSON RegExp Error TypeError RangeError SyntaxError ReferenceError EvalError URIError AggregateError
  Map Set WeakMap WeakSet WeakRef FinalizationRegistry Promise Proxy Reflect ArrayBuffer SharedArrayBuffer DataView Atomics
  Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array
  globalThis Infinity NaN undefined isNaN isFinite parseInt parseFloat eval arguments
  DOMException TextDecoderStream ImageDecoder Notification ClipboardItem XMLHttpRequest IDBKeyRange ImageBitmap OffscreenCanvas Path2D createImageBitmap CompressionStream DecompressionStream ReadableStream WritableStream TransformStream
  module require exports process global __dirname __filename`.split(/\s+/).filter(Boolean));
// VENDOR is the globals web/vendor's scripts set, which index.html loads before the app's: Monaco's
// AMD loader (monaco) and xterm with its addons.
const VENDOR = new Set(['monaco', 'Terminal', 'FitAddon', 'UnicodeGraphemesAddon', 'WebLinksAddon', 'WebglAddon']);

// patternNames adds the names a binding pattern declares to set.
function patternNames(p, set) {
  if (!p) return;
  if (p.type === 'Identifier') set.add(p.name);
  else if (p.type === 'ObjectPattern') p.properties.forEach(q => patternNames(q.type === 'RestElement' ? q.argument : q.value, set));
  else if (p.type === 'ArrayPattern') p.elements.forEach(e => patternNames(e, set));
  else if (p.type === 'RestElement') patternNames(p.argument, set);
  else if (p.type === 'AssignmentPattern') patternNames(p.left, set);
}

const isFn = n => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
const children = n => Object.keys(n).filter(k => k !== 'loc' && k !== 'start' && k !== 'end').flatMap(k => (Array.isArray(n[k]) ? n[k] : [n[k]])).filter(c => c && typeof c.type === 'string');

// hoisted is what a function (or the program) declares anywhere in its body, nested functions
// left out: its vars, and its function declarations (in a block too, as sloppy scripts hoist them)
function hoisted(body, set) {
  (function walk(n) {
    if (n.type === 'VariableDeclaration' && n.kind === 'var') n.declarations.forEach(d => patternNames(d.id, set));
    if (n.type === 'FunctionDeclaration') { set.add(n.id.name); return; }
    if (isFn(n) || n.type === 'ClassDeclaration' || n.type === 'ClassExpression') return;
    children(n).forEach(walk);
  })(body);
}
// lexical is what a block declares directly: its let, const, class and functions
function lexical(stmts, set) {
  for (const s of stmts) {
    if (s.type === 'VariableDeclaration' && s.kind !== 'var') s.declarations.forEach(d => patternNames(d.id, set));
    else if (s.type === 'ClassDeclaration' || s.type === 'FunctionDeclaration') set.add(s.id.name);
  }
}

// undeclared lists [name, line] for each name used in ast that no scope around it declares and
// known does not hold
function undeclared(ast, known) {
  const out = [];
  const resolve = (name, scopes) => scopes.some(s => s.has(name)) || known.has(name);
  const ref = (id, scopes) => { if (!resolve(id.name, scopes)) out.push([id.name, id.loc.start.line]); };
  // pattern visits a binding pattern: its defaults and computed keys are read; assign (a
  // destructuring assignment) makes its names read too
  function pattern(p, scopes, assign) {
    if (!p) return;
    if (p.type === 'Identifier') { if (assign) ref(p, scopes); return; }
    if (p.type === 'ObjectPattern') return p.properties.forEach(q => { if (q.type === 'RestElement') return pattern(q.argument, scopes, assign); if (q.computed) expr(q.key, scopes); pattern(q.value, scopes, assign); });
    if (p.type === 'ArrayPattern') return p.elements.forEach(e => pattern(e, scopes, assign));
    if (p.type === 'RestElement') return pattern(p.argument, scopes, assign);
    if (p.type === 'AssignmentPattern') { pattern(p.left, scopes, assign); return expr(p.right, scopes); }
    expr(p, scopes); // a member expression as a destructuring target
  }
  function fn(n, scopes) {
    const s = new Set(n.type !== 'ArrowFunctionExpression' ? ['arguments'] : []);
    if (n.type === 'FunctionExpression' && n.id) s.add(n.id.name);
    n.params.forEach(p => patternNames(p, s));
    if (n.body.type === 'BlockStatement') { hoisted(n.body, s); lexical(n.body.body, s); }
    const inner = [s, ...scopes];
    n.params.forEach(p => pattern(p, inner, false));
    if (n.body.type === 'BlockStatement') n.body.body.forEach(st => expr(st, inner)); else expr(n.body, inner);
  }
  function block(stmts, scopes, extra) {
    const s = new Set(extra || []);
    lexical(stmts, s);
    const inner = [s, ...scopes];
    stmts.forEach(st => expr(st, inner));
  }
  function cls(n, scopes) {
    const s = new Set(n.id ? [n.id.name] : []), inner = [s, ...scopes];
    if (n.superClass) expr(n.superClass, inner);
    for (const m of n.body.body) {
      if (m.computed) expr(m.key, inner);
      if (m.type === 'StaticBlock') block(m.body, inner);
      else if (m.value) expr(m.value, inner);
    }
  }
  function expr(n, scopes) {
    if (!n) return;
    switch (n.type) {
      case 'Identifier': return ref(n, scopes);
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': return fn(n, scopes);
      case 'ClassDeclaration': case 'ClassExpression': return cls(n, scopes);
      case 'BlockStatement': return block(n.body, scopes);
      case 'StaticBlock': return block(n.body, scopes);
      case 'SwitchStatement': expr(n.discriminant, scopes); return block(n.cases.flatMap(c => c.consequent), scopes), n.cases.forEach(c => expr(c.test, [new Set(), ...scopes]));
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const s = new Set(), head = n.init || n.left;
        if (head && head.type === 'VariableDeclaration' && head.kind !== 'var') head.declarations.forEach(d => patternNames(d.id, s));
        const inner = [s, ...scopes];
        if (n.type === 'ForStatement') { expr(n.init, inner); expr(n.test, inner); expr(n.update, inner); }
        else { if (n.left.type === 'VariableDeclaration') expr(n.left, inner); else pattern(n.left, inner, true); expr(n.right, inner); }
        return expr(n.body, inner);
      }
      case 'CatchClause': { const s = new Set(); patternNames(n.param, s); const inner = [s, ...scopes]; pattern(n.param, inner, false); return block(n.body.body, inner); }
      case 'VariableDeclaration': return n.declarations.forEach(d => { pattern(d.id, scopes, false); expr(d.init, scopes); });
      case 'MemberExpression': expr(n.object, scopes); if (n.computed) expr(n.property, scopes); return;
      case 'Property': if (n.computed) expr(n.key, scopes); return expr(n.value, scopes);
      case 'PropertyDefinition': case 'MethodDefinition': if (n.computed) expr(n.key, scopes); return expr(n.value, scopes);
      case 'LabeledStatement': return expr(n.body, scopes);
      case 'BreakStatement': case 'ContinueStatement': case 'MetaProperty': case 'Literal': case 'ThisExpression': case 'Super': case 'EmptyStatement': case 'DebuggerStatement': return;
      case 'UnaryExpression': if (n.operator === 'typeof' && n.argument.type === 'Identifier') return; return expr(n.argument, scopes);
      case 'AssignmentExpression': if (n.left.type === 'ObjectPattern' || n.left.type === 'ArrayPattern') pattern(n.left, scopes, true); else expr(n.left, scopes); return expr(n.right, scopes);
      default: children(n).forEach(c => expr(c, scopes));
    }
  }
  const top = new Set();
  hoisted(ast, top);
  lexical(ast.body, top);
  ast.body.forEach(st => expr(st, [top]));
  return out;
}

// tops is what a script declares at its top, and the names it sets on window or globalThis
function tops(ast, set) {
  hoisted(ast, set);
  lexical(ast.body, set);
  (function walk(n) {
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && !n.left.computed && n.left.object.type === 'Identifier'
      && (n.left.object.name === 'window' || n.left.object.name === 'globalThis')) set.add(n.left.property.name);
    children(n).forEach(walk);
  })(ast);
}

function check(files) {
  const parsed = files.map(f => ({ f, ast: acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowHashBang: true }) }));
  const known = new Set([...BROWSER, ...VENDOR]);
  parsed.forEach(({ ast }) => tops(ast, known));
  return parsed.flatMap(({ f, ast }) => undeclared(ast, known).map(([name, line]) => ({ file: path.basename(f), line, name })));
}

module.exports = { check, BROWSER };
if (require.main === module) {
  const web = path.join(__dirname, '..', 'web');
  const files = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(web).filter(f => f.endsWith('.js')).sort().map(f => path.join(web, f));
  process.stdout.write(JSON.stringify(check(files)));
}
