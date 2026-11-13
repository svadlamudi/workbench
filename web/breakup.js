'use strict';
// breakup.js: Break Up Changes, a dialog that splits a workspace's changes into pieces, each a group of
// its stack (<spaces>/<KEY>-stack/G<n>, stacks.js): the changed files (GET /api/stacks/breakup, all of
// them against the default base, committed or not), a choice of Stacked (each piece branched off the
// one before it) or Separate (each off its repo's base), and Suggest Pieces, which asks Claude how to
// split them, the user's words and a number of pieces passed along (POST /api/stacks/breakup/propose).
// The pieces it proposes, or the ones made by hand, are edited in place: titles (each piece's commit
// subject and branch), files moved by selection (click, Shift+click for a range) or by dragging, pieces
// added, removed and reordered. Create makes them (POST /api/stacks/breakup); the workspace itself stays
// as it is, and once made the Stacks tab shows the new groups. CB.breakup opens it for the palette,
// the Changes view's More menu, the stack chip's menu and the Stacks tab. The pure helpers are
// breakuputil's.

(() => {
  const U = breakuputil;
  const COUNTS = [0, 2, 3, 4, 5, 6, 8, 10]; // the numbers of pieces Suggest Pieces offers, 0 for Claude's choice
  const MODES = [[U.STACKED, 'Stacked', 'Each piece branches off the piece before it, as stacked PRs'], [U.SEPARATE, 'Separate', 'Each piece branches off main on its own, as independent PRs']];
  const SPIN = '<span class="spin"></span>';
  const svg = d => `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = { up: svg('<path d="M4 10l4-4 4 4"/>'), down: svg('<path d="M4 6l4 4 4-4"/>'), close: svg('<path d="M4 4l8 8M12 4l-8 8"/>') };

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const h = v => esc(String(v == null ? '' : v));
  const spaces = () => { try { return (wbprofile.get().dirs || {}).spaces || ''; } catch { return ''; } };

  // takes says whether Break Up takes the workspace at path: a folder of spaces_dir, no stack's group.
  const takes = path => U.offered(path, spaces(), has(CB.ws, 'stackOf') && !!CB.ws.stackOf(path));

  // here is the workspace Break Up takes now: the current one's path while it shows no group of a
  // stack; '' otherwise.
  function here() {
    const w = CB.ws && CB.ws.active();
    return w && w.path && !w.stack && takes(w.path) ? w.path : '';
  }

  async function request(path, body) {
    try {
      const res = await fetch('/api/' + path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  // open shows the dialog for the workspace at ws (the current one by default).
  async function open(ws = here()) {
    if (!ws) { toast('Break Up Changes works in a workspace of your spaces folder, not in a stack group'); return; }
    document.querySelector('.modal.bk-dialog')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new bk-dialog';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'bkHead');
    m.innerHTML = `<div class="form bk-form"><h2 id="bkHead">Break Up Changes</h2><div class="bk-loading">${SPIN}Reading the changes…</div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');

    let changes = null, plan = null, mode = U.STACKED, sel = new Set(), anchor = '', busy = '', note = '', instructions = '', count = 0;
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const dismiss = () => { if (busy !== 'make') close(); };
    back.onclick = dismiss;
    $('.cancel', m).onclick = dismiss;
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && changes) { e.preventDefault(); make(); }
    });

    const res = await request('stacks/breakup?' + new URLSearchParams({ ws })), r = U.outcome(res);
    if (!m.isConnected) return;
    if (!r.ok) {
      $('.bk-loading', m).outerHTML = `<div class="err bk-load-err">${h(r.status === 404 ? r.error || 'This workspace has no changes to break up' : `Cannot read the changes: ${r.error}`)}</div>`;
      return;
    }
    changes = res.json;
    plan = U.fresh(changes);
    build();

    // build draws the dialog's frame once the changes are read; draw fills its parts.
    function build() {
      const form = $('.bk-form', m);
      form.innerHTML = `<h2 id="bkHead">Break Up Changes <span class="bk-key">${h(changes.key)}</span></h2>
        <div class="dn-hint bk-sum">${h(U.summary(changes))}</div>
        ${changes.notes && changes.notes.length ? `<div class="dn-hint dn-warn">${changes.notes.map(h).join('<br>')}</div>` : ''}
        <div class="bk-modes"><div class="dn-mode" role="radiogroup" aria-label="How the pieces branch">${MODES.map(([id, label, tip]) => `<button type="button" role="radio" data-mode="${id}" title="${h(tip)}">${label}</button>`).join('')}</div>
          <span class="dn-hint bk-mode-hint"></span></div>
        <div class="bk-ask"><textarea class="bk-words" rows="2" maxlength="4000" placeholder="How to split it (optional): e.g. the migration first, then the API, then the UI; keep the tests with their code"></textarea>
          <div class="bk-ask-side"><label class="bk-count-l">Pieces <select class="bk-count">${COUNTS.map(n => `<option value="${n}">${n ? n : 'Auto'}</option>`).join('')}</select></label>
          <button type="button" class="tbtn primary bk-propose" data-act="propose">Suggest Pieces</button></div></div>
        <div class="dn-hint bk-note hidden"></div>
        <div class="bk-bar"><span class="bk-selcount"></span>
          <select class="bk-moveto" aria-label="Move the selected files"></select>
          <button type="button" class="tbtn" data-act="newpiece">New Piece</button>
          <button type="button" class="tbtn" data-act="clearsel">Clear Selection</button></div>
        <div class="bk-buckets" role="list"></div>
        <div class="dn-hint bk-plan"></div>
        <div class="as-status hidden" aria-live="polite">${SPIN}<span class="bk-status-text"></span></div>
        <div class="err" role="alert"></div>
        <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">Create Pieces</button></div>`;
      $('.cancel', m).onclick = dismiss;
      $('.ok', m).onclick = make;
      const words = $('.bk-words', m), countSel = $('.bk-count', m);
      words.addEventListener('input', () => { instructions = words.value; });
      countSel.addEventListener('change', () => { count = Number(countSel.value) || 0; });
      $('.dn-mode', m).addEventListener('click', e => {
        const b = e.target.closest('[data-mode]');
        if (!b || busy || b.dataset.mode === mode) return;
        mode = b.dataset.mode;
        draw();
      });
      $('.bk-moveto', m).addEventListener('change', e => {
        const v = e.target.value;
        e.target.value = '';
        if (v === '') return;
        moveSel(Number(v));
      });
      form.addEventListener('click', onClick);
      form.addEventListener('input', onTitle);
      const list = $('.bk-buckets', m);
      list.addEventListener('dragstart', onDragStart);
      list.addEventListener('dragover', onDragOver);
      list.addEventListener('dragleave', e => { const b = e.target.closest('.bk-bucket'); if (b && !b.contains(e.relatedTarget)) b.classList.remove('drop'); });
      list.addEventListener('drop', onDrop);
      draw();
      words.focus();
    }

    // draw redraws everything but the frame: the mode, the buckets, the selection bar and the footer.
    function draw() {
      for (const b of $('.dn-mode', m).children) {
        const on = b.dataset.mode === mode;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      $('.bk-mode-hint', m).textContent = MODES.find(x => x[0] === mode)[2];
      const noteEl = $('.bk-note', m);
      noteEl.textContent = note;
      noteEl.classList.toggle('hidden', !note);
      const list = $('.bk-buckets', m), top = list.scrollTop;
      const pv = U.preview(changes, plan, mode);
      list.innerHTML = bucketHTML(-1, null, plan.left) + plan.pieces.map((p, i) => bucketHTML(i, pv[i], p.files)).join('');
      list.scrollTop = top;
      drawBar();
      drawFoot();
    }

    function fileOf(path) { return (changes.files || []).find(f => f.path === path) || { path, status: '?', add: 0, del: 0 }; }

    // bucketHTML is the files in no piece (i -1) or piece i with its head: group, title, branch, what
    // each repo starts on, totals and its buttons.
    function bucketHTML(i, pv, files) {
      const t = U.totals(changes, files), lines = `<span class="bk-n">${t.files} ${t.files === 1 ? 'file' : 'files'} · <span class="bk-add">+${t.add}</span> <span class="bk-del">−${t.del}</span></span>`;
      const rows = files.map(fileHTML).join('') || `<div class="bk-empty">${i < 0 ? 'Every file is in a piece.' : 'Drop files here, or select some and pick this piece in Move to.'}</div>`;
      if (i < 0) {
        return `<div class="bk-bucket bk-left" role="listitem" data-to="-1"><div class="bk-head"><span class="bk-btitle">Not in a piece</span>${lines}` +
          (files.length ? `<button type="button" class="tbtn bk-mini" data-act="selbucket" title="Select every file here">Select All</button>` : '') + `</div><div class="bk-files">${rows}</div></div>`;
      }
      const p = plan.pieces[i], bases = pv.repos.map(r => `<span class="bk-on" title="${h(r.repo)}'s branch starts on ${h(r.base)}">${h(r.repo)} ← ${h(r.base)}</span>`).join('');
      return `<div class="bk-bucket" role="listitem" data-to="${i}"><div class="bk-head"><span class="bk-id">${h(pv.id)}</span>` +
        `<input class="bk-title" data-i="${i}" value="${h(p.title)}" maxlength="${U.MAX_TITLE}" placeholder="What this piece does (its commit subject)" aria-label="Piece ${i + 1}'s title">` +
        `<span class="bk-tools"><button type="button" class="icon-btn" data-act="up" title="Earlier"${i === 0 ? ' disabled' : ''}>${ICON.up}</button>` +
        `<button type="button" class="icon-btn" data-act="down" title="Later"${i === plan.pieces.length - 1 ? ' disabled' : ''}>${ICON.down}</button>` +
        `<button type="button" class="icon-btn" data-act="remove" title="Remove the piece; its files go back to Not in a piece">${ICON.close}</button></span></div>` +
        `<div class="bk-meta"><code class="bk-branch" title="Its branch">${h(pv.branch)}</code>${bases}${lines}` +
        `<button type="button" class="tbtn bk-mini" data-act="selbucket" title="Select every file of the piece"${files.length ? '' : ' disabled'}>Select All</button></div>` +
        (p.why ? `<div class="bk-why">${h(p.why)}</div>` : '') + `<div class="bk-files">${rows}</div></div>`;
    }

    function fileHTML(path) {
      const f = fileOf(path), at = path.lastIndexOf('/'), dir = path.slice(0, at + 1), name = path.slice(at + 1), on = sel.has(path);
      const n = f.binary ? '<span class="bk-n">binary</span>' : `<span class="bk-n"><span class="bk-add">+${f.add}</span> <span class="bk-del">−${f.del}</span></span>`;
      return `<div class="bk-file${on ? ' sel' : ''}" data-path="${h(path)}" draggable="true" title="${h(path)}: ${h(U.STATUS_WORDS[f.status] || f.status)}">` +
        `<input type="checkbox" tabindex="-1"${on ? ' checked' : ''} aria-label="Select ${h(path)}"><span class="bk-st" data-st="${h(f.status)}">${h(f.status)}</span>` +
        `<span class="bk-path"><span class="bk-dir">${h(dir)}</span><span class="bk-name">${h(name)}</span></span>${n}</div>`;
    }

    function drawBar() {
      const n = sel.size, to = $('.bk-moveto', m);
      $('.bk-selcount', m).textContent = n ? `${n} selected` : 'Select files to move them';
      const pv = U.preview(changes, plan, mode);
      to.innerHTML = `<option value="">Move to…</option><option value="-1">Not in a piece</option>` + plan.pieces.map((p, i) => `<option value="${i}">${h(pv[i].id)} ${h(p.title || '(untitled)')}</option>`).join('');
      to.disabled = !n || !!busy;
      $('[data-act="newpiece"]', m).textContent = n ? 'New Piece from Selected' : 'New Piece';
      $('[data-act="newpiece"]', m).disabled = !!busy || plan.pieces.length >= U.MAX_PIECES;
      $('[data-act="clearsel"]', m).classList.toggle('hidden', !n);
    }

    function drawFoot() {
      const why = U.check(plan), ok = $('.ok', m), propose = $('.bk-propose', m);
      $('.bk-plan', m).textContent = U.planText(changes, plan, mode);
      ok.disabled = !!busy || !!why;
      ok.title = why || 'Make the pieces (Ctrl+Enter)';
      ok.textContent = plan.pieces.length ? `Create ${plan.pieces.length === 1 ? '1 Piece' : `${plan.pieces.length} Pieces`}` : 'Create Pieces';
      propose.disabled = !!busy;
      propose.innerHTML = busy === 'propose' ? `${SPIN}Suggesting…` : plan.pieces.length ? 'Suggest Again' : 'Suggest Pieces';
      propose.title = plan.pieces.length ? 'Ask Claude for pieces again: they replace the pieces below' : 'Ask Claude how to split the changes';
    }

    function say(text) { const s = $('.as-status', m); s.classList.toggle('hidden', !text); $('.bk-status-text', s).textContent = text || ''; }
    function fail(text) { $('.err', m).textContent = text || ''; }
    function order() { return [...m.querySelectorAll('.bk-file')].map(el => el.dataset.path); }

    function setPlan(next) {
      plan = next;
      const known = new Set([...plan.left, ...plan.pieces.flatMap(p => p.files)]);
      sel = new Set([...sel].filter(p => known.has(p)));
      fail('');
      draw();
    }

    function moveSel(to) {
      if (!sel.size) return;
      setPlan(U.move(changes, plan, [...sel], to));
      sel.clear();
      draw();
    }

    function onClick(e) {
      if (busy) return;
      const b = e.target.closest('[data-act]'), bucket = e.target.closest('.bk-bucket'), i = bucket ? Number(bucket.dataset.to) : -1;
      if (b) {
        const act = b.dataset.act;
        if (act === 'propose') propose();
        else if (act === 'newpiece') { setPlan(U.addPiece(changes, plan, '', [...sel])); sel.clear(); draw(); const t = m.querySelectorAll('.bk-title'); if (t.length) t[t.length - 1].focus(); }
        else if (act === 'clearsel') { sel.clear(); draw(); }
        else if (act === 'up' || act === 'down') setPlan(U.shiftPiece(plan, i, act === 'up' ? -1 : 1));
        else if (act === 'remove') setPlan(U.removePiece(changes, plan, i));
        else if (act === 'selbucket') { for (const p of i < 0 ? plan.left : plan.pieces[i].files) sel.add(p); draw(); }
        return;
      }
      const row = e.target.closest('.bk-file');
      if (!row) return;
      const path = row.dataset.path;
      if (e.shiftKey && anchor) { for (const p of U.rangeOf(order(), anchor, path)) sel.add(p); }
      else if (sel.has(path)) sel.delete(path);
      else sel.add(path);
      anchor = path;
      draw();
    }

    // onTitle keeps a piece's title as it is typed, redrawing only its branch and what depends on it.
    function onTitle(e) {
      const input = e.target.closest('.bk-title');
      if (!input) return;
      plan = U.retitle(plan, Number(input.dataset.i), input.value);
      const pv = U.preview(changes, plan, mode);
      m.querySelectorAll('.bk-bucket[data-to]').forEach(el => {
        const i = Number(el.dataset.to), code = $('.bk-branch', el);
        if (i >= 0 && code && pv[i]) code.textContent = pv[i].branch;
      });
      drawBar();
      drawFoot();
    }

    function onDragStart(e) {
      const row = e.target.closest('.bk-file');
      if (!row || busy) { e.preventDefault(); return; }
      const paths = sel.has(row.dataset.path) ? [...sel] : [row.dataset.path];
      e.dataTransfer.setData('application/x-workbench-breakup', JSON.stringify(paths));
      e.dataTransfer.effectAllowed = 'move';
    }
    function onDragOver(e) {
      const b = e.target.closest('.bk-bucket');
      if (!b || !e.dataTransfer.types.includes('application/x-workbench-breakup')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      m.querySelectorAll('.bk-bucket.drop').forEach(x => { if (x !== b) x.classList.remove('drop'); });
      b.classList.add('drop');
    }
    function onDrop(e) {
      const b = e.target.closest('.bk-bucket');
      m.querySelectorAll('.bk-bucket.drop').forEach(x => x.classList.remove('drop'));
      if (!b) return;
      e.preventDefault();
      let paths = [];
      try { paths = JSON.parse(e.dataTransfer.getData('application/x-workbench-breakup') || '[]'); } catch { return; }
      if (!Array.isArray(paths) || !paths.length) return;
      setPlan(U.move(changes, plan, paths, Number(b.dataset.to)));
      for (const p of paths) sel.delete(p);
      draw();
    }

    // propose asks Claude for pieces; they replace the plan's.
    async function propose() {
      if (busy) return;
      busy = 'propose';
      fail('');
      note = '';
      say('Claude is reading the changes; this can take a minute or two…');
      draw();
      const o = U.outcome(await request('stacks/breakup/propose', { ws, mode, count, instructions: instructions.trim() }));
      if (!m.isConnected) return;
      busy = '';
      say('');
      if (!o.ok) { fail(`No pieces: ${o.error}`); draw(); return; }
      plan = U.fromProposal(changes, { pieces: o.pieces });
      note = o.note;
      sel.clear();
      draw();
      const first = $('.bk-title', m);
      if (first) first.focus({ preventScroll: true });
    }

    // make makes the pieces, then shows them in the Stacks tab.
    async function make() {
      if (busy || U.check(plan)) return;
      busy = 'make';
      fail('');
      say(`Making ${plan.pieces.length === 1 ? 'the piece' : `${plan.pieces.length} pieces`}: a worktree, a branch and a commit each…`);
      draw();
      const o = U.outcome(await request('stacks/breakup', U.body(ws, mode, plan)));
      busy = '';
      say('');
      if (!o.ok) {
        fail(o.error + (o.notes.length ? ` (${o.notes.join('; ')})` : ''));
        draw();
        return;
      }
      close();
      const ids = o.groups.map(g => g.id), span = ids.length > 1 ? `${ids[0]}–${ids[ids.length - 1]}` : ids[0] || '';
      toast(`Made ${span} in ${String(changes.root).split('/').pop()}${o.notes.length ? ': ' + o.notes[0] : ''}`, o.notes.length ? 6000 : 3500);
      if (typeof loadProjects === 'function') await loadProjects().catch(() => {});
      const w = CB.ws && CB.ws.active();
      if (w && w.path === ws && CB.rp && CB.rpTabs && CB.rpTabs.stacks) setTimeout(() => { if (!CB.rpTabs.stacks.offered || CB.rpTabs.stacks.offered()) CB.rp.show('stacks', 'api'); }, 0);
    }
  }

  CB.breakup = {
    // offered says whether Break Up Changes takes the current workspace
    offered: () => !!here(),
    // takes says whether it takes the workspace at path (a stack's ticket space, for the Stacks tab and
    // the stack chip's menu)
    takes,
    open: ws => open(ws || here()),
  };
})();
