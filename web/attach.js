'use strict';
// attach.js: images pasted or dropped into Workbench (CB.attach). Each goes to the attachments
// folder (POST /api/attachments, attachments.go: <docs_dir>/attachments/<day>/<hash>.<ext>), which
// answers its absolute path, which agents open and terminals take, and its url, which shows it; the
// still of a frame a review comment is drawn on goes to its ticket's instead (?key=, the attachments
// of its space's docs folder while it has one, shown by /api/attachments/<KEY>/<day>/<hash>.<ext>). A
// text box takes it as Markdown, ![image](<path>), in place of a placeholder while it uploads
// (textarea), and what would send the box's dialog waits for it; a chat composer downscales it first
// and shows it as a chip whose path goes with the question (tray); a terminal pastes its path
// (terminal.js, through intercept). A drop of files no zone takes is refused rather than opened in
// the tab. markdown.js renders an image whose path lies in the folder, as a note does (textHTML). The
// folder's absolute path is the server's (prefixOf: the attachments field of GET /api/agent/models,
// {dir, url}), or what an upload's path tells (prefixOfAnswer), kept for the next page as
// attach.prefix. The helpers (attachutil: the pure ones, and the uploads of text boxes, chips and a
// question's images given what uploads, fits and reads an image) are tested in test/attach.test.js;
// the browser sees them as the global attachutil.

const attachutil = (() => {
  const md = typeof mdIsAttachment === 'function' ? { mdIsAttachment } : require('./markdown.js');
  const UPLOAD_MAX = 20 << 20;           // bytes of an image POST /api/attachments takes
  const CHAT_BASE64 = 5 << 20;           // bytes of an image's base64 the API takes
  const CHAT_MAX = CHAT_BASE64 / 4 * 3;  // bytes of an image a question takes, whose base64 is 4/3 as long: 3.75 MiB
  const CHAT_EDGE = 2000;                // px of the longer side of an image a chat composer sends
  const CHAT_IMAGES = 8;                 // images a question takes
  const QUALITY = 0.9;                   // of the JPEG and WebP a downscale writes
  const SHRINK = 0.75;                   // of the longer side, each try a downscale makes past the JPEG at full size
  const SHRINK_TRIES = 4;
  // what answers POST /api/attachments where no server route takes it: none at all, or GET / taking its path
  const NO_ROUTE_STATUS = [404, 405];
  const NO_ROUTE = 'this server keeps no images: they need a loopback listen or allow_remote_terminals, and a config file';
  const PNG = 'image/png', JPEG = 'image/jpeg', WEBP = 'image/webp';
  const EXT = { [PNG]: 'png', [JPEG]: 'jpg', [WEBP]: 'webp', 'image/gif': 'gif' };
  // An image file the system gave no type, by its name.
  const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|svg)$/i;
  // A file of the folder, as the server names it below the folder: <day>/<hash>.<ext>.
  const FILE_IN_FOLDER = /^(\/.+)\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{32}\.(?:png|jpe?g|gif|webp)$/;
  // TICKET_FILE is what follows a ticket's key in the address of an image of its review kept in its space.
  const TICKET_FILE = /^\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{32}\.(?:png|jpe?g|gif|webp)$/;
  // The plain text an image copied with it carries in its place: object replacement characters
  // (U+FFFC, an image of a rich text: TextEdit, Notes, Pages) among blanks, or its address alone
  // (Firefox's Copy Image).
  const OBJECT_ONLY = /^[\s￼]*$/;
  const ADDRESS = /^(?:https?:\/\/|data:image\/|blob:)\S+$/i;
  // The elements a text box's text is sent from (a dialog, a review comment's composer), and the
  // buttons that send it.
  const HOLDS = '.modal, .cb-cm';
  const SENDS = '.ok, [data-c="save"]';

  const str = v => (typeof v === 'string' ? v : '');
  const count = v => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const sizeText = n => `${(n / 1048576).toFixed(1)} MiB`;
  const limitText = n => `${+(n / 1048576).toFixed(2)} MiB`;

  // isImage reports whether a file is an image: its type says so, or, typeless, its name.
  const isImage = f => !!f && (/^image\//i.test(str(f.type)) || (!str(f.type) && IMAGE_NAME.test(str(f.name))));

  // isFileRef reports whether a paste's or a drop's plain text only names its files: each line a
  // file:// URL or one of their names, as a file copied in the Finder pastes.
  function isFileRef(text, names = []) {
    const lines = str(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return lines.length > 0 && lines.every(l => /^file:\/\//i.test(l) || names.includes(l));
  }

  // standsIn reports whether a paste's or a drop's plain text only stands in for the images it
  // carries: nothing but blanks and object replacement characters, one address alone, or the files'
  // own names or file:// URLs (isFileRef).
  function standsIn(text, names = []) {
    const t = str(text);
    if (OBJECT_ONLY.test(t)) return true;
    const lines = t.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return (lines.length === 1 && ADDRESS.test(lines[0])) || isFileRef(t, names);
  }

  // pickImages is the image files a paste's or a drop's data carries (a DataTransfer: files, else
  // its items of kind file), none when it carries plain text too, unless that text only stands in
  // for them (standsIn): a text paste stays a text paste.
  function pickImages(dt) {
    if (!dt) return [];
    let files = [...(dt.files || [])];
    if (!files.length && dt.items) files = [...dt.items].filter(i => i && i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    const images = files.filter(isImage);
    if (!images.length) return [];
    const text = typeof dt.getData === 'function' ? str(dt.getData('text/plain')) : '';
    return standsIn(text, files.map(f => str(f.name))) ? images : [];
  }

  // sendsText reports whether a key would send the text of the dialog it is typed in: Enter with Cmd
  // or Ctrl, or Enter anywhere but in a text box, which takes it as a new line, and on a button, which
  // clicks it.
  const sendsText = e => !!e && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 &&
    (e.metaKey || e.ctrlKey || !/^(?:TEXTAREA|BUTTON)$/.test(str(e.target && e.target.tagName)));

  // placeholder is what stands in a text box for the nth image uploading into it at once.
  const placeholder = n => (n > 1 ? `![Uploading image ${n}…]()` : '![Uploading image…]()');

  // markdownImage is the Markdown a text box takes for an uploaded image: its absolute path, in
  // angle brackets when it has spaces or parentheses.
  const markdownImage = path => `![image](${/[\s()]/.test(path) ? `<${path}>` : path})`;

  // spaced is text put between before and after, the characters around the caret ('' at an edge),
  // set off by a space from a word on either side.
  const spaced = (text, before, after) => (before && !/\s/.test(before) ? ' ' : '') + text + (after && !/\s/.test(after) ? ' ' : '');

  // removal is the range a placeholder at at, len long, leaves once its image failed: the placeholder
  // and one space or newline after it, else before it.
  function removal(value, at, len) {
    let start = at, end = at + len;
    if (/[ \n]/.test(value.charAt(end))) end++;
    else if (start > 0 && /[ \n]/.test(value.charAt(start - 1))) start--;
    return { start, end };
  }

  // caretAfter is where a caret at pos goes once the text from start to end became len characters
  // long: past it, it moves with the text after; inside it or at its end, to the new end; before it,
  // nowhere. A caret left after a placeholder so stays after its image, never selecting it.
  const caretAfter = (pos, start, end, len) => (pos > end ? pos + len - (end - start) : pos > start ? start + len : pos);

  // folderOf is an absolute folder's path without the slashes it ends with, '' for anything else.
  const folderOf = p => (str(p).startsWith('/') ? str(p).replace(/(.)\/+$/, '$1') : '');

  // prefixOf is the attachments folder's absolute path an answer of the server names (its
  // attachments field, {dir, url}), '' when it names none.
  const prefixOf = json => folderOf(json?.attachments?.dir);

  // prefixOfPath is the attachments folder an uploaded image's path lies in, '' for a path that is
  // no file of a folder of attachments.
  const prefixOfPath = path => { const m = FILE_IN_FOLDER.exec(str(path)); return m ? m[1] : ''; };

  // prefixOfAnswer is the attachments folder an upload's answer (answerOf) tells, '' for an image
  // kept for a ticket's review in its space, which is no folder of the attachments the page shows.
  const prefixOfAnswer = a => (a && md.mdIsAttachment(a.url) ? prefixOfPath(a.path) : '');

  // isTicketAttachment reports whether url shows an image kept for the review of ticket key in its
  // space: /api/attachments/<key>/<day>/<name>.
  function isTicketAttachment(url, key) {
    const route = `/api/attachments/${str(key)}`;
    return !!key && str(url).startsWith(route) && TICKET_FILE.test(str(url).slice(route.length));
  }

  // answerOf checks what POST /api/attachments answered: {path, url, name, type, size, width?,
  // height?}, path absolute and url the attachments route's, or for an upload for ticket key's review
  // (?key=) its space's route too; null otherwise.
  function answerOf(json, key = '') {
    if (!json || typeof json !== 'object' || !str(json.path).startsWith('/') || !(md.mdIsAttachment(json.url) || isTicketAttachment(json.url, key))) return null;
    const out = { path: json.path, url: json.url, name: str(json.name), type: str(json.type), size: count(json.size) };
    if (count(json.width) && count(json.height)) Object.assign(out, { width: count(json.width), height: count(json.height) });
    return out;
  }

  // imageRefs are the Markdown images of a text as a text box writes them, ![alt](path) or
  // ![alt](<path>): where each starts and ends, its alt text and its path.
  function imageRefs(text) {
    return [...str(text).matchAll(/!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s()<>]+))\)/g)]
      .map(m => ({ start: m.index, end: m.index + m[0].length, alt: m[1], path: m[2] || m[3] }));
  }

  // imagePaths are the paths of the images a text names as Markdown that urlOf maps to an address
  // (markdown.js's mdAttachmentURL: the images of the folder), each once, in order.
  const imagePaths = (text, urlOf) => [...new Set(imageRefs(text).map(r => r.path).filter(p => urlOf(p)))];

  // asked is an image as a question takes it, {path, url, type}.
  // asked is an image as a question takes it; named, it keeps the name its file was attached with
  // ("image" is a chip's stand-in for none, not a name).
  const asked = im => { const name = str(im.name); return { path: im.path, url: im.url, type: str(im.type), ...(name && name !== 'image' ? { name } : {}) }; };
  // imageNames is the names of a question's images by path, as the question's request carries them
  // beside the paths; null with none to say.
  function imageNames(images) {
    const named = (Array.isArray(images) ? images : []).filter(im => im && str(im.name) && im.name !== 'image');
    return named.length ? Object.fromEntries(named.map(im => [im.path, im.name])) : null;
  }

  // keepImages is the images of a question as a chat keeps them, [{path, url, type}], the first
  // CHAT_IMAGES that are images of the folder.
  function keepImages(list) {
    return (Array.isArray(list) ? list : []).filter(i => i && str(i.path).startsWith('/') && md.mdIsAttachment(i.url)).slice(0, CHAT_IMAGES).map(asked);
  }

  // refusal says why the server took no image: a server without a route for it keeps none
  // (attachments.go answers why where it keeps none); else its words (a JSON error or a plain
  // message), else what its status means.
  function refusal(status, json, text) {
    if (NO_ROUTE_STATUS.includes(status)) return NO_ROUTE;
    const said = (json && typeof json === 'object' && str(json.error)) || str(text).trim();
    if (said) return said;
    return status === 413 ? `it is over the ${limitText(UPLOAD_MAX)} an image may be` : `the server answered ${status}`;
  }

  // sizeProblem says why a file is too large to send, max bytes at most; '' when it is not.
  // chipTip is a chip's tooltip: the file's name and its size ("shot.png · 77 KB"), never where the
  // server keeps it.
  const bytesText = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} ${n === 1 ? 'byte' : 'bytes'}`);
  function chipTip(it) {
    const x = it || {}, name = str(x.name) || 'image';
    if (x.state === 'busy') return `Uploading ${name}…`;
    return count(x.size) > 0 ? `${name} · ${bytesText(count(x.size))}` : name;
  }
  // fileTip is the tooltip of an image shown from its file alone, a sent question's or a text's: the
  // file's name, with its size once that is known, never its folder.
  const fileTip = (path, size) => chipTip({ name: str(path).split(/[\\/]/).pop(), size });
  const sizeProblem = (file, max) => (file && file.size > max ? `it is ${sizeText(file.size)}, over the ${limitText(max)} an image may be` : '');

  // needsDownscale reports whether an image ({width, height, size}) is over what a question takes.
  const needsDownscale = (im, { maxEdge = CHAT_EDGE, maxBytes = CHAT_MAX } = {}) => im.width > maxEdge || im.height > maxEdge || im.size > maxBytes;

  // fitSize is width × height scaled down to fit edge px on its longer side.
  function fitSize(width, height, edge) {
    const s = Math.min(1, edge / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
  }

  // encodings are the tries a downscale makes, in order, until one fits: the image's own kind at
  // maxEdge (PNG for screenshots and the first frame of a GIF, JPEG and WebP at QUALITY), JPEG at
  // QUALITY, then JPEG smaller and smaller.
  function encodings(type, maxEdge = CHAT_EDGE) {
    const own = type === JPEG || type === WEBP ? type : PNG;
    const out = [{ type: own, edge: maxEdge }];
    if (own !== JPEG) out.push({ type: JPEG, edge: maxEdge });
    let edge = maxEdge;
    for (let i = 0; i < SHRINK_TRIES; i++) {
      edge = Math.round(edge * SHRINK);
      out.push({ type: JPEG, edge });
    }
    return out;
  }

  // renamed is a file's name with the extension of type.
  const renamed = (name, type) => (str(name) || 'image').replace(/\.[^./]*$/, '') + '.' + (EXT[type] || 'png');

  // afterRemoval is the chip whose × takes the keyboard once the chip id of ids goes: the one after it,
  // else the one before it; '' when none is left, and the composer's box takes it.
  function afterRemoval(ids, id) {
    const at = ids.indexOf(id), rest = ids.filter(x => x !== id);
    return at < 0 ? '' : rest[Math.min(at, rest.length - 1)] || '';
  }

  // boxUploads takes the images pasted or dropped on text boxes (CB.attach.textarea), each box an
  // element as a textarea is: put types the placeholders of files at the caret of a box, then uploads
  // each (upload, as CB.attach.upload), whose placeholder becomes its Markdown, or goes with warn
  // saying why; busy tells whether images still upload into a box, which aria-busy shows too. Each
  // change fires input, so the dialogs that follow the text (whether it changed, which buttons work)
  // see it. put answers once every upload ended.
  function boxUploads({ upload, warn }) {
    const pending = new WeakMap(); // a box → the placeholders of the images uploading into it
    const marksOf = el => { if (!pending.has(el)) pending.set(el, new Set()); return pending.get(el); };

    // changed tells a text box's listeners its text changed, and whether images still upload into it.
    function changed(el) {
      if (marksOf(el).size) el.setAttribute('aria-busy', 'true'); else el.removeAttribute('aria-busy');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // swap puts text in place of a placeholder, the selection staying where it was in the text around
    // it (caretAfter); '' takes it out with a space or newline beside it. A placeholder deleted
    // meanwhile is left alone.
    function swap(el, mark, text) {
      const at = el.value.indexOf(mark);
      if (at < 0) return;
      const r = text ? { start: at, end: at + mark.length } : removal(el.value, at, mark.length);
      const [a, b] = [el.selectionStart, el.selectionEnd].map(pos => caretAfter(pos, r.start, r.end, text.length));
      el.setRangeText(text, r.start, r.end);
      el.setSelectionRange(a, b);
    }

    function put(el, files, kind) {
      if (el.disabled || el.readOnly) return Promise.resolve();
      const busy = marksOf(el), marks = [];
      for (let i = 0; i < files.length; i++) {
        let n = 1;
        while (busy.has(placeholder(n))) n++;
        busy.add(placeholder(n));
        marks.push(placeholder(n));
      }
      const a = el.selectionStart, b = el.selectionEnd;
      el.setRangeText(spaced(marks.join('\n'), el.value.charAt(a - 1), el.value.charAt(b)), a, b, 'end');
      el.focus({ preventScroll: true });
      changed(el);
      return Promise.all(files.map((f, i) => upload(f).then(r => swap(el, marks[i], markdownImage(r.path)), err => {
        swap(el, marks[i], '');
        if (el.isConnected) warn(`Cannot add ${f.name || 'the image'} to the ${kind}: ${err.message}`);
      }).finally(() => { busy.delete(marks[i]); changed(el); })));
    }

    return { put, busy: el => marksOf(el).size > 0 };
  }

  // chips is the list of a chat composer's images (CB.attach.tray), each {id, name, thumb, local,
  // state: 'busy' or 'ok', path, url, type}: items is the list shown, which belongs to the composer's
  // chat (set shows another's); add fits files for a question (fit, as CB.attach.downscale) and
  // uploads them at once (upload), CHAT_IMAGES at most in all, a failed one going with warn saying
  // why, and answers once they ended; put takes images uploaded already, [{path, url, type}]; drop
  // takes one out by id; take hands over the uploaded ones as a question takes them, emptying the
  // list. thumb makes a file's thumbnail and release lets one go; changed runs once add, put or drop
  // changed a list, and as an upload ends.
  function chips({ fit, upload, warn, thumb, release, changed }) {
    let list = [], seq = 0;
    const free = it => { if (it.local) release(it.thumb); };
    const ready = () => list.filter(it => it.state === 'ok').map(asked);
    const room = n => {
      const left = CHAT_IMAGES - list.length;
      if (n > left) warn(`A question takes ${CHAT_IMAGES} images at most${left > 0 ? `: ${left} more fit` : ''}`);
      return Math.max(0, Math.min(n, left));
    };
    function remove(it, owner) {
      const at = owner.indexOf(it);
      if (at >= 0) owner.splice(at, 1);
      free(it);
    }
    async function send(it, file, owner) {
      try {
        const small = await fit(file);
        const big = sizeProblem(small, CHAT_MAX);
        if (big) throw new Error(big);
        // the chip keeps the name the file came with: the server's answer names it by its hash
        const kept = await upload(small);
        Object.assign(it, kept, { name: it.name, size: count(kept.size) || count(small.size), state: 'ok' });
      } catch (err) {
        if (owner.includes(it)) warn(`Cannot attach ${it.name}: ${err.message}`);
        remove(it, owner);
      }
      changed();
    }
    return {
      items: () => list,
      set(next) { list = next; },
      add(files) {
        const owner = list, sent = [];
        for (const file of files.slice(0, room(files.length))) {
          const it = { id: ++seq, name: file.name || 'image', thumb: thumb(file), local: true, state: 'busy', path: '', url: '', type: '' };
          owner.push(it);
          sent.push(send(it, file, owner));
        }
        changed();
        return Promise.all(sent);
      },
      put(images) {
        for (const im of keepImages(images).slice(0, room(images.length))) list.push({ id: ++seq, name: 'image', thumb: im.url, local: false, state: 'ok', ...im });
        changed();
      },
      drop(id) {
        const it = list.find(i => String(i.id) === String(id));
        if (it) remove(it, list);
        changed();
      },
      busy: () => list.some(it => it.state === 'busy'),
      ready,
      take() {
        const out = ready();
        for (const it of list.splice(0)) free(it);
        return out;
      },
    };
  }

  // questionImages are the images a text names as Markdown that go with it as a question's,
  // [{path, url, type}], for an agent that cannot open their files: a task space's claude, held to
  // its folder. They are the first CHAT_IMAGES of the folder's (urlOf, as markdown.js's
  // mdAttachmentURL), each read (load, by its address and name) and fitted for a question (fit, as
  // CB.attach.downscale): one fitting changed goes as a copy uploaded (upload), so none is over what
  // a question takes. warn says which cannot go and why, and that those past the first CHAT_IMAGES
  // do not.
  async function questionImages(text, { urlOf, load, fit, upload, warn }) {
    const paths = imagePaths(text, urlOf);
    if (paths.length > CHAT_IMAGES) warn(`A question takes ${CHAT_IMAGES} images at most: the first ${CHAT_IMAGES} go with it`);
    const out = [];
    for (const [i, path] of paths.slice(0, CHAT_IMAGES).entries()) {
      try {
        const url = urlOf(path), file = await load(url, path.slice(path.lastIndexOf('/') + 1));
        const small = await fit(file);
        const big = sizeProblem(small, CHAT_MAX);
        if (big) throw new Error(big);
        out.push(small === file ? { path, url, type: str(file.type) } : asked({ ...(await upload(small)), name: '' }));
      } catch (err) {
        warn(`Image ${i + 1} cannot go with the question: ${err.message}`);
      }
    }
    return out;
  }

  return {
    UPLOAD_MAX, CHAT_BASE64, CHAT_MAX, CHAT_EDGE, CHAT_IMAGES, QUALITY, HOLDS, SENDS, isImage, isFileRef, standsIn, pickImages, sendsText,
    placeholder, markdownImage, spaced, removal, caretAfter, folderOf, prefixOf, prefixOfPath, prefixOfAnswer, isTicketAttachment, answerOf, imageRefs,
    imagePaths, keepImages, imageNames,
    refusal, chipTip, fileTip, sizeProblem, needsDownscale, fitSize, encodings, renamed, afterRemoval, boxUploads, chips, questionImages,
  };
})();

if (typeof module !== 'undefined') module.exports = attachutil;

if (typeof window !== 'undefined' && window.CB) (() => {
  const u = attachutil;
  const PREFIX_KEY = 'attach.prefix';
  const JPEG_FILL = 'white'; // what shows through an image's transparency once it is a JPEG, which keeps none
  const WARN_MS = 6000;      // how long a toast saying why an image did not go shows
  const X = '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const warn = text => toast(text, WARN_MS);

  // ---- the folder

  const prefix = () => mdAttachments().prefix;

  // learn takes the attachments folder's absolute path ('' for none), keeps it for the next page and
  // tells the views that render Markdown (cb:attachments {prefix}) once it changed.
  function learn(p) {
    if (!p || p === prefix()) return;
    mdAttachments({ prefix: p });
    store.set(PREFIX_KEY, p);
    CB.emit('attachments', { prefix: p });
  }

  mdAttachments({ prefix: u.folderOf(store.get(PREFIX_KEY, '')), origin: location.origin });
  fetch('/api/agent/models', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(j => learn(u.prefixOf(j))).catch(() => {});

  // ---- uploading

  // upload posts an image's bytes to the attachments folder (POST /api/attachments), or, given a
  // ticket's key, as an image of the ticket's review, kept in its space while it has one, and answers
  // where it went: {path, url, name, type, size, width?, height?}. It rejects with why, in words.
  async function upload(blob, { key = '' } = {}) {
    const big = u.sizeProblem(blob, u.UPLOAD_MAX);
    if (big) throw new Error(big);
    let res;
    try {
      res = await fetch('/api/attachments' + (key ? '?key=' + encodeURIComponent(key) : ''),
        { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    } catch {
      throw new Error('the server did not answer');
    }
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    if (!res.ok) throw new Error(u.refusal(res.status, json, text));
    const a = u.answerOf(json, key);
    if (!a) throw new Error('the server answered no place for it');
    learn(u.prefixOfAnswer(a));
    return a;
  }

  // load reads a kept image, by its address, as a file named name.
  async function load(url, name) {
    const r = await fetch(url, { cache: 'no-store' }).catch(() => null);
    if (!r || !r.ok) throw new Error(r ? 'it is no longer kept' : 'the server did not answer');
    const blob = await r.blob();
    return new File([blob], name, { type: blob.type });
  }

  // ---- what a paste or a drop carries

  const images = dt => u.pickImages(dt);
  const carriesFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

  // intercept takes pastes of images on el, and drops of them on dropOn (el itself by default),
  // before anything inside sees them (a terminal's xterm.js), handing their files to take; text
  // pastes and drops go on as they would. A drag of files over dropOn marks it .attach-over, and a
  // drop of files that are no images is refused rather than opened in the tab.
  function intercept(el, take, { dropOn = el } = {}) {
    el.addEventListener('paste', e => {
      const files = images(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      take(files);
    }, true);
    dropOn.addEventListener('dragover', e => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      dropOn.classList.add('attach-over');
    }, true);
    dropOn.addEventListener('dragleave', e => { if (!dropOn.contains(e.relatedTarget)) dropOn.classList.remove('attach-over'); }, true);
    dropOn.addEventListener('drop', e => {
      dropOn.classList.remove('attach-over');
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const files = images(e.dataTransfer);
      if (files.length) take(files); else toast('Only images can be dropped here');
    }, true);
  }

  // A drag of files over what takes no drop shows it cannot be dropped there, so a drop that misses
  // a box is not opened in the tab, leaving the page and what was typed in it.
  document.addEventListener('dragover', e => {
    if (!carriesFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  });
  document.addEventListener('drop', e => { if (carriesFiles(e) && !e.defaultPrevented) e.preventDefault(); });

  // ---- text boxes

  const boxes = u.boxUploads({ upload, warn });
  const taken = new WeakSet();

  // textarea takes images pasted or dropped on a text box: each goes in at the caret as a
  // placeholder, ![Uploading image…](), which becomes ![image](<path>) once it uploaded, or goes,
  // with a toast saying why, when it failed (attachutil.boxUploads). aria-busy tells an upload runs,
  // and what would send the box's dialog waits for it. kind names the box in the toasts.
  function textarea(el, { kind = 'text' } = {}) {
    if (!el || taken.has(el)) return el;
    taken.add(el);
    el.dataset.attach = kind;
    intercept(el, files => boxes.put(el, files, kind));
    return el;
  }

  // waits reports whether a text box of the dialog, popover or comment composer el lies in still
  // uploads an image, whose placeholder its text would keep for good if it were sent now.
  const waits = el => {
    const holder = el && el.closest ? el.closest(u.HOLDS) : null;
    return !!holder && !!holder.querySelector('[data-attach][aria-busy="true"]');
  };
  // holdBack stops a send while waits, saying why: before the page's own handlers, which the capture
  // phase at the document comes ahead of.
  function holdBack(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    toast('Wait for the images to upload');
  }
  document.addEventListener('keydown', e => { if (u.sendsText(e) && waits(e.target)) holdBack(e); }, true);
  document.addEventListener('click', e => {
    const b = e.target && e.target.closest ? e.target.closest(u.SENDS) : null;
    if (b && waits(b)) holdBack(e);
  }, true);

  // ---- chat composers

  // downscale fits an image for a question: at most maxEdge px on its longer side and maxBytes,
  // drawn on a canvas in the tries attachutil.encodings lists (PNG kept for screenshots, JPEG at 0.9
  // when that is still too large). An image within both, or one the browser cannot read (HEIC),
  // comes back untouched.
  async function downscale(file, { maxEdge = u.CHAT_EDGE, maxBytes = u.CHAT_MAX } = {}) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { return file; }
    try {
      if (!u.needsDownscale({ width: bmp.width, height: bmp.height, size: file.size }, { maxEdge, maxBytes })) return file;
      let blob = null;
      for (const t of u.encodings(file.type, maxEdge)) {
        const { width, height } = u.fitSize(bmp.width, bmp.height, t.edge);
        blob = await encode(bmp, width, height, t.type);
        if (blob.size <= maxBytes) break;
      }
      return new File([blob], u.renamed(file.name, blob.type), { type: blob.type });
    } finally {
      bmp.close();
    }
  }

  // encode draws an image at width × height and writes it as type.
  function encode(bmp, width, height, type) {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const g = canvas.getContext('2d');
    if (type === 'image/jpeg') { g.fillStyle = JPEG_FILL; g.fillRect(0, 0, width, height); }
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, width, height);
    return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('the browser cannot write it'))), type, u.QUALITY));
  }

  // lightbox shows an image full size over the page, where it was asked for: a click anywhere or Esc
  // closes it and gives the keyboard back to what opened it.
  function lightbox(url, name, from) {
    const box = document.createElement('div');
    box.className = 'lightbox attach-lb';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', name);
    box.tabIndex = -1;
    box.innerHTML = `<img src="${esc(url)}" alt="${esc(name)}"><span class="attach-lb-name">${esc(name)}</span>`;
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); if (from && from.isConnected) from.focus({ preventScroll: true }); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    box.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(box);
    box.focus({ preventScroll: true });
  }

  // tray shows a chat composer's images as chips in el (attachutil.chips): a thumbnail each, which
  // opens the image once it uploaded, a spinner while it uploads and × to drop it, after which the
  // keyboard goes to the next chip's ×, else the composer's box (input). Its list belongs to the
  // composer's chat (set shows another's); add downscales files for a question and uploads them at
  // once, at most CHAT_IMAGES in all, a failed one going with a toast saying why; put takes images
  // uploaded already, [{path, url, type}]; take hands over the uploaded ones as a question takes
  // them, emptying the list. changed runs on every change.
  function tray(el, { changed: onChange = () => {}, input = null } = {}) {
    let shown = '';
    el.classList.add('attach-tray', 'hidden');
    const list = u.chips({ fit: downscale, upload, warn, thumb: f => URL.createObjectURL(f), release: url => URL.revokeObjectURL(url),
      changed: () => { draw(); onChange(); } });
    // draw shows the list's chips, drawing them again only when one came, went or uploaded. A chip
    // already shown stays; new ones come in, gone ones leave and the tray eases to its new size
    // (MO-flows-2, CB.motion.list); the tray grows in with its first chip and closes after its last.
    const keyOf = c => c.dataset.id || '';
    function chipEl(it) {
      const img = `<img src="${esc(it.thumb)}" alt="">`, t = document.createElement('template');
      t.innerHTML = `<span class="attach-chip${it.state === 'busy' ? ' busy' : ''}" title="${esc(u.chipTip(it))}">` +
        // uploading, the thumbnail stays a button, disabled, saying so (w127c)
        (it.state === 'busy' ? `<button type="button" class="attach-open" data-attach-open="${it.id}" disabled title="Uploading…" aria-label="Show ${esc(it.name)} full size">${img}</button><span class="ld-spin"></span>`
          : `<button type="button" class="attach-open" data-attach-open="${it.id}" aria-label="Show ${esc(it.name)} full size">${img}</button>`) +
        `<button type="button" class="attach-x" data-attach-x="${it.id}" title="Remove the image" aria-label="Remove the image">${X}</button></span>`;
      const c = t.content.firstElementChild;
      c.dataset.id = it.id;
      c.dataset.st = it.state;
      return c;
    }
    function draw() {
      const items = list.items(), sig = items.map(it => it.id + it.state).join();
      if (sig === shown) return;
      shown = sig;
      const M = CB.motion && !CB.motion.reduced() ? CB.motion : null, hidden = el.classList.contains('hidden');
      if (!items.length) {
        const shut = () => { el.replaceChildren(); el.classList.add('hidden'); el.classList.remove('attach-none'); };
        if (!M || hidden) { shut(); return; }
        const anims = M.list(el, () => { el.replaceChildren(); el.classList.add('attach-none'); }, keyOf, { box: el, also: ['paddingTop'] });
        Promise.all(anims.map(a => a.finished.catch(() => {}))).then(() => { if (!list.items().length) shut(); });
        return;
      }
      const had = new Map([...el.children].filter(c => !c.classList.contains('mo-ghost')).map(c => [c.dataset.id, c]));
      const nodes = items.map(it => { const old = had.get(String(it.id)); return old && old.dataset.st === it.state ? old : chipEl(it); });
      el.classList.remove('attach-none');
      if (hidden) { el.replaceChildren(...nodes); el.classList.remove('hidden'); if (M) M.enter(el); return; }
      if (M) M.list(el, () => el.replaceChildren(...nodes), keyOf, { box: el }); else el.replaceChildren(...nodes);
    }
    el.addEventListener('click', e => {
      const open = e.target.closest('[data-attach-open]:not(:disabled)'), shownIt = open && list.items().find(it => String(it.id) === open.dataset.attachOpen);
      if (shownIt) { e.preventDefault(); lightbox(shownIt.url || shownIt.thumb, u.chipTip(shownIt), open); return; }
      const x = e.target.closest('[data-attach-x]');
      if (!x) return;
      e.preventDefault();
      const id = x.dataset.attachX, next = e.detail === 0 ? u.afterRemoval(list.items().map(it => String(it.id)), id) : '';
      list.drop(id);
      const to = (next && el.querySelector(`[data-attach-x="${next}"]`)) || input;
      if (to) to.focus({ preventScroll: true });
    });
    return {
      set(next) { list.set(next); draw(); },
      add: files => list.add(files),
      put: imgs => list.put(imgs),
      busy: list.busy,
      ready: list.ready,
      take() {
        const out = list.take();
        draw();
        return out;
      },
    };
  }

  // thumbsHTML is a question's images as thumbnails, each opening the image in the lightbox (shown,
  // below); '' for none.
  function thumbsHTML(imgs) {
    const list = u.keepImages(imgs);
    return list.length ? `<div class="attach-thumbs">${list.map(im => `<a class="attach-thumb" href="${esc(im.url)}" title="${esc(u.fileTip(im.name || im.path))}">` +
      `<img src="${esc(im.url)}" alt="${esc(im.name || 'image')}" loading="lazy"></a>`).join('')}</div>` : '';
  }

  // ---- what a text names

  // imagesIn is the images of the folder a text names as Markdown, as a question takes them
  // ([{path, url, type}], attachutil.questionImages): the first CHAT_IMAGES, each downscaled as a
  // chat composer's are and uploaded again when that changed it, a toast saying which could not go.
  // They go along with the text when it becomes a question, for an agent that cannot open their
  // files: a task space's claude, held to its folder.
  const imagesIn = text => u.questionImages(text, { urlOf: mdAttachmentURL, load, fit: downscale, upload, warn });

  // textHTML is a plain text, a note's, as HTML: its Markdown images of the folder show as markdown.js
  // shows them (.md-attach), each opening full size in the lightbox, and the rest stays text, other
  // images' Markdown included.
  function textHTML(text) {
    const s = String(text || '');
    let html = '', at = 0;
    for (const r of u.imageRefs(s)) {
      const url = mdAttachmentURL(r.path);
      if (!url) continue;
      html += esc(s.slice(at, r.start)) + `<a class="md-attach" href="${esc(url)}" title="${esc(u.fileTip(r.path))}">` +
        `<img class="md-attach" src="${esc(url)}" alt="${esc(r.alt)}" loading="lazy"></a>`;
      at = r.end;
    }
    return html + esc(s.slice(at));
  }

  // An image shown from its file, a sent question's thumbnail or one in rendered text, opens in the
  // lightbox where it stands instead of leaving the page; a modified click keeps the browser's own.
  // Its tooltip gains the file's size the first time the pointer or the keyboard reaches it.
  const SHOWN = 'a.attach-thumb, a.md-attach';
  const nameOf = a => a.title || (a.getAttribute('href') || '').split('?')[0].split('/').pop() || 'image';
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest(SHOWN);
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    lightbox(a.href, nameOf(a), a);
  });
  function sized(e) {
    const a = e.target.closest && e.target.closest(SHOWN);
    if (!a || a.dataset.sized) return;
    a.dataset.sized = '1';
    const name = nameOf(a);
    fetch(a.href, { method: 'HEAD' }).then(r => { const n = r.ok ? +r.headers.get('content-length') : 0; if (n > 0 && a.title === name) a.title = u.fileTip(name, n); }).catch(() => {});
  }
  document.addEventListener('pointerover', sized);
  document.addEventListener('focusin', sized);

  CB.attach = { upload, images, textarea, downscale, intercept, tray, thumbsHTML, imagesIn, textHTML, prefix, url: mdAttachmentURL };
})();
