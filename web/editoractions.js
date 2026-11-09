'use strict';
// editoractions.js: the editor's commands, keybindings and context menu. Each command is a Monaco
// action on every editor (CB.editor.addAction), so it shows in the F1 palette with its keys; the
// context menu (CB.menu, opened by CB.editor.onContextMenu and Shift+F10) runs the same commands,
// and Monaco's own ones through editor.trigger, and review.js's (Add Review Comment…, Ask the Agent
// about this change). It also replaces CB.findUsages with Workbench's usages panel. The pure helpers
// (actionutil: Copy Special formats, links, the Find in Files, git and Claude Code helpers) are
// shared with findinfiles.js, gitpanel.js and claude.js and tested in node. Loads after editor.js and
// ctxmenu.js.

const actionutil = (() => {
  const basename = p => String(p).slice(String(p).lastIndexOf('/') + 1);
  const dirname = p => (String(p).includes('/') ? String(p).slice(0, String(p).lastIndexOf('/')) : '');
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---- selections and Copy Special

  // lineSpan is the 1-based lines a selection covers; one ending at column 1 of a later line leaves
  // that line out, as in IntelliJ.
  function lineSpan(sel) {
    const a = Math.min(sel.startLineNumber, sel.endLineNumber);
    let b = Math.max(sel.startLineNumber, sel.endLineNumber);
    const endCol = sel.endLineNumber >= sel.startLineNumber ? sel.endColumn : sel.startColumn;
    if (b > a && endCol === 1) b--;
    return [a, b];
  }

  const spanText = (a, b) => (a === b ? String(a) : `${a}-${b}`);

  // FENCE_TAG maps Monaco language ids to the tags Markdown fences use.
  const FENCE_TAG = {
    go: 'go', typescript: 'ts', javascript: 'js', json: 'json', yaml: 'yaml', markdown: 'md', pgsql: 'sql', sql: 'sql', mysql: 'sql', proto: 'proto',
    shell: 'sh', dockerfile: 'dockerfile', ini: 'ini', makefile: 'makefile', gomod: '', python: 'python', rust: 'rust', html: 'html', css: 'css',
    scss: 'scss', less: 'less', xml: 'xml', c: 'c', cpp: 'cpp', java: 'java', kotlin: 'kotlin', swift: 'swift', csharp: 'csharp', ruby: 'ruby',
    php: 'php', lua: 'lua', hcl: 'hcl', graphql: 'graphql', powershell: 'powershell', plaintext: '',
  };
  const fenceTag = lang => (lang in FENCE_TAG ? FENCE_TAG[lang] : lang && /^[\w+-]+$/.test(lang) ? lang : '');

  // fence is a run of backticks longer than any in code, three at least.
  function fence(code) {
    let longest = 0;
    for (const m of String(code).matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
    return '`'.repeat(Math.max(3, longest + 1));
  }

  // codeBlock is code in a Markdown fence tagged with its language, under a header line (none when
  // empty), ending with a newline.
  function codeBlock(header, code, lang) {
    const f = fence(code);
    return `${header ? header + '\n' : ''}${f}${fenceTag(lang)}\n${code}\n${f}\n`;
  }

  // deepLink is Workbench's link to a file (app.js stateHash's scheme): ranges, 0-based inclusive
  // [a, b] pairs, go in l= and are highlighted when the link opens; without them c= only places the
  // caret on a 1-based line.
  function deepLink(base, pid, path, ranges, caretLine) {
    const q = { p: pid, f: path };
    if (ranges && ranges.length) q.l = ranges.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}-${b + 1}`)).join(',');
    else q.c = String(caretLine || 1);
    return base + '#' + new URLSearchParams(q).toString();
  }

  const isMarkdown = path => /\.(md|markdown|mdx)$/i.test(String(path || ''));

  // githubLink is the GitHub URL of lines a..b (1-based; none for a = 0) from GET /api/git/remote's
  // answer, with a note when the page may show other lines than the editor; null without a GitHub
  // remote. Markdown gets ?plain=1, or GitHub renders it and drops the line anchors.
  function githubLink(remote, a, b) {
    if (!remote || !remote.blob) return null;
    const plain = isMarkdown(remote.rel) ? '?plain=1' : '';
    const lines = a ? `#L${a}${b && b !== a ? `-L${b}` : ''}` : '';
    const notes = [];
    if (remote.refKind === 'branch') notes.push(`HEAD is not pushed yet: the link shows ${remote.ref} as GitHub has it`);
    else if (remote.refKind === 'default') notes.push(`${remote.branch || 'this commit'} is not on GitHub: the link shows ${remote.ref}`);
    else if (remote.refKind === 'local') notes.push(`${remote.ref} may not be on GitHub`);
    if (remote.tracked === false) notes.push('the file is not committed');
    else if (remote.dirty) notes.push('the file has uncommitted changes, so its lines may differ');
    return { url: remote.blob + plain + lines, note: notes.join('; ') };
  }

  // githubURL is githubLink's URL alone, or null.
  const githubURL = (remote, a, b) => { const l = githubLink(remote, a, b); return l ? l.url : null; };

  // commitLink is the GitHub page of a commit, or null.
  const commitLink = (remote, sha) => (remote && remote.web && sha ? `${remote.web}/commit/${sha}` : null);

  // ideURL opens path at a 1-based line in IntelliJ IDEA (scheme idea) or GoLand (goland), through
  // the URL scheme each registers.
  const ideURL = (scheme, path, line) => `${scheme}://open?file=${encodeURIComponent(path)}${line ? `&line=${line}` : ''}`;

  // searchText is what Search with Google looks for: whitespace collapsed, 200 characters at most.
  const searchText = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const googleURL = s => { const q = searchText(s); return q ? 'https://www.google.com/search?q=' + encodeURIComponent(q) : null; };

  // relTo is path relative to dir when it lies inside it, else null.
  function relTo(path, dir) {
    if (!path || !dir) return null;
    const d = String(dir).replace(/\/+$/, '');
    return String(path).startsWith(d + '/') ? String(path).slice(d.length + 1) : null;
  }

  // repoOf is the repo holding a project-relative path: the S.changes.repos entry with the longest
  // path that contains it ('' is the project root's own repo), or null.
  function repoOf(rel, repos) {
    let best = null;
    for (const r of repos || []) {
      const p = r && typeof r.path === 'string' ? r.path : null;
      if (p == null || (p && rel !== p && !String(rel).startsWith(p + '/'))) continue;
      if (!best || p.length > best.path.length) best = r;
    }
    return best;
  }

  // reference is Copy Reference's text: a Go file's import path and the symbols enclosing a 0-based
  // line, from gopls's flat outline (GET /api/symbols: depth, start, end, name), like
  // example.com/m/pkg.(*server).handle; for other files rel:line.
  function reference({ importPath, symbols, line, rel, language }) {
    if (language === 'go' && importPath) {
      const inside = (symbols || []).filter(s => s && s.start <= line && line <= s.end).sort((x, y) => (x.depth || 0) - (y.depth || 0));
      return [importPath, ...inside.map(s => s.name)].join('.');
    }
    return `${rel}:${line + 1}`;
  }

  // kbdLabel shows a key spec like 'Mod+Alt+K' (Mod: Cmd on macOS, Ctrl elsewhere; Ctrl is the
  // Control key) as macOS shows keys (⌃⌥⇧⌘K) or as Ctrl+Alt+K; ' / ' separates alternatives.
  const KEY_MAC = { Left: '←', Right: '→', Up: '↑', Down: '↓', Enter: '↩', Escape: 'Esc', Backspace: '⌫', Backslash: '\\' };
  const KEY_TEXT = { Left: '←', Right: '→', Up: '↑', Down: '↓', Backslash: '\\' };
  function kbdLabel(spec, mac) {
    if (!spec) return '';
    return String(spec).split(' / ').map(one => {
      const parts = one.split('+'), key = parts.pop(), has = m => parts.includes(m);
      if (mac) return (has('Ctrl') ? '⌃' : '') + (has('Alt') ? '⌥' : '') + (has('Shift') ? '⇧' : '') + (has('Mod') || has('Cmd') ? '⌘' : '') + (KEY_MAC[key] || key);
      return [...(has('Ctrl') || has('Mod') ? ['Ctrl'] : []), ...(has('Alt') ? ['Alt'] : []), ...(has('Shift') ? ['Shift'] : []), KEY_TEXT[key] || key].join('+');
    }).join(' / ');
  }

  // ---- Claude Code

  const utf8Length = s => { let n = 0; for (const ch of String(s)) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; };

  // pasteText is what Send to Claude Code types into claude's prompt: "<path>:<lines>" over the
  // lines in a fenced block, the path relative to the session's directory when it lies inside it;
  // for an empty selection only "<path>:<line> ", to go on typing after.
  function pasteText({ path, cwd, a, b, code, language, empty }) {
    const shown = relTo(path, cwd) || path;
    if (empty) return `${shown}:${a} `;
    return codeBlock(`${shown}:${spanText(a, b)}`, code, language);
  }

  // askText is the question Ask About Selection sends to the walkthrough chat: the question, then
  // the lines it is about under "<rel>:<lines>", kept under max UTF-8 bytes (the server takes 8 KiB):
  // code that does not fit is cut at a line, saying how many lines were left out.
  function askText({ question, rel, a, b, code, language }, max = 6000) {
    const head = `${question && question.trim() ? question.trim() + '\n\n' : ''}${rel}:${spanText(a, b)}\n`;
    const lines = String(code).split('\n');
    const build = (n, chars) => {
      const shown = lines.slice(0, n);
      if (chars != null) shown[n - 1] = shown[n - 1].slice(0, chars) + '…';
      const more = lines.length - n;
      return head + codeBlock('', shown.join('\n'), language) + (more ? `(${more} more line${more === 1 ? '' : 's'} left out; the file has them)\n` : '');
    };
    if (utf8Length(build(lines.length)) <= max) return build(lines.length);
    let lo = 1, hi = lines.length - 1;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (utf8Length(build(mid)) <= max) lo = mid; else hi = mid - 1; }
    if (utf8Length(build(lo)) <= max) return build(lo);
    let c = lines[0].length;
    while (c > 0 && utf8Length(build(1, c)) > max) c = Math.floor(c * 0.8);
    return build(1, c);
  }

  // claudeTarget picks the session Send to Claude Code pastes into, from GET /api/sessions: the
  // terminal shown in the bottom panel when it runs claude, else the workspace's ticket session,
  // else its claude session active most recently; null when none runs claude. A session runs
  // claude by its tag (kind), not its command: the native install shows as a version number.
  function claudeTarget(sessions, { shown, workspace } = {}) {
    const live = s => !!s && !s.dead && s.kind === 'claude';
    const all = Array.isArray(sessions) ? sessions : [];
    const sh = shown ? all.find(s => s.name === shown) : null;
    if (live(sh)) return sh;
    const mine = all.filter(s => live(s) && (!workspace || s.workspace === workspace));
    return mine.find(s => s.role === 'ticket') || [...mine].sort((x, y) => (y.activity || 0) - (x.activity || 0))[0] || null;
  }

  // sessionLabel names a claude session the way the terminal tabs do: by its name.
  const sessionLabel = s => (s && s.name) || '';

  // ---- Find in Files

  // parseMasks reads Find in Files' file masks ("*.go, !*_test.go") as the server does.
  function parseMasks(s) {
    const out = [];
    for (let m of String(s || '').split(',')) {
      m = m.trim();
      const exclude = m.startsWith('!');
      m = m.replace(/^!/, '').trim().replace(/^\.\//, '').replace(/^\/+/, '');
      if (m) out.push({ glob: m, exclude });
    }
    return out;
  }

  // globRE is a git glob pathspec as a case-insensitive RegExp: ** crosses directories, * and ?
  // stay within one, [...] is a class.
  function globRE(glob) {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i];
      if (c === '*' && glob[i + 1] === '*') {
        const slashAfter = glob[i + 2] === '/', atStart = i === 0 || glob[i - 1] === '/';
        if (atStart && slashAfter) { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i++; }
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else if (c === '[') {
        const end = glob.indexOf(']', i + 1);
        if (end < 0) re += '\\[';
        else { re += '[' + glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']'; i = end; }
      } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
    }
    return new RegExp('^' + re + '$', 'i');
  }

  // maskMatch tells whether a file passes the masks; rel is its path from the search's directory. A
  // mask without a slash matches the file name in any directory.
  function maskMatch(masks, rel) {
    const hit = m => globRE(m.glob.includes('/') ? m.glob : '**/' + m.glob).test(rel);
    const inc = masks.filter(m => !m.exclude), exc = masks.filter(m => m.exclude);
    return (!inc.length || inc.some(hit)) && !exc.some(hit);
  }

  // mergeRanges sorts [start, end) ranges and joins the overlapping ones.
  function mergeRanges(ranges) {
    const out = [];
    for (const [s, e] of [...(ranges || [])].filter(r => r && r[1] > r[0]).sort((x, y) => x[0] - y[0])) {
      const last = out[out.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]);
    }
    return out;
  }

  // markHTML is a result line as HTML with its matches in <mark>; esc escapes text. trim drops the
  // line's indentation.
  function markHTML(text, ranges, esc, { trim = true, max = 300 } = {}) {
    let t = String(text), rs = mergeRanges(ranges);
    if (trim) { const lead = t.length - t.trimStart().length; t = t.slice(lead); rs = rs.map(([s, e]) => [s - lead, e - lead]).filter(([, e]) => e > 0).map(([s, e]) => [Math.max(0, s), e]); }
    if (t.length > max) { t = t.slice(0, max); rs = rs.filter(([s]) => s < max).map(([s, e]) => [s, Math.min(e, max)]); }
    let html = '', at = 0;
    for (const [s, e] of rs) { html += esc(t.slice(at, s)) + '<mark>' + esc(t.slice(s, e)) + '</mark>'; at = e; }
    return html + esc(t.slice(at));
  }

  // cutLine cuts a long line around its first match as the server does: at most max characters,
  // ranges moved along, cut the characters left out at the start.
  function cutLine(line, ranges, max = 400) {
    const text = String(line);
    if (text.length <= max) return { text, cut: 0, ranges: mergeRanges(ranges) };
    const rs = mergeRanges(ranges), first = rs.length ? rs[0][0] : 0;
    const start = clamp(first - 80, 0, Math.max(0, text.length - max));
    return { text: text.slice(start, start + max), cut: start, ranges: rs.map(([s, e]) => [s - start, e - start]).filter(([s, e]) => e > 0 && s < max).map(([s, e]) => [Math.max(0, s), Math.min(e, max)]) };
  }

  // hitsByLine turns matches found in a model (Monaco ranges, 1-based) into Find in Files results
  // like the server's: one per line, its first-line part of each match, at most perFile lines.
  function hitsByLine(ranges, lineText, base, perFile = 100) {
    const by = new Map();
    for (const r of ranges || []) {
      const n = r.startLineNumber, text = lineText(n);
      const end = r.endLineNumber > n ? text.length + 1 : r.endColumn;
      if (!by.has(n)) { if (by.size >= perFile) continue; by.set(n, []); }
      by.get(n).push([r.startColumn - 1, Math.max(r.startColumn - 1, Math.min(end - 1, text.length))]);
    }
    return [...by].sort((x, y) => x[0] - y[0]).map(([n, rs]) => {
      const c = cutLine(lineText(n), rs);
      return { ...base, line: n - 1, col: (c.ranges[0] ? c.ranges[0][0] : 0) + c.cut, text: c.text, cut: c.cut, ranges: c.ranges, unsaved: true };
    });
  }

  // mergeUnsaved puts the matches of files with unsaved edits (searched in the editor) in place of
  // the server's for those files, sorted by path and line.
  function mergeUnsaved(matches, unsaved) {
    const out = (matches || []).filter(m => !unsaved.has(m.path));
    for (const list of unsaved.values()) out.push(...list);
    return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : x.line - y.line));
  }

  // groupByFile groups results by file, keeping their order.
  function groupByFile(matches) {
    const groups = [], at = new Map();
    (matches || []).forEach((m, i) => {
      if (!at.has(m.path)) { at.set(m.path, groups.length); groups.push({ path: m.path, rel: m.rel || m.path, items: [] }); }
      groups[at.get(m.path)].items.push({ m, i });
    });
    return groups;
  }

  const countHits = matches => (matches || []).reduce((n, m) => n + Math.max(1, (m.ranges || []).length), 0);

  // findSummary is the line above the results: "12 matches in 3 files · 25 ms".
  function findSummary({ hits, files, ms, truncated, timedOut }) {
    const n = `${hits}${truncated ? '+' : ''} match${hits === 1 && !truncated ? '' : 'es'}`;
    return `${n} in ${files} file${files === 1 ? '' : 's'}${ms != null ? ` · ${ms} ms` : ''}${timedOut ? ' · timed out' : ''}`;
  }

  // ---- git

  // ago is a unix time as IntelliJ-short relative age.
  function ago(t, now = Date.now() / 1000) {
    const s = Math.max(0, now - t), d = s / 86400;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (d < 30) return `${Math.floor(d)} d ago`;
    if (d < 365) return `${Math.floor(d / 30)} mo ago`;
    return `${Math.floor(d / 365)} y ago`;
  }

  const isUncommitted = sha => /^0+$/.test(String(sha || ''));

  // blameRows is GET /api/git/blame's answer as rows by line: each with its commit's details, first
  // set on the first line of a run of lines from one commit.
  function blameRows(res) {
    const commits = (res && res.commits) || {};
    let prev = null;
    return [...((res && res.lines) || [])].sort((x, y) => x.line - y.line).map(l => {
      const c = commits[l.commit] || {}, unc = isUncommitted(l.commit);
      const row = { line: l.line, orig: l.orig, commit: l.commit, short: unc ? '' : String(l.commit).slice(0, 8), uncommitted: unc, author: unc ? '' : c.author || '', mail: c.mail || '', time: c.time || 0, summary: unc ? '' : c.summary || '', file: c.file || '', first: !prev || prev.commit !== l.commit || prev.line !== l.line - 1 };
      prev = row;
      return row;
    });
  }

  // blameText is a line's annotation: "Author, 3 mo ago · summary".
  const blameText = (r, now) => (r.uncommitted ? 'Not committed yet' : `${r.author || 'unknown'}, ${ago(r.time, now)} · ${r.summary}`);

  // patchRows reads a git log -L patch: rows {kind: meta|hunk|add|del|ctx, sign, text, oldNo, newNo},
  // the line numbers 1-based in the commit's parent and in the commit, from the hunk headers.
  function patchRows(patch) {
    const lines = String(patch || '').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    let o = 0, n = 0, inHunk = false;
    const meta = l => ({ kind: 'meta', sign: '', text: l, oldNo: null, newNo: null });
    return lines.map(l => {
      if (l.startsWith('diff --git ')) { inHunk = false; return meta(l); }
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (h) { inHunk = true; o = +h[1]; n = +h[2]; return { kind: 'hunk', sign: '', text: l, oldNo: null, newNo: null }; }
      if (!inHunk || l.startsWith('\\')) return meta(l); // the file header; "\ No newline at end of file"
      const sign = l[0] || ' ';
      if (sign === '+') return { kind: 'add', sign, text: l.slice(1), oldNo: null, newNo: n++ };
      if (sign === '-') return { kind: 'del', sign, text: l.slice(1), oldNo: o++, newNo: null };
      return { kind: 'ctx', sign: ' ', text: l.slice(1), oldNo: o++, newNo: n++ };
    });
  }

  // historyNote explains GET /api/git/history's answer for 1-based lines a..b asked about.
  function historyNote(res, a, b) {
    if (!res) return '';
    if (res.uncommitted) return 'These lines are not committed yet: they have no history.';
    const notes = [];
    if (res.mapped && res.end >= 0) notes.push(`Followed as lines ${spanText(res.start + 1, res.end + 1)} of HEAD (the file has uncommitted changes)`);
    else if (res.mapped) notes.push('The file has uncommitted changes');
    if (res.truncated) notes.push(`the ${(res.commits || []).length} latest commits`);
    return notes.join('; ');
  }

  return {
    basename, dirname, lineSpan, spanText, fenceTag, fence, codeBlock, deepLink, isMarkdown, githubLink, githubURL, commitLink, ideURL, searchText, googleURL,
    relTo, repoOf, reference, kbdLabel, utf8Length, pasteText, askText, claudeTarget, sessionLabel, parseMasks, globRE, maskMatch, mergeRanges,
    markHTML, cutLine, hitsByLine, mergeUnsaved, groupByFile, countHits, findSummary, ago, isUncommitted, blameRows, blameText, patchRows, historyNote,
  };
})();

if (typeof module !== 'undefined') module.exports = actionutil;

if (typeof document !== 'undefined') (() => {
  const U = actionutil;
  const CB = window.CB;
  if (!CB || !CB.editor || !CB.monaco) { console.error('editoractions.js: load it after editor.js'); return; }
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '') || /Mac OS X/.test(navigator.userAgent || '');
  // the server shows files in the file manager only for a browser on its own machine
  const LOCAL = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname);
  const kbd = spec => U.kbdLabel(spec, MAC);
  const say = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.log(msg));
  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const appState = () => (typeof S !== 'undefined' && S) || null;
  const projectOf = pid => { const s = appState(); return (s && Array.isArray(s.projects) && s.projects.find(p => p.id === pid)) || null; };
  // app.js's functions are global function declarations, so they are window properties
  const appFn = name => (typeof window[name] === 'function' ? window[name] : null);
  function callApp(name, ...args) {
    const fn = appFn(name);
    if (!fn) { console.warn(`editoractions: app.js has no ${name}()`); return undefined; }
    return fn(...args);
  }
  let monaco = null;

  // api calls the server: params go in the URL, body is text, json a JSON body. Errors carry the
  // HTTP status and the parsed JSON body (a 409's reason).
  async function api(method, path, params = {}, { body, json, signal } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v != null) qs.append(k, v);
    const q = qs.toString();
    const headers = json !== undefined ? { 'Content-Type': 'application/json' } : body != null ? { 'Content-Type': 'text/plain;charset=utf-8' } : undefined;
    const res = await fetch('/api/' + path + (q ? '?' + q : ''), { method, headers, body: json !== undefined ? JSON.stringify(json) : body, signal });
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw Object.assign(new Error('unauthorized'), { status: 401 }); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* a plain message */ }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || text.trim() || res.statusText), { status: res.status, data });
    return data;
  }

  // gopls asks a gopls-backed endpoint about a file the way the editor's providers do: naming the
  // unsaved buffer's version (the buffer goes to the server first), and once more after a 409.
  async function gopls(f, endpoint, params) {
    for (let attempt = 0; ; attempt++) {
      const v = typeof f._synced === 'function' ? await f._synced() : null;
      try {
        return await api('GET', endpoint, { project: f.pid, path: f.path, ...params, client: CB.files.client, ...(v ? { v } : {}) });
      } catch (err) {
        if (err.status !== 409 || attempt) throw err;
        f._bufVersion = null;
      }
    }
  }

  // ---------------------------------------------------------------- what an action works on

  // selectionInfo is what an action on ed works on: the file, the selected lines (1-based) and
  // their text from the model, unsaved edits included.
  function selectionInfo(ed) {
    const model = ed && ed.getModel();
    if (!model) return null;
    const f = CB.editor.fileOf(ed) || null;
    const sel = ed.getSelection() || { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1, isEmpty: () => true };
    const empty = typeof sel.isEmpty === 'function' ? sel.isEmpty() : sel.startLineNumber === sel.endLineNumber && sel.startColumn === sel.endColumn;
    const [a, b] = U.lineSpan(sel);
    const code = model.getValueInRange({ startLineNumber: a, startColumn: 1, endLineNumber: b, endColumn: model.getLineMaxColumn(b) });
    const path = f ? f.path : model.uri.scheme === 'file' ? model.uri.path : '';
    const pid = f ? f.pid : (appState() || {}).pid || null;
    const root = (projectOf(pid) || {}).path || '';
    const rel = (f && f.rel && f.rel !== f.path ? f.rel : null) || U.relTo(path, root) || path || model.uri.toString();
    const pos = ed.getPosition();
    return {
      ed, model, f, path, pid, root, rel, a, b, empty, code, language: model.getLanguageId(),
      selected: empty ? '' : model.getValueInRange(sel), line: pos ? pos.lineNumber : a, column: pos ? pos.column : 1,
      inProject: !!root && !!path && path.startsWith(root + '/'),
    };
  }

  // fileInfo is selectionInfo for a file without an editor (a tab's menu): the whole file.
  function fileInfo(path) {
    const f = CB.files.peek(path) || null;
    const pid = f ? f.pid : (appState() || {}).pid || null;
    const root = (projectOf(pid) || {}).path || '';
    return { ed: null, model: f ? f.model : null, f, path, pid, root, rel: (f && f.rel && f.rel !== f.path ? f.rel : null) || U.relTo(path, root) || path, a: 0, b: 0, empty: true, code: '', language: f ? f.language : CB.editor.languageFor(path), selected: '', line: 1, column: 1, inProject: !!root && path.startsWith(root + '/') };
  }

  // copyText puts text on the clipboard, with html as its rich text when given; plain http on
  // another host has no clipboard API, so the copy falls back to execCommand (inside the menu's
  // click, a user gesture), whose copy event carries both. The keyboard goes back to ed, else to
  // what had it. A copy that fails shows failed, else the text to copy by hand.
  async function copyText(text, what, ed, { html = '', failed = '' } = {}) {
    let ok = false;
    const had = document.activeElement;
    try {
      if (html) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
      else await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      Object.assign(ta.style, { position: 'fixed', opacity: '0', left: '0', top: '0' });
      document.body.appendChild(ta);
      ta.select();
      const rich = e => { e.clipboardData.setData('text/plain', text); e.clipboardData.setData('text/html', html); e.preventDefault(); };
      if (html) document.addEventListener('copy', rich);
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      document.removeEventListener('copy', rich);
      ta.remove();
      if (ed) ed.focus();
      else if (had && had !== document.body && had.isConnected && typeof had.focus === 'function') had.focus({ preventScroll: true });
    }
    say(ok ? `Copied ${what}` : failed || text, ok ? 2600 : 8000);
    return ok;
  }

  // ---------------------------------------------------------------- links, references, Open In

  // remoteOf is GET /api/git/remote for a file, kept REMOTE_TTL: a menu asks when it opens, so its items
  // can use the answer inside the click (window.open needs the user's gesture), and its submenus,
  // built when they open, know a file outside any repo (400) and disable what needs one.
  const remotes = new Map(), REMOTE_TTL = 15000;
  function remoteOf(info) {
    const key = info.pid + '\n' + info.path, have = remotes.get(key), now = Date.now();
    if (have && now - have.at < REMOTE_TTL) return have.p;
    if (remotes.size > 100) for (const [k, e] of remotes) if (now - e.at >= REMOTE_TTL) remotes.delete(k);
    const entry = { at: now, value: undefined, error: null, p: null };
    entry.p = api('GET', 'git/remote', { project: info.pid, path: info.path });
    entry.p.then(v => { entry.value = v; }, err => { entry.error = err; if (err.status !== 400 && remotes.get(key) === entry) remotes.delete(key); });
    remotes.set(key, entry);
    return entry.p;
  }
  const remoteEntry = info => remotes.get(info.pid + '\n' + info.path);
  const remoteNow = info => { const e = remoteEntry(info); return e && e.value; };
  // noRepo is why the file has no git tools ("not in a git repository"), once the server said so.
  const noRepo = info => { const e = info && remoteEntry(info); return e && e.error && e.error.status === 400 ? e.error.message : ''; };

  async function githubOf(info, wholeFile) {
    if (!info.inProject) throw new Error('Not a file of the project');
    const remote = await remoteOf(info);
    const link = U.githubLink(remote, wholeFile ? 0 : info.a, wholeFile ? 0 : info.b);
    if (!link) throw new Error(remote && !remote.web ? `${remote.remote || 'origin'} is not a GitHub remote` : 'No GitHub link for this file');
    return link;
  }

  // openWindow opens a web page in a new tab, without giving it this page.
  function openWindow(url) {
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  // openGithub opens the lines on GitHub: inside the click when the remote is known already.
  async function openGithub(info, wholeFile) {
    const now = remoteNow(info), link = now ? U.githubLink(now, wholeFile ? 0 : info.a, wholeFile ? 0 : info.b) : null;
    const l = link || await githubOf(info, wholeFile);
    openWindow(l.url);
    if (l.note) say('Opened on GitHub: ' + l.note, 6000);
  }

  // openURL hands a URL to another app (idea://, goland://) from a hidden frame, so the page itself
  // does not navigate: no beforeunload prompt about unsaved files.
  function openURL(url) {
    const frame = document.createElement('iframe');
    frame.style.display = 'none';
    frame.setAttribute('aria-hidden', 'true');
    frame.src = url;
    document.body.appendChild(frame);
    setTimeout(() => frame.remove(), 3000);
  }

  async function reveal(info) {
    const res = await api('POST', 'reveal', { project: info.pid, path: info.path });
    say(res && res.dryRun ? `Reveal (dry run): ${(res.argv || []).join(' ')}` : `Revealed ${U.basename(info.path)} in ${MAC ? 'Finder' : 'the file manager'}`);
  }

  // openTerminal starts a shell in the file's folder (a session of the file's workspace) and shows it.
  async function openTerminal(info) {
    if (!info.inProject) throw new Error('The terminal opens in folders of the project only');
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    const res = await api('POST', 'sessions', {}, { json: { kind: 'shell', workspace: info.root, cwd: U.dirname(info.path), cols: size.cols || 120, rows: size.rows || 30 } });
    if (CB.term && typeof CB.term.show === 'function') await CB.term.show(res.name);
    else say(`Started ${res.name}`);
    return res.name;
  }

  // reference: Copy Reference's text; the outline the editor cached, unless edits moved it since.
  async function reference(info) {
    const f = info.f;
    let symbols = f && f.symbols && f.model && f.symbols.version === f.model.getVersionId() ? f.symbols.list : null;
    if (f && info.language === 'go' && !symbols) symbols = await gopls(f, 'symbols', {}).catch(() => (f.symbols ? f.symbols.list : []));
    return U.reference({ importPath: f ? f.importPath : '', symbols, line: info.line - 1, rel: info.rel, language: info.language });
  }

  // copyLink copies Workbench's link to the selected lines, the marked lines or the caret line;
  // app.js's copyLink does it for the focused editor, marking the lines like the link will.
  function copyLink(info) {
    if (info.ed) info.ed.focus();
    if (appFn('copyLink')) return callApp('copyLink');
    const marks = info.f && info.f.marks;
    const ranges = !info.empty ? [[info.a - 1, info.b - 1]] : marks && marks.length ? marks : null;
    if (ranges && info.f) CB.decor.marks(info.f, ranges);
    const what = ranges ? ranges.map(([a, b]) => U.spanText(a + 1, b + 1)).join(',') : String(info.line);
    return copyText(U.deepLink(location.origin + location.pathname, info.pid, info.path, ranges, info.line), `link to ${U.basename(info.path)}:${what}`, info.ed);
  }

  const copyBlock = info => copyText(U.codeBlock(`${info.rel}:${U.spanText(info.a, info.b)}`, info.code, info.language), `${U.basename(info.path || info.rel)}:${U.spanText(info.a, info.b)} as a code block`, info.ed);

  async function copyGithub(info, wholeFile) {
    const l = await githubOf(info, wholeFile);
    return copyText(l.url, 'GitHub link' + (l.note ? ` (${l.note})` : ''), info.ed);
  }

  function searchGoogle(info) {
    const word = info.ed && info.empty ? info.model.getWordAtPosition(info.ed.getPosition()) : null;
    const url = U.googleURL(info.empty ? (word ? word.word : '') : info.selected);
    if (!url) { say('Select some text, or put the caret on a word'); return; }
    openWindow(url);
  }

  // ---------------------------------------------------------------- usages

  // findUsages shows the usages of the symbol at position in Workbench's usages panel (app.js's
  // showLocations); one usage opens directly. Without the panel, Monaco's references peek shows them.
  const peekUsages = CB.findUsages;
  let usagesSeq = 0;
  async function findUsages(ed, position) {
    const model = ed && ed.getModel();
    if (!model) return;
    const pos = position || ed.getPosition();
    const f = CB.editor.fileOf(ed), w = model.getWordAtPosition(pos);
    if (!w) { say('Place the caret on a symbol to find its usages'); return; }
    if (model.getLanguageId() !== 'go') { say('Usages are available in Go files'); return; }
    if (!f || !appFn('showLocations')) { if (peekUsages) peekUsages(ed, { lineNumber: pos.lineNumber, column: w.startColumn }); return; }
    const seq = ++usagesSeq, line = pos.lineNumber - 1, char = w.startColumn - 1;
    const title = `Usages of <code>${escHtml(w.word)}</code>`;
    const pending = setTimeout(() => { if (seq === usagesSeq && appFn('openBottom')) callApp('openBottom', title, '<div class="bmsg"><span class="spin"></span>Searching…</div>', ''); }, 250);
    let locs;
    try { locs = (await gopls(f, 'references', { line, char })) || []; } catch (err) {
      clearTimeout(pending);
      if (seq === usagesSeq) { if (appFn('dismissUsages')) callApp('dismissUsages'); say('gopls: ' + err.message); }
      return;
    }
    clearTimeout(pending);
    if (seq !== usagesSeq) return;
    const others = locs.filter(l => !(l.path === f.path && l.line === line && l.char === char));
    if (!locs.length || !others.length) { if (appFn('dismissUsages')) callApp('dismissUsages'); say(locs.length ? `No other usages of ${w.word}` : `No usages of ${w.word} found`); return; }
    if (locs.length === 1) {
      if (appFn('dismissUsages')) callApp('dismissUsages');
      const d = locs[0];
      CB.open(d.path, { line: d.line, col: d.char, center: true, focus: true, push: true, target: d, editor: ed });
      return;
    }
    callApp('showLocations', title, locs);
  }
  CB.findUsages = findUsages;

  // ---------------------------------------------------------------- the actions

  // builtin runs one of Monaco's commands on ed (Monaco 0.57's clipboard and definition actions are
  // global commands: getAction() has none of them, trigger() runs them on the focused editor).
  function builtin(ed, id) {
    ed.focus();
    ed.trigger('cb', id, null);
  }

  // palette opens the ⌘K palette (palette.js) on a scope with ed in front: the keyboard goes to ed
  // first, as the palette takes the editor it opens from as its context.
  function palette(ed, scope) {
    if (!CB.palette) { say('The palette is not loaded'); return; }
    ed.focus();
    CB.palette.open({ scope });
  }

  const groupsApi = () => (CB.groups && typeof CB.groups.split === 'function' ? CB.groups : null);
  // groupIdOf is the id of the editor group showing ed: CB.groups' own lookup when it has one, else
  // the group whose editor or element holds it, else the active one.
  function groupIdOf(ed) {
    const G = groupsApi();
    if (!G) return null;
    if (typeof G.groupOf === 'function') { const g = G.groupOf(ed); if (g) return g.id != null ? g.id : g; }
    const node = ed.getContainerDomNode();
    for (const g of typeof G.list === 'function' ? G.list() : []) if (g && (g.editor === ed || (g.el && g.el.contains(node)))) return g.id;
    const a = typeof G.active === 'function' ? G.active() : null;
    return a ? (a.id != null ? a.id : a) : null;
  }
  function split(ed, dir, move) {
    const G = groupsApi();
    if (!G) return;
    ed.focus();
    return G.split(groupIdOf(ed), dir, { move: !!move });
  }

  const withInfo = fn => ed => { const info = selectionInfo(ed); return info ? fn(info, ed) : undefined; };
  const needFile = fn => withInfo((info, ed) => { if (!info.path) { say('Not a file'); return undefined; } return fn(info, ed); });
  const needProject = fn => withInfo((info, ed) => { if (!info.inProject) { say('Not a file of the project'); return undefined; } return fn(info, ed); });

  // ACTIONS: id → {label, kbd (shown in menus), keys (Monaco keybindings), when, menuOnly, run(ed)}. The
  // keys apply while the editor's text has the focus, so the find widget, rename box and quick
  // input keep theirs (Cmd/Ctrl+G stays find next while the find widget shows).
  let ACTIONS = null;
  function defineActions() {
    const M = monaco.KeyMod, C = monaco.KeyCode;
    const ctrl = MAC ? M.WinCtrl : M.CtrlCmd; // the Control key
    const TEXT = 'editorTextFocus';
    const tour = () => { const s = appState(); return s && s.tour && Array.isArray(s.tour.steps) && s.tour.steps.length ? s.tour : null; };
    const list = [
      { id: 'cb.findUsages', label: 'Find Usages', kbd: 'Ctrl+G', keys: [M.Alt | C.F7, M.CtrlCmd | C.KeyG, ctrl | C.KeyG], when: TEXT + ' && !findWidgetVisible', run: ed => CB.findUsages(ed, ed.getPosition()) },
      { id: 'cb.gotoDeclaration', label: 'Go to Declaration or Usages', kbd: 'Mod+B', keys: [C.F12, ctrl | C.KeyB, M.CtrlCmd | C.KeyB], run: ed => builtin(ed, 'editor.action.revealDefinition') },
      { id: 'cb.gotoImplementation', label: 'Go to Implementation(s)', kbd: 'Mod+Alt+B', keys: [M.CtrlCmd | M.Alt | C.KeyB], run: ed => builtin(ed, 'editor.action.goToImplementation') },
      { id: 'cb.gotoTypeDefinition', label: 'Go to Type Declaration', kbd: 'Mod+Shift+B', keys: [M.CtrlCmd | M.Shift | C.KeyB], run: ed => builtin(ed, 'editor.action.goToTypeDefinition') },
      { id: 'cb.peekDefinition', label: 'Quick Definition (Peek)', kbd: 'Alt+Space', keys: [ctrl | M.Shift | C.KeyI, M.Alt | C.Space], run: ed => builtin(ed, 'editor.action.peekDefinition') },
      { id: 'cb.gotoLine', label: 'Go to Line/Column…', kbd: 'Mod+L', menuOnly: true, run: ed => builtin(ed, 'editor.action.gotoLine') },
      { id: 'cb.fileStructure', label: 'File Structure', kbd: 'Mod+F12', keys: [M.CtrlCmd | C.F12], run: ed => palette(ed, '@') },
      { id: 'cb.nextChange', label: 'Next Change', kbd: 'F7', keys: [M.Alt | C.DownArrow, C.F7], when: TEXT + ' && !parameterHintsVisible && !suggestWidgetVisible', run: () => callApp('goChange', 1) },
      { id: 'cb.prevChange', label: 'Previous Change', kbd: 'Shift+F7', keys: [M.Alt | C.UpArrow, M.Shift | C.F7], when: TEXT + ' && !parameterHintsVisible && !suggestWidgetVisible', run: () => callApp('goChange', -1) },
      { id: 'cb.nextFileChange', label: 'Next Change in This File', kbd: 'Ctrl+Alt+Shift+Down', keys: [ctrl | M.Alt | M.Shift | C.DownArrow], run: () => callApp('goFileChange', 1) },
      { id: 'cb.prevFileChange', label: 'Previous Change in This File', kbd: 'Ctrl+Alt+Shift+Up', keys: [ctrl | M.Alt | M.Shift | C.UpArrow], run: () => callApp('goFileChange', -1) },
      { id: 'cb.nextStep', label: 'Next Walkthrough Step', kbd: 'F8', keys: [C.F8], run: ed => { const t = tour(); return t ? callApp('goStep', t.step + 1) : builtin(ed, 'editor.action.marker.nextInFiles'); } },
      { id: 'cb.prevStep', label: 'Previous Walkthrough Step', kbd: 'Shift+F8', keys: [M.Shift | C.F8], run: ed => { const t = tour(); return t ? callApp('goStep', t.step - 1) : builtin(ed, 'editor.action.marker.prevInFiles'); } },
      { id: 'cb.locate', label: 'Select in Project View', kbd: 'Alt+F1', keys: [M.Alt | C.F1], run: () => callApp('locateInTree') },
      { id: 'cb.toggleReviewed', label: 'Mark Change as Reviewed', kbd: 'Alt+X', keys: [M.Alt | C.KeyY, M.Alt | C.KeyX], run: () => callApp('toggleReviewed') },
      { id: 'cb.toggleFileReviewed', label: 'Mark File as Reviewed', kbd: 'Alt+Shift+X', keys: [M.Alt | M.Shift | C.KeyY, M.Alt | M.Shift | C.KeyX], run: () => callApp('toggleFileReviewed') },
      { id: 'cb.toggleUnreviewed', label: 'Step Through Unreviewed Changes Only', kbd: 'Alt+U', keys: [M.Alt | C.KeyU], run: () => { const s = appState(); return callApp('setChangeFilter', s && s.chgFilter === 'pending' ? 'all' : 'pending'); } },
      { id: 'cb.oldCode', label: 'Show Old Code of the Change', kbd: 'Alt+D', keys: [M.Alt | C.KeyD], run: ed => CB.decor.oldCode(ed) },
      { id: 'cb.back', label: 'Back', kbd: 'Alt+Left', keys: [M.Alt | C.LeftArrow], run: () => history.back() },
      { id: 'cb.forward', label: 'Forward', kbd: 'Alt+Right', keys: [M.Alt | C.RightArrow], run: () => history.forward() },
      { id: 'cb.copyLink', label: 'Copy Workbench Link', kbd: 'Alt+Shift+C', keys: [M.Alt | M.Shift | C.KeyC], run: needFile(info => copyLink(info)) },
      { id: 'cb.copyReference', label: 'Copy Reference', kbd: 'Mod+Alt+Shift+C', keys: [M.CtrlCmd | M.Alt | M.Shift | C.KeyC], run: withInfo(async info => copyText(await reference(info), 'reference', info.ed)) },
      { id: 'cb.copyCodeBlock', label: 'Copy as Code Block with Path', run: withInfo(info => copyBlock(info)) },
      { id: 'cb.copyGithubLink', label: 'Copy GitHub Link', run: needProject(info => copyGithub(info)) },
      { id: 'cb.findInFiles', label: 'Find in Files…', kbd: 'Mod+Shift+F', keys: [M.CtrlCmd | M.Shift | C.KeyF], run: withInfo(info => openFind(info)) },
      { id: 'cb.searchGoogle', label: 'Search with Google', run: withInfo(info => searchGoogle(info)) },
      { id: 'cb.openGithub', label: 'Open on GitHub', run: needProject(info => openGithub(info)) },
      { id: 'cb.annotate', label: 'Annotate Selection (Git Blame)', run: needProject((info, ed) => (CB.git ? CB.git.annotate(ed) : say('Git tools are not loaded'))) },
      { id: 'cb.lineHistory', label: 'Show History for Selection', run: needProject((info, ed) => (CB.git ? CB.git.history(ed) : say('Git tools are not loaded'))) },
      { id: 'cb.sendToClaude', label: 'Send to Claude Code', kbd: 'Mod+Alt+K', keys: [ctrl | M.Alt | C.KeyK, M.CtrlCmd | M.Alt | C.KeyK], run: ed => (CB.claude ? CB.claude.send(ed) : say('Claude Code is not available')) },
      { id: 'cb.askSelection', label: 'Ask About Selection', kbd: 'Ctrl+Alt+A', keys: [ctrl | M.Alt | C.KeyA], run: ed => (CB.claude ? CB.claude.ask(ed) : say('The walkthrough chat is not available')) },
      { id: 'cb.reviewComment', label: 'Add Review Comment…', run: ed => (CB.reviews ? CB.reviews.commentInEditor(ed) : say('Review comments are not available')) },
      { id: 'cb.askChange', label: 'Ask the Agent about this change', run: ed => (CB.reviews ? CB.reviews.askInEditor(ed) : say('The Agent is not available')) },
    ];
    // Monaco shows an action's last keybinding: the one the menus show goes last
    for (const a of list) a.keys = (a.keys || []).filter((k, i, all) => all.lastIndexOf(k) === i);
    return list;
  }

  function openFind(info) {
    if (!CB.find) { say('Find in Files is not loaded'); return; }
    const one = info.selected && !/[\r\n]/.test(info.selected) ? info.selected : '';
    return CB.find.open({ query: one || undefined });
  }

  const actionOf = id => (ACTIONS || []).find(a => a.id === id);

  // run runs an action by id on an editor (the focused one by default).
  function run(id, ed) {
    const a = actionOf(id), target = ed || CB.editor.focused();
    if (!a || !target) return undefined;
    return Promise.resolve(a.run(target)).catch(err => say(err.message, 5000));
  }

  // ---------------------------------------------------------------- menus

  const item = (ed, id, extra = {}) => {
    const a = actionOf(id);
    return { label: a ? a.label : id, kbd: a && a.kbd ? kbd(a.kbd) : '', action: () => run(id, ed), ...extra };
  };

  // copyPathItems are Copy Path/Reference ▸'s items for a file; with ed the lines come from its
  // selection (path:lines, GitHub link), else the whole file.
  function copyPathItems(path, ed) {
    const info = () => (ed ? selectionInfo(ed) : fileInfo(path));
    const i0 = info();
    if (i0 && i0.inProject) remoteOf(i0).catch(() => {});
    const repoless = noRepo(i0);
    return [
      { label: 'Absolute Path', action: () => copyText(path, 'absolute path', ed) },
      { label: 'Path from Workspace Root', disabled: !i0 || !i0.inProject, action: () => copyText(info().rel, 'path from the workspace root', ed) },
      { label: 'Path from Repository Root', disabled: !i0 || !i0.inProject || !!repoless, title: repoless, action: async () => { const i = info(); copyText((await remoteOf(i)).rel || i.rel, 'path from the repository root', ed); } },
      { label: 'File Name', action: () => copyText(U.basename(path), 'file name', ed) },
      { label: 'Path:Line', action: () => { const i = info(); return copyText(`${i.rel}:${ed ? U.spanText(i.a, i.b) : i.line}`, 'path and line', ed); } },
      '-',
      { label: 'Workbench Link', kbd: ed ? kbd('Alt+Shift+C') : '', action: () => copyLink(info()) },
      { label: 'GitHub Link', disabled: !i0 || !i0.inProject || !!repoless, title: repoless, action: () => copyGithub(info(), !ed) },
    ];
  }

  // openInItems are Open In ▸'s items for a file.
  function openInItems(path, ed) {
    const info = () => (ed ? selectionInfo(ed) : fileInfo(path));
    const i0 = info(), inProject = !!(i0 && i0.inProject), repoless = noRepo(i0);
    const line = () => (ed ? info().line : 1);
    return [
      { label: 'GitHub', disabled: !inProject || !!repoless, title: repoless, action: () => openGithub(info(), !ed) },
      { label: 'GoLand', action: () => openURL(U.ideURL('goland', path, line())) },
      { label: 'IntelliJ IDEA', action: () => openURL(U.ideURL('idea', path, line())) },
      { label: MAC ? 'Finder' : 'File Manager', sub: 'reveal', disabled: !inProject || !LOCAL, title: LOCAL ? '' : 'Only for a browser on the machine Workbench runs on (127.0.0.1 or localhost)', action: () => reveal(info()) },
      { label: 'Terminal', sub: 'in the file’s folder', disabled: !inProject || !CB.term, action: () => openTerminal(info()) },
    ];
  }

  // gitItems are Git ▸'s items for an editor.
  function gitItems(ed) {
    const info = selectionInfo(ed), repoless = noRepo(info), ok = !!(info && info.inProject && CB.git) && !repoless;
    return [
      item(ed, 'cb.annotate', { disabled: !ok, sub: repoless }),
      item(ed, 'cb.lineHistory', { disabled: !ok }),
      { label: 'Close Annotations', hidden: !(CB.git && CB.git.annotated(ed)), action: () => CB.git.closeAnnotations(ed) },
    ];
  }

  const askAvailable = () => !!(CB.walk || document.querySelector('#wtChat, .wt-input'));

  // reviewItems are the review items of an editor of the working file (review.js's CB.reviews): a
  // comment on the lines at the caret or selected in a change, the change asked about in the Agent
  // tab. A review tab's own menu has them already.
  function reviewItems(ed) {
    const R = CB.reviews, inReview = !!(CB.review && CB.review.of(ed.getDomNode()));
    if (!R || inReview) return [];
    const target = R.available() ? R.editorTarget(ed) : null, change = R.editorChange(ed);
    const agent = !!(CB.agent && typeof CB.agent.askAbout === 'function');
    return [
      item(ed, 'cb.reviewComment', { hidden: !R.available(), disabled: !target, title: target ? '' : 'Put the caret on a changed line, or select lines of a change' }),
      item(ed, 'cb.askChange', { disabled: !change || !agent, title: !agent ? 'The Agent tab is not loaded' : change ? '' : 'Put the caret on a changed line' }),
    ];
  }

  // menuItems is the editor's context menu.
  function menuItems(ed) {
    const info = selectionInfo(ed);
    if (!info) return [];
    const ro = !!ed.getOption(monaco.editor.EditorOption.readOnly);
    const go = info.language === 'go', file = !!info.path;
    if (info.inProject) remoteOf(info).catch(() => {});
    const claudeSub = CB.claude && typeof CB.claude.label === 'function' ? CB.claude.label(info) : '';
    // a review tab's menu sends its change to Claude Code instead of the selection
    const inReview = !!(CB.review && CB.review.of(ed.getDomNode()));
    // Paste from a menu reads the clipboard, which browsers allow pages on https and localhost only
    const canRead = !!(window.isSecureContext && navigator.clipboard && navigator.clipboard.readText);
    return [
      { label: 'Cut', kbd: kbd('Mod+X'), disabled: ro, action: () => builtin(ed, 'editor.action.clipboardCutAction') },
      { label: 'Copy', kbd: kbd('Mod+C'), action: () => builtin(ed, 'editor.action.clipboardCopyAction') },
      { label: 'Paste', kbd: kbd('Mod+V'), disabled: ro || !canRead, title: canRead ? '' : `This page may not read the clipboard (it needs https or localhost): use ${kbd('Mod+V')}`, action: () => builtin(ed, 'editor.action.clipboardPasteAction') },
      {
        label: 'Copy Special', items: () => [
          item(ed, 'cb.copyCodeBlock'), item(ed, 'cb.copyReference'), item(ed, 'cb.copyLink', { disabled: !file }), item(ed, 'cb.copyGithubLink', { disabled: !info.inProject || !!noRepo(info), title: noRepo(info) }),
          '-', ...(file ? copyPathItems(info.path, ed).filter(it => it === '-' || !/Link$/.test(it.label)) : []),
        ],
      },
      '-',
      item(ed, 'cb.findInFiles', { hidden: !CB.find }),
      item(ed, 'cb.findUsages', { disabled: !go }),
      {
        label: 'Go To', items: () => [
          item(ed, 'cb.gotoDeclaration', { disabled: !go }), item(ed, 'cb.gotoImplementation', { disabled: !go }), item(ed, 'cb.gotoTypeDefinition', { disabled: !go }),
          item(ed, 'cb.gotoLine'), '-', item(ed, 'cb.nextChange'), item(ed, 'cb.prevChange'),
        ],
      },
      item(ed, 'cb.peekDefinition', { disabled: !go }),
      '-',
      item(ed, 'cb.searchGoogle', { label: info.empty ? 'Search Word with Google' : 'Search with Google' }),
      { label: 'Open In', disabled: !file, items: () => openInItems(info.path, ed) },
      { label: 'Git', disabled: !info.inProject || !CB.git, items: () => gitItems(ed) },
      '-',
      ...reviewItems(ed),
      item(ed, 'cb.sendToClaude', { hidden: !CB.claude || !CB.claude.available() || inReview, sub: claudeSub }),
      item(ed, 'cb.askSelection', { hidden: !CB.claude || !askAvailable() }),
      '-',
      { label: 'Split Right', hidden: !groupsApi(), action: () => split(ed, 'right', false) },
      { label: 'Command Palette', kbd: 'F1', action: () => palette(ed, '>') },
    ];
  }

  // showMenu opens the editor's context menu at info.x, info.y (CB.editor.onContextMenu's info).
  function showMenu(ed, info) {
    if (!CB.menu) return null;
    return CB.menu.open(info.x, info.y, menuItems(ed), { select: info.keyboard ? 'first' : undefined, onClose: () => { if (document.activeElement === document.body) ed.focus(); } });
  }

  // descriptor is an action as Monaco's addAction takes it.
  const descriptor = a => ({
    id: a.id, label: a.label, keybindings: a.keys, keybindingContext: a.when || 'editorTextFocus',
    run: ed => { try { return Promise.resolve(a.run(ed)).catch(err => say(err.message, 5000)); } catch (err) { say(err.message, 5000); return undefined; } },
  });

  // attach gives an editor CB.editor did not make (a side of a review tab's diff editor) the actions
  // and their keys; Monaco's own command of a menu-only action is in the palette already.
  function attach(ed) {
    const subs = (ACTIONS || []).filter(a => !a.menuOnly).map(a => ed.addAction(descriptor(a)));
    return { dispose: () => { for (const d of subs) d.dispose(); } };
  }

  CB.monaco.then(m => {
    monaco = m;
    ACTIONS = defineActions();
    for (const a of ACTIONS) if (!a.menuOnly) CB.editor.addAction(descriptor(a));
    CB.editor.onContextMenu((ed, info) => { showMenu(ed, info); });
  }).catch(() => { /* editor.js reports a Monaco that failed to load */ });

  CB.help.push(
    ['Shift+F10 / right-click', 'Editor context menu: Copy Special, Go To, Open In, Git, Send to Claude Code, Add Review Comment'],
    [kbd('Mod+Shift+F'), 'Find in Files (in the bottom panel; a one-line selection is the query)'],
    [`${kbd('Alt+F7')} / ${kbd('Ctrl+G')}`, 'Find usages (in an editor; Cmd+G finds the next match while the find widget is open)'],
    [kbd('Mod+Shift+B'), 'Go to type declaration'],
    [kbd('Alt+Space'), 'Quick definition (peek)'],
    [kbd('Mod+L'), 'Go to line'],
    [kbd('Mod+Alt+Shift+C'), 'Copy reference (Go: import path and symbol)'],
    [kbd('Mod+Alt+K'), 'Send the selection to Claude Code (pasted into its prompt, without Enter)'],
    [kbd('Ctrl+Alt+A'), 'Ask the walkthrough chat about the selection'],
    [`${kbd('Alt+X')} / ${kbd('Alt+Shift+X')} / ${kbd('Alt+U')} / ${kbd('Alt+D')}`, 'In an editor: mark the change / file as reviewed, unreviewed-only filter, old code'],
  );

  CB.actions = {
    list: () => (ACTIONS || []).map(a => ({ id: a.id, label: a.label, kbd: a.kbd ? kbd(a.kbd) : '' })),
    run,
    attach,
    menuItems,
    showMenu,
    copyPathItems,
    openInItems,
    selectionInfo,
    fileInfo,
    copyText,
    reference,
    githubLink: (info, wholeFile) => githubOf(info, wholeFile),
    findUsages,
    gopls,
    api,
    kbd,
    isMac: MAC,
  };
})();
