'use strict';
// restart.js: CB.restart, the dialog that offers to resume the agent sessions a restart of the Mac
// ended (design/resume-after-restart/PLAN.md §4; its words and rules are restartutil.js's). It reads
// the dashboard's `restart` record (PLAN 2.1) and opens by itself on the first payload that has one
// not answered with sessions left to resume, once per restart in this tab, when nothing else is up.
// The dialog is the modal system's fifth width, XXL: a list of the sessions grouped by what they need,
// each ticked unless it cannot resume, beside a preview of the one selected (its last exchange, where
// it runs and what Resume will do); under 900px wide the preview folds out under the selected row.
// Not now (its button, Esc, ✕ or the scrim) answers the restart for every tab (POST
// /api/restart/answer); Resume N starts one server job (POST /api/restart/resume), which the dialog
// then draws in place, row by row, from CB.activity: Hide leaves it running, a failure stays on the
// foot until Done, and every session resumed closes it.
//   CB.restart.open()  opens it (from Home's button, ⌘K), ticked afresh, on the job while one runs
//   CB.restart.left()  how many of the restart's sessions are still stopped and can resume
//   CB.restart.record() the dashboard's restart record, null for none
(() => {
  const CB = window.CB, U = restartutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, size = 16) => (CB.icon ? CB.icon(name, size) : '');
  const $ = (sel, root = document) => root.querySelector(sel);
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const AGES_EVERY = 30000;
  const JOB = 'sessions.resume';
  const NARROW = '(max-width: 899.98px)';
  const J = () => (typeof jobsutil !== 'undefined' ? jobsutil : null);
  // GUARD is how long Resume takes no key or click after the dialog opened by itself (jobsutil's)
  const GUARD = () => (J() && J().GUARD_MS) || 500;

  const record = () => { const d = CB.dash && CB.dash.data ? CB.dash.data() : null; return (d && d.restart) || null; };
  const left = () => U.left(record());
  const jobOf = id => (id && CB.activity ? CB.activity.all().find(r => r.id === id) : null) || null;
  const runs = r => !!r && (J() ? J().runs(r) : r.state === 'running' || r.state === 'queued');
  // opened are the restarts (boot) this tab has opened the dialog for by itself: kept in memory, so
  // that its own Not now cannot bring it back before the answer reaches the server
  const opened = new Set();
  let dlg = null;

  // ageOf words a stamp's age as Home words a row's (homeutil.waitBar): 38m, 2h, 6d
  const ageOf = t => (t && typeof homeutil !== 'undefined' ? homeutil.waitBar(t).words : '');
  // stepsOf are a row's ticket's stage steps: the inventory's item with that key, else the dashboard's
  // ticket as the stepper reads it; none for a row of no ticket
  function stepsOf(row) {
    if (!row.ticket) return [];
    const item = CB.inventory ? CB.inventory.all().find(i => i.key === row.ticket && i.stage) : null;
    if (item) return item.stage.steps || [];
    const d = CB.dash.data(), t = d && (d.tickets || []).find(x => x.key === row.ticket);
    return t && typeof shellutil !== 'undefined' ? shellutil.stageOf(t).steps : [];
  }
  const stageLabel = row => { const cur = stepsOf(row).find(s => s.cur); return cur ? cur.label : ''; };
  const rowId = id => 'rs-r-' + id;
  const code = s => esc(s).replace('claude --resume', '<code>claude --resume</code>');

  // ---------------------------------------------------------------- the markup

  // ws is a row's key and title as they read apart from the rows of the same key (restartutil.apart):
  // a name's number after the key; a title in the row's title's place, with the row's number beside
  // the key held back (hidden) until the titles of its key, cut, would read alike (apartCuts); the
  // preview's head (alike false) has room for its title and no number held back
  const wsHTML = (x, tclass, alike = true) => {
    const a = U.apart(x), n = a.n || (a.form === 'title' && alike ? U.number(x) : '');
    const no = !n ? '' : a.n ? `<span class="rs-no">${esc(n)}</span>` : `<span class="rs-no" data-alike hidden>${esc(n)}</span>`;
    return `<span class="rs-key${tclass}">${esc(x.key)}</span>${no}<span class="rs-ttl wclip">${esc(a.title)}</span>`;
  };

  function rowInner(x) {
    const cant = U.kindOf(x) === 'cant';
    const mark = cant ? `<span class="rs-why" aria-hidden="true">${icon('alert', 13)}</span>` : `<i class="st" data-st="${U.KINDS[U.kindOf(x)].st}" aria-hidden="true"></i>`;
    const end = cant ? `<span class="rs-stage rs-short">${esc(U.why(x).short)}</span>` : `<span class="rs-stage">${esc(stageLabel(x))}</span><span class="rs-ago"></span>`;
    return `<input type="checkbox" tabindex="-1" aria-hidden="true" data-tick>${mark}`
      + `<span class="rs-ws">${wsHTML(x, ' wclip')}</span>${end}`;
  }
  const rowHTML = x => `<div class="rs-li${U.kindOf(x) === 'cant' ? ' cant' : ''}" role="option" id="${esc(rowId(x.id))}" data-id="${esc(x.id)}" aria-checked="false" aria-selected="false">${rowInner(x)}</div>`;
  function groupHTML(g, rows) {
    const k = U.KINDS[g.kind], cant = g.kind === 'cant';
    return `<div class="rs-g" role="group" aria-labelledby="rs-gn-${g.kind}">`
      + `<div class="rs-gh" role="option" id="rs-gh-${g.kind}" data-g="${g.kind}" aria-checked="false"${cant ? ' aria-disabled="true" title="None of these can resume"' : ''}>`
      + `<input type="checkbox" tabindex="-1" aria-hidden="true" data-gtick${cant ? ' disabled' : ''}><span class="rs-gn" id="rs-gn-${g.kind}">${esc(k.name)}</span>`
      + `<span class="n">${g.ids.length}</span><span class="d wclip">${esc(k.about)}</span></div>`
      + g.ids.map(id => rowHTML(rows.get(id))).join('') + '</div>';
  }
  function ladderHTML(row) {
    const steps = stepsOf(row);
    if (!steps.length) return '';
    const step = s => (s.cur ? `<b>${esc(s.label)} · stopped here</b>` : s.done ? `<span class="ok">${esc(s.label)} ✓</span>` : `<span>${esc(s.label)}</span>`);
    return `<div class="rs-ladder">${steps.map(step).join('<i aria-hidden="true">›</i>')}</div>`;
  }
  function sayHTML(who, when, text, none = false) {
    return `<div class="rs-say"><div class="h">${who} <span>${esc(when)}</span></div><p${none ? ' class="none"' : ''}>${esc(text)}</p></div>`;
  }
  // previewHTML is the selected row's preview; a row the job failed leads with the part's words
  function previewHTML(x, carryOn, part) {
    const k = U.kindOf(x);
    const top = `<h3>${wsHTML(x, '', false)}</h3>${ladderHTML(x)}`
      + (part && part.state === 'failed' ? `<div class="rs-p-fail" role="status"><span class="rs-x" aria-hidden="true">✕</span><span>${esc(part.text || 'It did not resume')}</span></div>` : '');
    const dir = `<span>Directory</span><code class="wclip wclip-path" title="${esc(x.dir)}">${esc(x.dirShown || x.dir)}</code>`;
    if (k === 'cant') {
      const w = U.why(x);
      const act = w.start ? `<span class="rs-none">${esc(w.start)}</span>` : '<button type="button" class="btn rs-sm" data-start>Start session…</button>';
      return `${top}<div class="rs-p-state"><span class="rs-why" aria-hidden="true">${icon('alert', 13)}</span><span>${esc(U.stateLine(x))}</span></div>`
        + `<div class="rs-say"><p>${code(w.why)}</p></div><div class="rs-p-act">${act}</div>`
        + `<div class="rs-meta">${dir}<span>Session</span><code title="${esc(x.id)}">${esc(U.shortId(x.id))}</code></div>`;
    }
    const you = x.prompt ? sayHTML('You', x.promptAt ? `${ageOf(x.promptAt)} ago` : '', x.prompt) : '';
    const agent = k === 'cut' ? sayHTML('Agent', 'no reply written', U.cutWords(x), true)
      : x.stoppedAt ? sayHTML('Agent', 'no reply written', U.staleWords(x, ageOf), true)
      : x.reply ? sayHTML('Agent', x.replyAt ? `${ageOf(x.replyAt)} ago` : '', x.reply) : '';
    return `${top}<div class="rs-p-state"><i class="st" data-st="${U.KINDS[k].st}" aria-hidden="true"></i><span>${esc(U.stateLine(x, ageOf))}</span></div>${you}${agent}`
      + `<div class="rs-meta"><span>After Resume</span><span>${esc(U.after(x, carryOn))}</span>${dir}`
      + `<span>Runs</span><code class="wclip wclip-id" title="${esc(x.resume)}">claude --resume ${esc(U.shortId(x.id))}</code></div>`;
  }

  // ---------------------------------------------------------------- the dialog

  // places are where the list's cursor can be, in order: each group's head ("g:<kind>"), then its rows
  const places = d => d.groups.flatMap(g => ['g:' + g.kind, ...g.ids]);
  const placeEl = (d, p) => (p && p.startsWith('g:') ? $(`#rs-gh-${p.slice(2)}`, d.m) : p ? document.getElementById(rowId(p)) : null);

  function build(r, auto, job) {
    const back = $('#modalBack'), opener = document.activeElement;
    const rows = new Map(r.sessions.map(x => [x.id, x])), groups = U.groups(r);
    const first = groups.length ? groups[0].ids[0] : '';
    const d = { boot: r.boot, rec: r, rows, groups, ticked: new Set(U.ticksOnOpen(r)), carry: true, sel: first, cur: first, guarded: auto, job: job ? job.id : '', jobLast: job, closed: false, back, opener };
    const m = document.createElement('div');
    m.className = 'modal rs';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = '<div class="form"><h2>Resume your agent sessions?</h2>'
      + '<div class="rs-bar"><span class="rs-n"><b data-n="on"></b> of <span data-n="of"></span> ticked</span>'
      + '<button type="button" class="rs-lk" data-all="1">All</button><button type="button" class="rs-lk" data-all="0">None</button><span class="sp"></span>'
      + `<label class="rs-carry" title="${esc(`Once each one cut off mid-turn is back, Workbench sends it: “${r.carryPrompt}”`)}"><input type="checkbox" data-carry><span data-n="carry"></span></label></div>`
      + `<div class="rs-split"><div class="rs-list" role="listbox" tabindex="0" aria-label="Sessions the restart ended">${groups.map(g => groupHTML(g, rows)).join('')}</div>`
      + '<div class="rs-prev"></div></div>'
      + '<div class="row-btns"><button type="button" class="btn cancel"></button><button type="button" class="btn ok"></button></div></div>';
    document.body.appendChild(m);
    back.classList.remove('hidden');
    back.onclick = () => leave(d);
    d.m = m;
    d.list = $('.rs-list', m);
    d.prev = $('.rs-prev', m);
    d.split = $('.rs-split', m);
    d.go = $('.btn.ok', m);
    d.cancel = $('.btn.cancel', m);
    // the guard: a key or click meant for what was on screen before it opened by itself cannot start
    // the sessions; it ends GUARD after the open, on a timer, so it can only last longer, never less
    if (auto) {
      d.go.dataset.guarded = '';
      setTimeout(() => { d.guarded = false; delete d.go.dataset.guarded; }, GUARD());
    }
    d.handle = CB.modal.adopt(m, {
      size: 'xxl', icon: 'refresh', close: () => leave(d),
      // ↵ on Resume N with something ticked, and on Done; none with nothing ticked or while the job
      // runs. It follows the dialog's state, not the button's disabled, so a button busy keeps its box.
      get actionKey() { return d.keyed ? '↵' : false; },
      sub: () => U.head(d.rec, { mac: MAC }),
      note: () => footNote(d), reason: () => footNote(d),
    });
    const x = $('.wm-x', m);
    if (x) x.title = 'Not now (Esc)';
    if (window.wordclip) wordclip.watch(m);
    d.mq = window.matchMedia(NARROW);
    d.onMedia = () => { place(d); stick(d); names(d); };
    d.mq.addEventListener('change', d.onMedia);
    d.onActivity = ev => { if (d.job && (!ev.detail || !ev.detail.changed || ev.detail.changed.includes(d.job))) paint(d); };
    document.addEventListener('cb:activity', d.onActivity);
    wire(d);
    paint(d);
    place(d);
    d.list.focus({ preventScroll: true });
    requestAnimationFrame(() => { stick(d); names(d); });
    d.onResize = () => { stick(d); names(d); };
    window.addEventListener('resize', d.onResize);
    d.ages = setInterval(() => { if (!d.closed) paint(d); }, AGES_EVERY);
    return d;
  }

  // heightOf is el's border box's height in layout pixels, unrounded: offsetHeight rounds it, and a rect
  // is scaled while the dialog makes its entrance
  function heightOf(el) {
    const cs = getComputedStyle(el), f = k => parseFloat(cs[k]) || 0;
    return cs.boxSizing === 'border-box' ? f('height') : f('height') + f('paddingTop') + f('paddingBottom') + f('borderTopWidth') + f('borderBottomWidth');
  }

  // stick reads, once the dialog is drawn, at each paint (its counts and foot change) and as the window
  // resizes (the bar and foot wrap), where the sticky bar and preview sit under the header, and how
  // much of the body the header and bar cover at its top and the foot at its bottom: what a scroll into
  // view the browser makes itself (Tab, find in page) keeps clear of: their heights unrounded, then up
  // to the whole pixel (w131b: the foot's 74.67px kept as 74 left a row 0.67px under it at 380)
  function stick(d) {
    if (d.closed) return;
    const hd = $('.wm-hd', d.m), bar = $('.rs-bar', d.m), ft = $('.wm-ft', d.m), gap = parseFloat(getComputedStyle($('.form', d.m)).rowGap) || 0;
    d.m.style.setProperty('--rs-hd-h', `${hd.offsetHeight}px`);
    d.m.style.setProperty('--rs-top-h', `${Math.ceil(heightOf(hd) + heightOf(bar))}px`);
    d.m.style.setProperty('--rs-ft-h', `${ft ? Math.ceil(heightOf(ft)) : 0}px`);
    d.m.style.setProperty('--rs-prev-top', `${hd.offsetHeight + bar.offsetHeight + gap}px`);
  }

  // names fits the rows' names to the room they have: the numbers that tell a key's rows apart, then
  // the tooltips of the names cut
  function names(d) {
    apartCuts(d);
    cutNames(d);
  }

  // apartCuts shows a row's number beside its key where the titles of its key, each cut where a word
  // ends to the room it has (wordclip.shown), would read alike: "PROJ-40 #2 Fix the paging test
  // for…"; at each open, paint, resize and crossing of 900. A number shown takes its room from the
  // title, so it stays until the titles would read apart beside it.
  function apartCuts(d) {
    if (d.closed || !window.wordclip) return;
    const byKey = new Map();
    for (const no of d.list.querySelectorAll('.rs-li .rs-no[data-alike]')) {
      const li = no.closest('.rs-li'), x = d.rows.get(li.dataset.id);
      if (!x) continue;
      if (!byKey.has(x.key)) byKey.set(x.key, []);
      byKey.get(x.key).push({ no, ttl: $('.rs-ttl', li) });
    }
    for (const rows of byKey.values()) {
      const shown = rows.map(r => wordclip.shown(r.ttl));
      const alike = rows.length > 1 && shown.some((w, i) => shown.indexOf(w) !== i);
      for (const r of rows) if (r.no.hidden === alike) r.no.hidden = !alike;
    }
  }

  // cutNames gives a row's name that is cut (wordclip.shown: "scratch-invoices-…") its whole words as
  // its tooltip, a can't row's reason under them, as its row's own tooltip has it; a name shown whole
  // has none
  function cutNames(d) {
    if (d.closed || !window.wordclip) return;
    for (const el of d.list.querySelectorAll('.rs-li :is(.rs-key, .rs-ttl)')) {
      const whole = el.textContent, why = el.closest('.rs-li').title;
      const tip = wordclip.shown(el) === whole ? '' : why ? `${whole}\n${why}` : whole;
      if ((el.getAttribute('title') || '') === tip) continue;
      if (tip) el.setAttribute('title', tip); else el.removeAttribute('title');
    }
  }

  // place puts the one preview where it belongs: under the selected row in a narrow window, beside
  // the list in a wide one. It is moved, never drawn twice.
  function place(d) {
    if (d.mq.matches) {
      const row = document.getElementById(rowId(d.sel));
      if (row && row.nextElementSibling !== d.prev) row.after(d.prev);
    } else if (d.prev.parentElement !== d.split) d.split.appendChild(d.prev);
  }

  // jobView is the batch job as this dialog draws it: its record, its parts by conversation id, and
  // how it ended (jobsutil.ended; null while it runs)
  function jobView(d) {
    if (!d.job) return null;
    const r = jobOf(d.job) || d.jobLast;
    if (r) d.jobLast = r;
    const parts = (r && r.job && r.job.parts) || [];
    return { r, parts, byId: new Map(parts.map(p => [p.key, p])), ended: r && !runs(r) && J() ? J().ended(r) : null };
  }
  const footNote = d => { const v = jobView(d); return v ? U.jobNote(v.parts, d.rows, !!v.ended) : U.note([...d.rows.values()], d.ticked); };

  // paint draws the ticks, counts, words, the job's parts and the preview as they stand; the rows
  // themselves stay
  function paint(d) {
    if (d.closed) return;
    const v = jobView(d);
    if (v && v.ended && v.ended.kind === 'done') { done(d, v.r); return; }
    if (v && v.ended && v.r && !d.endSeen) { d.endSeen = true; if (document.visibilityState === 'visible' && CB.activity) CB.activity.seen([v.r.id]); }
    const busy = !!v, all = [...d.rows.values()], c = U.counts(all, d.ticked), carry = U.carry(all, d.ticked);
    for (const el of d.list.querySelectorAll('.rs-li')) {
      const x = d.rows.get(el.dataset.id), can = U.tickable(x), on = can && d.ticked.has(x.id), box = $('[data-tick]', el);
      el.setAttribute('aria-checked', String(on));
      el.setAttribute('aria-selected', String(x.id === d.sel));
      el.classList.toggle('rs-cur', x.id === d.cur);
      box.checked = on;
      box.disabled = !can || busy;
      if (can) { el.removeAttribute('aria-disabled'); el.removeAttribute('title'); el.removeAttribute('aria-description'); } else {
        const why = U.untickable(x);
        el.setAttribute('aria-disabled', 'true');
        el.title = why;
        el.setAttribute('aria-description', why);
      }
      const ago = $('.rs-ago', el), part = v && v.byId.get(x.id);
      if (ago) {
        const words = part ? U.partWords(part) : x.state === 'resumed' ? U.resumedWords(x, true) : ageOf(x.stoppedAt || x.lastActive);
        const html = part && part.state === 'running' && !v.ended ? `<span class="ld-spin" aria-hidden="true"></span>${esc(words)}` : esc(words);
        if (ago.dataset.html !== html) { ago.dataset.html = html; ago.innerHTML = html; }
        ago.dataset.part = part ? part.state : '';
      }
    }
    for (const g of d.groups) {
      const head = $(`#rs-gh-${g.kind}`, d.m), box = $('[data-gtick]', head), state = U.groupTick(g.ids.map(id => d.rows.get(id)), d.ticked);
      head.setAttribute('aria-checked', state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false');
      head.classList.toggle('rs-cur', d.cur === 'g:' + g.kind);
      box.checked = state === 'all';
      box.disabled = g.kind === 'cant' || busy;
      box.classList.toggle('rs-part', state === 'some');
    }
    const cur = placeEl(d, d.cur);
    d.list.setAttribute('aria-activedescendant', cur ? cur.id : '');
    if (busy) d.list.setAttribute('aria-readonly', 'true'); else d.list.removeAttribute('aria-readonly');
    $('[data-n="on"]', d.m).textContent = String(c.on);
    $('[data-n="of"]', d.m).textContent = String(c.of);
    $('[data-all="1"]', d.m).disabled = busy || c.on === c.of;
    $('[data-all="0"]', d.m).disabled = busy || !c.on;
    const box = $('[data-carry]', d.m);
    box.disabled = busy || !carry.on;
    box.checked = carry.on && d.carry;
    $('[data-n="carry"]', d.m).textContent = carry.words;
    buttons(d, v, c);
    const sel = d.rows.get(d.sel), html = sel ? previewHTML(sel, carry.on && d.carry, v && v.byId.get(sel.id)) : '';
    if (d.prev.dataset.html !== html) { d.prev.dataset.html = html; d.prev.innerHTML = html; }
    d.handle.refresh();
    stick(d);
    names(d);
  }

  // buttons are the foot's two as the dialog stands: Not now · Resume N; while the job runs Hide ·
  // Resuming… (off, busy); once it ended with a failure, Done alone
  function buttons(d, v, c) {
    const set = (b, label, title) => { if (b.textContent !== label) b.textContent = label; if (title) b.title = title; else b.removeAttribute('title'); };
    const ended = !!(v && v.ended), running = !!v && !ended;
    d.cancel.classList.toggle('hidden', ended);
    if (running) set(d.cancel, 'Hide', 'Closes this. The sessions go on resuming, and the bell says how it went');
    else set(d.cancel, 'Not now', 'Closes this. Every session stays stopped, each with its own Resume');
    if (ended) set(d.go, 'Done', '');
    else if (running) set(d.go, 'Resuming…', '');
    else set(d.go, U.go(c.on), '');
    d.keyed = ended || (!v && c.on > 0);
    d.go.disabled = running || (!v && !c.on);
    if (running) d.go.setAttribute('aria-busy', 'true'); else d.go.removeAttribute('aria-busy');
  }

  // patch draws a row anew in place after a payload changed it (its kind, whether it can resume): the
  // element stays, so the cursor, the selection and the keyboard stay with it
  function patch(d, id) {
    const el = document.getElementById(rowId(id)), x = d.rows.get(id);
    if (!el || !x) return;
    const html = rowInner(x);
    el.classList.toggle('cant', U.kindOf(x) === 'cant');
    if (el.dataset.inner !== html) { el.dataset.inner = html; el.innerHTML = html; }
  }

  // reveal scrolls the body so the cursor shows between the sticky bar and the foot: in a narrow
  // window a row with the top of its preview under it
  function reveal(d) {
    const el = placeEl(d, d.cur), form = $('.form', d.m);
    if (!el) return;
    const top = $('.rs-bar', d.m).getBoundingClientRect().bottom, bottom = $('.wm-ft', d.m).getBoundingClientRect().top;
    const r = el.getBoundingClientRect(), p = d.prev.getBoundingClientRect(), withPrev = d.mq.matches && d.prev.previousElementSibling === el;
    const end = withPrev ? Math.min(p.bottom, p.top + 48) : r.bottom;
    if (r.top < top) form.scrollTop -= top - r.top;
    else if (end > bottom) form.scrollTop += Math.min(end - bottom, r.top - top);
  }

  function moveTo(d, p) {
    if (!p) return;
    d.cur = p;
    if (!p.startsWith('g:')) d.sel = p;
    place(d);
    paint(d);
    reveal(d);
  }
  function toggleRow(d, id) {
    const x = d.rows.get(id);
    if (d.job || !U.tickable(x)) return;
    if (d.ticked.has(id)) d.ticked.delete(id); else d.ticked.add(id);
    paint(d);
  }
  function toggleGroup(d, kind) {
    const g = d.groups.find(x => x.kind === kind), can = g ? g.ids.filter(id => U.tickable(d.rows.get(id))) : [];
    if (d.job || !can.length) return;
    const all = can.every(id => d.ticked.has(id));
    for (const id of can) if (all) d.ticked.delete(id); else d.ticked.add(id);
    paint(d);
  }

  function wire(d) {
    const { m, list } = d;
    // a press in the list leaves the keyboard on the list (one tab stop), its tick still taking the
    // click; one on the preview folded out into it (a narrow window) is the preview's own
    list.addEventListener('mousedown', e => { if (d.prev.contains(e.target)) return; e.preventDefault(); list.focus({ preventScroll: true }); });
    list.addEventListener('click', e => {
      if (d.prev.contains(e.target)) return;
      const head = e.target.closest('.rs-gh');
      if (head) { d.cur = 'g:' + head.dataset.g; toggleGroup(d, head.dataset.g); paint(d); return; }
      const li = e.target.closest('.rs-li');
      if (!li) return;
      if (e.target.matches('[data-tick]')) { d.cur = li.dataset.id; toggleRow(d, li.dataset.id); paint(d); } else moveTo(d, li.dataset.id);
    });
    list.addEventListener('keydown', e => {
      if (e.target !== list || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const all = places(d);
      if (e.key in U.KEYS) {
        e.preventDefault();
        moveTo(d, all[U.step(e.key, Math.max(0, all.indexOf(d.cur)), all.length)]);
      } else if (e.key === ' ') {
        e.preventDefault();
        if (d.cur.startsWith('g:')) toggleGroup(d, d.cur.slice(2)); else toggleRow(d, d.cur);
      }
    });
    m.addEventListener('click', e => {
      const all = e.target.closest('[data-all]');
      if (all) { if (!d.job) { d.ticked = new Set(all.dataset.all === '1' ? [...d.rows.values()].filter(U.tickable).map(x => x.id) : []); paint(d); } return; }
      if (e.target.closest('[data-start]')) { startSession(d); return; }
      if (e.target.closest('.btn.cancel')) leave(d);
      else if (e.target.closest('.btn.ok')) { const v = jobView(d); if (v && v.ended) close(d); else resume(d); }
    });
    $('[data-carry]', m).addEventListener('change', e => { d.carry = e.target.checked; paint(d); });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); leave(d); return; }
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || e.repeat) return;
      if (e.target.closest('button, a')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!d.go.disabled) d.go.click();
    });
  }

  function close(d) {
    if (d.closed) return;
    d.closed = true;
    clearInterval(d.ages);
    d.mq.removeEventListener('change', d.onMedia);
    window.removeEventListener('resize', d.onResize);
    document.removeEventListener('cb:activity', d.onActivity);
    // the modal's own remove (its motion) first; release then hands remove back to the element
    d.m.remove();
    d.handle.release();
    if (!document.querySelector('.modal')) d.back.classList.add('hidden');
    d.back.onclick = null;
    if (dlg === d) dlg = null;
    if (d.opener && d.opener.isConnected && d.opener !== document.body) d.opener.focus({ preventScroll: true });
  }
  const post = (path, body) => fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  // leave is Esc, ✕, the scrim and the left button: Not now before Resume; once the job started, Hide
  // while it runs and Done once it ended, neither of which answers anything
  function leave(d) {
    if (d.job) { close(d); return; }
    notNow(d);
  }
  // notNow closes the dialog and answers the restart for every tab; every session stays stopped
  function notNow(d) {
    close(d);
    post('restart/answer', { boot: d.boot, answer: 'not-now' }).catch(() => { /* the next open asks again */ });
  }
  function startSession(d) {
    const x = d.rows.get(d.sel);
    notNow(d);
    if (x && x.ticket && CB.dash) CB.dash.start(x.ticket);
  }
  // done is a job that resumed every session: the dialog closes by itself, Home shows them running
  function done(d, r) {
    if (r && document.visibilityState === 'visible' && CB.activity) CB.activity.seen([r.id]);
    close(d);
  }
  // resume starts the one job that resumes the ticked sessions, in the list's order, and draws it
  async function resume(d) {
    if (d.guarded || d.job || d.posting) return;
    const ids = d.groups.flatMap(g => g.ids).filter(id => d.ticked.has(id) && U.tickable(d.rows.get(id)));
    if (!ids.length) return;
    const size = CB.term && CB.term.size ? CB.term.size() : { cols: 120, rows: 32 };
    const carry = U.carry([...d.rows.values()], d.ticked).on && d.carry;
    d.posting = true;
    d.go.disabled = true;
    let res = null, body = {};
    try { res = await post('restart/resume', { boot: d.boot, ids, carry, cols: size.cols, rows: size.rows }); body = await res.json().catch(() => ({})); } catch { res = null; }
    d.posting = false;
    if (d.closed) return;
    if (res && res.status === 202 && body.job) {
      if (CB.jobs) CB.jobs.started(body.job);
      d.job = body.job.id;
      d.jobLast = jobOf(d.job) || body.job;
      paint(d);
      return;
    }
    if (res && res.status === 409) { close(d); if (CB.dash) CB.dash.refresh(); return; }
    if (CB.notify) CB.notify.fail({ text: `Cannot resume: ${(body && body.error) || (res ? res.statusText : 'Workbench did not answer')}` });
    paint(d);
  }

  // update is a new payload while the dialog is open (PLAN 4.8): it closes, or patches the rows it
  // has in place
  function update(d) {
    const after = record(), act = U.onPayload(d.rec, after, { job: !!d.job });
    if (act.close) { close(d); return; }
    for (const x of act.rows) {
      d.rows.set(x.id, x.row);
      if (x.resumed || x.cant) d.ticked.delete(x.id);
      patch(d, x.id);
    }
    d.rec = after;
    paint(d);
  }

  // open opens the dialog, or brings the open one to the keyboard. With job (the bell's or a card's
  // record of the batch job) it draws that job; from Home or ⌘K it draws the restart's job while that
  // runs, else it is ticked afresh.
  function open({ auto = false, job = null } = {}) {
    const r = record();
    if (!r || !CB.modal) return false;
    if (dlg && !dlg.closed) { dlg.list.focus({ preventScroll: true }); return true; }
    // the restart's job: the one named, else the record's, else the one batch job running (one per
    // server), which the store knows before the next payload names it
    const running = () => (CB.activity ? CB.activity.all().find(x => x.kind === 'job' && x.job && x.job.name === JOB && runs(x)) : null) || null;
    const own = job && job.id ? jobOf(job.id) || job : jobOf(r.job) || running();
    const draw = own && (runs(own) || (job && own.state === 'failed')) ? own : null;
    dlg = build(r, auto && !draw, draw);
    return true;
  }

  // maybeOpen opens the dialog by itself: a restart not answered with sessions left, not opened by
  // this tab yet, the tab shown, and nothing else up (a dialog, setup, a tour); else on the next event
  function maybeOpen() {
    const r = record();
    if (dlg || !r || r.answered || !U.left(r) || opened.has(r.boot) || document.visibilityState !== 'visible') return;
    if (document.querySelector('.modal') || (CB.setup && CB.setup.isOpen && CB.setup.isOpen()) || (typeof S !== 'undefined' && S.tour)) return;
    opened.add(r.boot);
    open({ auto: true });
  }
  CB.on('dashboard', () => { if (dlg && !dlg.closed) update(dlg); maybeOpen(); });
  document.addEventListener('visibilitychange', maybeOpen);
  // the bell's and a card's Open of the batch job bring the dialog back on it
  if (CB.jobs && CB.jobs.kind) CB.jobs.kind(JOB, { open: r => open({ job: r }), dialog: r => open({ job: r }) });

  CB.restart = { open: () => open(), left, record };
})();
