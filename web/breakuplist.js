'use strict';
// breakuplist.js: the file list of Break Up Changes (breakup.js), group by group, for files moved
// whole and for the changes of a file split across groups (breakuputil's units). A file that can be
// split has an arrow; open, it shows the changes this group holds with their code, read once per file
// (GET /api/stacks/breakup/patch), ten lines a change until "N more lines". A file a group holds in
// part says so on its row: a strip of a cell per change, filled for the ones held, "2 of 5 changes",
// and where the rest is, each group a link to its row. Changes are selected, moved (Move to, New
// group, a drag, the number keys) and folded back to a whole file exactly as files are: the list is
// of units, nothing else. The whole list is one tab stop: the arrows move along its rows, open and
// close files; Space selects; M opens Move to; N makes a new group; 1–9 send the selection to that
// group and 0 to none. A plan that splits a file is asked about as it is edited (a dry run of POST
// /api/stacks/breakup): a warning lands on the changes it is about, in orange, with its one-click
// fixes, and never stops Create; a dry run refused for another reason (a branch there already) says
// why on the dialog's error line until one goes through, and renaming a group asks again. A Create refused because a file changed under it (409 naming them)
// keeps the plan: the changes are read again, the ones still known stay where they were, the new ones
// go to Not in a group, and a line says so. A change that only adds or only removes lines can be
// cut: its line numbers select lines (a click, Shift+click, a drag down them, a double-click for the
// block; Enter on the change and the arrows from the keyboard), and moving them is the cut. The
// change then shows as parts 3a, 3b; parts that come back together are the change again.

const breakuplist = (() => {
  const U = typeof breakuputil !== 'undefined' ? breakuputil : null;
  const SHOWN = 10;      // lines of a change's code shown before "N more lines"
  const DRY_AFTER = 250; // ms of quiet after an edit before the dry run asks
  const LANDED_MS = 900; // how long a change just moved keeps its outline
  const svg = d => `<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const TWIST = svg('<path d="M6 4l4 4-4 4"/>');
  const h = v => esc(String(v == null ? '' : v));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  // create gives the list over ctx, the dialog's: m (its element), ws, changes(), plan(), mode(),
  // busy(), sel (the units selected: one Set, changed in place), setPlan(next), setChanges(next),
  // setMode(mode), draw(), moveMenu(anchor), newGroup(units), request(path, body).
  function create(ctx) {
    const open = new Set(), more = new Set(), code = new Map(), landed = new Set();
    let anchor = '', lineAnchor = '', lineFocus = '', drag = null, noClick = false, cursor = '', rowFocused = false, warnings = [], staleLine = '', asked = '', dryTimer = 0, drySeq = 0, follow = null, dryErr = '';
    const m = ctx.m;
    // a group renamed (breakup.js keeps its title first, on the inner form) is asked about again: the
    // branch its title makes may be there already, or no longer
    m.addEventListener('input', e => { if (e.target.closest && e.target.closest('.bk-title')) dry(); });
    const listEl = () => m.querySelector('.bk-buckets');
    const changes = () => ctx.changes(), plan = () => ctx.plan();
    const ids = () => U.groupIds(changes(), plan().pieces.length);
    const piecesOf = i => (i < 0 ? plan().left : (plan().pieces[i] || { files: [] }).files);
    const whereName = i => (i < 0 ? 'Not in a group' : ids()[i]);

    // ---- what a row stands for

    // rowEls are the list's rows, not the still copies of rows a move leaves fading (CB.motion)
    const rowEls = () => [...m.querySelectorAll('.bk-buckets .bk-file, .bk-buckets .bk-hunk')].filter(el => !el.closest('.mo-ghost'));
    const keyOf = el => el.dataset.key || '';
    // unitsOfRow are the units a row stands for: a change its own, a file the units of it its group holds
    function unitsOfRow(el) {
      if (el.classList.contains('bk-hunk')) return U.unitsOfRef(changes(), el.dataset.path, el.dataset.ref);
      const path = el.dataset.path, mine = new Set(U.unitsOfPath(changes(), path));
      const units = piecesOf(Number(el.dataset.to)).filter(u => mine.has(u) || u === path);
      return units.length ? units : [path];
    }
    // warnOf are the warnings about a change or part of a file: a warning names changes by id, or
    // lines of one as id:from-to, and is about every change or part those lines reach
    const overlaps = (ref, it) => {
      const [id, range] = String(ref).split(':');
      if (id !== String(it.hunk.id)) return false;
      const m = /^(\d+)-(\d+)$/.exec(range || '');
      return !m || !it.part || (Number(m[1]) <= it.to && it.from <= Number(m[2]));
    };
    const warnOf = (path, it) => warnings.filter(w => String(w.path) === path && Array.isArray(w.hunks) && w.hunks.some(ref => overlaps(ref, it)));
    const changeKey = (path, it) => `${path}#${it.hunk.id}`;

    // ---- the rows

    // rowsHTML is a bucket's rows: piece i's (-1 for Not in a group) files, whole or in part, each
    // open one followed by its changes held there.
    function rowsHTML(i, units) {
      return U.rows(changes(), units, plan()).map(r => fileHTML(i, r) + (open.has(r.path) && r.of ? hunksHTML(i, r) : '')).join('');
    }

    function fileHTML(i, r) {
      const f = r.file, path = r.path, at = path.lastIndexOf('/'), dir = path.slice(0, at + 1), name = path.slice(at + 1);
      const on = r.units.filter(u => ctx.sel.has(u)).length, all = on === r.units.length, part = !r.whole, opened = !!r.of && open.has(path);
      const share = part ? r.held.reduce((s, x) => ({ add: s.add + (x.add || 0), del: s.del + (x.del || 0) }), { add: 0, del: 0 }) : f;
      const n = f.binary ? '<span class="bk-n">binary</span>' : `<span class="bk-n"><span class="bk-add">+${share.add || 0}</span> <span class="bk-del">−${share.del || 0}</span></span>`;
      const why = r.of ? '' : f.whole ? ` · moves whole: ${f.whole}` : '';
      const twist = r.of ? `<button type="button" class="bk-tw" data-act="twist" tabindex="-1" aria-hidden="true" title="${opened ? 'Hide its changes' : 'Show its changes'}">${TWIST}</button>` : '<span class="bk-tw bk-tw-none" aria-hidden="true"></span>';
      const strip = part ? `<span class="bk-strip" aria-hidden="true">${U.cellsOf(changes(), plan(), path).map(c => `<i${c.at === i ? ' class="on"' : ''}></i>`).join('')}</span>` : '';
      const rest = part ? U.whereElse(changes(), plan(), path, i) : [];
      const made = U.madeOf(f), madeWords = made.length ? `some made in ${made.join(', ')}` : '';
      // the made words never give way to the count: they are what a narrow row keeps
      const count = part ? `<span class="bk-count-of">${r.held.length} of ${plural(r.of, 'change')}${rest.length ? ' · rest in ' + rest.map(x => `<button type="button" class="bk-rest" data-act="rest" data-at="${x.at}" tabindex="-1" title="Go to its row in ${h(x.id)}">${h(x.id)}</button>`).join(', ') : ''}</span>${madeWords ? `<span class="bk-made">· ${madeWords}</span>` : ''}` : '';
      const warned = r.held.filter(x => warnOf(path, x).length).length;
      const dot = warned ? `<span class="bk-warned">${warned} will conflict</span>` : '';
      const label = `${name}${dir ? ` in ${dir.replace(/\/$/, '')}` : ''}${part ? `, ${r.held.length} of ${plural(r.of, 'change')}` : ''}${madeWords ? `, ${madeWords}` : ''}${warned ? `, ${warned} will conflict` : ''}`;
      return `<div class="bk-file${on ? ' sel' : ''}${part ? ' bk-part' : ''}" data-path="${h(path)}" data-to="${i}" data-key="${h(part ? `${path}@${i}` : path)}" draggable="true" role="treeitem" aria-level="1" tabindex="-1"` +
        ` aria-selected="${all}" aria-label="${h(label)}${on && !all ? ', some of its changes selected' : ''}"${r.of ? ` aria-expanded="${opened}"` : ''}${on && !all ? ' data-mixed' : ''} title="${h(path)}: ${h(U.STATUS_WORDS[f.status] || f.status)}${h(why)}">` +
        `${twist}<input type="checkbox" tabindex="-1" aria-hidden="true"${all ? ' checked' : ''}><span class="bk-st" data-st="${h(f.status)}">${h(f.status)}</span>` +
        `<span class="bk-path"><span class="bk-name">${h(name)}</span><span class="bk-dir">${h(dir.replace(/\/$/, ''))}</span>${strip}${count}${dot}</span>${n}</div>`;
    }

    // hunksHTML is an open file's changes held in bucket i, each with its code
    function hunksHTML(i, r) {
      const got = code.get(r.path);
      return `<div class="bk-hunks" role="group" aria-label="${h(r.path)}'s changes">${r.held.map(it => hunkHTML(i, r, it, got)).join('')}</div>`;
    }

    // hunkHTML is a change, or a part of a cut one (3a), as a row: its box, number, function (a part's
    // own first line), lines and counts, then its code. Its header is what drags.
    function hunkHTML(i, r, it, got) {
      const x = it.hunk, ref = `${r.path}#${it.ref}`, on = it.units.filter(u => ctx.sel.has(u)).length, all = on === it.units.length;
      const warns = warnOf(r.path, it), cut = U.cuttable(x), c = got && got.state === 'ok' ? got.hunks.get(String(x.id)) : null;
      const own = c && it.part ? (x.add > 0 ? c.add : c.del).slice(it.from - 1, it.to).find(t => t.trim()) : '';
      const head = own ? own.trim() : x.head || '';
      const at = U.linesOf(x, it.part ? it.from : 0, it.part ? it.to : 0) + (cut && !it.part ? ' · can be cut' : '');
      const n = `<span class="bk-n"><span class="bk-add">+${it.add}</span> <span class="bk-del">−${it.del}</span></span>`;
      return `<div class="bk-hunk${all ? ' sel' : ''}${warns.length ? ' bk-warn' : ''}${it.units.some(u => landed.has(u)) ? ' bk-landed' : ''}${cut ? ' bk-cuttable' : ''}" data-path="${h(r.path)}" data-ref="${h(it.ref)}" data-unit="${h(ref)}" data-to="${i}" data-key="${h(ref)}" role="treeitem" aria-level="2" tabindex="-1"` +
        ` aria-selected="${all}" aria-label="${h(U.itemLabel(r.path, it, r.of, whereName(i)))}${on && !all ? ', some of its lines selected' : ''}"${on && !all ? ' data-mixed' : ''}>` +
        `<div class="bk-hhead" draggable="true"><input type="checkbox" tabindex="-1" aria-hidden="true"${all ? ' checked' : ''}><span class="bk-hn">${h(it.n)}</span>` +
        `<span class="bk-hfn">${h(head)}</span>${at ? `<span class="bk-hat">${h(at)}</span>` : ''}${n}</div>` +
        codeHTML(i, r.path, it, got) + warns.map(w => warnHTML(w, i)).join('') + '</div>';
    }

    // codeHTML is a change's code, or a part's: the lines before it (a part from its first line),
    // those it removes and adds (a part only its own), the lines after (a part to its last), numbered
    // as the workspace's file has them, lines removed by a change that only removes as the base had
    // them; SHOWN lines until "N more lines" opens the rest, as do lines of it selected. On a change
    // that can be cut, a line's number selects that line.
    function codeHTML(i, path, it, got) {
      const x = it.hunk;
      if (!got || got.state === 'loading') return '<div class="bk-code bk-code-wait">Reading the code…</div>';
      if (got.state === 'err') return `<div class="bk-code bk-code-err">The code could not be read: ${h(got.error)}</div>`;
      const c = got.hunks.get(String(x.id));
      if (!c) return '<div class="bk-code bk-code-err">This change is no longer in the file</div>';
      const cut = U.cuttable(x), L = cut ? Number(x.lines) : 0, from = it.part ? it.from : 1, to = it.part ? it.to : L;
      const [s, cnt] = x.new || [0, 0], [os] = x.old || [0, 0], before = from === 1 ? c.before || [] : [], after = !cut || to === L ? c.after || [] : [];
      const del = c.del || [], add = c.add || [];
      const first = cnt > 0 ? s - (c.before || []).length : s - (c.before || []).length + 1, past = cnt > 0 ? s + cnt : s + 1;
      // a line is [kind, number, text, unit (a line that can be cut)]
      const mine = (arr, k0) => (cut ? arr.slice(from - 1, to).map((t, k) => [t, from + k, `${path}#${x.id}:${from + k}`]) : arr.map((t, k) => [t, k0 + k, '']));
      const lines = [
        ...before.map((t, k) => ['', first + k, t, '']),
        ...mine(del, os).map(([t, no, u]) => ['del', cut && !add.length ? os + no - 1 : '', t, u]),
        ...mine(add, s).map(([t, no, u]) => ['add', cut ? s + no - 1 : no, t, u]),
        ...after.map((t, k) => ['', past + k, t, '']),
      ];
      const ck = changeKey(path, it), all = more.has(ck) || lines.some(l => l[3] && ctx.sel.has(l[3]));
      const shown = all ? lines : lines.slice(0, SHOWN), rest = lines.length - shown.length;
      const sign = { del: '−', add: '+', '': '' };
      const ln = ([k, no, t, u]) => `<div class="bk-ln${u && ctx.sel.has(u) ? ' on' : ''}"${k ? ` data-k="${k}"` : ''}` +
        `${u ? ` data-u="${h(u)}" role="treeitem" aria-level="3" tabindex="-1" aria-selected="${ctx.sel.has(u)}" aria-label="${h(U.unitLabel(changes(), u, whereName(i)))}"` : ' aria-hidden="true"'}>` +
        `<span class="bk-lno${u ? ' bk-lno-cut' : ''}">${no}</span><span class="bk-sg">${sign[k]}</span><span class="bk-lt">${h(t)}</span></div>`;
      return `<div class="bk-code"${cut ? ' role="group"' : ` aria-hidden="true" title="${x.add && x.del ? 'This change replaces lines, so it moves whole' : 'This change moves whole'}"`}>${shown.map(ln).join('')}</div>` +
        (rest > 0 ? `<button type="button" class="bk-more" data-act="more" data-change="${h(ck)}" tabindex="-1">${plural(rest, 'more line')}</button>` : '') +
        (c.more ? `<div class="bk-code-cut">${plural(c.more, 'line')} more not shown</div>` : '');
    }

    // warnHTML is a warning on a change: what will happen, in orange, and its one-click fixes, which
    // the keyboard reaches with Tab
    function warnHTML(w, i) {
      const groups = (Array.isArray(w.groups) ? w.groups : []).map(String), to = ids().indexOf(groups[0]);
      const n = (w.hunks || []).length, fixes = [];
      // n counts the changes and parts named
      if (to >= 0 && groups.length > 1) fixes.push(`<button type="button" class="bk-fix" data-act="fix" data-fix="gather" data-at="${to}">${n === 2 ? 'Move both' : `Move all ${n}`} to ${h(groups[0])}</button>`);
      if (ctx.mode() === U.SEPARATE && w.kind === 'conflict') fixes.push('<button type="button" class="bk-fix" data-act="fix" data-fix="stacked">Use Stacked</button>');
      return `<div class="bk-warnbox" data-path="${h(w.path)}" data-hunks="${h((w.hunks || []).join(' '))}"><span class="bk-warntext">${h(w.text || 'These changes will conflict')}</span>${fixes.join('')}</div>`;
    }

    // ---- around each draw: the tab stop, focus, mixed boxes, the stale line, the dry run

    // before notes, ahead of the rows being drawn again, whether the keyboard is on one: the rows it
    // was on go, and the dialog would take the keyboard elsewhere
    function before() {
      const a = document.activeElement;
      rowFocused = !!(a && a.closest && a.closest('.bk-buckets') && a.closest('.bk-file, .bk-hunk'));
      lineFocus = rowFocused && a.dataset.u ? a.dataset.u : '';
    }

    function drawn() {
      const rows = rowEls();
      for (const el of m.querySelectorAll('.bk-file[data-mixed] > input, .bk-hunk[data-mixed] > .bk-hhead > input')) el.indeterminate = true;
      // after a move the keyboard follows to the group left, never after the lines it sent
      const moved = !!follow;
      let cur = rows.find(el => keyOf(el) === cursor);
      if (!cur && follow) cur = follow();
      follow = null;
      if (!cur) cur = rows[0];
      for (const el of rows) el.tabIndex = el === cur ? 0 : -1;
      if (cur) cursor = keyOf(cur);
      const line = !moved && lineFocus && rowEls().map(el => el.querySelector(`.bk-ln[data-u="${CSS.escape(lineFocus)}"]`)).find(Boolean);
      if (line) line.focus({ preventScroll: false });
      else if (cur && rowFocused) cur.focus({ preventScroll: false });
      rowFocused = false;
      lineFocus = '';
      drawStale();
      if (landed.size) {
        const done = [...landed];
        setTimeout(() => { for (const u of done) { landed.delete(u); const el = rowEls().find(r => r.dataset.unit === u); if (el) el.classList.remove('bk-landed'); } }, LANDED_MS);
      }
      dry();
    }

    function drawStale() {
      let el = m.querySelector('.bk-stale');
      if (!staleLine) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement('div');
        el.className = 'bk-stale';
        el.setAttribute('role', 'status');
        listEl().insertAdjacentElement('afterend', el);
      }
      el.textContent = staleLine;
    }

    // ---- the dry run: asked about a plan that splits a file and can be made, once per plan

    function dry() {
      clearTimeout(dryTimer);
      const p = plan();
      if (!U.splits(changes(), p) || U.check(p)) {
        asked = '';
        refused('');
        if (warnings.length) { warnings = []; ctx.draw(); }
        return;
      }
      const b = U.body(ctx.ws, ctx.mode(), p, changes(), true), key = JSON.stringify(b);
      if (key === asked) return;
      dryTimer = setTimeout(async () => {
        if (!m.isConnected || ctx.busy()) return;
        const seq = ++drySeq;
        asked = key;
        const o = U.outcome(await ctx.request('stacks/breakup', b));
        if (seq !== drySeq || !m.isConnected) return;
        if (o.status === 409 && o.stale.length) { await reread(o.stale); return; }
        refused(o.ok ? '' : o.error);
        const next = o.ok ? o.warnings : [];
        if (JSON.stringify(next) !== JSON.stringify(warnings)) { warnings = next; ctx.draw(); }
      }, DRY_AFTER);
    }

    // refused puts why the dry run was refused on the dialog's error line, '' taking it off: only its
    // own text, never a Create's
    function refused(text) {
      const el = m.querySelector('.err');
      if (el && (!el.textContent || el.textContent === dryErr)) el.textContent = text;
      dryErr = text;
    }

    // footText is what the footer adds for the warnings: how many changes will conflict
    function footText() {
      const n = new Set(warnings.flatMap(w => (w.hunks || []).map(x => `${w.path}#${x}`))).size; // changes and parts
      return n ? `${plural(n, 'change')} will conflict when the second PR merges.` : '';
    }

    // ---- reading the code, once per file

    async function readCode(path) {
      if (code.has(path)) return;
      code.set(path, { state: 'loading', hunks: new Map(), error: '' });
      const r = await ctx.request('stacks/breakup/patch?' + new URLSearchParams({ ws: ctx.ws, path }));
      const o = U.outcome(r);
      code.set(path, o.ok && r.json && Array.isArray(r.json.hunks) ? { state: 'ok', hunks: new Map(r.json.hunks.map(x => [String(x.id), x])), error: '' } : { state: 'err', hunks: new Map(), error: o.error });
      if (m.isConnected) ctx.draw();
    }

    function setOpen(path, on) {
      if (on) { open.add(path); readCode(path); } else open.delete(path);
    }

    // ---- moving

    // move sends units to piece to (-1 for none): rows that stay slide, the moved changes land open in
    // their new place with an outline a moment, and the keyboard goes to the next row of the group
    // they left.
    function move(units, to) {
      if (!units.length) return;
      // the row the move leaves from: the change or part when the file is open, else the file
      const rows = rowEls(), going = new Set(units), hits = el => unitsOfRow(el).some(u => going.has(u));
      const from = rows.find(el => el.classList.contains('bk-hunk') && hits(el)) || rows.find(hits);
      const bucket = from ? from.dataset.to : '', after = from ? rows.slice(rows.indexOf(from)).filter(el => el.dataset.to === bucket && !unitsOfRow(el).every(u => going.has(u))).map(keyOf) : [];
      // a change moved without the rest of its file lands open in its new place, outlined a moment
      const moving = new Set(units);
      for (const u of units) {
        const p = U.pathOf(changes(), u);
        if (U.hunkOf(changes(), u) && !U.unitsOfPath(changes(), p).every(x => moving.has(x))) { setOpen(p, true); landed.add(u); }
      }
      follow = () => { const now = rowEls(); return after.map(k => now.find(el => keyOf(el) === k)).find(Boolean) || now.filter(el => el.dataset.to === bucket).pop(); };
      cursor = '';
      for (const u of units) ctx.sel.delete(u);
      const next = U.move(changes(), plan(), units, to);
      const go = () => ctx.setPlan(next);
      if (CB.motion && CB.motion.move) CB.motion.move(listEl(), go, keyOf, { selector: '.bk-file, .bk-hunk' });
      else go();
    }

    // ---- the pointer

    function click(e) {
      const b = e.target.closest('[data-act]');
      const row = e.target.closest('.bk-file, .bk-hunk');
      if (b && row && b.dataset.act === 'twist') { const path = row.dataset.path; setOpen(path, !open.has(path)); cursor = keyOf(row); ctx.draw(); return true; }
      if (b && b.dataset.act === 'more') { more.add(b.dataset.change); ctx.draw(); return true; }
      if (b && b.dataset.act === 'rest') { goTo(row.dataset.path, Number(b.dataset.at)); return true; }
      if (b && b.dataset.act === 'fix') { fix(b); return true; }
      if (b || !row) return false;
      if (e.target.closest('.bk-warnbox')) return true;
      if (ctx.busy()) return true;
      if (noClick) { noClick = false; return true; }
      const lno = e.target.closest('.bk-lno-cut');
      if (lno) { cursor = keyOf(row); pickLine(lno.parentElement.dataset.u, e.shiftKey); ctx.draw(); return true; }
      cursor = keyOf(row);
      pick(row, e.shiftKey);
      ctx.draw();
      return true;
    }

    // pick selects or unselects a row's units, or with shift the rows from the last one picked
    function pick(row, range) {
      const key = keyOf(row), rows = rowEls();
      if (range && anchor && rows.some(el => keyOf(el) === anchor)) {
        for (const k of U.rangeOf(rows.map(keyOf), anchor, key)) for (const u of unitsOfRow(rows.find(el => keyOf(el) === k))) ctx.sel.add(u);
      } else {
        const units = unitsOfRow(row), all = units.every(u => ctx.sel.has(u));
        for (const u of units) { if (all) ctx.sel.delete(u); else ctx.sel.add(u); }
        anchor = key;
      }
    }

    // ---- lines of a change that can be cut

    // linesOfRow are the units of the lines a row of a change shows, in order, with their text
    function linesOfRow(row) {
      const got = code.get(row.dataset.path), units = unitsOfRow(row);
      const x = units.length && U.hunkOf(changes(), units[0]), c = x && got && got.state === 'ok' ? got.hunks.get(String(x.id)) : null;
      const text = c ? (x.add > 0 ? c.add : c.del) || [] : [];
      return units.filter(u => U.lineOf(changes(), u)).map(u => ({ u, text: text[U.lineOf(changes(), u) - 1] || '' }));
    }
    const rowOfLine = u => rowEls().find(el => el.classList.contains('bk-hunk') && unitsOfRow(el).includes(u));

    // selLines selects lines; their change stays open past its first lines from then on
    function selLines(units) {
      for (const u of units) {
        ctx.sel.add(u);
        more.add(u.replace(/:\d+$/, ''));
      }
    }

    // pickLine selects or unselects a line, or with shift the lines of its row from the last one picked
    function pickLine(u, range) {
      const row = rowOfLine(u), lines = row ? linesOfRow(row).map(l => l.u) : [u];
      if (range && lineAnchor && lines.includes(lineAnchor)) { selLines(U.rangeOf(lines, lineAnchor, u)); return; }
      if (ctx.sel.has(u)) ctx.sel.delete(u); else selLines([u]);
      lineAnchor = u;
    }

    // blockOf is the block a line is in: the lines of its row around it up to the blank ones, which is
    // usually one function; a blank line alone
    function blockOf(u, onlyDown = false) {
      const row = rowOfLine(u);
      if (!row) return [u];
      const lines = linesOfRow(row), at = lines.findIndex(l => l.u === u), blank = l => !l.text.trim();
      if (at < 0 || blank(lines[at])) return [u];
      let a = at, b = at;
      while (!onlyDown && a > 0 && !blank(lines[a - 1])) a--;
      while (b < lines.length - 1 && !blank(lines[b + 1])) b++;
      return lines.slice(a, b + 1).map(l => l.u);
    }

    function dblclick(e) {
      const lno = e.target.closest('.bk-lno-cut');
      if (!lno || ctx.busy()) return;
      e.preventDefault();
      const u = lno.parentElement.dataset.u;
      selLines(blockOf(u));
      lineAnchor = u;
      ctx.draw();
    }

    // a press on a line number and a drag down the numbers selects the lines it passes
    function mousedown(e) {
      const lno = e.target.closest('.bk-lno-cut');
      if (!lno || e.button !== 0 || e.shiftKey || ctx.busy()) return;
      e.preventDefault();
      drag = { from: lno.parentElement.dataset.u, moved: false };
    }
    function mouseover(e) {
      const lno = drag && e.buttons === 1 && e.target.closest('.bk-lno-cut');
      if (!lno) return;
      const u = lno.parentElement.dataset.u, row = rowOfLine(drag.from), lines = row ? linesOfRow(row).map(l => l.u) : [];
      if (!lines.includes(u) || u === drag.from && !drag.moved) return;
      drag.moved = true;
      selLines(U.rangeOf(lines, drag.from, u));
      lineAnchor = drag.from;
      ctx.draw();
    }
    function mouseup() {
      if (drag && drag.moved) noClick = true;
      drag = null;
      setTimeout(() => { noClick = false; });
    }

    // goTo takes "rest in G12" to that group's row of the file, scrolled to and flashed
    function goTo(path, at) {
      const el = rowEls().find(r => r.classList.contains('bk-file') && r.dataset.path === path && r.dataset.to === String(at));
      if (!el) return;
      el.scrollIntoView({ block: 'nearest' });
      el.classList.remove('bk-flash');
      void el.offsetWidth;
      el.classList.add('bk-flash');
      setTimeout(() => el.classList.remove('bk-flash'), LANDED_MS);
      cursor = keyOf(el);
      for (const r of rowEls()) r.tabIndex = r === el ? 0 : -1;
      el.focus({ preventScroll: true });
    }

    function fix(b) {
      const box = b.closest('.bk-warnbox'), path = box.dataset.path, refs = box.dataset.hunks.split(' ').filter(Boolean);
      if (b.dataset.fix === 'stacked') { ctx.setMode(U.STACKED); return; }
      const units = refs.flatMap(ref => U.unitsOfRef(changes(), path, ref));
      move(units, Number(b.dataset.at));
    }

    // ---- dragging: a row takes the selection when it is selected, else its own units

    const dragUnits = row => { const own = unitsOfRow(row); return own.some(u => ctx.sel.has(u)) ? [...ctx.sel] : own; };

    // ---- the keyboard

    function key(e) {
      const row = e.target.closest && e.target.closest('.bk-file, .bk-hunk');
      if (!row || e.metaKey || e.ctrlKey || ctx.busy()) return;
      if (e.target.dataset && e.target.dataset.u && lineKey(e, row)) return;
      if (e.altKey) return;
      // a warning's fixes are buttons of their own, in the tab order while there is a warning to fix
      if (e.target !== row && !(e.target.dataset && e.target.dataset.u)) return;
      const rows = rowEls(), at = rows.indexOf(row), k = e.key;
      const goRow = (el, range) => {
        if (!el) return;
        cursor = keyOf(el);
        for (const r of rows) r.tabIndex = r === el ? 0 : -1;
        el.focus();
        if (range) { pick(el, true); ctx.draw(); }
      };
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        stop();
        const to = rows[at + (k === 'ArrowDown' ? 1 : -1)];
        // a range runs from the row picked last, or from where Shift was first held
        if (e.shiftKey && !rows.some(el => keyOf(el) === anchor)) anchor = keyOf(row);
        if (!e.shiftKey && to) anchor = keyOf(to);
        goRow(to, e.shiftKey);
        return;
      }
      if (k === 'Home' || k === 'End') { stop(); goRow(k === 'Home' ? rows[0] : rows[rows.length - 1]); return; }
      if (k === 'ArrowRight' && row.classList.contains('bk-file') && row.hasAttribute('aria-expanded')) {
        stop();
        if (!open.has(row.dataset.path)) { setOpen(row.dataset.path, true); cursor = keyOf(row); ctx.draw(); } else goRow(rows[at + 1] && rows[at + 1].classList.contains('bk-hunk') ? rows[at + 1] : null);
        return;
      }
      if (k === 'ArrowLeft') {
        if (row.classList.contains('bk-hunk')) { stop(); goRow(rows.slice(0, at).reverse().find(el => el.classList.contains('bk-file'))); return; }
        if (open.has(row.dataset.path)) { stop(); setOpen(row.dataset.path, false); cursor = keyOf(row); ctx.draw(); }
        return;
      }
      if (k === ' ' && !e.shiftKey) { stop(); cursor = keyOf(row); pick(row, false); ctx.draw(); return; }
      // Enter goes into the lines of a change that can be cut
      if (k === 'Enter' && row.classList.contains('bk-cuttable')) {
        const first = row.querySelector('.bk-ln[data-u]');
        if (first) { stop(); cursor = keyOf(row); first.focus(); }
        return;
      }
      if (k === 'Escape' && ctx.sel.size) { stop(); ctx.sel.clear(); ctx.draw(); return; }
      if (e.shiftKey) return;
      if ((k === 'm' || k === 'M') && ctx.sel.size) { stop(); ctx.moveMenu(m.querySelector('.bk-moveto')); return; }
      if ((k === 'n' || k === 'N') && plan().pieces.length < U.MAX_PIECES) { stop(); ctx.newGroup([...ctx.sel]); return; }
      if (/^[0-9]$/.test(k) && ctx.sel.size) {
        const to = k === '0' ? -1 : Number(k) - 1;
        if (to >= plan().pieces.length) return;
        stop();
        move([...ctx.sel], to);
      }
    }

    // lineKey is the keyboard inside a change's lines: ↑↓ by line, Shift+↑↓ a run, ⌥Shift+↓ to the end
    // of the block, Space a line, ← or Esc back to the change; the rest is the list's. It says whether
    // it took the key.
    function lineKey(e, row) {
      const u = e.target.dataset.u, k = e.key, lines = [...row.querySelectorAll('.bk-ln[data-u]')], at = lines.indexOf(e.target);
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        stop();
        if (e.altKey && e.shiftKey && k === 'ArrowDown') {
          if (!lineAnchor || !lines.some(el => el.dataset.u === lineAnchor)) lineAnchor = u;
          const block = blockOf(u, true), end = block[block.length - 1];
          selLines(U.rangeOf(linesOfRow(row).map(l => l.u), lineAnchor, end));
          ctx.draw();
          const now = rowEls().map(el => el.querySelector(`.bk-ln[data-u="${CSS.escape(end)}"]`)).find(Boolean);
          if (now) now.focus();
          return true;
        }
        const to = lines[at + (k === 'ArrowDown' ? 1 : -1)];
        if (!to) return true;
        if (e.shiftKey) {
          if (!lineAnchor || !lines.some(el => el.dataset.u === lineAnchor)) lineAnchor = u;
          selLines(U.rangeOf(lines.map(el => el.dataset.u), lineAnchor, to.dataset.u));
          ctx.draw();
          const now = rowEls().map(el => el.querySelector(`.bk-ln[data-u="${CSS.escape(to.dataset.u)}"]`)).find(Boolean);
          if (now) now.focus();
        } else { lineAnchor = to.dataset.u; to.focus(); }
        return true;
      }
      if (k === ' ' && !e.shiftKey) { stop(); pickLine(u, false); ctx.draw(); return true; }
      if (k === 'ArrowLeft' || k === 'Escape') { stop(); row.focus(); return true; }
      return false;
    }

    // ---- a Create refused because files changed under it

    async function reread(paths) {
      const after = changes() && changes().after ? { after: changes().after.job } : {};
      const r = await ctx.request('stacks/breakup?' + new URLSearchParams({ ws: ctx.ws, ...after }));
      if (!m.isConnected || !r.ok || !r.json) return false;
      const next = r.json, kept = U.rebase(next, plan());
      for (const p of paths) { code.delete(p); if (open.has(p)) readCode(p); }
      ctx.setChanges(next);
      const fresh = new Set(kept.added.filter(u => paths.includes(U.pathOf(next, u))).map(u => u.replace(/:\d+$/, ''))).size;
      const who = paths.length === 1 ? paths[0] : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
      const its = paths.length === 1 ? 'Its' : 'Their';
      staleLine = `${who} changed while this was open. ` + (fresh ? `${its} ${plural(fresh, 'new change')} ${fresh === 1 ? 'is' : 'are'} in Not in a group; everything else is where you put it.` : 'Everything still in it is where you put it.');
      ctx.setPlan(kept.plan);
      return true;
    }

    // selWords says what is selected, in words, for the bar
    const selWords = () => (ctx.sel.size ? `${U.unitWords(changes(), [...ctx.sel], plan())} selected` : 'Select files or changes to move them');

    return {
      rowsHTML, before, drawn, click, dblclick, mousedown, mouseover, mouseup, key, move, dragUnits, reread, selWords, footText,
      warnings: () => warnings,
    };
  }

  return { create, SHOWN };
})();

if (typeof module !== 'undefined') module.exports = breakuplist;
