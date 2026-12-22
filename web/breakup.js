'use strict';
// breakup.js: Break Up Changes, a dialog of the one modal system (CB.modal) that splits a workspace's
// changes into groups of its stack (the code says pieces for the groups being planned) (<spaces>/<KEY>-stack/G<n>, stacks.js): the changed files (GET /api/stacks/breakup, all of
// them against the default base, committed or not), a choice of Stacked (each piece branched off the
// one before it) or Separate (each off its repo's base), and Suggest groups, which asks Claude how to
// split them, the user's words and a number of pieces passed along (POST /api/stacks/breakup/propose, a
// job whose steps stream as the walkthrough's do: GET /api/stacks/breakup/events, read with wtutil's
// SSE helpers), its progress a one-line strip under the row that opens on its steps and the tail of
// what Claude writes, with Stop (POST /api/stacks/breakup/cancel).
// The pieces it proposes, or the ones made by hand, are edited in place: titles (each piece's commit
// subject and branch), files and the changes of a file moved by selection (click, Shift+click for a
// range, the keyboard) or by dragging, pieces added, removed and reordered: the list is breakuplist's. Create makes them (POST /api/stacks/breakup); the workspace itself stays
// as it is, and once made the Stacks tab shows the new groups. CB.breakup opens it for the palette,
// the Changes view's More menu, the stack chip's menu and the Stacks tab. The pure helpers are
// breakuputil's.

(() => {
  const U = breakuputil;
  const COUNTS = [0, 2, 3, 4, 5, 6, 8]; // the numbers of groups Suggest groups offers, 0 for Claude's choice
  const MODES = [[U.STACKED, 'Stacked', 'Each group branches off the group before it, as stacked PRs'], [U.SEPARATE, 'Separate', 'Each group branches off main on its own, as independent PRs']];
  const SPIN = '<span class="ld-spin"></span>';
  // WAIT is the progress strip's loading indicator: the app's standard spinner (ld-spin, app.css)
  const WAIT = '<span class="ld-spin" aria-hidden="true"></span>';
  const svg = d => `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = { up: svg('<path d="M4 10l4-4 4 4"/>'), down: svg('<path d="M4 6l4 4 4-4"/>'), close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'), tick: svg('<path d="M3.5 8.5l3 3 6-7"/>'), bang: svg('<path d="M8 3.5v5.5M8 12v.5"/>') };
  // the steps of a suggestion, as the job's step events name them, and their words before it says more
  const STEPS = [['read', 'Reading the changes'], ['fit', 'What Claude gets'], ['ask', 'Asking Claude'], ['check', 'Checking the answer']];
  const TAIL_LINES = 8, ANSWER_KEEP = 256 << 10, GIVE_UP = 5;

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const h = v => esc(String(v == null ? '' : v));
  const spaces = () => { try { return (wbprofile.get().dirs || {}).spaces || ''; } catch { return ''; } };

  // ticketOf is the board's ticket of the workspace at path (inventory item → dashboard ticket), null
  // with none; prCount counts its PRs, open, draft or merged (0 while the board is unread).
  function ticketOf(path) {
    const it = path && CB.inventory && typeof CB.inventory.get === 'function' ? CB.inventory.get(path) : null;
    const d = it && it.key && CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null;
    return d && Array.isArray(d.tickets) ? d.tickets.find(t => t && t.key === it.key) || null : null;
  }
  const prCount = path => { const t = ticketOf(path); return t && Array.isArray(t.repos) ? t.repos.filter(r => r && r.pr).length : 0; };
  const keyOf = path => { const t = ticketOf(path); return t ? t.key : ''; };

  // whyNot says why Break Up does not take the workspace at path ('' when it does): it takes a folder
  // of spaces_dir that is no stack's group, of a ticket with no PR yet.
  const whyNot = path => U.whyNot(path, spaces(), has(CB.ws, 'stackOf') && !!CB.ws.stackOf(path), prCount(path), keyOf(path));
  const takes = path => !whyNot(path);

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
    if (!ws) { const w = CB.ws && CB.ws.active(); toast(`Break up changes: ${(w && w.stack ? U.whyNot(w.path, spaces(), true) : whyNot(w ? w.path : '')) || 'not here'}`); return; }
    document.querySelector('.modal.bk-dialog')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new bk-dialog';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'bkHead');
    m.innerHTML = `<div class="form bk-form"><h2 id="bkHead">Break up changes</h2><div class="bk-loading">${SPIN}Reading the changes…</div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');

    let changes = null, plan = null, mode = U.STACKED, busy = '', note = '', instructions = '', count = 0;
    // sel are the units selected (files whole and single changes): one Set, the list's too
    const sel = new Set();
    const L = breakuplist.create({ m, ws, sel, changes: () => changes, plan: () => plan, mode: () => mode, busy: () => busy, request, moveMenu, newGroup,
      setPlan: next => setPlan(next), setChanges: next => { changes = next; }, setMode: next => { mode = next; draw(); }, draw: () => draw() });
    // prog is the last suggestion: its job, its steps so far, Claude's text, how it ended, and whether
    // the strip shows its steps; null before the first
    let prog = null;
    const close = () => {
      drop(true);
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

    let sub = '';
    const dressed = CB.modal && CB.modal.adopt ? CB.modal.adopt(m, { size: 'xl', icon: 'layers', sub: () => sub, reason: () => (changes ? U.check(plan) : ''), close: () => dismiss() }) : null;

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
      sub = `${changes.key} · ${U.summary(changes)}`;
      const body = `
        ${changes.notes && changes.notes.length ? `<div class="dn-hint dn-warn">${changes.notes.map(h).join('<br>')}</div>` : ''}
        <div class="bk-modes"><div class="dn-mode" role="radiogroup" aria-label="How the groups branch">${MODES.map(([id, label, tip]) => `<button type="button" role="radio" data-mode="${id}" title="${h(tip)}">${label}</button>`).join('')}</div>
          <span class="dn-hint bk-mode-hint"></span></div>
        <div class="bk-ask"><textarea class="bk-words" aria-label="How to split it" rows="2" maxlength="4000" placeholder="How to split it (optional): e.g. the migration first, then the API, then the UI; keep the tests with their code"></textarea>
          <div class="bk-ask-side"><div class="bk-count-l"><span id="bkCountL">Groups</span><div class="dn-mode bk-count" role="radiogroup" aria-labelledby="bkCountL">${COUNTS.map(n => `<button type="button" role="radio" data-count="${n}" title="${n ? `Ask for ${n} groups` : 'Claude picks how many'}">${n ? n : 'Auto'}</button>`).join('')}</div></div>
          <button type="button" class="tbtn primary bk-propose" data-act="propose">Suggest groups</button></div></div>
        <div class="bk-prog hidden">
          <div class="bk-prog-line"><button type="button" class="bk-prog-toggle" aria-expanded="false" aria-controls="bkProgBody"><span class="bk-prog-icon" aria-hidden="true"></span><span class="bk-prog-now" aria-live="polite"></span><span class="bk-prog-time"></span><span class="bk-prog-chev" aria-hidden="true">${ICON.down}</span></button>
            <button type="button" class="bk-prog-stop" title="Stop Claude: the groups stay as they are">Stop</button></div>
          <div class="ld-note bk-usual" hidden>Usually a minute or two. You can keep working; it stays here.</div>
          <div class="bk-prog-body" id="bkProgBody" hidden><ol class="bk-prog-steps"></ol><ol class="bk-prog-reads hidden" aria-label="What Claude read"></ol><ol class="bk-prog-groups hidden" aria-label="The groups Claude is writing"></ol><pre class="bk-prog-tail hidden" aria-label="What Claude is writing"></pre></div></div>
        <div class="dn-hint bk-note hidden"></div>
        <div class="bk-bar"><span class="bk-selcount"></span>
          <button type="button" class="tbtn bk-moveto" data-act="moveto" aria-haspopup="menu" aria-expanded="false" title="Move the selected files to a group">Move to<span class="bk-caret" aria-hidden="true">▾</span></button>
          <button type="button" class="tbtn" data-act="newpiece">New group</button>
          <button type="button" class="tbtn" data-act="clearsel">Clear selection</button></div>
        <div class="bk-buckets" role="list"></div>
        <div class="dn-hint bk-plan"></div>
        <div class="as-status hidden" aria-live="polite">${SPIN}<span class="bk-status-text"></span></div>
        <div class="err" role="alert"></div>
        `;
      // the frame the modal system dressed stays: the body goes between its head and its footer
      const foot = [...form.querySelectorAll(':scope > .row-btns')].pop();
      $('.bk-loading', form).remove();
      foot.insertAdjacentHTML('beforebegin', body);
      foot.insertAdjacentHTML('beforeend', '<button type="button" class="btn primary ok">Create groups</button>');
      $('.ok', m).onclick = make;
      const words = $('.bk-words', m), countSel = $('.bk-count', m);
      $('.bk-prog-toggle', m).onclick = () => { if (prog) unfold(!prog.open); };
      $('.bk-prog-stop', m).onclick = stop;
      words.addEventListener('input', () => { instructions = words.value; });
      countSel.addEventListener('click', e => { const b = e.target.closest('[data-count]'); if (b && !busy) { count = Number(b.dataset.count) || 0; draw(); } });
      // the footer's line says why Create is off; a click on it goes to the field in the way
      foot.addEventListener('click', e => { if (!e.target.closest('button')) focusBlocker(); });
      $('.bk-modes .dn-mode', m).addEventListener('click', e => {
        const b = e.target.closest('[data-mode]');
        if (!b || busy || b.dataset.mode === mode) return;
        mode = b.dataset.mode;
        draw();
      });
      form.addEventListener('click', onClick);
      form.addEventListener('input', onTitle);
      const list = $('.bk-buckets', m);
      list.addEventListener('dragstart', onDragStart);
      list.addEventListener('dragover', onDragOver);
      list.addEventListener('dragleave', e => { const b = e.target.closest('.bk-bucket'); if (b && !b.contains(e.relatedTarget)) b.classList.remove('drop'); });
      list.addEventListener('drop', onDrop);
      list.addEventListener('keydown', L.key);
      list.addEventListener('dblclick', L.dblclick);
      list.addEventListener('mousedown', L.mousedown);
      list.addEventListener('mouseover', L.mouseover);
      m.addEventListener('mouseup', L.mouseup);
      draw();
      words.focus();
    }

    // draw redraws everything but the frame: the mode, the buckets, the selection bar and the footer.
    function draw() {
      for (const b of $('.bk-modes .dn-mode', m).children) {
        const on = b.dataset.mode === mode;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      for (const b of $('.bk-count', m).children) {
        const on = Number(b.dataset.count) === count;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      $('.bk-mode-hint', m).textContent = MODES.find(x => x[0] === mode)[2];
      const noteEl = $('.bk-note', m);
      noteEl.textContent = note;
      noteEl.classList.toggle('hidden', !note);
      const list = $('.bk-buckets', m), top = list.scrollTop;
      // a title being typed in keeps the keyboard and its caret through a redraw (code read, a dry run)
      const act = document.activeElement, typing = act && act.classList.contains('bk-title') && list.contains(act) ? { to: act.closest('.bk-bucket').dataset.to, a: act.selectionStart, b: act.selectionEnd } : null;
      const pv = U.preview(changes, plan, mode);
      L.before();
      list.innerHTML = bucketHTML(-1, null, plan.left) + plan.pieces.map((p, i) => bucketHTML(i, pv[i], p.files)).join('');
      list.scrollTop = top;
      const back = typing && $(`.bk-bucket[data-to="${typing.to}"] .bk-title`, m);
      if (back) { back.focus({ preventScroll: true }); back.setSelectionRange(typing.a, typing.b); }
      drawBar();
      drawFoot();
      L.drawn();
    }

    // bucketHTML is the files in no piece (i -1) or piece i with its head: group, title, branch, what
    // each repo starts on, totals and its buttons.
    function bucketHTML(i, pv, files) {
      const t = U.totals(changes, files), lines = `<span class="bk-n">${t.files} ${t.files === 1 ? 'file' : 'files'} · <span class="bk-add">+${t.add}</span> <span class="bk-del">−${t.del}</span></span>`;
      const rows = L.rowsHTML(i, files) || `<div class="bk-empty">${i < 0 ? 'Every file is in a group.' : 'Drop files here, or select some and pick this group in Move to.'}</div>`;
      if (i < 0) {
        return `<div class="bk-bucket bk-left" role="listitem" data-to="-1"><div class="bk-head"><span class="bk-btitle">Not in a group</span>${lines}` +
          (files.length ? `<button type="button" class="tbtn bk-mini" data-act="selbucket" title="Select every file here">Select all</button>` : '') + `</div><div class="bk-files" role="tree" aria-multiselectable="true" aria-label="Not in a group">${rows}</div></div>`;
      }
      const p = plan.pieces[i], need = U.blocker(plan), bad = need.at === i ? need.field : '', bases = pv.repos.map(r => `<span class="bk-on" title="${h(r.repo)}'s branch starts on ${h(r.base)}">${h(r.repo)} ← ${h(r.base)}</span>`).join('');
      return `<div class="bk-bucket${bad === 'files' ? ' bk-need' : ''}" role="listitem" data-to="${i}"><div class="bk-head"><span class="bk-id">${h(pv.id)}</span>` +
        `<input class="bk-title${bad === 'title' ? ' bk-need' : ''}" data-i="${i}" value="${h(p.title)}" maxlength="${U.MAX_TITLE}" placeholder="What this group does (its commit subject)" aria-label="Group ${i + 1}'s title">` +
        `<span class="bk-tools"><button type="button" class="icon-btn" data-act="up" title="Earlier"${i === 0 ? ' disabled' : ''}>${ICON.up}</button>` +
        `<button type="button" class="icon-btn" data-act="down" title="Later"${i === plan.pieces.length - 1 ? ' disabled' : ''}>${ICON.down}</button>` +
        `<button type="button" class="icon-btn" data-act="remove" title="Remove the group; its files go back to Not in a group">${ICON.close}</button></span></div>` +
        `<div class="bk-meta">${branchHTML(pv)}${bases}${lines}` +
        `<button type="button" class="tbtn bk-mini" data-act="selbucket" title="Select every file of the group"${files.length ? '' : ' disabled'}>Select all</button></div>` +
        (p.why ? `<div class="bk-why">${h(p.why)}</div>` : '') + `<div class="bk-files" role="tree" aria-multiselectable="true" aria-label="${h(pv.id)}">${rows}</div></div>`;
    }

    // branchHTML is the branch a group gets, as the server will name it; until it has a title, that it
    // is named after it.
    const branchHTML = pv => (pv.branch ? `<code class="bk-branch" title="Its branch">${h(pv.branch)}</code>` : '<span class="bk-branch bk-nobranch">branch named after the title</span>');

    function drawBar() {
      const n = sel.size, to = $('.bk-moveto', m), count = $('.bk-selcount', m);
      count.innerHTML = `<span class="bk-selwords">${h(L.selWords())}</span>` + (n ? `<span class="bk-keys" aria-hidden="true"><kbd>M</kbd> move · <kbd>N</kbd> new group · <kbd>1</kbd>–<kbd>9</kbd> to that group</span>` : '');
      to.disabled = !n || !!busy;
      $('[data-act="newpiece"]', m).textContent = n ? 'New group from selected' : 'New group';
      $('[data-act="newpiece"]', m).disabled = !!busy || plan.pieces.length >= U.MAX_PIECES;
      $('[data-act="clearsel"]', m).classList.toggle('hidden', !n);
    }

    function drawFoot() {
      const why = U.check(plan), ok = $('.ok', m), propose = $('.bk-propose', m);
      const foot = $('.bk-plan', m), warn = L.footText();
      foot.textContent = U.planText(changes, plan, mode);
      if (warn) foot.insertAdjacentHTML('beforeend', ` <span class="bk-plan-warn">${h(warn)}</span>`);
      ok.disabled = !!busy || !!why;
      ok.title = why || 'Create the groups';
      ok.textContent = plan.pieces.length ? `Create ${plan.pieces.length === 1 ? '1 group' : `${plan.pieces.length} groups`}` : 'Create groups';
      propose.disabled = !!busy;
      propose.textContent = busy === 'propose' ? 'Suggesting…' : 'Suggest groups';
      propose.title = plan.pieces.length ? 'Ask Claude how to split the changes: its groups replace the ones below' : 'Ask Claude how to split the changes';
      if (dressed) dressed.refresh();
    }

    // focusBlocker takes the keyboard to what stands in the way of Create: the title to write, the
    // group to fill, or New group.
    function focusBlocker() {
      const need = U.blocker(plan);
      if (!need.why) return;
      const el = need.field === 'title' ? m.querySelector(`.bk-title[data-i="${need.at}"]`) : need.at >= 0 ? m.querySelector(`.bk-bucket[data-to="${need.at}"]`) : $('[data-act="newpiece"]', m);
      if (!el) return;
      el.scrollIntoView({ block: 'nearest' });
      if (el.matches('input, button')) el.focus({ preventScroll: true });
    }

    // moveMenu lists where the selected files and changes can go, each with its number key: the one
    // menu (showMenu), not a native select.
    function moveMenu(anchor) {
      const pv = U.preview(changes, plan, mode), item = (label, to, kbd) => ({ label, kbd, action: () => moveSel(to) });
      showMenu(anchor, [...plan.pieces.map((p, i) => item(`${pv[i].id} · ${p.title || 'untitled'}`, i, i < 9 ? String(i + 1) : '')), ...(plan.pieces.length ? ['sep'] : []), item('Not in a group', -1, '0')]);
    }

    // newGroup makes a group of units (none for an empty one) and takes the keyboard to its title.
    function newGroup(units) {
      setPlan(U.addPiece(changes, plan, '', units));
      sel.clear();
      draw();
      const t = m.querySelectorAll('.bk-title');
      if (t.length) t[t.length - 1].focus();
    }

    function say(text) { const s = $('.as-status', m); s.classList.toggle('hidden', !text); $('.bk-status-text', s).textContent = text || ''; }
    function fail(text) { $('.err', m).textContent = text || ''; }

    function setPlan(next) {
      plan = next;
      const known = new Set([...plan.left, ...plan.pieces.flatMap(p => p.files)]);
      for (const u of [...sel]) if (!known.has(u)) sel.delete(u);
      fail('');
      draw();
    }

    function moveSel(to) { if (sel.size) L.move([...sel], to); }

    function onClick(e) {
      if (busy) return;
      if (L.click(e)) return;
      const b = e.target.closest('[data-act]'), bucket = e.target.closest('.bk-bucket'), i = bucket ? Number(bucket.dataset.to) : -1;
      if (b) {
        const act = b.dataset.act;
        if (act === 'propose') propose();
        else if (act === 'moveto') moveMenu(b);
        else if (act === 'newpiece') newGroup([...sel]);
        else if (act === 'clearsel') { sel.clear(); draw(); }
        else if (act === 'up' || act === 'down') setPlan(U.shiftPiece(plan, i, act === 'up' ? -1 : 1));
        else if (act === 'remove') setPlan(U.removePiece(changes, plan, i));
        else if (act === 'selbucket') { for (const p of i < 0 ? plan.left : plan.pieces[i].files) sel.add(p); draw(); }
      }
    }

    // onTitle keeps a piece's title as it is typed, redrawing only its branch and what depends on it.
    function onTitle(e) {
      const input = e.target.closest('.bk-title');
      if (!input) return;
      plan = U.retitle(plan, Number(input.dataset.i), input.value);
      const pv = U.preview(changes, plan, mode);
      const need = U.blocker(plan);
      m.querySelectorAll('.bk-bucket[data-to]').forEach(el => {
        const i = Number(el.dataset.to), code = $('.bk-branch', el);
        if (i < 0 || !pv[i]) return;
        if (code) code.outerHTML = branchHTML(pv[i]);
        $('.bk-title', el).classList.toggle('bk-need', need.at === i && need.field === 'title');
      });
      drawBar();
      drawFoot();
    }

    function onDragStart(e) {
      const row = e.target.closest('.bk-hunk, .bk-file');
      if (!row || busy) { e.preventDefault(); return; }
      e.dataTransfer.setData('application/x-workbench-breakup', JSON.stringify(L.dragUnits(row)));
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
      L.move(paths.map(String), Number(b.dataset.to));
    }

    // propose asks Claude for pieces, a job it follows (follow): they replace the plan's once it is
    // done. One running for the workspace already (409 naming it) is followed instead.
    async function propose() {
      if (busy) return;
      drop(true);
      busy = 'propose';
      fail('');
      note = '';
      prog = { job: '', steps: [], status: '', reads: [], read: 0, text: '', state: 'running', error: '', open: false, seen: 0, t0: Date.now(), t1: 0, ctrl: null, timer: 0, dropped: false };
      const p = prog;
      p.timer = setInterval(() => drawProg(), 1000);
      draw();
      drawProg();
      const r = await request('stacks/breakup/propose', { ws, mode, count, instructions: instructions.trim() });
      if (p.dropped || !m.isConnected) {
        if (r.status === 202 && r.json && r.json.job) request('stacks/breakup/cancel', { job: r.json.job });
        return;
      }
      p.job = r.json && r.json.job || '';
      if (!p.job) { settle(p, { type: 'done', ok: false, error: U.outcome(r).error }); return; }
      follow(p);
    }

    // follow reads a suggestion's events into it until done, as the walkthrough's reader does: the
    // server replays a job's events to every reader, so after a dropped connection it reads from the
    // start again and skips what it handled; a job the server no longer knows ends lost.
    async function follow(p) {
      let attempts = 0;
      while (p.state === 'running' && !p.dropped) {
        const ctrl = p.ctrl = new AbortController();
        let res = null;
        try { res = await fetch('/api/stacks/breakup/events?' + new URLSearchParams({ job: p.job }), { signal: ctrl.signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } }); } catch { /* down, or dropped */ }
        if (p.dropped) return;
        if (res && res.status === 401) { location.href = '/login.html' + location.hash; return; }
        if (res && res.status === 404) { settle(p, { type: 'done', ok: false, error: 'Workbench no longer knows this suggestion: it may have restarted' }); return; }
        if (res && res.ok && res.body) {
          const feed = wtutil.sseParser(), fresh = wtutil.replayFilter(p), reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          try {
            while (p.state === 'running' && !p.dropped) {
              const { value, done } = await reader.read();
              if (done) break;
              for (const msg of feed(value)) {
                if (!fresh()) continue;
                attempts = 0;
                const ev = wtutil.parseEvent(msg);
                if (ev) heard(p, ev);
              }
            }
          } catch { /* dropped or aborted */ }
          if (p.state !== 'running') ctrl.abort();
        }
        if (p.state !== 'running' || p.dropped) return;
        if (attempts >= GIVE_UP) { settle(p, { type: 'done', ok: false, error: 'Lost touch with Workbench while Claude was at it' }); return; }
        await new Promise(r => setTimeout(r, dashutil.backoff(attempts++)));
      }
    }

    // heard takes one of the job's events: a step starts or says more, a status, a read or search in
    // plain words (the server's), or text from Claude, or done.
    function heard(p, ev) {
      if (ev.type === 'step') {
        const at = p.steps.findIndex(x => x.name === ev.name);
        if (at < 0) p.steps.push({ name: String(ev.name || ''), text: String(ev.text || '') });
        else p.steps[at].text = String(ev.text || '');
      } else if (ev.type === 'status') p.status = String(ev.text || '');
      else if (ev.type === 'tool') { p.status = String(ev.text || ev.name || ''); p.reads = [...p.reads, p.status].slice(-TAIL_LINES); p.read++; }
      else if (ev.type === 'text') { p.text = (p.text + String(ev.delta || '')).slice(-ANSWER_KEEP); p.status = 'writing its answer'; }
      else if (ev.type === 'done') { settle(p, ev); return; }
      drawProg();
    }

    // settle ends a suggestion: done, its pieces replace the plan's; failed, the strip opens on why.
    function settle(p, ev) {
      if (p.state !== 'running' || p.dropped) return;
      clearInterval(p.timer);
      p.t1 = Date.now();
      busy = '';
      if (ev.ok && ev.data && Array.isArray(ev.data.pieces)) {
        p.state = 'done';
        plan = U.fromProposal(changes, { pieces: ev.data.pieces });
        note = typeof ev.data.note === 'string' ? ev.data.note : '';
        p.groups = plan.pieces.length;
        sel.clear();
        draw();
        drawProg();
        const first = $('.bk-title', m);
        if (first) first.focus({ preventScroll: true });
        return;
      }
      p.state = 'failed';
      p.error = String(ev.error || 'no answer');
      draw();
      unfold(true);
    }

    // stop stops the suggestion running: at once here, the plan as it was; the server is told to
    // cancel the job.
    function stop() {
      const p = prog;
      if (!p || p.state !== 'running') return;
      drop(true);
      p.state = 'stopped';
      p.t1 = Date.now();
      busy = '';
      draw();
      drawProg();
      $('.bk-propose', m).focus({ preventScroll: true });
    }

    // drop stops following the last suggestion; cancel asks the server to stop its job too.
    function drop(cancel) {
      const p = prog;
      if (!p || p.dropped) return;
      clearInterval(p.timer);
      if (p.state !== 'running') return;
      p.dropped = true;
      if (p.ctrl) p.ctrl.abort();
      if (cancel && p.job) request('stacks/breakup/cancel', { job: p.job });
      busy = '';
    }

    // unfold opens or closes the strip's steps, its height eased (CB.motion, still under reduced motion).
    function unfold(open) {
      const p = prog, el = $('.bk-prog', m);
      if (!p || !el) return;
      const ease = CB.motion ? CB.motion.resize : (x, f) => f();
      ease(el, () => { p.open = open; drawProg(); }, { clip: true });
    }

    // drawProg draws the strip: one line (what it is at, Claude's latest read while it reads, how long,
    // Stop while it runs) and, open, the steps, done ones ticked and the current one live, Claude's
    // last reads and searches, the latest live while it is at it, until its answer's groups show, and
    // what Claude wrote: the groups as they land
    // (U.forming), the last still forming, and the note; its last lines as written when that is no
    // answer it can read. Failed, the
    // line says why, whole.
    function drawProg() {
      const p = prog, el = $('.bk-prog', m);
      if (!el) return;
      el.classList.toggle('hidden', !p);
      if (!p) return;
      const secs = Math.round(((p.t1 || Date.now()) - p.t0) / 1000), at = p.steps.length ? p.steps[p.steps.length - 1] : null;
      const live = at ? at.text + (at.name === 'ask' && p.status ? ` · ${p.status}` : '') : 'Starting';
      const line = { running: live, done: `Suggested ${p.groups === 1 ? '1 group' : `${p.groups} groups`} in ${secs}s`, stopped: `Stopped after ${secs}s; the groups are as they were`, failed: `No groups suggested: ${p.error}` }[p.state];
      el.dataset.state = p.state;
      $('.bk-prog-icon', el).innerHTML = p.state === 'running' ? WAIT : p.state === 'failed' ? ICON.bang : p.state === 'done' ? ICON.tick : '';
      const now = $('.bk-prog-now', el);
      if (now.textContent !== line) now.textContent = line;
      // the time so far, and what is usual, from JOB.clockAfter (the loading standard's long job)
      const clock = p.state === 'running' ? paneutil.jobClock(Date.now() - p.t0) : '';
      $('.bk-prog-time', el).textContent = clock;
      $('.bk-usual', el).hidden = !clock;
      $('.bk-prog-stop', el).classList.toggle('hidden', p.state !== 'running');
      const toggle = $('.bk-prog-toggle', el), body = $('.bk-prog-body', el);
      toggle.setAttribute('aria-expanded', String(p.open));
      toggle.title = p.open ? 'Hide the steps' : 'Show the steps';
      body.hidden = !p.open;
      if (!p.open) return;
      const current = p.state === 'running' || p.state === 'failed' ? p.steps.length - 1 : -1;
      const steps = STEPS.map(([name, label]) => {
        const i = p.steps.findIndex(x => x.name === name), st = i < 0 ? 'todo' : i === current ? (p.state === 'failed' ? 'failed' : 'now') : p.state === 'stopped' && i === p.steps.length - 1 ? 'stopped' : 'done';
        const mark = { todo: '', now: WAIT, done: ICON.tick, failed: ICON.bang, stopped: '' }[st];
        return `<li class="bk-step" data-step="${name}" data-st="${st}"><span class="bk-step-mark" aria-hidden="true">${mark}</span><span>${h(i < 0 ? label : p.steps[i].text)}</span></li>`;
      }).join(''), list = $('.bk-prog-steps', el);
      if (list.dataset.drawn !== steps) { list.innerHTML = steps; list.dataset.drawn = steps; }
      const reads = $('.bk-prog-reads', el), latest = p.state === 'running' && p.reads.length && p.status === p.reads[p.reads.length - 1];
      const readRows = (p.read > p.reads.length ? [`<li class="bk-read bk-read-more"><span class="bk-group-mark" aria-hidden="true"></span><span class="bk-group-text">${p.read - p.reads.length} before</span></li>`] : [])
        .concat(p.reads.map((r, i) => `<li class="bk-read"><span class="bk-group-mark" aria-hidden="true">${latest && i === p.reads.length - 1 ? WAIT : ''}</span><span class="bk-group-text">${h(r)}</span></li>`)).join('');
      const read = p.text ? U.forming(changes, p.text) : null, groups = $('.bk-prog-groups', el), tail = $('.bk-prog-tail', el);
      reads.classList.toggle('hidden', !p.reads.length || !!read);
      if (reads.dataset.drawn !== readRows) { reads.innerHTML = readRows; reads.dataset.drawn = readRows; }
      reads.scrollTop = reads.scrollHeight;
      groups.classList.toggle('hidden', !read);
      tail.classList.toggle('hidden', !p.text || !!read);
      if (read) {
        const rows = read.groups.map(g => {
          const forming = g.forming && p.state === 'running';
          return `<li class="bk-group${forming ? ' forming' : ''}"><span class="bk-group-mark" aria-hidden="true">${forming ? WAIT : ''}</span>` +
            `<span class="bk-group-text">${h(g.id)} · ${h(g.title || '…')}${g.files == null ? '' : g.files === 1 ? ' · 1 file' : ` · ${g.files} files`}</span></li>`;
        });
        if (read.note) rows.push(`<li class="bk-group bk-group-note"><span class="bk-group-mark" aria-hidden="true"></span><span class="bk-group-text">${h(read.note)}</span></li>`);
        if (!rows.length && p.state === 'running') rows.push('<li class="bk-group bk-group-wait"><span class="bk-group-mark" aria-hidden="true"></span><span class="bk-group-text">The first group is on its way</span></li>');
        const html = rows.join('');
        if (groups.dataset.drawn !== html) { groups.innerHTML = html; groups.dataset.drawn = html; }
        groups.scrollTop = groups.scrollHeight;
        return;
      }
      const lines = p.text.split('\n').slice(-TAIL_LINES).join('\n');
      if (tail.textContent !== lines) tail.textContent = lines;
      tail.scrollTop = tail.scrollHeight;
    }

    // make makes the pieces, then shows them in the Stacks tab.
    async function make() {
      if (busy) return;
      if (U.check(plan)) { focusBlocker(); return; }
      busy = 'make';
      fail('');
      say(`Creating ${plan.pieces.length === 1 ? 'the group' : `${plan.pieces.length} groups`}: a worktree, a branch and a commit each…`);
      draw();
      const made = plan.pieces.map(p => String(p.title).trim());
      const o = U.outcome(await request('stacks/breakup', U.body(ws, mode, plan, changes)));
      busy = '';
      say('');
      // a file changed under the plan: nothing was made; the plan stays, over the changes read again
      if (o.status === 409 && o.stale.length && await L.reread(o.stale)) return;
      if (!o.ok) {
        fail(o.error + (o.notes.length ? ` (${o.notes.join('; ')})` : ''));
        draw();
        return;
      }
      close();
      const n = o.groups.length || made.length;
      toast(`Created ${n === 1 ? `the group “${made[0]}”` : `${n} groups: ${made.join(', ')}`}${o.notes.length ? '. ' + o.notes[0] : ''}`, o.notes.length ? 6000 : 3500);
      if (typeof loadProjects === 'function') await loadProjects().catch(() => {});
      const w = CB.ws && CB.ws.active();
      if (w && w.path === ws && CB.rp && CB.rpTabs && CB.rpTabs.stacks) setTimeout(() => { if (!CB.rpTabs.stacks.offered || CB.rpTabs.stacks.offered()) CB.rp.show('stacks', 'api'); }, 0);
    }
  }

  CB.breakup = {
    // wait is the progress strip's loading indicator, which the Stacks tab's build check strip shows too
    wait: WAIT,
    // offered says whether Break Up Changes takes the current workspace
    offered: () => !!here(),
    // takes says whether it takes the workspace at path (a stack's ticket space, for the Stacks tab and
    // the stack chip's menu)
    takes,
    // whyNot says why it does not take the current workspace, '' when it does (the palette's greyed row)
    whyNot: () => { const w = CB.ws && CB.ws.active(); return !w || !w.path ? 'Open a workspace first' : w.stack ? U.whyNot(w.path, spaces(), true) : whyNot(w.path); },
    open: ws => open(ws || here()),
  };
})();
