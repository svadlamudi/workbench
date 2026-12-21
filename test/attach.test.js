// Tests for web/attach.js's helpers (attachutil): which images a paste or a drop carries, the
// Markdown a text box takes for one and how its uploads run, what holds back a dialog's send, a chat
// composer's chips, the images a text names and those that go with it as a question's, the
// attachments folder the server names, the answers of POST /api/attachments and how a chat composer
// downscales an image (attach.css is test/theme.test.js's). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/attach.js');
const md = require('../web/markdown.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const FOLDER = '/Users/me/notes/docs/attachments';
const NAME = '0123456789abcdef0123456789abcdef.png';
const PATH = `${FOLDER}/2026-10-19/${NAME}`;
const URL_OF = `/api/attachments/2026-10-19/${NAME}`;

// transfer is a stand-in for a paste's or a drop's DataTransfer: its files, its items of kind file
// when there are no files, and its plain text.
const file = (name, type) => ({ name, type, size: 1000 });
const transfer = ({ files = [], items = null, text = '' } = {}) => ({
  files, items: items || files.map(f => ({ kind: 'file', type: f.type, getAsFile: () => f })), getData: t => (t === 'text/plain' ? text : ''),
});

test('takes the images of a paste or a drop, by type or, typeless, by name', () => {
  const shot = file('image.png', 'image/png');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot] })), [shot], 'a screenshot pasted');
  const heic = file('IMG_1.HEIC', ''), pdf = file('spec.pdf', 'application/pdf'), svg = file('logo.svg', 'image/svg+xml');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [pdf, heic, svg] })), [heic, svg], 'the server says why it takes no HEIC or SVG');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [pdf] })), []);
  assert.deepStrictEqual(u.pickImages(transfer()), []);
  assert.deepStrictEqual(u.pickImages(null), []);
  const item = { kind: 'file', type: 'image/jpeg', getAsFile: () => file('photo.jpg', 'image/jpeg') };
  assert.deepStrictEqual(u.pickImages(transfer({ items: [{ kind: 'string', type: 'text/html', getAsFile: () => null }, item] })).map(f => f.name), ['photo.jpg'], 'items when files are empty');
  assert.ok(u.isImage(file('a.webp', 'image/webp')) && u.isImage(file('b.JPEG', '')) && !u.isImage(file('notes.txt', '')) && !u.isImage(null));
});

test('a paste that carries plain text stays a text paste, unless the text only names its files', () => {
  const shot = file('Screenshot 2026-10-19 at 12.00.00.png', 'image/png');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'a sentence copied from Word' })), [], 'text with a picture of it');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'file:///Users/me/Desktop/shot.png' })), [shot], 'a file URL');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: shot.name })), [shot], 'a file copied in the Finder pastes its name');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: '  \n' })), [shot], 'blank text is none');
  assert.strictEqual(u.isFileRef('file:///a.png\r\nfile:///b.png', []), true);
  assert.strictEqual(u.isFileRef('file:///a.png\nsee this', []), false);
  assert.strictEqual(u.isFileRef('', ['a.png']), false);
});

test('a paste whose plain text only stands in for its image is the image', () => {
  const shot = file('image.png', 'image/png');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: '\uFFFC' })), [shot], 'an image copied from TextEdit, Notes or Pages');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: ' \uFFFC\n\uFFFC ' })), [shot], 'two of them');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'https://example.com/logo.png' })), [shot], 'Firefox\'s Copy Image');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'data:image/png;base64,iVBORw0KGgo=' })), [shot]);
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'see https://example.com/logo.png' })), [], 'words with the address');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'https://example.com/a\nhttps://example.com/b' })), [], 'two addresses');
  assert.deepStrictEqual(u.pickImages(transfer({ files: [shot], text: 'Caption \uFFFC' })), [], 'a caption with the image');
  assert.strictEqual(u.standsIn('\uFFFC'), true);
  assert.strictEqual(u.standsIn('ftp://example.com/a.png'), false);
});

test('a text box takes a placeholder per image uploading, then the image as Markdown with its absolute path', () => {
  assert.strictEqual(u.placeholder(1), '![Uploading image…]()');
  assert.strictEqual(u.placeholder(2), '![Uploading image 2…]()', 'images uploading at once each have their own');
  assert.strictEqual(u.markdownImage(PATH), `![image](${PATH})`);
  assert.strictEqual(u.markdownImage('/Users/me/My Files/docs/attachments/x.png'), '![image](</Users/me/My Files/docs/attachments/x.png>)', 'spaces');
  assert.strictEqual(u.markdownImage('/tmp/a(1)/x.png'), '![image](</tmp/a(1)/x.png>)', 'parentheses');
  assert.strictEqual(u.spaced('X', 'd', 'w'), ' X ', 'set off from words');
  assert.strictEqual(u.spaced('X', ' ', '\n'), 'X');
  assert.strictEqual(u.spaced('X', '', ''), 'X', 'at the edges');
});

test('a caret stays where it was in the text around a placeholder as it becomes its image', () => {
  // 'ab' + a placeholder at 2..23 + 'cd', becoming 40 characters
  const at = pos => u.caretAfter(pos, 2, 23, 40);
  assert.strictEqual(at(23), 42, 'right after the placeholder, as a paste leaves it: after the image, selecting nothing');
  assert.strictEqual(at(25), 44, 'after it: moves with the text');
  assert.strictEqual(at(10), 42, 'inside it: to the end of the image');
  assert.strictEqual(at(2), 2, 'right before it: stays');
  assert.strictEqual(at(0), 0);
  assert.strictEqual(u.caretAfter(23, 2, 23, 0), 2, 'a placeholder taken out');
});

test('a failed image takes its placeholder out with one space or newline beside it', () => {
  const ph = u.placeholder(1), cut = (v, at) => { const r = u.removal(v, at, ph.length); return v.slice(0, r.start) + v.slice(r.end); };
  assert.strictEqual(cut(`see ${ph} this`, 4), 'see this');
  assert.strictEqual(cut(`a\n${ph}`, 2), 'a');
  assert.strictEqual(cut(ph, 0), '');
  assert.strictEqual(cut(`${ph}\n${u.placeholder(2)}`, 0), u.placeholder(2));
});

test('names the attachments folder from an answer of the server, or from an uploaded image\'s path', () => {
  const route = '/api/attachments/';
  assert.strictEqual(u.prefixOf({ claude: {}, codex: {}, attachments: { dir: FOLDER, url: route } }), FOLDER, 'GET /api/agent/models');
  assert.strictEqual(u.prefixOf({ attachments: { dir: FOLDER + '/', url: route } }), FOLDER);
  assert.strictEqual(u.prefixOf({ attachments: { dir: 'docs/attachments', url: route } }), '', 'only an absolute path');
  assert.strictEqual(u.prefixOf({ attachments: FOLDER }), '', 'a folder is {dir, url}');
  assert.strictEqual(u.prefixOf({ claude: {} }), '', 'a server that keeps no attachments');
  assert.strictEqual(u.prefixOf(null), '');
  assert.strictEqual(u.folderOf(FOLDER + '//'), FOLDER, 'as attach.prefix keeps it');
  assert.strictEqual(u.folderOf('/'), '/');
  assert.strictEqual(u.folderOf(undefined), '');
  assert.strictEqual(u.prefixOfPath(PATH), FOLDER);
  assert.strictEqual(u.prefixOfPath(`${FOLDER}/2026-10-19/notes.png`), '', 'no name the server gives');
  assert.strictEqual(u.prefixOfPath(`${FOLDER}/today/${NAME}`), '');
  assert.strictEqual(u.prefixOfPath(undefined), '');
});

test('checks what POST /api/attachments answered', () => {
  const ok = { path: PATH, url: URL_OF, name: NAME, type: 'image/png', size: 2048, width: 800, height: 600 };
  assert.deepStrictEqual(u.answerOf(ok), ok);
  assert.deepStrictEqual(u.answerOf({ path: PATH, url: URL_OF, type: 'image/png', size: 9 }), { path: PATH, url: URL_OF, name: '', type: 'image/png', size: 9 }, 'no size the stdlib could read');
  assert.strictEqual(u.answerOf({ ...ok, url: 'https://example.com/x.png' }), null);
  assert.strictEqual(u.answerOf({ ...ok, path: 'docs/attachments/x.png' }), null);
  assert.strictEqual(u.answerOf('ok'), null);
  assert.strictEqual(u.prefixOfAnswer(ok), FOLDER, 'an image of the attachments folder tells where it is');

  // the still of a frame, uploaded for a ticket's review, kept in its space
  const SPACE_PATH = `/Users/me/code/spaces/PROJ-9/ticket-docs/attachments/2026-10-19/${NAME}`, SPACE_URL = `/api/attachments/PROJ-9/2026-10-19/${NAME}`;
  const still = { ...ok, path: SPACE_PATH, url: SPACE_URL };
  assert.deepStrictEqual(u.answerOf(still, 'PROJ-9'), still);
  assert.deepStrictEqual(u.answerOf(ok, 'PROJ-9'), ok, 'a ticket without a space keeps it in the attachments folder');
  assert.strictEqual(u.answerOf(still), null, 'no key, no space');
  assert.strictEqual(u.answerOf(still, 'PROJ-90'), null, "another ticket's");
  assert.strictEqual(u.answerOf({ ...still, url: `/api/attachments/PROJ-90/2026-10-19/${NAME}` }, 'PROJ-9'), null, 'a longer key');
  assert.strictEqual(u.answerOf({ ...still, url: `/api/attachments/PROJ-9/today/${NAME}` }, 'PROJ-9'), null);
  assert.strictEqual(u.prefixOfAnswer(u.answerOf(still, 'PROJ-9')), '', 'which tells nothing of the attachments folder');
  assert.strictEqual(u.isTicketAttachment(SPACE_URL, ''), false);
  assert.strictEqual(u.refusal(415, null, 'image/heic is no image Workbench takes: PNG, JPEG, GIF or WebP\n'), 'image/heic is no image Workbench takes: PNG, JPEG, GIF or WebP');
  assert.strictEqual(u.refusal(400, { error: 'empty' }, '{"error":"empty"}'), 'empty');
  assert.strictEqual(u.refusal(413, null, ''), 'it is over the 20 MiB an image may be');
  assert.strictEqual(u.refusal(502, null, ''), 'the server answered 502');
  const off = 'this server keeps no images: they need a loopback listen, or allow_remote_terminals';
  assert.strictEqual(u.refusal(403, null, off + '\n'), off, 'a server that keeps none says why');
  const noRoute = 'this server keeps no images: they need a loopback listen or allow_remote_terminals, and a config file';
  assert.strictEqual(u.refusal(404, null, '404 page not found\n'), noRoute, 'no route at all');
  assert.strictEqual(u.refusal(405, null, 'Method Not Allowed\n'), noRoute, 'GET / taking the path');
  assert.strictEqual(u.sizeProblem({ size: 21 << 20 }, u.UPLOAD_MAX), 'it is 21.0 MiB, over the 20 MiB an image may be');
  assert.strictEqual(u.sizeProblem({ size: 20 << 20 }, u.UPLOAD_MAX), '');
  assert.strictEqual(u.sizeProblem({ size: 4 << 20 }, u.CHAT_MAX), 'it is 4.0 MiB, over the 3.75 MiB an image may be');
});

test('finds the images a text names as Markdown, the folder\'s each once', () => {
  const other = '/Users/me/Desktop/shot.png', spaced = '/Users/me/My Files/docs/attachments/2026-10-19/' + NAME;
  const text = `See ![image](${PATH}) and ![the error](<${spaced}>)\n![image](${other}) ![image](${PATH}) ![Uploading image…]() [a link](${PATH})`;
  assert.deepStrictEqual(u.imageRefs(text).map(r => [r.alt, r.path]), [['image', PATH], ['the error', spaced], ['image', other], ['image', PATH]]);
  const [first] = u.imageRefs(text);
  assert.strictEqual(text.slice(first.start, first.end), u.markdownImage(PATH), 'where it starts and ends');
  const inFolder = p => p.startsWith(FOLDER + '/');
  assert.deepStrictEqual(u.imagePaths(text, inFolder), [PATH], 'the folder\'s, each once: no other path, no placeholder, no link');
  assert.deepStrictEqual(u.imagePaths(text, () => ''), []);
  assert.deepStrictEqual(u.imageRefs(undefined), []);
});

test('a chat keeps a question\'s images of the folder, eight at most', () => {
  const im = { path: PATH, url: URL_OF, type: 'image/png', size: 5, extra: 1 };
  assert.deepStrictEqual(u.keepImages([im, { path: PATH, url: '/api/raw?path=x' }, { url: URL_OF }, null]), [{ path: PATH, url: URL_OF, type: 'image/png' }]);
  assert.strictEqual(u.keepImages(Array(12).fill(im)).length, u.CHAT_IMAGES);
  assert.deepStrictEqual(u.keepImages('x'), []);
});

test('downscales a chat\'s image to 2000 px and 3.75 MiB, whose base64 is the 5 MiB the API takes: PNG kept, then JPEG, then smaller', () => {
  assert.strictEqual(u.CHAT_MAX, 3932160);
  assert.strictEqual(Math.ceil(u.CHAT_MAX / 3) * 4, u.CHAT_BASE64, 'its base64 is the API\'s limit');
  assert.strictEqual(u.needsDownscale({ width: 1900, height: 1200, size: 4 << 20 }), true, 'a 4 MiB screenshot within 2000 px');
  assert.strictEqual(u.needsDownscale({ width: 2000, height: 1200, size: u.CHAT_MAX }), false, 'within both: untouched');
  const opts = { maxEdge: 2000, maxBytes: 5 << 20 };
  assert.strictEqual(u.needsDownscale({ width: 2000, height: 1200, size: 5 << 20 }, opts), false, 'within limits given');
  assert.strictEqual(u.needsDownscale({ width: 2880, height: 1800, size: 900e3 }, opts), true);
  assert.strictEqual(u.needsDownscale({ width: 1000, height: 1000, size: 6 << 20 }, opts), true);
  assert.deepStrictEqual(u.fitSize(5120, 2880, 2000), { width: 2000, height: 1125 });
  assert.deepStrictEqual(u.fitSize(1000, 4000, 2000), { width: 500, height: 2000 });
  assert.deepStrictEqual(u.fitSize(640, 480, 2000), { width: 640, height: 480 }, 'never larger');
  assert.deepStrictEqual(u.encodings('image/png').map(e => e.type + ' ' + e.edge), ['image/png 2000', 'image/jpeg 2000', 'image/jpeg 1500', 'image/jpeg 1125', 'image/jpeg 844', 'image/jpeg 633']);
  assert.deepStrictEqual(u.encodings('image/gif').slice(0, 2).map(e => e.type), ['image/png', 'image/jpeg'], 'a GIF\'s first frame');
  assert.deepStrictEqual(u.encodings('image/jpeg').slice(0, 2).map(e => e.type + ' ' + e.edge), ['image/jpeg 2000', 'image/jpeg 1500']);
  assert.strictEqual(u.encodings('image/webp')[0].type, 'image/webp');
  assert.strictEqual(u.QUALITY, 0.9);
  assert.strictEqual(u.renamed('Screenshot 1.png', 'image/jpeg'), 'Screenshot 1.jpg');
  assert.strictEqual(u.renamed('', 'image/png'), 'image.png');
  assert.strictEqual(u.renamed('photo', 'image/webp'), 'photo.webp');
});

test('the Markdown a text box takes renders as the folder\'s image once the folder is known', () => {
  const was = md.mdAttachments();
  try {
    assert.match(md.renderMarkdownDoc(u.markdownImage(PATH)), /<img src="[^"]+" alt="image">/, 'a folder not known yet: as today');
    md.mdAttachments({ prefix: u.prefixOfPath(PATH), origin: 'http://127.0.0.1:7878' });
    const html = md.renderMarkdownDoc(`Look: ${u.markdownImage(PATH)}`);
    assert.ok(html.includes(`<img src="http://127.0.0.1:7878${URL_OF}" alt="image" loading="lazy" class="md-attach">`), html);
  } finally {
    md.mdAttachments(was);
  }
});

test('index.html loads attach.js after app.js and before the scripts that use it, and attach.css', () => {
  const html = read('web', 'index.html');
  const at = s => html.indexOf(`<script src="${s}"></script>`);
  assert.ok(at('attach.js') > at('app.js') && at('app.js') > at('markdown.js'), 'markdown.js, app.js, then attach.js');
  for (const s of ['claude.js', 'changes.js', 'terminal.js', 'walkthrough.js', 'dashboard.js', 'agent.js', 'today.js', 'taskwork.js', 'review.js']) assert.ok(at(s) > at('attach.js'), s);
  assert.ok(html.includes('<link rel="stylesheet" href="attach.css">'));
});

// kept is an image of the folder as POST /api/attachments answers it, named by n.
const kept = n => {
  const name = String(n).repeat(32).slice(0, 32) + '.png';
  return { path: `${FOLDER}/2026-10-19/${name}`, url: `/api/attachments/2026-10-19/${name}`, name, type: 'image/png', size: 2048 };
};
// later is an upload that ends when the test says: resolve or reject.
const later = () => { const p = {}; p.promise = new Promise((resolve, reject) => Object.assign(p, { resolve, reject })); return p; };
// settle lets the promises that ended run what follows them.
const settle = () => new Promise(r => setImmediate(r));

// box is a stand-in for a text box: its value and selection, setRangeText as a textarea's ('end', or
// 'preserve' by default), its attributes, whether it is in the page, and the input events it fired.
function box(value = '') {
  const el = new EventTarget();
  const attrs = new Map();
  Object.assign(el, {
    value, selectionStart: value.length, selectionEnd: value.length, disabled: false, readOnly: false, isConnected: true, inputs: 0,
    setAttribute: (k, v) => attrs.set(k, String(v)), removeAttribute: k => attrs.delete(k), getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    focus: () => {}, setSelectionRange: (a, b) => Object.assign(el, { selectionStart: a, selectionEnd: b }),
    setRangeText(text, start, end, mode = 'preserve') {
      const delta = text.length - (end - start);
      let a = el.selectionStart, b = el.selectionEnd;
      el.value = el.value.slice(0, start) + text + el.value.slice(end);
      if (mode === 'end') { a = b = start + text.length; } else {
        if (a > end) a += delta; else if (a > start) a = start;
        if (b > end) b += delta; else if (b > start) b = start + text.length;
      }
      Object.assign(el, { selectionStart: a, selectionEnd: b });
    },
    type(text) { el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end'); },
  });
  el.addEventListener('input', () => el.inputs++);
  return el;
}

test('a text box takes a placeholder per image while it uploads, then its Markdown at the caret, or a warning', async () => {
  const ups = [], warned = [];
  const boxes = u.boxUploads({ upload: f => { const p = later(); ups.push(p); return p.promise; }, warn: t => warned.push(t) });
  const el = box('see');
  const done = boxes.put(el, [file('a.png', 'image/png'), file('b.png', 'image/png')], 'comment');
  assert.strictEqual(el.value, `see ${u.placeholder(1)}\n${u.placeholder(2)}`, 'set off from the word before');
  assert.ok(boxes.busy(el) && el.getAttribute('aria-busy') === 'true' && el.inputs === 1, 'busy, and the dialog told');
  el.type(' and more');
  ups[1].resolve(kept(2));
  await settle();
  assert.strictEqual(el.value, `see ${u.placeholder(1)}\n${u.markdownImage(kept(2).path)} and more`);
  assert.strictEqual(el.selectionStart, el.value.length, 'the caret stays after what was typed');
  assert.ok(boxes.busy(el), 'one image still uploads');
  ups[0].reject(new Error('it is over the 20 MiB an image may be'));
  await done;
  assert.strictEqual(el.value, `see ${u.markdownImage(kept(2).path)} and more`, 'the failed one\'s placeholder goes with the newline after it');
  assert.ok(!boxes.busy(el) && el.getAttribute('aria-busy') === null && el.inputs === 3, 'settled, the dialog told of each change');
  assert.deepStrictEqual(warned, ['Cannot add a.png to the comment: it is over the 20 MiB an image may be']);
});

test('a placeholder deleted while its image uploads stays deleted; a box gone warns of nothing; a disabled box takes nothing', async () => {
  const ups = [], warned = [];
  const boxes = u.boxUploads({ upload: () => { const p = later(); ups.push(p); return p.promise; }, warn: t => warned.push(t) });
  const el = box('');
  const done = boxes.put(el, [file('a.png', 'image/png')], 'note');
  el.setRangeText('', 0, el.value.length, 'end');
  ups[0].resolve(kept(1));
  await done;
  assert.strictEqual(el.value, '');
  const gone = box('x ');
  const failed = boxes.put(gone, [file('b.png', 'image/png')], 'note');
  gone.isConnected = false;
  ups[1].reject(new Error('the server did not answer'));
  await failed;
  assert.deepStrictEqual(warned, [], 'no toast for a dialog closed meanwhile');
  const off = Object.assign(box('x'), { disabled: true });
  await boxes.put(off, [file('c.png', 'image/png')], 'note');
  assert.strictEqual(off.value, 'x');
  assert.strictEqual(ups.length, 2);
});

test('while a box of its dialog uploads, Enter that would send the dialog waits, a new line in a text box does not', () => {
  const key = (key, tagName, mods = {}) => ({ key, target: { tagName }, ...mods });
  assert.strictEqual(u.sendsText(key('Enter', 'TEXTAREA', { metaKey: true })), true, 'Cmd+Enter in the box');
  assert.strictEqual(u.sendsText(key('Enter', 'TEXTAREA', { ctrlKey: true })), true);
  assert.strictEqual(u.sendsText(key('Enter', 'INPUT')), true, 'Enter in the dialog\'s ticket field, which starts it');
  assert.strictEqual(u.sendsText(key('Enter', 'TEXTAREA')), false, 'a new line');
  assert.strictEqual(u.sendsText(key('Enter', 'TEXTAREA', { shiftKey: true })), false);
  assert.strictEqual(u.sendsText(key('Enter', 'BUTTON')), false, 'a button\'s click, which waits as a click does');
  assert.strictEqual(u.sendsText(key('Enter', 'TEXTAREA', { metaKey: true, isComposing: true })), false, 'an IME composing');
  assert.strictEqual(u.sendsText(key('a', 'INPUT', { metaKey: true })), false);
  assert.match(u.HOLDS, /\.modal/);
  for (const sel of ['.ok', '[data-c="save"]']) assert.ok(u.SENDS.split(', ').includes(sel), sel);
});

test('a composer\'s chips upload at once, eight at most, and hand over the uploaded ones', async () => {
  const ups = [], warned = [], released = [];
  let changes = 0;
  const big = new Set();
  const c = u.chips({
    fit: async f => (big.has(f.name) ? { ...f, size: 6 << 20 } : f), upload: () => { const p = later(); ups.push(p); return p.promise; },
    warn: t => warned.push(t), thumb: f => 'blob:' + f.name, release: url => released.push(url), changed: () => changes++,
  });
  const mine = c.items();
  const added = c.add([file('a.png', 'image/png'), file('b.png', 'image/png')]);
  assert.ok(c.busy() && c.ready().length === 0 && changes === 1);
  assert.deepStrictEqual(c.items().map(it => [it.thumb, it.state]), [['blob:a.png', 'busy'], ['blob:b.png', 'busy']]);
  await settle();
  ups[0].resolve(kept(1));
  ups[1].reject(new Error('the server did not answer'));
  await added;
  assert.ok(!c.busy());
  assert.deepStrictEqual(c.ready(), [{ path: kept(1).path, url: kept(1).url, type: 'image/png', name: 'a.png' }], 'with the name its file was attached under');
  assert.deepStrictEqual([u.imageNames(c.ready()), u.imageNames([{ path: '/p/x.png' }]), u.imageNames([{ path: '/p/x.png', name: 'image' }])], [{ [kept(1).path]: 'a.png' }, null, null]);
  assert.deepStrictEqual(warned, ['Cannot attach b.png: the server did not answer']);
  assert.strictEqual(u.chipTip({ ...c.items()[0], size: 78848 }), 'a.png · 77 KB', 'an uploaded chip keeps the name its file came with, not the name the server keeps it under');
  assert.strictEqual(c.items()[0].name, 'a.png');
  assert.deepStrictEqual(released, ['blob:b.png'], 'the failed one\'s thumbnail let go');

  // another chat's list, which an upload of the first still ends in
  const other = [];
  c.set(other);
  const late = c.add([file('c.png', 'image/png')]);
  c.set(mine);
  await settle();
  ups[2].resolve(kept(3));
  await late;
  assert.deepStrictEqual(other.map(it => it.path), [kept(3).path]);
  assert.strictEqual(mine.length, 1);

  // eight at most, and none over what a question takes
  c.put([kept(4), { path: '/elsewhere/x.png', url: 'https://example.com/x.png' }]);
  big.add('huge.png');
  const many = c.add(Array.from({ length: 7 }, (_, i) => file(i ? `n${i}.png` : 'huge.png', 'image/png')));
  assert.strictEqual(warned.at(-1), 'A question takes 8 images at most: 6 more fit');
  assert.strictEqual(mine.length, 8);
  await settle();
  assert.strictEqual(warned.at(-1), 'Cannot attach huge.png: it is 6.0 MiB, over the 3.75 MiB an image may be');
  for (const p of ups.slice(3)) p.resolve(kept(5));
  await many;
  assert.strictEqual(mine.length, 7);

  // dropped, then handed over
  c.drop(mine[0].id);
  const out = c.take();
  assert.strictEqual(out.length, 6);
  assert.ok(out.every(im => ['path,url,type', 'path,url,type,name'].includes(Object.keys(im).join())), 'a question\'s image: where it is, and the name it was attached with when it had one');
  assert.strictEqual(mine.length, 0);
  assert.ok(released.includes('blob:n1.png'), 'the thumbnails of the images handed over let go');
});

test('after a chip goes, the keyboard goes to the next chip\'s ×, else the one before, else the composer\'s box', () => {
  assert.strictEqual(u.afterRemoval(['1', '2', '3'], '2'), '3');
  assert.strictEqual(u.afterRemoval(['1', '2', '3'], '3'), '2');
  assert.strictEqual(u.afterRemoval(['1', '2', '3'], '1'), '2');
  assert.strictEqual(u.afterRemoval(['4'], '4'), '');
  assert.strictEqual(u.afterRemoval(['4'], '9'), '');
});

test('the images a text names go with it as a question\'s: the folder\'s first eight, each fitted, a copy uploaded where that changed it', async () => {
  const urlOf = p => (p.startsWith(FOLDER + '/') ? '/api/attachments/' + p.slice(FOLDER.length + 1) : '');
  const small = kept(1), large = kept(2), gone = kept(3), copy = kept(4);
  const files = { [small.url]: file('s.png', 'image/png'), [large.url]: { name: 'l.png', type: 'image/png', size: 9 << 20 } };
  const fitted = { name: 'l.jpg', type: 'image/jpeg', size: 2 << 20 };
  const uploaded = [], warned = [];
  const deps = {
    urlOf,
    load: async url => { if (!files[url]) throw new Error('it is no longer kept'); return files[url]; },
    fit: async f => (f.size > u.CHAT_MAX ? fitted : f),
    upload: async f => { uploaded.push(f); return copy; },
    warn: t => warned.push(t),
  };
  const text = `Look:\n${u.markdownImage(small.path)} ${u.markdownImage(large.path)}\n${u.markdownImage(gone.path)} ${u.markdownImage('/Users/me/Desktop/x.png')} ${u.markdownImage(small.path)}`;
  assert.deepStrictEqual(await u.questionImages(text, deps), [
    { path: small.path, url: small.url, type: 'image/png' },
    { path: copy.path, url: copy.url, type: 'image/png' },
  ]);
  assert.deepStrictEqual(uploaded, [fitted], 'only the one fitting changed');
  assert.deepStrictEqual(warned, ['Image 3 cannot go with the question: it is no longer kept']);

  warned.length = 0;
  const nine = Array.from({ length: 9 }, (_, i) => kept(i + 1));
  for (const im of nine) files[im.url] = file(im.name, 'image/png');
  const got = await u.questionImages(nine.map(im => u.markdownImage(im.path)).join('\n'), deps);
  assert.strictEqual(got.length, u.CHAT_IMAGES);
  assert.deepStrictEqual(warned, ['A question takes 8 images at most: the first 8 go with it']);

  warned.length = 0;
  const huge = kept('a');
  files[huge.url] = { name: huge.name, type: 'image/png', size: 9 << 20 };
  const stuck = await u.questionImages(u.markdownImage(huge.path), { ...deps, fit: async f => f });
  assert.deepStrictEqual(stuck, []);
  assert.deepStrictEqual(warned, ['Image 1 cannot go with the question: it is 9.0 MiB, over the 3.75 MiB an image may be']);
});

test('fileTip: an image shown from its file says the file and, once known, its size, never its folder', () => {
  assert.deepStrictEqual([u.fileTip('/srv/docs/attachments/2026-01-01/ab.png'), u.fileTip('/srv/docs/attachments/2026-01-01/ab.png', 78848), u.fileTip('')], ['ab.png', 'ab.png · 77 KB', 'image']);
  assert.strictEqual(u.fileTip('export-dialog.png', 14336), 'export-dialog.png · 14 KB', 'the name an image was attached with, once a question keeps it');
});

test('chipTip: a chip says its file and size, never the server path', () => {
  const cases = [
    [{ name: 'shot.png', size: 78848, path: '/srv/docs/attachments/2026-01-01/ab.png', state: 'ok' }, 'shot.png · 77 KB'],
    [{ name: 'big.png', size: 3 << 20, state: 'ok' }, 'big.png · 3.0 MB'],
    [{ name: 'tiny.png', size: 1, state: 'ok' }, 'tiny.png · 1 byte'],
    [{ name: 'shot.png', state: 'busy' }, 'Uploading shot.png…'],
    [{ path: '/srv/docs/attachments/x.png', state: 'ok' }, 'image'],
    [null, 'image'],
  ];
  for (const [it, want] of cases) assert.strictEqual(u.chipTip(it), want, JSON.stringify(it));
});
