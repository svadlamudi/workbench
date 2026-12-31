// bell.js: the bell at the navigation's foot and its list (CB.bell), one place for what Workbench
// runs and what it did: the activity records (CB.activity; design/activity/CONTRACT.md sections 5 to
// 7). design/bell2 (option A, the triage) is the reference; bellutil.js its pure parts.
//
// The bell is quiet (dim), turns a neutral ring while a job runs, shows a neutral number of what needs
// you (what failed and what is ready for you; not what runs or ran without you), and a red square
// while a failure is pinned in Failed; never orange.
// Its list (⌥N, or a click) is a popover 6px from the navigation, 600px wide, its foot over the
// status bar; under 640px a sheet across the window's foot. Its head counts what failed, what is
// ready for you and what runs, each a way to its section. The sections are in the order you act in:
// Failed (a card each, seen or not, until it works or is cleared: the ticket, what did not happen and
// its size in pips, why, a button that says what it runs again, its Open; Enter on a card runs that
// button, a click on it only opens; a failure that can neither run again nor go anywhere is a plain
// row ready for you instead, Already seen once seen), Ready for you, Running
// (progress, Stop), Ran without you (routine ends, those of one job name folded into one line of
// ticket chips; Clear these), then Already seen, folded. A row is two or three lines: the key whole
// and the ticket's title on up to two, what happened, why or what else. Every ended row has a ✕ (and
// Delete) that clears it; a folded line's ✕, Clear these and Clear all are each a hold like any other
// (5 s, Undo in the list's foot, ⌘Z through CB.notify).
//
// Opening or closing the list changes nothing. A record is seen when you act on it (its row, Open,
// Retry; a job stopped ends seen, the server's) or arrive at its place by any route (the rail, the Tree, the Board, ⌥Tab, the palette: each
// ends in cb:workspace, or in cb:dash, cb:overview or cb:tab uncovering the workspace); one that ends
// where you are, in a visible tab, is seen as it ends. The passing alerts (the hold bar, the pills,
// their live regions and ⌘Z) are CB.notify's: while the list is open (cb:bell {open}) they step aside.
(() => {
  const CB = window.CB, U = bellutil;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const reduced = () => (CB.motion && CB.motion.reduced ? CB.motion.reduced() : !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches));
  const A = () => CB.activity || null;
  const records = () => (A() ? A().all() : []);
  const NONE = { pending: [], running: [], fresh: [], earlier: [] };
  const now = () => (A() && A().now ? A().now() : Date.now());
  const HOLD_MS = 5000;

  let open = false, seenOpen = false, focusBack = null, focusSig = null;
  // sigOf names a control well enough to find it once its part of the page is drawn anew while the
  // list is open (the rail redraws as a space being made comes and goes): its host's id, its tag, its
  // data; backTo is that control, or the one drawn in its place
  const sigOf = el => { const host = el && el.parentElement && el.parentElement.closest('[id]'); return el ? { host: host ? host.id : '', tag: el.tagName, data: JSON.stringify({ ...el.dataset }) } : null; };
  function backTo(was, sig) {
    if (was && was.isConnected) return was;
    if (!sig || sig.data === '{}') return null;
    const root = (sig.host && document.getElementById(sig.host)) || document;
    return [...root.getElementsByTagName(sig.tag)].find(el => JSON.stringify({ ...el.dataset }) === sig.data) || null;
  }
  // a clear's rows leave at once: hidden here until its hold (whose hold.hides names them) is read;
  // each row keeps the clear that took it last, so an earlier clear undone and ending late gives back
  // only the rows still its own
  const clearing = new Map();
  // shown is the list's sections (CB.activity.sections(), contract section 6) less what a clear took
  const shown = () => {
    const secs = A() && A().sections ? A().sections() : NONE, keep = rows => (rows || []).filter(r => !clearing.has(r.id));
    return { pending: keep(secs.pending), running: keep(secs.running), fresh: keep(secs.fresh), earlier: keep(secs.earlier) };
  };
  const byId = id => records().find(r => r.id === id) || null;

  // here is the workspace shown, or null while a top view covers it (Home, the Board, the Grid, a tab's view)
  const covered = () => ['dash', 'tabview', 'overview'].some(id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden') && el.offsetWidth > 0; });
  const active = () => (CB.ws && typeof CB.ws.active === 'function' ? CB.ws.active() : null);
  const here = () => (covered() ? null : active());

  // ---- the bell

  const ICON = () => (CB.icon ? CB.icon('bell') : '');
  const tipOf = s => `${s.title} (⌥N)`;
  // Clear all clears through a hold (CB.notify.hold); without one it stays in sight, off, and says why
  const NO_UNDO = 'Clear all is off here: it clears with 5 seconds to undo, and this page cannot give them';
  // buttonHTML is a bell as it stands now, for a navigation that draws its foot (rail.js, wstree.js)
  function buttonHTML(cls = '') {
    const s = U.state(shown(), open);
    const on = [s.running && 'data-running', s.running && 'data-spins', s.need && 'data-unread', s.failed && 'data-failed', (s.running || s.need || s.failed) && 'data-on'].filter(Boolean).join(' ');
    return `<button class="ib bell ${cls}" type="button" data-bell aria-haspopup="dialog" aria-expanded="${open}" aria-controls="bellPop" aria-keyshortcuts="Alt+N" aria-label="${esc(s.label)}" data-tip="${esc(tipOf(s))}" ${on}>`
      + `${ICON()}${s.running ? RING : ''}<span class="bell-n" aria-hidden="true">${esc(s.n)}</span><span class="bell-fail-mark" aria-hidden="true"></span></button>`;
  }
  // RING is the loading spinner round the bell, in the bell only while a job runs. A spinner in a
  // button says it is at work (busy.js), so the bell says it spins (data-spins) exactly while it has
  // its ring, which the busy guard then lets it rest with; the ring leaving fades as a plain circle
  // (bell-ring-out, no spinner), so no spinner is ever in the bell without data-spins.
  const RING = '<span class="ld-spin bell-ring" aria-hidden="true"></span>';
  function ring(b, on) {
    const r = $('.bell-ring.ld-spin', b);
    b.toggleAttribute('data-spins', on);
    if (on && !r) {
      b.insertAdjacentHTML('beforeend', RING);
      // it comes in ink, never see-through (a spinner at rest must be drawn: the busy guard): its
      // leading edge eases from the track's faint colour to the ring's (CB.motion.tint)
      const n = $('.bell-ring.ld-spin', b);
      if (CB.motion && CB.motion.tint) CB.motion.tint(n, { borderTopColor: getComputedStyle(n).borderBottomColor });
    } else if (!on && r) {
      r.classList.replace('ld-spin', 'bell-ring-out');
      if (CB.motion && CB.motion.leave) CB.motion.leave(r, null, { dy: 0, grow: false }); else r.remove();
    }
  }
  // syncBells sets every bell in the page to the state now
  function syncBells() {
    const s = U.state(shown(), open);
    for (const b of $$('[data-bell]')) {
      b.toggleAttribute('data-running', s.running > 0);
      ring(b, s.running > 0);
      b.toggleAttribute('data-unread', s.need > 0);
      b.toggleAttribute('data-failed', s.failed > 0);
      b.toggleAttribute('data-on', !!(s.running || s.need || s.failed));
      b.setAttribute('aria-expanded', String(open));
      b.setAttribute('aria-label', s.label);
      b.dataset.tip = tipOf(s);
      const n = $('.bell-n', b);
      if (n && n.textContent !== s.n) n.textContent = s.n;
    }
  }
  const bellShown = () => $$('[data-bell]').find(b => b.getClientRects().length > 0 && !b.closest('.hidden, [hidden]')) || null;


  // ---- the list

  let pop = null, body = null, holdsEl = null, live = null;
  const paused = new Set();
  // resume lets every hold this list paused count on, but those still shown (kept)
  function resume(kept = null) {
    for (const id of [...paused]) {
      if (kept && kept.has(id)) continue;
      paused.delete(id);
      if (A()) A().pause(id, false);
    }
  }
  // holds says a clear can be offered: it is a hold of CB.notify's
  const holds = () => !!(CB.notify && typeof CB.notify.hold === 'function');
  const tri = () => U.triage(shown());
  // TALLY is the head's summary, a count a section, each a way to it: its section, its words, what
  // it says while there is none
  const TALLY = [['failed', 'failed', 'Nothing failed'], ['ready', 'ready for you', 'Nothing is ready for you'], ['running', 'running', 'Nothing is running']];
  function build() {
    if (pop) return;
    pop = document.createElement('div');
    pop.id = 'bellPop';
    pop.className = 'bell-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Notifications');
    pop.setAttribute('data-own-keys', '');
    pop.tabIndex = -1;
    pop.hidden = true;
    pop.innerHTML = `<div class="bl-head"><b class="bl-name">Notifications</b>
        <span class="bl-tally" role="group" aria-label="Summary">${TALLY.map(([to, words]) => `<button type="button" class="bl-tl" data-to="${to}"><span class="bl-tl-mark" aria-hidden="true"></span><b>0</b> ${words}</button>`).join('')}</span>
        <span class="bl-sp"></span>
        <button type="button" class="bl-act bl-clear" data-a="clearall">Clear all</button></div>
      <div class="bl-body"></div>
      <div class="bl-foot"><div class="bl-holds" role="list" aria-label="Going out"></div><div class="bl-hint"><span>Kept 7 days or 100 rows</span><span class="bl-sp"></span><span class="bl-keys"><kbd>↑</kbd><kbd>↓</kbd> move <kbd>Enter</kbd> do it <kbd>Del</kbd> clear <kbd>Esc</kbd></span></div></div>`;
    body = $('.bl-body', pop);
    holdsEl = $('.bl-holds', pop);
    if (window.wordclip) wordclip.watch(pop); // a row's words cut where a word ends (wordclip.js)
    live = Object.assign(document.createElement('div'), { className: 'sr-only', id: 'bellSaid' });
    live.setAttribute('aria-live', 'polite');
    document.body.append(pop, live);
    pop.addEventListener('click', onClick);
    pop.addEventListener('keydown', onKey);
    // the pointer resting on a counting row pauses its hold (30 s at most, on the server's clock);
    // paused keeps which, so closing the list or the row going lets them count on (resume)
    const rest = on => e => {
      const r = e.target.closest && e.target.closest('.bl-row[data-state="held"]');
      if (!r || e.target !== r || !A()) return;
      if (on) paused.add(r.dataset.id); else paused.delete(r.dataset.id);
      A().pause(r.dataset.id, on);
    };
    pop.addEventListener('mouseenter', rest(true), true);
    pop.addEventListener('mouseleave', rest(false), true);
  }

  // hear says text once in the list's live region (the alerts' own are CB.notify's)
  function hear(text) {
    build();
    live.textContent = '';
    setTimeout(() => { live.textContent = text; }, 30);
  }

  // cdHTML is a hold's countdown: a ring that empties with its second in it, or under reduced motion
  // the number alone
  function cdHTML(r, t) {
    const sec = U.seconds(r, t), frac = Math.min(1, U.left(r, t) / HOLD_MS);
    if (reduced()) return `<span class="bl-cd bl-num">${sec} s</span>`;
    const R = 8, c = 2 * Math.PI * R;
    return `<span class="bl-cd"><svg viewBox="0 0 20 20" aria-hidden="true"><circle class="bl-tr" cx="10" cy="10" r="${R}"/><circle class="bl-fg" cx="10" cy="10" r="${R}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - frac)).toFixed(2)}"/></svg><span>${sec}</span></span>`;
  }
  // whenOf is a row's time: a running job's clock, or how long ago it ended
  function whenOf(r, t) {
    if (U.running(r)) return r.state === 'running' && r.at ? U.clock(t - r.at) : '';
    if (!U.ended(r)) return '';
    const a = U.ago(U.at(r), t);
    return a === 'now' ? 'now' : a + ' ago';
  }
  const smallOf = r => (U.pending(r) ? (r.hold && r.hold.paused ? 'paused' : 'goes out at 0') : r.auto && U.ended(r) ? 'by itself' : '');

  // titleOf is a ticket's title, whole, from the board or the navigation's workspaces
  function titleOf(key) {
    if (!key) return '';
    const d = CB.ws && CB.ws.dashData ? CB.ws.dashData() : null;
    const t = d && [...(d.tickets || []), ...(d.reviews || [])].find(x => x && x.key === key && x.title);
    if (t) return t.title;
    const i = CB.inventory && CB.inventory.all ? CB.inventory.all().find(x => x.key === key && x.title) : null;
    return i ? i.title : '';
  }
  const icon = (name, size = 16) => (CB.icon ? CB.icon(name, size) : '');
  // whoHTML is the ticket a row is about: its key, never cut, then its title, the two on two lines at
  // most, cut where a word ends
  const whoHTML = r => {
    if (!r.key) return '';
    const t = titleOf(r.key);
    return `<span class="bl-who wclip"><span class="bl-k">${esc(r.key)}</span>${t ? ` <span class="bl-tt">${esc(t)}</span>` : ''}</span>`;
  };
  // wHTML is a row's time and its ✕, which takes the time's place on hover or focus; a row still going
  // keeps the ✕'s place, off (w127b)
  const wHTML = (r, t) => `<span class="bl-w"><span class="bl-wt">${esc(whenOf(r, t))}</span>` + (U.ended(r)
    ? '<button type="button" class="bl-act bl-x" data-a="clear" aria-label="Clear this notification" title="Clear (Delete)">✕</button>'
    : '<button type="button" class="bl-act bl-x" data-a="clear" disabled aria-label="Clear this notification: still going" title="Still going: clear it once it ends">✕</button>') + '</span>';
  // a row's title says it whole: its ticket and title, what happened and why
  const tipOfRow = r => [r.key && [r.key, titleOf(r.key)].filter(Boolean).join(' '), r.text, r.also].filter(Boolean).join('\n');
  const rowAttrs = (r, t, cls) => `class="bl-row ${cls}${r.key ? '' : ' bl-nokey'}" role="listitem" tabindex="-1" data-id="${esc(r.id)}" data-state="${esc(r.state)}" title="${esc(tipOfRow(r))}" aria-label="${esc(U.say(r, t))}"`;
  const pipsHTML = r => {
    const p = U.pips(r);
    return p.length ? `<span class="bl-pips" role="img" aria-label="${p.filter(x => x === 'ok').length} of ${p.length}">${p.map(x => `<i class="${x}"></i>`).join('')}</span>` : '';
  };

  // cardHTML is a failure: the ticket, what did not happen and its size, why, a button that says what
  // it runs again and its Open; one that cannot run again from here keeps the button's place, off,
  // saying why
  function cardHTML(r, t) {
    const no = refusedOf(r), go = r.go && r.go.label ? r.go.label : '';
    const label = no && no.final ? "Can't run again" : U.retryLabel(r), also = no ? no.why : r.also;
    const off = no && no.final ? ` disabled title="${esc(no.why)}"` : (r.can || {}).retry ? '' : ` disabled title="${esc(`It can't run again from here${go ? `: ${go} to look at it` : ''}`)}"`;
    return `<div ${rowAttrs(r, t, 'bl-card bl-fail')}><span class="bl-mk" aria-hidden="true"><span class="bl-fail-mark"></span></span>${whoHTML(r)}${wHTML(r, t)}`
      + `<span class="bl-t">${esc(r.text)}${pipsHTML(r)}</span>${also ? `<span class="bl-why wclip">${esc(also)}</span>` : ''}`
      + `<span class="bl-acts"><button type="button" class="bl-act bl-pri" data-a="retry"${off}>${icon('refresh', 12)}${esc(label)}</button>${go ? `<button type="button" class="bl-act bl-lnk" data-a="open">${esc(go)}</button>` : ''}</span></div>`;
  }

  // rowHTML is any other row: its job's icon (a spinner while it runs), the ticket, what happened (a
  // running job's step and count), why or what else, a running job's meter, and its one action: a
  // button while it waits for you, a link where there is nothing to do (seen, or routine)
  function rowHTML(r, t) {
    const act = U.action(r, t), run = U.running(r), done = U.ended(r), job = r.job || {}, no = act && act.a === 'retry' ? refusedOf(r) : null, also = no ? no.why : r.also;
    const cls = run ? 'bl-run' : done && r.seen ? 'bl-read' : done ? 'bl-' + U.tier(r) : '';
    const quiet = done && (r.seen || U.tier(r) === 'routine') && act && act.a === 'open';
    // a job that cannot stop now keeps Stop's place, off, "Can't stop" (w127b)
    const acts = no && no.final ? `<button type="button" class="bl-act bl-out" data-a="retry" disabled title="${esc(no.why)}">Can't run again</button>`
      : act ? `<button type="button" class="bl-act ${quiet ? 'bl-lnk' : 'bl-out'}" data-a="${act.a}">${esc(act.label)}</button>`
      : run && r.kind === 'job' ? '<button type="button" class="bl-act bl-out" data-a="stop" disabled title="It can\'t be stopped now">Can\'t stop</button>' : '';
    const of = +job.of || 0, n = Math.min(+job.n || 0, of);
    const dim = [run ? U.step(r) : '', run && of ? `${n} of ${of}` : '', smallOf(r)].filter(Boolean).join(' · ');
    const meter = run && of ? `<span class="bl-meter" role="progressbar" aria-label="${esc(r.text)}" aria-valuemin="0" aria-valuemax="${of}" aria-valuenow="${n}"><i style="width:${(100 * n / of).toFixed(1)}%"></i></span>` : '';
    return `<div ${rowAttrs(r, t, cls)}><span class="bl-kind" aria-hidden="true">${run ? '<span class="ld-spin" data-size="s"></span>' : icon(U.info(r).icon)}</span>${whoHTML(r)}${wHTML(r, t)}`
      + `<span class="bl-t">${esc(r.text)}${dim ? ` <small>· ${esc(dim)}</small>` : ''}</span>${also ? `<span class="bl-why wclip">${esc(also)}</span>` : ''}${meter}<span class="bl-acts">${acts}</span></div>`;
  }

  // foldHTML is the routine ends of one job name, one line: what they did, a chip a ticket (each to its
  // own place), the place they share if they do, and a ✕ that clears them all as one hold
  // chipName is a chip's name: words (a PR's title) wrap where they do; a name with no space (a key, a
  // URL) is an identifier, cut where a token ends (wclip-id), and wraps only there (<wbr> after each
  // . / - + _ : @), so its clamp's last line ends on a token with room for its "…"
  const ID_END = /([./\-+_:@])(?=[^./\-+_:@])/g;
  const chipName = key => (/\s/.test(key) ? `<span class="bl-ck wclip">${esc(key)}</span>` : `<span class="bl-ck wclip wclip-id">${esc(key).replace(ID_END, '$1<wbr>')}</span>`);
  function foldHTML(f, t) {
    const n = f.rows.length, newest = f.rows[0], same = JSON.stringify(newest.go || null);
    const go = newest.go && newest.go.label && f.rows.every(r => JSON.stringify(r.go || null) === same) ? newest.go.label : '';
    const auto = f.rows.every(r => r.auto);
    const chips = f.chips.map(c => { const r = byId(c.id) || newest, title = titleOf(c.key);
      return `<button type="button" class="bl-chip" data-a="chip" data-cid="${esc(c.id)}" title="${esc(`${c.key}${title ? ' ' + title : ''}` + (r.go && r.go.label ? `\n${r.go.label}` : ''))}">${chipName(c.key)} <small>${esc(U.ago(U.at(r), t))}</small></button>`; }).join('');
    const x = `<button type="button" class="bl-act bl-x" data-a="clearfold" aria-label="Clear these ${n}" title="${esc(holds() ? `Clear these ${n}: 5 seconds to undo (Delete)` : NO_UNDO_SOME)}"${holds() ? '' : ' disabled'}>✕</button>`;
    const say = `${f.words}: ${f.chips.map(c => c.key).join(', ')}${auto ? ', done by Workbench itself' : ''}`;
    return `<div class="bl-row bl-fold" role="listitem" tabindex="-1" data-id="${esc(f.id)}" data-ids="${esc(f.rows.map(r => r.id).join(' '))}" data-state="done" title="${esc(f.words)}" aria-label="${esc(say)}">`
      + `<span class="bl-kind" aria-hidden="true">${icon(U.info(newest).icon)}</span><span class="bl-t"><b>${esc(f.words)}</b>${auto ? ' <small>· by itself</small>' : ''}</span>`
      + `<span class="bl-w"><span class="bl-wt">${esc(whenOf(newest, t))}</span>${x}</span><span class="bl-chips">${chips}</span>`
      + `<span class="bl-acts">${go ? `<button type="button" class="bl-act bl-lnk" data-a="foldopen">${esc(go)}</button>` : ''}</span></div>`;
  }

  // SECS are the sections in the order you act in: their names and what each says of itself
  const SECS = { failed: ['Failed', 'stays here until it works or you clear it'], ready: ['Ready for you', ''], running: ['Running', ''], routine: ['Ran without you', 'nothing to do'] };
  function secHTML(id, n, items) {
    const [name, note] = SECS[id];
    const these = id === 'routine' ? `<button type="button" class="bl-act bl-lnk bl-these" data-a="clearthese" title="${esc(holds() ? `Clears the ${n} that ran without you. 5 seconds to undo.` : NO_UNDO_SOME)}"${holds() ? '' : ' disabled'}>Clear these</button>` : '';
    return `<div class="bl-sec" data-sec="${id}" role="group" aria-label="${name}"><div class="bl-sec-h"><span class="bl-sec-w" aria-hidden="true">${name} <span class="bl-n">${n}</span>${note ? ` <em>${note}</em>` : ''}</span>${these}</div><div role="list">${items}</div></div>`;
  }

  function listHTML(tr) {
    const t = now(), out = [];
    if (tr.failed.length) out.push(secHTML('failed', tr.failed.length, tr.failed.map(r => cardHTML(r, t)).join('')));
    if (tr.ready.length) out.push(secHTML('ready', tr.ready.length, tr.ready.map(r => rowHTML(r, t)).join('')));
    if (tr.running.length) out.push(secHTML('running', tr.running.length, tr.running.map(r => rowHTML(r, t)).join('')));
    if (tr.routine.length) out.push(secHTML('routine', U.rowsOf(tr.routine).length, tr.routine.map(x => (x.fold ? foldHTML(x, t) : rowHTML(x, t))).join('')));
    if (tr.seen.length) {
      out.push(`<button type="button" class="bl-more" data-a="seen" aria-expanded="${seenOpen}" aria-controls="blSeen">${icon('chevron-right', 12)}Already seen <span class="bl-n">${tr.seen.length}</span></button>`
        + `<div class="bl-seen" id="blSeen"${seenOpen ? '' : ' data-shut inert'}><div class="bl-seen-in" role="list" aria-label="Already seen">${tr.seen.map(r => rowHTML(r, t)).join('')}</div></div>`);
    }
    return out.length ? out.join('') : '<div class="bl-empty"><b>Nothing running, nothing new</b>Work you start and what it ends with show here.</div>';
  }
  // holdsHTML is what goes out at 0, in the foot: its countdown, its words and Undo
  const holdsHTML = tr => tr.held.map(r => {
    const t = now(), small = smallOf(r);
    return `<div ${rowAttrs(r, t, 'bl-held')}><span class="bl-mk" aria-hidden="true">${cdHTML(r, t)}</span><span class="bl-t">${esc(r.text)}${small ? ` <small>· ${esc(small)}</small>` : ''}</span>`
      + `<span class="bl-acts"><button type="button" class="bl-act bl-out" data-a="undo">Undo</button></span></div>`;
  }).join('');

  // nav is what the arrows move along: every row shown (none in Already seen while it is folded) and
  // its switch
  const nav = () => $$('.bl-row, .bl-more', pop).filter(el => !el.closest('[inert]'));

  // draw draws the list again where it changed, its rows sliding to their new places (CB.motion); the
  // focus stays on the row (or its button) it was on, or goes to the row that took its place
  let drawn = '', drawnHolds = '';
  function draw() {
    syncBells();
    if (!open || !pop) return;
    const f = document.activeElement, row = f && f.closest ? f.closest('.bl-row, .bl-more') : null;
    const at = row ? nav().indexOf(row) : -1;
    const focusId = row && pop.contains(row) ? row.dataset.id || 'more' : null, focusAct = focusId && f !== row && f.dataset ? f.dataset.a : null;
    const tr = tri(), html = listHTML(tr), hh = holdsHTML(tr);
    if (html !== drawn || hh !== drawnHolds) {
      const put = () => { body.innerHTML = html; holdsEl.innerHTML = hh; pop.classList.toggle('bl-holding', tr.held.length > 0); };
      if (CB.motion && CB.motion.move) CB.motion.move(pop, put, el => el.dataset.id, { selector: '.bl-row' }); else put();
      drawn = html;
      drawnHolds = hh;
      if (focusId) {
        const r = focusId === 'more' ? $('.bl-more', pop) : $(`.bl-row[data-id="${CSS.escape(focusId)}"]`, pop), left = nav();
        const el = r && !r.closest('[inert]') ? (focusAct && $(`[data-a="${focusAct}"]:not(:disabled)`, r)) || r : left[Math.min(at, left.length - 1)] || pop;
        el.focus({ preventScroll: true });
      }
    }
    if (paused.size) resume(new Set($$('.bl-row[data-state="held"]:not(.mo-ghost)', pop).map(r => r.dataset.id)));
    const counts = { failed: tr.failed.length, ready: tr.ready.length, running: tr.running.length };
    for (const [to, , none] of TALLY) {
      const b = $(`.bl-tl[data-to="${to}"]`, pop), n = counts[to], num = b.querySelector('b');
      if (num.textContent !== String(n)) num.textContent = String(n);
      b.disabled = !n;
      b.title = n ? `Go to ${SECS[to][0]}` : none;
      b.toggleAttribute('data-on', n > 0);
    }
    const clear = $('.bl-clear', pop), n = U.endedOf(tr).length;
    clear.disabled = !n || !holds();
    clear.title = !holds() ? NO_UNDO : n ? `Clears the ${n} notification${n === 1 ? '' : 's'} that ended: failed, ready, ran without you and already seen. What runs or goes out stays. 5 seconds to undo.` : 'Nothing has ended to clear';
    place();
  }

  // place puts the list beside the navigation, its foot 8px over the status bar, TALL at most, or under
  // 640px across the window's foot
  const TALL = 760;
  function place() {
    if (!pop) return;
    const bar = document.getElementById('statusbar'), r = bar && bar.offsetHeight ? bar.getBoundingClientRect() : null;
    const foot = r ? innerHeight - r.top + 8 : 8;
    const narrow = innerWidth < 640;
    pop.classList.toggle('bl-sheet', narrow);
    pop.style.bottom = foot + 'px';
    if (narrow) { pop.style.left = '8px'; pop.style.maxHeight = `min(80vh, ${innerHeight - foot - 8}px)`; return; }
    const b = bellShown(), nav = b && (b.closest('#wsnav') || b.closest('.rail'));
    pop.style.left = ((nav ? nav.getBoundingClientRect().right : b ? b.getBoundingClientRect().right : 0) + 6) + 'px';
    pop.style.maxHeight = `${Math.min(TALL, innerHeight - foot - 32)}px`;
  }

  // ---- opening and closing: neither changes anything

  // slide is how the list comes and goes: 6px toward the navigation, or a sheet 8px down
  const slide = () => (pop.classList.contains('bl-sheet') ? { dy: 8, grow: false } : { axis: 'x', dy: -6, grow: false });

  function setOpen(on, viaKey = false) {
    if (on === open) return;
    build();
    open = on;
    if (on) {
      focusBack = document.activeElement;
      focusSig = sigOf(focusBack);
      drawn = '';
      drawnHolds = '';
      pop.hidden = false;
      // it opens at its top, where the failures stay, however far down it was when it shut
      body.scrollTop = 0;
      draw();
      if (CB.motion && CB.motion.enter) CB.motion.enter(pop, slide());
      const n = U.state(shown()).need;
      hear(`Notifications, ${n ? `${n} need${n === 1 ? 's' : ''} you` : 'nothing needs you'}`);
      if (viaKey) (nav()[0] || pop).focus({ preventScroll: true });
    } else {
      // it leaves the way it came: a copy of it goes while the list itself is shut at once
      if (CB.motion && CB.motion.leave) {
        const ghost = pop.cloneNode(true);
        for (const el of [ghost, ...ghost.querySelectorAll('[id]')]) el.removeAttribute('id');
        ghost.removeAttribute('role');
        pop.after(ghost);
        CB.motion.leave(ghost, null, slide());
      }
      pop.hidden = true;
      resume();
      syncBells();
      const back = backTo(focusBack, focusSig);
      focusBack = null;
      focusSig = null;
      if (pop.contains(document.activeElement) || document.activeElement === document.body) {
        if (back && back.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
        else { const b = bellShown(); if (b) b.focus({ preventScroll: true }); }
      }
    }
    // the hold bar and the pills step aside while the list is open (CB.notify)
    CB.emit('bell', { open });
    tick();
  }

  // ---- what a row does

  const seen = ids => { const fresh = ids.filter(id => { const r = byId(id); return r && U.ended(r) && !r.seen; }); if (fresh.length && A()) A().seen(fresh); };
  // goTo opens where a record goes, and marks it seen: a job's dialog or place, any other record's go
  // (CB.activity.open)
  const goTo = r => A().open(r.id);
  const foldOf = row => (row.dataset.ids || '').split(' ').filter(Boolean).map(byId).filter(Boolean);

  // refused holds the retries the server turned down, by record, while the record ended as it did then
  // (its state, end and words; not its changed, which its seen moves, marked as Retry was pressed and
  // told after the answer): why, in the server's words, and final when it said the record cannot run
  // again (409), so its Retry is off, "Can't run again", the why its tip; any other refusal (no
  // answer, a server error) says why on the row and leaves Retry on
  const refused = new Map();
  const endOf = r => JSON.stringify([r.state, r.ended, r.text, r.also]);
  function refusedOf(r) {
    const no = refused.get(r.id);
    if (no && no.end !== endOf(r)) refused.delete(r.id);
    return no && no.end === endOf(r) ? no : null;
  }
  const canRetry = r => !!(r && r.can && r.can.retry) && !(refusedOf(r) || {}).final;
  const NO_ANSWER = "Workbench didn't answer";
  async function retry(r) {
    seen([r.id]);
    const ans = await A().retry(r.id);
    const status = ans && typeof ans.status === 'number' ? ans.status : 202;
    if (status >= 200 && status < 300) { refused.delete(r.id); return; }
    const now = byId(r.id);
    if (!now) return;
    const words = String((ans && ans.error) || (status ? `Workbench refused it (HTTP ${status})` : NO_ANSWER)).trim();
    const why = words.charAt(0).toUpperCase() + words.slice(1);
    refused.set(r.id, { end: endOf(now), why, final: status === 409 });
    hear(`${r.key ? r.key + ': ' : ''}Not run again. ${why}`);
    draw();
  }

  function act(a, r) {
    if (!r || !A()) return;
    switch (a) {
      case 'undo': A().undo(r.id); break;
      case 'stop': A().stop(r.id); break;
      case 'retry': if (canRetry(r)) retry(r); break;
      case 'open': setOpen(false); goTo(r); return;
      case 'clear': A().forget([r.id]); break;
    }
    draw();
  }

  // a click on a row is its own action: a running job's dialog comes back, a done one opens where it
  // went, a failure its Open (a job's dialog, else its go: never its Retry, which writes); any other
  // ended row is seen
  function rowClick(r) {
    if (!r || U.pending(r)) return;
    if (U.running(r)) { if (r.kind === 'job') { setOpen(false); goTo(r); } return; }
    const a = U.action(r, now());
    if (r.state === 'done' && a && a.a === 'open') { act('open', r); return; }
    if (r.state === 'failed' && (r.kind === 'job' || U.pinned(r))) { act('open', r); return; }
    seen([r.id]);
    draw();
  }
  // cardEnter is Enter on a failure's card: its first button, Retry where it can run again, else its
  // Open (a click on the card only opens: Retry writes, so it takes its own button or Enter)
  function cardEnter(r) {
    if (canRetry(r)) act('retry', r); else rowClick(r);
  }
  // a folded line's click marks its ends seen (they go to Already seen); its shared place opens the
  // newest and marks them all seen
  function foldClick(row, there) {
    const rs = foldOf(row);
    if (!rs.length) return;
    seen(rs.map(r => r.id));
    if (there) { setOpen(false); goTo(rs[0]); } else draw();
  }

  // jump takes the list and the keyboard to a section, from the head's count
  function jump(to) {
    const sec = $(`.bl-sec[data-sec="${to}"]`, body), first = sec && $('.bl-row', sec);
    if (!sec) return;
    body.scrollTo({ top: body.scrollTop + sec.getBoundingClientRect().top - body.getBoundingClientRect().top, behavior: reduced() ? 'auto' : 'smooth' });
    if (first) first.focus({ preventScroll: true });
  }

  function onClick(e) {
    const tl = e.target.closest('.bl-tl');
    if (tl) { if (!tl.disabled) jump(tl.dataset.to); return; }
    const b = e.target.closest('[data-a]');
    if (b && b.disabled) return; // an off act's click does nothing, nor opens its row
    const a = b ? b.dataset.a : '';
    if (a === 'clearall') { clearAll(); return; }
    if (a === 'clearthese') { clearThese(); return; }
    if (a === 'seen') { seenOpen = !seenOpen; draw(); return; }
    const row = e.target.closest('.bl-row');
    if (!row) return;
    if (row.classList.contains('bl-fold')) {
      if (a === 'chip') { const r = byId(b.dataset.cid); if (r) act('open', r); } else if (a === 'clearfold') clearFold(row); else foldClick(row, a === 'foldopen');
      return;
    }
    const r = byId(row.dataset.id);
    if (b) act(a, r); else rowClick(r);
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }
    const rows = nav(), cur = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.bl-row, .bl-more') : null, i = rows.indexOf(cur);
    const to = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : -1;
    if (to >= 0 && rows[to]) { e.preventDefault(); e.stopPropagation(); rows[to].focus(); rows[to].scrollIntoView({ block: 'nearest' }); return; }
    if (!cur || document.activeElement !== cur || !cur.classList.contains('bl-row')) return;
    const fold = cur.classList.contains('bl-fold');
    if (e.key === 'Enter') { e.preventDefault(); if (fold) foldClick(cur, false); else if (cur.classList.contains('bl-card')) cardEnter(byId(cur.dataset.id)); else rowClick(byId(cur.dataset.id)); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (fold) { e.preventDefault(); if (holds()) clearFold(cur); return; }
      const r = byId(cur.dataset.id);
      if (!r || !U.ended(r)) return;
      e.preventDefault();
      act('clear', r);
    }
  }

  // ---- the clears, each a hold like any other (contract section 6): Clear all clears every row that
  // ended, Clear these what ran without you, a folded line's ✕ its own. Their rows leave at once; the
  // hold, in the foot with Undo, hides them in every tab, and the server forgets them at 0. Without
  // CB.notify.hold each stays in sight, off, saying why.

  const NO_UNDO_SOME = 'Off here: these clear with 5 seconds to undo, and this page cannot give them';
  async function clearHold(gone, words) {
    if (!gone.length || !holds()) return null;
    const mine = {};
    for (const id of gone) clearing.set(id, mine);
    draw();
    const out = await Promise.resolve(CB.notify.hold({ key: '', text: `Clearing ${words}`, done: `Cleared ${words}`, hides: gone, keep: false, commit: { method: 'POST', url: '/api/activity/forget', body: { ids: gone } } }))
      .catch(() => ({ state: 'failed' }));
    for (const id of gone) if (clearing.get(id) === mine) clearing.delete(id);
    draw();
    return out;
  }
  function clearAll() {
    const gone = U.endedOf(tri()).map(r => r.id);
    return clearHold(gone, `${gone.length} notification${gone.length === 1 ? '' : 's'}`);
  }
  const clearRan = gone => clearHold(gone, `${gone.length} that ran without you`);
  const clearThese = () => clearRan(U.rowsOf(tri().routine).map(r => r.id));
  const clearFold = row => clearRan(foldOf(row).map(r => r.id));

  // ---- time: countdowns and a running job's clock move by the server's clock (never read out)

  let ticker = 0;
  function tick() {
    const need = open && U.listed(shown()).length > 0;
    if (need && !ticker) ticker = setInterval(onTick, 250);
    if (!need && ticker) { clearInterval(ticker); ticker = 0; }
  }
  function onTick() {
    if (open && pop) {
      const t = now();
      for (const row of $$('.bl-row', pop)) {
        const r = byId(row.dataset.id);
        if (!r) continue;
        if (U.pending(r)) { const mk = $('.bl-mk', row), html = cdHTML(r, t); if (mk.innerHTML !== html) mk.innerHTML = html; }
        const w = $('.bl-wt', row), text = whenOf(r, t);
        if (w && w.textContent !== text) w.textContent = text;
      }
    }
    tick();
  }

  // ---- seen where you are: arriving at a place, or being there as a record ends

  // markHere marks what ended about the workspace shown: every record of its key (on the server, those
  // this tab has not read yet too), and what is about its place but has no key
  function markHere(ws) {
    if (!A()) return;
    if (ws.key) A().seen({ key: ws.key });
    const ids = shown().fresh.filter(r => r.key !== ws.key && U.about(r, ws)).map(r => r.id);
    if (ids.length) A().seen(ids);
  }
  let wasHere = '';
  function arrived() {
    const ws = here(), sig = ws ? ws.path : '';
    if (sig === wasHere) return;
    wasHere = sig;
    if (ws) markHere(ws);
  }
  // bornUnseen are the records CONTRACT 5 has born unseen and counted wherever you are: a fail note,
  // anything that ended failed (a job too, in the workspace shown: it counts until you act on it),
  // an auto record, and a job: a job is watched only while its dialog is open (jobs.js marks that
  // end seen), so one sent to the background lands on its pill and here, in its own workspace too.
  // Seen as it ends where you are is for any other end that went well.
  const bornUnseen = r => r.kind === 'fail' || r.state === 'failed' || !!r.auto || r.kind === 'job';
  function changed(d) {
    const ws = here();
    if (ws && A() && document.visibilityState === 'visible') {
      const ids = ((d && d.ended) || []).filter(r => U.ended(r) && !r.seen && !bornUnseen(r) && U.about(r, ws)).map(r => r.id);
      if (ids.length) A().seen(ids);
    }
    for (const id of [...clearing.keys()]) if (records().some(r => U.pending(r) && ((r.hold || {}).hides || []).includes(id))) clearing.delete(id);
    draw();
    tick();
  }

  // ---- keys and pointer

  CB.chords.push({
    match: e => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyN',
    run: () => setOpen(!open, true),
  });
  // Esc closes the list wherever the focus is (on the bell after a click, say)
  CB.chords.push({
    match: e => open && e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && !document.querySelector('.modal') && !(pop && pop.contains(e.target)),
    run: () => setOpen(false),
  });
  CB.help.push(['Alt+N', 'Notifications: what runs, what ended, what waits to go out (again: close)']);

  // a click on any bell opens or closes the list (by keyboard, its focus goes in); a press outside closes it
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-bell]');
    if (b) { e.preventDefault(); setOpen(!open, e.detail === 0); }
  });
  document.addEventListener('mousedown', e => {
    if (open && !e.target.closest('#bellPop, [data-bell], .toast-item')) setOpen(false);
  }, true);

  CB.on('activity', changed);
  for (const ev of ['workspace', 'tab', 'dash', 'overview', 'ready']) CB.on(ev, () => { arrived(); if (open) draw(); });
  addEventListener('resize', () => { if (open) place(); });

  CB.bell = {
    buttonHTML, open: () => setOpen(true), close: () => setOpen(false), toggle: viaKey => setOpen(!open, !!viaKey),
    isOpen: () => open, draw, clearAll, clearThese,
  };
  syncBells();
})();
