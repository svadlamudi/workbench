'use strict';
// gitpanel.js: the editor's Git ▸ commands. Annotate Selection runs git blame on the selected lines
// (on the editor's text when it has unsaved edits, so the lines are the ones shown) and lists who
// last changed each line in the bottom panel's Annotate tab, also writing it after each line in the
// editor until the next edit, Esc or Close Annotations. Show History for Selection runs git log -L and
// lists the commits that changed the lines in the History tab, beside the selected commit's diff
// of them. CB.git is the API. Loads after editoractions.js (actionutil, CB.actions).

(() => {
  const U = actionutil;
  const CB = window.CB;
  const bottom = document.getElementById('bottom');
  if (!CB || !bottom || !CB.actions) { console.warn('gitpanel.js: needs the bottom panel and editoractions.js'); return; }
  const INLINE_MAX = 2000;  // lines annotated in the editor at most
  const HISTORY_LIMIT = 30; // commits asked for

  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const say = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.log(msg));
  const appFn = name => (typeof window[name] === 'function' ? window[name] : null);
  const api = (...a) => CB.actions.api(...a);
  const date = t => (t ? paneutil.stamp(t * 1000) : '');
  const tabs = bottom.querySelector('.btabs');

  // addPane adds a bottom tab (off until first used, saying why: w127d2) and its pane: a head row
  // and a body.
  function addPane(t, label, cls, body, off) {
    const tab = document.createElement('button');
    tab.className = 'btab';
    tab.disabled = true;
    tab.title = off;
    tab.dataset.t = t;
    tab.textContent = label;
    if (tabs) tabs.insertBefore(tab, tabs.querySelector('[data-t="terminal"]'));
    const pane = document.createElement('div');
    pane.className = `cb-git ${cls} hidden`;
    pane.dataset.pane = t;
    pane.innerHTML = `<div class="cb-git-head"><span class="cb-git-title"></span><span class="cb-git-note"></span><span class="spacer"></span><span class="cb-git-acts"></span></div>${body}`;
    bottom.appendChild(pane);
    return { tab, pane, title: pane.querySelector('.cb-git-title'), note: pane.querySelector('.cb-git-note'), acts: pane.querySelector('.cb-git-acts') };
  }

  function showTab(p, t) {
    p.tab.classList.remove('hidden');
    p.tab.disabled = false;
    p.tab.removeAttribute('title');
    if (appFn('showBottom')) window.showBottom(t);
    else { bottom.classList.remove('hidden'); p.pane.classList.remove('hidden'); }
  }

  // revealLine shows a line of path in the editor that annotated it, or opens the file.
  function revealLine(ed, path, line, focus) {
    const m = ed && ed.getModel();
    if (m && m.uri.path === path && CB.editor.list().includes(ed)) {
      ed.setPosition({ lineNumber: line + 1, column: 1 });
      ed.revealLineInCenterIfOutsideViewport(line + 1, 1);
      if (focus) ed.focus();
      return;
    }
    Promise.resolve(CB.open(path, { line, col: 0, center: true, focus: !!focus, push: !!focus })).catch(err => say(err.message));
  }

  function copySha(sha) { return CB.actions.copyText(sha, `revision ${sha.slice(0, 8)}`); }

  async function openCommit(info, sha) {
    let remote = null;
    try { remote = await api('GET', 'git/remote', { project: info.pid, path: info.path }); } catch (err) { say(err.message); return; }
    const url = U.commitLink(remote, sha);
    if (!url) { say(`${remote.remote || 'origin'} is not a GitHub remote`); return; }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function commitMenu(e, info, sha) {
    if (!CB.menu || !sha || U.isUncommitted(sha)) return;
    e.preventDefault();
    CB.menu.open(e.clientX, e.clientY, [
      { label: 'Copy revision number', action: () => copySha(sha) },
      { label: 'Show commit on GitHub', action: () => openCommit(info, sha) },
    ]);
  }

  // ---------------------------------------------------------------- Annotate

  const AP = addPane('annotate', 'Annotate', 'cb-annotate', '<div class="blist cb-ann-list" tabindex="0"></div>', 'Nothing annotated yet: Annotate from the editor');
  const annList = AP.pane.querySelector('.cb-ann-list');
  AP.acts.innerHTML = '<button class="tbtn" data-act="close" title="Remove the annotations from the editor">Close annotations</button>';
  // A: the annotation shown in the tab (info, rows, the editor it came from); inline: editor →
  // {collection, subs}, the annotations written after the lines of that editor.
  const A = { info: null, rows: [], ed: null, seq: 0, sel: -1 };
  const inline = new Map();

  async function annotate(ed) {
    const info = CB.actions.selectionInfo(ed);
    if (!info || !info.inProject) { say('Annotate works on the files of the project'); return null; }
    const seq = ++A.seq, f = info.f;
    A.info = info; A.ed = ed; A.rows = []; A.sel = -1;
    AP.title.textContent = `Annotate ${U.basename(info.path)}:${U.spanText(info.a, info.b)}`;
    AP.note.textContent = '';
    annList.innerHTML = '<div class="bmsg"><span class="ld-spin"></span>Running git blame…</div>';
    showTab(AP, 'annotate');
    const params = { project: info.pid, path: info.path, start: info.a - 1, end: info.b - 1 };
    const dirty = !!(f && f.dirty());
    let res;
    try {
      res = dirty ? await api('POST', 'git/blame', params, { body: f.text() }) : await api('GET', 'git/blame', params);
    } catch (err) {
      if (seq === A.seq) annList.innerHTML = `<div class="bmsg cb-git-err">${escHtml(err.message)}</div>`;
      return null;
    }
    if (seq !== A.seq) return null;
    A.rows = U.blameRows(res);
    if (dirty) AP.note.textContent = 'With your unsaved edits: changed lines show as not committed yet';
    renderAnnotate();
    decorate(ed, info, A.rows);
    return res;
  }

  // annCode is the code of an annotated line, as the editor has it.
  const annCode = r => {
    const model = A.info && A.info.model;
    return model && !model.isDisposed() && r.line < model.getLineCount() ? model.getLineContent(r.line + 1) : '';
  };

  function renderAnnotate() {
    const now = Date.now() / 1000;
    annList.innerHTML = A.rows.map((r, i) => {
      const tip = r.uncommitted ? 'Not committed yet' : `${r.short} · ${r.author} <${r.mail}> · ${date(r.time)}\n${r.summary}`;
      return `<div class="urow cb-ann-row${r.first ? ' first' : ' cont'}${r.uncommitted ? ' unc' : ''}" data-i="${i}" title="${escHtml(tip)}">` +
        `<span class="ln">${r.line + 1}</span>` +
        `<span class="cb-ann-commit">${r.uncommitted ? '' : escHtml(r.short)}</span>` +
        `<span class="cb-ann-when">${r.uncommitted ? 'not committed' : escHtml(U.ago(r.time, now))}</span>` +
        `<span class="cb-ann-author">${escHtml(r.author)}</span>` +
        `<span class="cb-ann-sum">${escHtml(r.summary)}</span>` +
        `<span class="cb-ann-code">${escHtml(annCode(r))}</span></div>`;
    }).join('') || '<div class="bmsg">git blame gave no lines</div>';
    colorAnnotate();
  }

  // colorAnnotate colours the code column like the editor, once Monaco has tokenized it.
  function colorAnnotate() {
    if (!CB.colorizeLines || !A.rows.length) return;
    const seq = A.seq;
    CB.colorizeLines(A.rows.map(annCode).join('\n'), A.info.language).then(html => {
      if (seq !== A.seq) return;
      annList.querySelectorAll('.cb-ann-code').forEach((el, i) => { if (html[i] != null) el.innerHTML = html[i]; });
    }).catch(() => {});
  }

  function selectAnn(i, focus) {
    if (!A.rows.length) return;
    A.sel = Math.max(0, Math.min(A.rows.length - 1, i));
    for (const r of annList.querySelectorAll('.urow.sel')) r.classList.remove('sel');
    const row = annList.querySelector(`.cb-ann-row[data-i="${A.sel}"]`);
    if (row) { row.classList.add('sel'); if (appFn('reveal')) window.reveal(row, annList); else row.scrollIntoView({ block: 'nearest' }); }
    revealLine(A.ed, A.info.path, A.rows[A.sel].line, focus);
  }

  // decorate writes the annotations after their lines in ed: its own decorations, so other groups
  // showing the file stay clean; an edit, another file or Close Annotations removes them.
  function decorate(ed, info, rows) {
    closeAnnotations(ed);
    const model = ed.getModel();
    if (!model || model !== info.model || !window.monaco) return;
    const now = Date.now() / 1000, monaco = window.monaco;
    const hover = r => ({ value: r.uncommitted ? 'Not committed yet' : `**${r.summary.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&')}**\n\n\`${r.short}\` · ${r.author.replace(/[\\`*_<>]/g, '\\$&')} · ${date(r.time)}` });
    const decos = rows.filter(r => r.line < model.getLineCount()).slice(0, INLINE_MAX).map(r => {
      const n = r.line + 1, end = model.getLineMaxColumn(n);
      return {
        range: new monaco.Range(n, end, n, end),
        options: {
          description: 'cb-blame', showIfCollapsed: true, hoverMessage: hover(r),
          after: { content: '\u2003' + U.blameText(r, now), inlineClassName: 'cb-blame' + (r.first ? '' : ' cb-blame-cont') + (r.uncommitted ? ' cb-blame-unc' : '') },
        },
      };
    });
    const collection = ed.createDecorationsCollection(decos);
    const subs = [ed.onDidChangeModelContent(() => closeAnnotations(ed)), ed.onDidChangeModel(() => closeAnnotations(ed)), ed.onDidDispose(() => closeAnnotations(ed))];
    inline.set(ed, { collection, subs });
  }

  function closeAnnotations(ed) {
    const eds = ed ? [ed] : [...inline.keys()];
    let any = false;
    for (const e of eds) {
      const d = inline.get(e);
      if (!d) continue;
      inline.delete(e);
      d.collection.clear();
      for (const s of d.subs) s.dispose();
      any = true;
    }
    return any;
  }

  // Esc in an annotated editor removes its annotations. Monaco's widgets (find, peek, hover,
  // suggest) take their Escape before it bubbles here; marking it handled keeps app.js's Escape
  // chain (usages panel, marks) for the next press.
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !CB.editor.keyScope(e.target)) return;
    const ed = CB.editor.focused();
    if (ed && inline.has(ed) && ed.hasTextFocus() && closeAnnotations(ed)) e.preventDefault();
  });

  AP.acts.addEventListener('click', e => { if (e.target.closest('[data-act="close"]')) closeAnnotations(A.ed); });
  annList.addEventListener('click', e => { const r = e.target.closest('.cb-ann-row'); if (r) selectAnn(+r.dataset.i, false); });
  annList.addEventListener('dblclick', e => { const r = e.target.closest('.cb-ann-row'); if (r) selectAnn(+r.dataset.i, true); });
  annList.addEventListener('contextmenu', e => { const r = e.target.closest('.cb-ann-row'); if (r) commitMenu(e, A.info, A.rows[+r.dataset.i].commit); });
  annList.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); selectAnn(A.sel + (e.key === 'ArrowDown' ? 1 : -1), false); }
    else if (e.key === 'Enter') { e.preventDefault(); if (A.sel >= 0) selectAnn(A.sel, true); }
  });

  // ---------------------------------------------------------------- History

  const HP = addPane('history', 'History', 'cb-history', '<div class="cb-hist-body"><div class="blist cb-hist-list" tabindex="0"></div><div class="cb-hist-patch" tabindex="0"></div></div>', 'No file history opened yet');
  const histList = HP.pane.querySelector('.cb-hist-list'), patchEl = HP.pane.querySelector('.cb-hist-patch');
  const H = { info: null, res: null, sel: -1, seq: 0, pseq: 0, rows: [] };

  async function history(ed) {
    const info = CB.actions.selectionInfo(ed);
    if (!info || !info.inProject) { say('History works on the files of the project'); return null; }
    const seq = ++H.seq;
    H.info = info; H.res = null; H.sel = -1;
    HP.title.textContent = `History of ${U.basename(info.path)}:${U.spanText(info.a, info.b)}`;
    HP.note.textContent = '';
    histList.innerHTML = '<div class="bmsg"><span class="ld-spin"></span>Running git log -L…</div>';
    patchEl.innerHTML = '';
    showTab(HP, 'history');
    let res;
    try {
      res = await api('GET', 'git/history', { project: info.pid, path: info.path, start: info.a - 1, end: info.b - 1, limit: HISTORY_LIMIT });
    } catch (err) {
      if (seq === H.seq) histList.innerHTML = `<div class="bmsg cb-git-err">${escHtml(err.message)}</div>`;
      return null;
    }
    if (seq !== H.seq) return null;
    H.res = res;
    HP.note.textContent = U.historyNote(res, info.a, info.b);
    const commits = res.commits || [], now = Date.now() / 1000;
    histList.innerHTML = commits.map((c, i) => `<div class="urow cb-hist-row" data-i="${i}" title="${escHtml(`${c.commit}\n${c.author} <${c.mail}> · ${date(c.time)}\n\n${c.subject}`)}">` +
      `<span class="cb-hist-sha">${escHtml(String(c.commit).slice(0, 8))}</span><span class="cb-hist-subj">${escHtml(c.subject)}</span>` +
      `<span class="cb-hist-meta">${escHtml(c.author)} · ${escHtml(U.ago(c.time, now))}</span></div>`).join('') ||
      `<div class="bmsg">${res.uncommitted ? 'These lines are not committed yet: they have no history.' : 'No commit changed these lines.'}</div>`;
    if (commits.length) selectCommit(0);
    return res;
  }

  function selectCommit(i) {
    const commits = (H.res && H.res.commits) || [];
    if (!commits.length) return;
    H.sel = Math.max(0, Math.min(commits.length - 1, i));
    for (const r of histList.querySelectorAll('.urow.sel')) r.classList.remove('sel');
    const row = histList.querySelector(`.cb-hist-row[data-i="${H.sel}"]`);
    if (row) { row.classList.add('sel'); if (appFn('reveal')) window.reveal(row, histList); else row.scrollIntoView({ block: 'nearest' }); }
    renderPatch(commits[H.sel]);
  }

  function renderPatch(c) {
    const rows = H.rows = U.patchRows(c.patch);
    const no = v => (v == null ? '' : String(v));
    patchEl.innerHTML = `<div class="cb-patch-head"><span class="cb-hist-sha">${escHtml(String(c.commit).slice(0, 10))}</span> ${escHtml(c.subject)}<span class="cb-hist-meta"> · ${escHtml(c.author)} · ${escHtml(date(c.time))}</span></div>` +
      rows.map((r, i) => `<div class="cb-p cb-p-${r.kind}" data-i="${i}"><span class="cb-p-no">${no(r.oldNo)}</span><span class="cb-p-no">${no(r.newNo)}</span><span class="cb-p-sign">${escHtml(r.sign)}</span><span class="cb-p-code">${escHtml(r.text)}</span></div>`).join('');
    patchEl.scrollTop = 0;
    colorPatch();
  }

  // colorPatch colours the code of the diff shown like the editor's.
  function colorPatch() {
    const seq = ++H.pseq;
    const code = H.rows.map((r, i) => ({ r, i })).filter(x => x.r.kind === 'add' || x.r.kind === 'del' || x.r.kind === 'ctx');
    if (CB.colorizeLines && code.length && H.info) {
      CB.colorizeLines(code.map(x => x.r.text).join('\n'), H.info.language).then(html => {
        if (seq !== H.pseq) return;
        code.forEach((x, k) => { const el = patchEl.querySelector(`.cb-p[data-i="${x.i}"] .cb-p-code`); if (el && html[k] != null) el.innerHTML = html[k]; });
      }).catch(() => {});
    }
  }

  histList.addEventListener('click', e => { const r = e.target.closest('.cb-hist-row'); if (r) selectCommit(+r.dataset.i); });
  histList.addEventListener('contextmenu', e => { const r = e.target.closest('.cb-hist-row'); if (r && H.res) commitMenu(e, H.info, H.res.commits[+r.dataset.i].commit); });
  histList.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); selectCommit(H.sel + (e.key === 'ArrowDown' ? 1 : -1)); }
  });

  CB.on('project', () => { closeAnnotations(); });
  // Monaco's colour classes mean other colours in another theme
  CB.on('theme', () => { colorAnnotate(); colorPatch(); });

  CB.git = {
    annotate,
    history,
    closeAnnotations,
    annotated: ed => (ed ? inline.has(ed) : inline.size > 0),
    annotation: () => ({ info: A.info && { path: A.info.path, a: A.info.a, b: A.info.b }, rows: A.rows.slice() }),
  };
})();
