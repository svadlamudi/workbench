'use strict';
// stacks.js: the Stacks pane, a tab of the right panel beside a ticket's workspace whose work is split
// into a stack (<spaces>/<KEY>-stack/G1..Gn, each group a folder of worktrees on one branch;
// CB.rpTabs.stacks, its strip button "Stacks: <n>", Alt+5). Its button shows while the projects list
// groups of the workspace's stack (CB.ws.stacks, else /api/projects' stack marks), with no request. As
// the tab shows it reads the stack (GET /api/stacks: each group's branch, repos and their local
// facts, its PRs and the group they chain on), then the open PRs' details from GitHub (GET /api/prs,
// PRS_PER_ASK at a time, as prs.js reads them), never in the background; Refresh is in the slot
// head's ⋯. It is drawn in the shared pane anatomy (paneutil.js, pane.js; D39, D42): a head (the key,
// how many groups, how many PRs are open), the groups bar, then the chain as rows on one rail: the
// ticket's own space, then a row per group with its state, its PR and the word "here" on the one
// shown, which is the row open as the pane opens. A click or Enter on a group shows it at once
// (CB.ws.setStack: the workspace, its changes and its PRs follow) and opens its detail, which stays
// until you go back: a refresh of the projects never closes it. An open row has
// the branch (with Copy), what it builds on, its local state in words, its PRs, its size, and Open
// PRs and Split off…, a dialog that moves the group's worktrees into a workspace and ticket of their
// own (POST /api/stacks/split): an existing ticket, found in the ledger or Jira; a new Jira issue,
// which the server creates first; or a new no-ticket item. A right click is the same actions. The
// pure helpers are stackstatus's.

(() => {
  const U = stackstatus;
  const TAB = 'stacks';
  const STACK_FRESH = 30000;   // ms a stack read shows again as the tab comes back without reading it again
  const DETAILS_FRESH = 60000; // ms the PRs' details show without reading GitHub again
  const SEARCH_WAIT = 300;     // ms the Split Off search waits for typing to pause before asking Jira
  const TOOL_WAIT = 3000;      // ms Open PRs waits for the group's PRs tab to offer itself

  const svg = (d, w = 13) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    home: svg('<path d="M2.5 7.5L8 3l5.5 4.5M4 6.5v6.5h8V6.5"/>', 12),
    // the build check's strip, drawn as Break Up's suggestion strip is
    tick: svg('<path d="M3.5 8.5l3 3 6-7"/>', 12), bang: svg('<path d="M8 3.5v5.5M8 12v.5"/>', 12), down: svg('<path d="M4 6l4 4 4-4"/>', 12),
  };
  const SPIN = '<span class="ld-spin"></span>';

  const pane = $('#rpStacks'), strip = $('#rstrip [data-rtool="stacks"]');
  if (window.wordclip) wordclip.watch(pane); // a row's words cut where a word ends (wordclip.js)
  if (CB.pane && CB.pane.tabsFit) CB.pane.tabsFit(pane);
  const stacks = new Map();  // parent path → {data, err, at, ask}: GET /api/stacks' answer and why it failed
  const details = new Map(); // PR address → {row, at, error}: GET /api/prs' rows
  let detailsBusy = false;
  let open = false;          // the tab shows
  let wasOffered = false;

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const list = v => (Array.isArray(v) ? v : []);
  const h = v => esc(String(v == null ? '' : v));
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const github = () => typeof wbprofile === 'undefined' || wbprofile.feature('github');
  const jiraOn = () => typeof wbprofile !== 'undefined' && wbprofile.feature('jira');
  // inSlot says whether the pane is the one its own slot shows, wherever it is docked (right, bottom or left).
  const inSlot = id => { const slot = (CB.dock && typeof CB.dock.slotOf === 'function' && CB.dock.slotOf(id)) || 'right'; return CB.panes && typeof CB.panes.visible === 'function' ? CB.panes.visible(slot) && CB.panes.active(slot) === id : CB.rp.visible() && CB.rp.active() === id; };
  const shown = () => open && !!CB.rp && CB.rp.place() === 'editor' && inSlot(TAB);
  const copy = (text, what) => (has(CB.actions, 'copyText') ? CB.actions.copyText(text, what)
    : navigator.clipboard.writeText(text).then(() => toast('Copied ' + what), () => toast(text, 8000)));

  // here is the workspace shown as the tool sees it: {path, parent, group, key}, parent the ticket's
  // own space and group the stack's group shown ('' for the ticket's space), or null with none.
  function here() {
    const w = CB.ws && CB.ws.active();
    if (!w) return null;
    const st = w.stack || (has(CB.ws, 'stackOf') ? CB.ws.stackOf(w.path) : null);
    return { path: w.path, parent: (st && st.parent) || w.path, group: (st && st.group) || '', key: (st && st.key) || w.key || '' };
  }

  // groupsKnown are the groups of parent's stack the projects list (CB.ws.stacks, else GET
  // /api/projects' stack marks), which the strip's button goes by.
  function groupsKnown(parent) {
    if (!parent) return [];
    if (has(CB.ws, 'stacks')) return list(CB.ws.stacks(parent));
    return list(typeof S !== 'undefined' && S.projects).filter(p => p && p.stack && p.stack.parent === parent);
  }

  const stackOf = parent => {
    if (!stacks.has(parent)) stacks.set(parent, { data: null, err: '', at: 0, ask: null });
    return stacks.get(parent);
  };

  // offered says whether the strip offers the tab: beside the editor of a workspace whose stack has
  // groups, as the stack read last says, else as the projects list them, or one that could have one.
  function offered() {
    const w = here();
    if (!w || !CB.rp || CB.rp.place() !== 'editor') return false;
    const st = stacks.get(w.parent);
    if (st && st.at && !st.err && st.data && list(st.data.groups).length) return true;
    return groupsKnown(w.parent).length > 0 || canBreakUp(w);
  }
  // canBreakUp is a workspace with no stack yet that Break up changes takes: the tab is offered there
  // too, with the empty state that teaches what a stack is for and the one button that makes it.
  // prsOf are the ticket's PRs, which choose the empty state's words; Break Up itself says no once
  // there are any (breakup.js whyNot, A2-L38)
  const prsOf = w => { const it = w && CB.inventory ? CB.inventory.get(w.parent) : null, d = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null, t = it && d ? list(d.tickets).find(x => x.key === it.key) : null; return list(t && t.repos).map(r => r && r.pr).filter(Boolean); };
  const canBreakUp = w => !!w && !!CB.breakup && typeof CB.breakup.takes === 'function' && !!CB.breakup.takes(w.parent);
  // breakUpWhy is why Break up changes is off for w's space ('' when it takes it), null with no Break
  // Up loaded (no button at all). Off, the button stands with its reason (w127d).
  const breakUpWhy = w => (!w || !CB.breakup ? null : typeof CB.breakup.whyAt === 'function' ? CB.breakup.whyAt(w.parent) || '' : canBreakUp(w) ? '' : null);
  const breakUpBtn = w => { const why = breakUpWhy(w); return why == null ? '' : P.btn('Break up changes…', { act: 'breakup', disabled: !!why, tip: why }); };
  const HERE_TIP = 'Already shown';

  // sameGroups says whether the projects list the groups the stack read last named: when they do not
  // (a group discovered or dropped since), that read no longer decides whether the tab is offered.
  function sameGroups(parent) {
    const st = stacks.get(parent), ids = gs => list(gs).map(g => g.id || (g.stack && g.stack.group)).join('\n');
    return !st || !st.at || ids(st.data && st.data.groups) === ids(groupsKnown(parent));
  }

  // request calls a route, posting body as JSON when given: {ok, status, json, text}, also when the
  // network fails; a 401 goes to the login page as api() does.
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
  const said = r => (r.json && r.json.error) || r.text || 'no answer';

  // ---- reading

  // load reads parent's stack (GET /api/stacks), one request at a time, kept STACK_FRESH unless
  // force; then the open PRs' details. A 404, whatever its body, says the workspace has no stack (any
  // more): the tab is no longer offered, and hides; a 503 that the stack routes are off.
  function load(parent, force = false) {
    const st = stackOf(parent);
    if (st.ask) return st.ask;
    if (!force && st.data && Date.now() - st.at < STACK_FRESH) { loadDetails(st.data); return Promise.resolve(st.data); }
    st.asked = Date.now();
    st.ask = request('stacks?' + new URLSearchParams({ ws: parent })).then(r => {
      st.ask = null;
      st.at = Date.now();
      st.from = st.asked; // when the read in hand was asked
      if (r.ok && r.json) { st.data = r.json; st.err = ''; if (r.json.checkJob) followCheck(parent, r.json.checkJob); } else if (r.status === 404) { st.data = null; st.err = ''; } else st.err = r.status === 503 ? `the stack routes are off here: ${said(r)}` : said(r);
      follow();
      if (shown() && here() && here().parent === parent) { render(); if (st.data) loadDetails(st.data, force); }
      return st.data;
    });
    if (shown()) render();
    return st.ask;
  }

  // loadDetails reads the details of the stack's open PRs from GitHub (GET /api/prs), those not read
  // within DETAILS_FRESH, all of them with fresh; a read that failed keeps the details read before.
  async function loadDetails(data, fresh = false) {
    if (!github() || detailsBusy || !data) return;
    const urls = list(data.groups).flatMap(g => list(g.prs)).filter(p => p && p.url && p.state === 'OPEN').map(p => p.url)
      .filter((u, i, all) => all.indexOf(u) === i && (fresh || !details.has(u) || Date.now() - details.get(u).at >= DETAILS_FRESH));
    if (!urls.length) return;
    detailsBusy = true;
    if (shown()) render();
    const answers = await Promise.all(prsutil.chunks(urls, U.PRS_PER_ASK).map(part => {
      const params = new URLSearchParams(part.map(u => ['url', u]));
      if (fresh) params.set('fresh', '1');
      return request('prs?' + params).then(r => ({ part, r }));
    }));
    detailsBusy = false;
    for (const { part, r } of answers) {
      const rows = new Map(list(r.json).filter(x => x && x.url).map(x => [x.url, x]));
      for (const u of part) {
        const row = rows.get(u), was = details.get(u) || {};
        details.set(u, { at: Date.now(), row: row && !row.error ? row : was.row || null, error: !r.ok ? said(r) : !row ? 'GitHub said nothing of it' : row.error || '' });
      }
    }
    if (shown()) render();
  }

  // ---- the strip and the tab

  // follow brings the strip's button in line with the workspace shown: offered while its stack has
  // groups, titled with how many; the panel redraws its strip when that changes.
  function follow() {
    const w = here(), now = offered();
    if (strip) {
      const n = w ? Math.max(groupsKnown(w.parent).length, list(stackOf(w.parent).data && stackOf(w.parent).data.groups).length) : 0;
      strip.title = n ? `Stacks: ${n} (${U.SHORTCUT})` : `Stacks (${U.SHORTCUT})`;
    }
    if (now !== wasOffered) { wasOffered = now; if (CB.rp) CB.rp.refresh(); }
    if (!now && shown()) CB.rp.hide();
  }

  // ---- the pane (D39, D42): head, the groups bar, the chain as rows on one rail

  const P = paneutil;
  const SPACE_ROW = '@space';   // the row of the ticket's own space
  let pick = undefined;         // the row open in place: undefined the one you are on, null none, else its id
  let lastGood = 0;             // when the stack shown was read

  let wantFocus = false;        // the pushed view takes the focus as it is drawn
  const rowId = w => (w.group ? w.group : SPACE_ROW);
  const openRow = w => (pick === undefined ? rowId(w) : pick);
  // pa-scale (D43): the pane's tier from its own size (CB.pane.scale). Short and wide, a group's
  // detail is a column beside the rail and its checks the context; narrow and medium, a group's row
  // pushes its detail in the pane's place under a back line.
  const scaler = CB.pane.scale ? CB.pane.scale(pane, () => { if (shown()) render(); }) : null;
  const tier = () => (scaler ? scaler.tier() : 'narrow');
  const cols = () => P.colsAt(tier());
  // pushedId is the group whose detail is pushed (narrow, medium): one picked by hand, never the one
  // the pane opens on, which is only marked.
  const pushedId = () => (!cols() && pick && pick !== SPACE_ROW ? pick : '');
  const root = () => $('.pa.sk', pane);

  // render draws the pane for the workspace shown. A first read shows the skeleton; a read that
  // failed keeps what was read, under the error; a workspace without a stack teaches Break up changes.
  let skTimer = 0;
  function render() {
    if (!pane) return;
    const w = here(), st = w ? stackOf(w.parent) : null, data = st && st.data;
    // the row picked stays picked across every redraw and refresh, until its group is gone
    if (data && pick && pick !== SPACE_ROW && !list(data.groups).some(g => g.id === pick)) pick = undefined;
    const scroll = $('.tp-body', pane), top = scroll ? scroll.scrollTop : 0;
    const focused = document.activeElement && pane.contains(document.activeElement) ? document.activeElement.closest('.pa-row') : null, focusId = focused ? focused.dataset.id : null;
    const inView = !!(document.activeElement && pane.contains(document.activeElement) && document.activeElement.closest('.pa-view'));
    const failed = !st || !st.err ? '' : P.unreached({ message: st.err }) ? P.unreachable({ stale: !!data }).replace('data-pa="retry"', 'data-pa="refresh"') : P.err({ title: 'Cannot read the stack', why: st.err, actions: P.btn('Try again', { act: 'refresh' }) });
    let html;
    if (!w || (!data && !st.ask && !st.err)) html = emptyHTML(w);
    else if (!data) {
      // a first read's skeleton shows after LOADING_AFTER, so a fast answer never flashes it
      const waited = !!failed || Date.now() - (st.asked || 0) >= P.LOADING_AFTER;
      if (!waited) { clearTimeout(skTimer); skTimer = setTimeout(() => { if (shown()) render(); }, P.LOADING_AFTER); }
      html = `<div class="tp-body">${failed || (waited ? P.skeleton(4) : '')}</div>`;
    }
    else html = stackHTML(w, st, data, failed);
    const pushed = data ? pushedHTML(w, data) : '';
    paint(`<div class="tp pa sk" data-mo=""${pushed ? ' data-pa-view="1"' : ''}>${html}${pushed}</div>`, w ? w.parent : '');
    CB.pane.busy(root(), !!(st && data && (st.ask || detailsBusy)));
    if (pushed && (!document.activeElement || document.activeElement === document.body || !pane.contains(document.activeElement))) { const v = $('.pa-view', pane); if (v && (wantFocus || inView)) v.focus({ preventScroll: true }); }
    wantFocus = false;
    const now = $('.tp-body', pane);
    if (now) now.scrollTop = top;
    if (focusId != null) { const again = pane.querySelector(`.pa-row[data-id="${CSS.escape(focusId)}"] .tp-cr`); if (again) again.focus({ preventScroll: true }); }
  }

  // paint puts the pane's markup in (MO-flows-8). The stack drawn again for the same workspace moves
  // in place: a row that stays is the same element, its state's glyph cross-fading and its words
  // fading when they change; a row split off leaves as a ghost and a new one comes in, the others
  // sliding (CB.motion.list); the detail and its checks ease to their new height, a newly picked
  // group's facts fading in; a pushed detail comes in over the list. Any other draw only changes.
  let painted = '';
  const nodeOf = html => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; };
  function paint(html, space) {
    const old = pane.firstElementChild, M = CB.motion && !CB.motion.reduced() && old && painted === space ? CB.motion : null;
    painted = space;
    if (old && old.outerHTML === html) return;
    const next = M && nodeOf(html), chain0 = old && $('.sk-chain', old), chain1 = next && $('.sk-chain', next);
    const view0 = old && $('.pa-view', old), view1 = next && $('.pa-view', next);
    if (!M || !chain0 || !chain1 || !!view0 !== !!view1 && !view1) { pane.innerHTML = html; return; }
    if (!view0 && view1) { pane.replaceChildren(next); M.enter($('.pa-view', next), { grow: false, dy: 0 }); return; }
    if (view0 && view1) { pushedAgain(view0, view1, next, M); return; }
    for (const a of ['data-pa-view']) if (next.hasAttribute(a)) old.setAttribute(a, next.getAttribute(a)); else old.removeAttribute(a);
    patchHead($('.tp-head', old), $('.tp-head', next), M);
    const ghost = c => c.classList.contains('mo-ghost'), markup = els => els.map(c => c.outerHTML).join('');
    const vis0 = $('.pa-vis', old), vis1 = $('.pa-vis', next), visSame = !vis0 || !vis1 || markup([...vis0.children].filter(c => !ghost(c))) === vis1.innerHTML;
    const list0 = $('.pa-list', old), list1 = $('.pa-list', next);
    const lead0 = [...list0.children].filter(c => c !== chain0 && !ghost(c)), lead1 = [...list1.children].filter(c => c !== chain1), leadSame = markup(lead0) === markup(lead1);
    const had = new Map([...chain0.children].filter(c => !ghost(c)).map(c => [c.dataset.id, c]));
    const rows = [...chain1.children].map(r => { const o = had.get(r.dataset.id); if (!o) return r; patchRow(o, r, M); return o; });
    const live = [...chain0.children].filter(c => !ghost(c)), same = live.length === rows.length && live.every((c, i) => c === rows[i]);
    // the rail moves on the screen: rows kept slide to where the tally, the notes and the rows above
    // put them, new ones come in, gone ones leave as ghosts. Nothing changed there moves nothing, so
    // the ghosts and slides still going run on.
    if (!leadSame && visSame && same) patchLead(list0, chain0, lead0, lead1, M);
    else if (!visSame || !leadSame || !same) {
      M.move(old, () => {
        if (!visSame) patchVis(vis0, vis1, M);
        if (!leadSame) { lead0.forEach(c => c.remove()); for (const c of lead1) { if (c.classList.contains('sk-tnote')) list0.append(c); else list0.insertBefore(c, chain0); } }
        if (!same) chain0.replaceChildren(...rows, ...[...chain0.children].filter(ghost));
      }, c => c.dataset.id || 'tnote', { selector: '.sk-chain > .pa-row, .sk-tnote' });
      if (!leadSame) for (const c of lead1) if (!c.classList.contains('sk-tnote')) M.enter(c, { grow: false, dy: 0 });
    }
    for (const sel of ['.pa-detail', '.pa-ctx']) {
      const a = $(sel, old), b = $(sel, next);
      if (!a || !b || a.outerHTML === b.outerHTML) continue;
      const picked = a.dataset.id !== b.dataset.id;
      M.resize(a, () => { a.innerHTML = b.innerHTML; if (b.dataset.id) a.dataset.id = b.dataset.id; else delete a.dataset.id; }, { also: [] });
      if (picked) for (const c of a.children) M.enter(c, { grow: false, dy: 0 });
    }
  }
  // patchHead changes the head's words in place, each fading while it eases to its width (the
  // groups chip, the stack's state, its age); a head of another shape takes the new one at once
  function patchHead(a, b, M) {
    if (!a || !b || a.outerHTML === b.outerHTML) return;
    const ka = [...a.children], kb = [...b.children];
    const leaf = (c0, c1) => !c0.children.length && !c1.children.length;
    if (ka.length !== kb.length || ka.some((c, i) => c.tagName !== kb[i].tagName || !leaf(c, kb[i]) && c.outerHTML !== kb[i].outerHTML)) { a.replaceWith(b); return; }
    kb.forEach((c1, i) => {
      const c0 = ka[i];
      if (!leaf(c0, c1)) return;
      for (const n of c1.getAttributeNames()) c0.setAttribute(n, c1.getAttribute(n));
      for (const n of c0.getAttributeNames()) if (!c1.hasAttribute(n) && n !== 'data-mo' && n !== 'style') c0.removeAttribute(n);
      if (c0.textContent !== c1.textContent) { c0.setAttribute('data-mo', ''); M.text(c0, c1.textContent); }
    });
  }
  // pushedAgain draws the pushed detail again (narrow, medium): the same group's facts that changed
  // fade in, the view staying the same element (it keeps the keyboard); another group's (J / K) fade
  // in whole. The list under it takes the new draw at once: it is not shown.
  function pushedAgain(view0, view1, next, M) {
    if (view0.dataset.id !== view1.dataset.id) { pane.replaceChildren(next); M.enter($('.sk-pushed', view1), { grow: false, dy: 0 }); return; }
    const b0 = $('.sk-pushed', view0), b1 = $('.sk-pushed', view1), c0 = $('.pa-crumb', view0), c1 = $('.pa-crumb', view1);
    if (c0 && c1 && c0.outerHTML !== c1.outerHTML) c0.replaceWith(c1);
    if (b0 && b1 && b0.innerHTML !== b1.innerHTML) {
      const k0 = [...b0.children], k1 = [...b1.children];
      if (k0.length !== k1.length) { b0.replaceChildren(...k1); M.enter(b0, { grow: false, dy: 0 }); }
      else k1.forEach((c, i) => { if (k0[i].outerHTML !== c.outerHTML) { k0[i].replaceWith(c); M.enter(c, { grow: false, dy: 0 }); } });
    }
    const old = view0.parentElement;
    [...old.children].filter(c => c !== view0).forEach(c => c.remove());
    old.prepend(...[...next.children].filter(c => c !== view1));
  }
  // patchLead changes what is over the rail alone (a read's error, a note): one that comes opens its
  // height and fades in, one that goes closes its height as a ghost, the rows sliding with them; one
  // of the same kind that stays is the same element, easing to the height of its new words
  function patchLead(list0, chain0, lead0, lead1, M) {
    const pool = lead0.slice(), kept = lead1.map(c => { const i = pool.findIndex(o => o.className === c.className); return i < 0 ? null : pool.splice(i, 1)[0]; });
    for (const o of pool) M.leave(o, null, { dy: 0 });
    lead1.forEach((c, i) => {
      const o = kept[i], el = o || c;
      if (o && o.outerHTML !== c.outerHTML) M.resize(o, () => { for (const a of c.getAttributeNames()) o.setAttribute(a, c.getAttribute(a)); o.innerHTML = c.innerHTML; });
      if (c.classList.contains('sk-tnote')) list0.append(el); else list0.insertBefore(el, chain0);
      if (!o) M.enter(el, { dy: 0 });
    });
  }
  // patchVis puts the tally in: one that comes fades in, one that goes fades out as a still copy
  function patchVis(a, b, M) {
    const had = [...a.children].find(c => !c.classList.contains('mo-ghost')), now = b.firstElementChild;
    if (had && !now) M.dismiss(had, { dy: 0, drop: [] });
    [...a.children].filter(c => !c.classList.contains('mo-ghost')).forEach(c => c.remove());
    a.append(...b.children);
    if (now && !had) M.enter(now, { grow: false, dy: 0 });
  }
  // patchRow makes a kept row look as the new one: its class and state, its glyph cross-fading, its
  // words fading; a row of another shape takes the new one's content at once
  function patchRow(o, r, M) {
    if (o.outerHTML === r.outerHTML) return;
    for (const a of ['class', 'data-st', 'data-open']) if (r.hasAttribute(a)) o.setAttribute(a, r.getAttribute(a)); else o.removeAttribute(a);
    const b0 = o.querySelector(':scope > .tp-cr'), b1 = r.querySelector(':scope > .tp-cr');
    const kids = el => [...el.children].filter(c => !c.classList.contains('mo-copy')), shape = el => kids(el).map(c => c.className).join('|');
    if (!b0 || !b1 || shape(b0) !== shape(b1) || o.children.length !== r.children.length) { o.innerHTML = r.innerHTML; return; }
    for (const a of ['title', 'aria-expanded']) if (b1.hasAttribute(a)) b0.setAttribute(a, b1.getAttribute(a)); else b0.removeAttribute(a);
    const was = kids(b0);
    kids(b1).forEach((c1, i) => {
      const c0 = was[i];
      if (c0.outerHTML === c1.outerHTML) return;
      if (c1.classList.contains('pa-g')) { M.dismiss(c0, { dy: 0, drop: [] }); c0.replaceWith(c1); M.enter(c1, { grow: false, dy: 0 }); return; }
      // the words' tone goes with them: an attribute the new row has not is taken off
      for (const a of c0.getAttributeNames()) if (!c1.hasAttribute(a) && a !== 'data-mo' && a !== 'style') c0.removeAttribute(a);
      for (const a of c1.getAttributeNames()) c0.setAttribute(a, c1.getAttribute(a));
      if (c0.innerHTML === c1.innerHTML) return;
      if (c1.children.length || c0.children.length) { c0.innerHTML = c1.innerHTML; return; }
      c0.setAttribute('data-mo', '');
      M.text(c0, c1.textContent);
    });
  }

  // emptyHTML teaches how a stack comes: Break up changes, off with why where it does not take the
  // workspace.
  function emptyHTML(w) {
    const prs = prsOf(w);
    // a change that already has PRs is one piece for good: say so, teach nothing that cannot be done
    if (prs.length) {
      const merged = prs.every(p => p.merged || /^merged$/i.test(String(p.state || '')));
      return `<div class="tp-body">${P.empty({ title: `One piece, ${merged ? 'merged' : 'in review'}`, rows: [
        { icon: 'commit', text: `This ticket went up as ${prs.length === 1 ? 'one PR' : prs.length + ' PRs, one per repo'}, with no groups` },
        { icon: 'arrow', text: 'A change is broken into groups before its first PR' },
      ] })}</div>`;
    }
    return `<div class="tp-body">${P.empty({ title: 'One piece so far', rows: [
      { icon: 'commit', text: 'Break up changes splits this ticket into groups' },
      { icon: 'arrow', text: 'Each group gets its own branch and PR' },
      { icon: 'down', text: 'Groups stack: a PR builds on the one below' },
    ], action: breakUpBtn(w), foot: 'Worth it when a change is too big to review in one sitting.' })}</div>`;
  }

  function stackHTML(w, st, data, failed) {
    const groups = list(data.groups), rows = groups.map(g => U.rowState(g, details)), chain = U.chainOf(groups), hs = U.headState(groups, details);
    if (!st.err) lastGood = st.at;
    const head = P.head({ key: data.key || w.key, chip: `${groups.length} group${groups.length === 1 ? '' : 's'}`, status: hs.status, tone: hs.tone,
      right: P.age(lastGood ? P.when(lastGood) : '', { stale: !!st.err, tip: lastGood ? P.whenTip(lastGood) : '' }) });
    const notes = [data.error ? P.note(`GitHub: ${h(data.error)}`) : '', data.github === false ? P.note('GitHub is off: PRs are not read') : ''];
    const errs = [...new Set(groups.flatMap(g => list(g.prs)).map(p => details.get(p.url)).filter(d => d && d.error).map(d => d.error))];
    if (errs.length) notes.push(P.note(`PR details: ${h(errs[0])}`));
    const wide = cols(), at = wide && pick == null ? rowId(w) : openRow(w), picked = wide ? groups.find(g => g.id === at) : null, pi = picked ? groups.indexOf(picked) : -1;
    // a stack with no PR at all says so once, in the head: no bar of nothing, no word per row
    const tally = groups.some(g => list(g.prs).length) ? P.tally(U.tallyParts(rows)) : '';
    return head + `<div class="pa-body"><div class="pa-scale"><div class="pa-vis">${tally}</div>`
      + `<div class="pa-list tp-body">${checkStripHTML(w, data)}${failed}${notes.join('')}<div class="sk-chain" role="list" data-mo="">${spaceRowHTML(w, data, at === SPACE_ROW)}`
      + groups.map((g, i) => groupRowHTML(w, data, g, rows[i], chain[i], at === g.id)).join('')
      + '</div><p class="tnote sk-tnote">Click a group to show it: the workspace, its changes and its PRs follow.</p></div>'
      + `<div class="pa-detail sk-detail" tabindex="-1"${picked ? ` data-id="${h(picked.id)}"` : ''}>${picked ? P.sectionHead(`${picked.id} · ${U.titleOf(picked)}`) + detailHTML(w, data, picked, chain[pi]) : ''}</div>`
      + `<div class="pa-ctx sk-ctx">${picked ? ctxHTML(picked) : ''}</div></div></div>`;
  }

  /* TEMP until f22rounds: pa-drill. The pushed detail of a group, narrow and medium: the same DOM as
     CB.pane.stack's view (.pa-view under [data-pa-view]) with paneutil.crumb's back line, drawn from
     the pane's own state so a redraw keeps it. */
  function pushedHTML(w, data) {
    const id = pushedId(), groups = list(data.groups), i = groups.findIndex(g => g.id === id);
    if (i < 0) return '';
    const g = groups[i];
    return `<div class="pa-view sk-view" tabindex="-1" data-id="${h(g.id)}">${P.crumb({ back: 'Groups', name: `${g.id} · ${U.titleOf(g)}`, pos: `${i + 1} of ${groups.length}` })}`
      + `<div class="tp-body sk-pushed">${detailHTML(w, data, g, U.chainOf(groups)[i])}${ctxHTML(g)}</div></div>`;
  }

  // ctxHTML is a group's checks, the context of its detail: each PR's CI in words and the checks
  // failing, by name; '' with no PR read.
  function ctxHTML(g) {
    const lines = list(g.prs).map(p => ({ p, d: details.get(p.url) })).filter(x => x.d && x.d.row).map(({ p, d }) => {
      const ci = prsutil.prFacts(d.row).ci, st = ci.key === 'green' ? 'ok' : ci.key === 'red' ? 'fail' : ci.key === 'running' ? 'run' : 'open';
      return P.kv(h(`${p.repo}#${p.number}`), P.ck(st, ci.text || 'No checks') + ci.failing.map(c => ' ' + P.ck('fail', c.name)).join(''));
    });
    return lines.length ? P.sectionHead('Checks', lines.length) + lines.join('') : '';
  }

  // showBtn is Show, which reads "Here" on what the workspace shows already (w127d).
  const showBtn = on => (on ? P.btn('Here', { act: 'switch', disabled: true, tip: HERE_TIP }) : P.btn('Show', { act: 'switch', key: '↵' }));

  // spaceRowHTML is the ticket's own space, first on the rail.
  function spaceRowHTML(w, data, open) {
    const on = !w.group, base = (list(data.groups).flatMap(g => list(g.prs)).find(p => p && p.base && !list(data.groups).some(g => g.branch === p.base)) || {}).base || 'main';
    const detail = P.kv('Folder', h(tilde(data.parent)), { mono: true, clip: 'path' })
      + `<div class="tp-btns">${showBtn(on)}${breakUpBtn(w)}</div>`;
    return P.row({ id: SPACE_ROW, st: 'none', glyph: `<i class="pa-g sk-home" data-st="none">${ICON.home}</i>`, text: 'The ticket\'s space', ev: `<span class="sk-mono">${h(on ? `here · ${base}` : base)}</span>`,
      open, detail, cls: `sk-row${on ? ' sk-here' : ''}`, tip: tilde(data.parent) });
  }

  // groupRowHTML is a group's row: its state's glyph, its id and name, its PR and state in words
  // ("here" first on the group shown); open, its branch, what it builds on, its local state, its PRs,
  // its size and its actions.
  function groupRowHTML(w, data, g, r, link, open) {
    const on = w.group === g.id, c = list(g.prs).length ? null : checkFor(w, g);
    let st = r.st, ev = h(U.evText(g, details, { here: on })), evTone = r.kind === 'run' ? 'run' : r.kind === 'fail' ? 'fail' : r.st === 'you' ? 'you' : '';
    // a group with no PR yet carries its build check's result: a pass in the ordinary grey with a
    // tick (passing is no news), a failure the app's failing red, the rest quiet words
    if (c) {
      const fails = c.state === 'fail' && !c.stale, passes = c.state === 'pass' && !c.stale, running = c.repos.find(x => x.state === 'run' && x.since);
      st = fails ? 'fail' : st;
      evTone = fails ? 'fail' : '';
      ev = `${on ? 'here · ' : ''}${passes ? P.ic('check', 11, 'sk-builds') : ''}${h(U.checkWords(c))}${running ? ` · <span class="sk-since" data-since="${running.since}">${wtutil.elapsed(Date.now() - running.since)}</span>` : ''}`;
    }
    return P.row({ id: g.id, st, label: g.id, text: U.titleOf(g), ev, evTone,
      cls: `sk-row${on ? ' sk-here' : ''}${open ? ' sel' : ''}`, tip: [U.titleOf(g), g.branch, tilde(g.path)].filter(Boolean).join('\n') });
  }

  // detailHTML is a group's facts: its branch, what it builds on, its local state, its PRs, its size
  // and its actions. The stack's data names no files, so none are listed.
  function detailHTML(w, data, g, link) {
    const on = w.group === g.id, prs = U.prWords(g, details), size = U.sizeOf(g, details), c = checkFor(w, g);
    const failing = !!c && !c.live && !c.stale && c.state === 'fail', redo = !!c && !c.live && (c.stale || c.state !== 'pass');
    const out = c && c.repos.find(x => x.output && (x.state === 'fail' || x.state === 'base')) || (c && c.repos.find(x => x.output));
    return (g.branch ? P.kv('Branch', h(g.branch), { mono: true, action: P.iconBtn('copy', { act: 'copy', tip: `Copy ${g.branch}`, size: 12 }) }) : P.kv('Branch', 'its repos are on different branches'))
      + P.kv('Based on', h(U.basedOn(g, link, data.groups)))
      + (g.keyHint ? P.kv('Ticket', `${h(g.keyHint)} <span class="pa-q">named by the branch</span>`) : '')
      + P.kv('Local', h(U.localWords(g)))
      + prs.map((p, i) => P.kv(i ? '' : 'PR', h(p.text), { action: `<a class="pa-ib" href="${h(p.url)}" target="_blank" rel="noopener noreferrer" title="Open on GitHub" aria-label="Open on GitHub">${P.ic('ext', 12)}</a>` })).join('')
      + (size.known ? P.kv('Size', P.diff(size.added, size.removed, { width: 46 })) : '')
      + checkHTML(w, data, g)
      + (c ? checkBtns(c, failing, redo, out) : '')
      + `<div class="tp-btns">${showBtn(on)}${P.btn('Open PRs', { act: 'prs', disabled: !prs.length, tip: prs.length ? '' : 'No PRs for this group yet' })}${P.btn('Split off…', { act: 'split' })}</div>`;
  }

  // checkBtns are a checked group's: Move a change (coming), Open output and Re-run, each standing,
  // off with why where it does not apply; Re-run reads "Checking…" or "Builds" (w127d).
  function checkBtns(c, failing, redo, out) {
    const moveWhy = failing ? 'Coming soon: opens Break up changes on the plan these groups were made from, to move a change and replace them'
      : c.live ? 'Checking now' : c.stale ? 'Checked before the last commit: re-run it first' : c.state === 'pass' ? 'The group builds' : 'Only a group that does not build has a change to move';
    const rerun = redo ? P.btn('Re-run', { act: 'check-rerun', tip: 'Check that this group builds again' })
      : P.btn(c.live ? 'Checking…' : 'Builds', { act: 'check-rerun', disabled: true, tip: c.live ? 'Checking now' : 'It builds' });
    return `<div class="tp-btns sk-check-btns">${P.btn('Move a change…', { act: 'check-move', disabled: true, tip: moveWhy })}`
      + `${P.btn('Open output', { act: 'check-out', disabled: !out, tip: out ? `The command, its exit and its whole output, of ${out.repo}` : 'No check output yet' })}${rerun}</div>`;
  }

  // ---- the build check (stackcheck.go): after Create, Workbench checks that each new group builds,
  // as a job whose steps stream as the suggestion's do (GET /api/stacks/check/events); its progress is
  // the one-line strip Break Up's suggestion has, at the top of the list, and each group's row and
  // detail carry its own result. Stop posts the cancel; Re-run checks a group again; Open output
  // shows a result's whole output. A result reads "builds", never "works".

  const runs = new Map();      // parent path → the check followed: {job, parent, mode, units, state, t0, t1, ms, ctrl, dropped, seen}
  const stripOpen = new Map(); // parent path → whether the strip shows its steps
  const CHECK_GIVE_UP = 5;
  // WAIT is the strip's loading indicator: Break Up's, its one place
  const wait = () => (CB.breakup && CB.breakup.wait) || '';

  // liveRun is the check whose results stand for parent's stack: the one running, or the one just
  // over until the stack is read again with the results it kept.
  const liveRun = parent => { const run = runs.get(parent); return run && (run.state === 'running' || (stackOf(parent).from || 0) < run.t1) ? run : null; };
  // checkFor is a group's results: the check's that stands for a group it checks, else those kept.
  const checkFor = (w, g) => U.checkOf(g, w ? liveRun(w.parent) : null);

  // checkHTML is a group's results in its detail: a line per repo, the error lines of one that does
  // not build, the hint (only ever which groups pass) and the files a command left behind.
  function checkHTML(w, data, g) {
    const c = checkFor(w, g);
    if (!c) return '';
    const groups = list(data.groups), hint = c.live ? '' : U.checkHint(groups, groups.indexOf(g), x => checkFor(w, x));
    return (c.stale ? P.kv('Build', 'checked before the last commit') : '')
      + c.repos.map((r, i) => P.kv(i || c.stale ? '' : 'Build', h(U.checkLine(r)))).join('')
      + c.repos.filter(r => (r.state === 'fail' || r.state === 'base') && r.tail).map(r => `<pre class="sk-check-out" aria-label="${h(r.repo)}: the command's last lines">${h(r.tail)}</pre>`).join('')
      + (hint ? `<div class="sk-check-hint">${h(hint)}</div>` : '')
      + c.repos.filter(r => list(r.left).length).map(r => P.kv('Left behind', h(`${r.repo}: ${r.left.join(', ')}`))).join('');
  }

  // checkStripHTML is the strip: running, "Checking that each group builds · G13 web" with Stop;
  // over, how the stack's groups stand, the last run's results over those kept ("All 3 groups build ·
  // 1m 48s", "1 of 3 groups does not build"); open, a line per group and repo. '' with no result.
  function checkStripHTML(w, data) {
    const run = runs.get(w.parent), now = liveRun(w.parent), groups = list(data.groups), live = !!run && run.state === 'running';
    // the run's groups while it stands, else every group's results kept, one checked before its last
    // commit as one stale step
    const kept = g => { const rs = list(g.check && g.check.repos); return !rs.length ? [] : g.check.stale ? [{ group: g.id, repo: rs.map(r => r.repo).join(', '), state: 'stale' }] : rs.map(r => ({ ...r, group: g.id })); };
    const units = now ? now.units : groups.flatMap(kept);
    if (!units.length && !live) return '';
    const ids = [...new Set(units.map(u => u.group))];
    const stale = units.some(u => u.state === 'stale'), stateOf = id => { const us = units.filter(u => u.group === id); return us.some(u => u.state === 'stale') ? 'stale' : U.checkState(us); };
    const sum = U.checkSummary(ids.map(stateOf), { ms: run && !live && !stale ? run.ms : 0, stopped: !!run && run.state === 'stopped' && !stale });
    const at = units.filter(u => u.state === 'run').map(u => `${u.group} ${u.repo}`);
    const line = live ? ['Checking that each group builds', ...(at.length ? [at.join(', ')] : [])].join(' · ') : run && run.state === 'lost' ? 'Lost touch with the build check: read the stack again for its results' : sum.line;
    const state = live ? 'running' : sum.failing ? 'failed' : 'done', open = !!stripOpen.get(w.parent);
    const icon = live ? wait() : sum.failing ? ICON.bang : !run || run.state === 'done' ? (units.every(u => u.state === 'pass') ? ICON.tick : '') : '';
    const steps = units.map(u => {
      const st = { run: 'now', pass: 'done', fail: 'failed', wait: 'todo' }[u.state] || 'stopped';
      return `<li class="bk-step" data-st="${st}"><span class="bk-step-mark" aria-hidden="true">${{ now: wait(), done: ICON.tick, failed: ICON.bang }[st] || ''}</span><span>${h(`${u.group} ${u.repo} · ${U.repoWords(u)}`)}</span></li>`;
    }).join('');
    return `<div class="bk-prog sk-check" data-state="${state}"><div class="bk-prog-line">`
      + `<button type="button" class="bk-prog-toggle" data-pa="check-fold" aria-expanded="${open}" aria-controls="skCheckBody" title="${open ? 'Hide' : 'Show'} each group's check">`
      + `<span class="bk-prog-icon" aria-hidden="true">${icon}</span><span class="bk-prog-now" aria-live="polite">${h(line)}</span>`
      + `<span class="bk-prog-time">${live ? wtutil.elapsed(Date.now() - run.t0) : ''}</span><span class="bk-prog-chev" aria-hidden="true">${ICON.down}</span></button>`
      + `${live ? '<button type="button" class="bk-prog-stop" data-pa="check-stop" title="Stop the check: the results so far stay">Stop</button>' : '<button type="button" class="bk-prog-stop" data-pa="check-stop" disabled title="No build check running">Not running</button>'}</div>`
      + `<div class="bk-prog-body" id="skCheckBody"${open ? '' : ' hidden'}><ol class="bk-prog-steps">${steps}</ol></div></div>`;
  }

  // followCheck follows the check job of parent's stack, once; the one followed before is dropped.
  function followCheck(parent, job) {
    const was = runs.get(parent);
    if (was && was.job === job) return;
    if (was) dropRun(was);
    const run = { job, parent, mode: '', units: [], state: 'running', t0: Date.now(), t1: 0, ms: 0, ctrl: null, dropped: false, seen: 0 };
    runs.set(parent, run);
    tick();
    readRun(run);
  }

  function dropRun(run) {
    run.dropped = true;
    if (run.ctrl) run.ctrl.abort();
  }

  // readRun reads a check's events until done, as Break Up reads a suggestion's: the server replays a
  // job's events to every reader, so after a dropped connection it reads from the start again and
  // skips what it handled; a job the server no longer knows ends lost.
  async function readRun(run) {
    let attempts = 0;
    while (run.state === 'running' && !run.dropped) {
      const ctrl = run.ctrl = new AbortController();
      let res = null;
      try { res = await fetch('/api/stacks/check/events?' + new URLSearchParams({ job: run.job }), { signal: ctrl.signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } }); } catch { /* down, or dropped */ }
      if (run.dropped) return;
      if (res && res.status === 401) { location.href = '/login.html' + location.hash; return; }
      if (res && (res.status === 404 || res.status === 204)) { endRun(run, 'lost', 0); return; }
      if (res && res.ok && res.body) {
        const feed = wtutil.sseParser(), fresh = wtutil.replayFilter(run), reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        try {
          while (run.state === 'running' && !run.dropped) {
            const { value, done } = await reader.read();
            if (done) break;
            for (const msg of feed(value)) {
              if (!fresh()) continue;
              attempts = 0;
              const ev = wtutil.parseEvent(msg);
              if (ev) heardRun(run, ev);
            }
          }
        } catch { /* dropped or aborted */ }
        if (run.state !== 'running') ctrl.abort();
      }
      if (run.state !== 'running' || run.dropped) return;
      if (attempts >= CHECK_GIVE_UP) { endRun(run, 'lost', 0); return; }
      await new Promise(r => setTimeout(r, dashutil.backoff(attempts++)));
    }
  }

  // heardRun takes one of the check's events: the plan (its groups and repos), a step (a command
  // starts or ends), or done.
  function heardRun(run, ev) {
    const d = ev.data || {};
    if (ev.type === 'plan') {
      run.mode = String(d.mode || '');
      run.units = list(d.units).map(u => ({ group: String(u.group || ''), repo: String(u.repo || ''), cmd: String(u.cmd || ''), reason: String(u.reason || ''), state: 'wait' }));
    } else if (ev.type === 'step') {
      let u = run.units.find(x => x.group === d.group && x.repo === d.repo);
      if (!u) run.units.push(u = { group: String(d.group || ''), repo: String(d.repo || '') });
      Object.assign(u, d, d.state === 'run' ? { since: Date.now() } : {});
    } else if (ev.type === 'done') { endRun(run, d.stopped ? 'stopped' : 'done', +d.ms || 0); return; }
    if (shown()) render();
  }

  // endRun ends a check followed: its results are read again with the stack, by a read asked
  // after it ended.
  function endRun(run, state, ms) {
    if (run.state !== 'running') return;
    run.state = state;
    run.t1 = Date.now();
    run.ms = ms;
    Promise.resolve(stackOf(run.parent).ask).then(() => load(run.parent, true));
    if (shown()) render();
  }

  // tick moves the running check's clocks on, once a second, without drawing the pane again.
  let ticker = 0;
  function tick() {
    if (ticker) return;
    ticker = setInterval(() => {
      const w = here(), run = w && runs.get(w.parent);
      if (![...runs.values()].some(r => r.state === 'running')) { clearInterval(ticker); ticker = 0; return; }
      if (!run || run.state !== 'running' || !shown()) return;
      const t = $('.sk-check .bk-prog-time', pane);
      if (t) t.textContent = wtutil.elapsed(Date.now() - run.t0);
      for (const el of pane.querySelectorAll('.sk-since[data-since]')) el.textContent = wtutil.elapsed(Date.now() - +el.dataset.since);
    }, 1000);
  }

  // stopCheck asks the server to stop the check running: its steps say how each group ends.
  function stopCheck() {
    const w = here(), run = w && runs.get(w.parent);
    if (run && run.state === 'running') request('stacks/check/cancel', { job: run.job });
  }

  // rerun checks the group id again; a check of the stack running already is followed instead.
  async function rerun(id) {
    const w = here(), d = w && stackOf(w.parent).data;
    if (!d) return;
    const r = await request('stacks/check', { root: d.root, groups: [id] }), job = r.json && r.json.job;
    if (!job) { CB.notify.fail({ text: `Cannot check ${id}: ${said(r)}` }); return; }
    if (r.status === 409) toast('The stack is being checked already: following that check');
    followCheck(w.parent, job);
    if (shown()) render();
  }

  // openOutput opens a group's whole output, of the repo that failed first, in a tab of its own.
  function openOutput(id) {
    const w = here(), d = w && stackOf(w.parent).data, g = groupOf(id), c = g && checkFor(w, g);
    const r = c && (c.repos.find(x => x.output && (x.state === 'fail' || x.state === 'base')) || c.repos.find(x => x.output));
    if (r) window.open('/api/stacks/check/output?' + new URLSearchParams({ root: d.root, group: id, repo: r.repo }), '_blank', 'noopener');
  }

  // ---- actions

  const groupOf = id => { const w = here(), d = w && stackOf(w.parent).data; return d ? list(d.groups).find(g => g.id === id) || null : null; };
  const groupId = id => (id === SPACE_ROW ? '' : id);

  // switchTo shows a group of the stack ('' for the ticket's own space) in the workspace.
  function switchTo(id) {
    const w = here();
    if (!w || w.group === id) return;
    if (!has(CB.ws, 'setStack')) { toast('Switching stacks needs a newer Workbench page'); return; }
    CB.ws.setStack(id);
  }

  // openPRs shows a group, then its PRs tab once that offers itself.
  function openPRs(id) {
    switchTo(id);
    const t0 = Date.now();
    const go = () => {
      const w = here(), T = CB.rpTabs.prs, ready = w && w.group === id && (!T || !has(T, 'offered') || T.offered());
      if (!ready && Date.now() - t0 < TOOL_WAIT) { setTimeout(go, 100); return; }
      CB.rp.show('prs', 'api');
    };
    go();
  }

  const refresh = () => { const w = here(); if (w) { details.clear(); load(w.parent, true); } };

  // act runs an action of a row: its buttons and its ⋯ share them.
  function act(name, id) {
    const w = here();
    if (name === 'refresh') refresh();
    else if (name === 'breakup' && w) breakUp(w);
    else if (name === 'switch') switchTo(groupId(id));
    else if (name === 'prs') openPRs(id);
    else if (name === 'copy') { const g = groupOf(id); if (g && g.branch) copy(g.branch, 'branch'); }
    else if (name === 'split') splitDialog(id);
    else if (name === 'check-stop') stopCheck();
    else if (name === 'check-fold' && w) { stripOpen.set(w.parent, !stripOpen.get(w.parent)); render(); }
    else if (name === 'check-rerun') rerun(id);
    else if (name === 'check-out') openOutput(id);
  }

  // rowMenu is a row's menu, the right click's and the menu key's: what its open row's buttons do.
  function rowMenu(el) {
    const w = here(), id = el.dataset.id, g = id === SPACE_ROW ? null : groupOf(id);
    if (!w || (id !== SPACE_ROW && !g)) return [];
    // the rows stand whatever the state: off, with why as their second line (w127d)
    const item = (label, name, title = '', off = '') => ({ html: `<span class="mcheck"></span><span>${h(label)}</span>`, title, ...(off ? { desc: off, disabled: true, action() {} } : { action: () => act(name, id) }) });
    const on = w.group === groupId(id), why = breakUpWhy(w);
    if (!g) return [item('Show', 'switch', 'Show the ticket\'s own space', on ? HERE_TIP : ''), ...(why == null ? [] : [item('Break up changes…', 'breakup', '', why)])];
    return [item('Show', 'switch', 'Show this group in the workspace', on ? HERE_TIP : ''), item('Open PRs', 'prs', 'Show this group and its PRs tab', list(g.prs).length ? '' : 'No PRs for this group yet'),
      item('Copy branch', 'copy', g.branch || '', g.branch ? '' : 'Its repos are on different branches'), item('Check it builds again', 'check-rerun', 'Run the build check of this group again', checkFor(w, g) ? '' : 'It has no build check'),
      'sep', item('Split off…', 'split', 'Move this group into a workspace and ticket of its own')];
  }

  // A click or Enter on a row shows its group (or the ticket's own space) in the workspace at once, and
  // opens its detail: narrow and medium it is pushed (Esc or ‹ goes back); short and wide it shows in
  // the column beside, J / K making it follow without switching. The detail stays as the workspace
  // and the projects refresh: only Back, another row or the group going away closes it.
  const focusRow = id => { const r = pane.querySelector(`.pa-row[data-id="${CSS.escape(id)}"] .tp-cr`); if (r) r.focus({ preventScroll: true }); };
  const back = () => { const id = pushedId(); if (!id) return false; pick = null; render(); focusRow(id); return true; };
  const stepPushed = dir => { const w = here(), d = w && stackOf(w.parent).data, gs = list(d && d.groups), i = gs.findIndex(g => g.id === pushedId()), to = gs[i + dir]; if (to) { pick = to.id; wantFocus = true; render(); } };
  CB.pane.rows(pane, {
    row: '.sk-row',
    skip: e => !!(e.target.closest && e.target.closest('.pa-view')),
    open: (el, e) => {
      const w = here(), id = el.dataset.id;
      if (!w) return;
      const on = w.group === groupId(id);
      if (on && openRow(w) === id && id === SPACE_ROW) pick = null; // the space's own row folds again
      else pick = id;
      wantFocus = !cols() && id !== SPACE_ROW;
      render();
      if (!wantFocus && !pushedId()) focusRow(id);
      if (!on) switchTo(groupId(id));
    },
    select: el => { if (!cols() || el.dataset.id === SPACE_ROW || pick === el.dataset.id) return; pick = el.dataset.id; render(); focusRow(pick); },
    close: () => {
      const w = here();
      if (!w) return false;
      if (cols()) { const d = $('.pa-detail', pane); if (d && d.contains(document.activeElement)) { focusRow(d.dataset.id); return true; } return false; }
      if (openRow(w) !== SPACE_ROW || pick === undefined && w.group) return false;
      pick = null; render(); focusRow(SPACE_ROW); return true;
    },
    action: el => { switchTo(groupId(el.dataset.id)); },
    menu: rowMenu,
  });
  pane.addEventListener('keydown', e => {
    const view = e.target.closest && e.target.closest('.pa-view, .pa-detail');
    if (!view || e.defaultPrevented || e.altKey) return;
    if (e.key === 'Escape' && view.matches('.pa-view')) { e.preventDefault(); e.stopPropagation(); back(); }
    else if (e.key === 'Enter' && !e.target.closest('button, a') && view.dataset.id) { e.preventDefault(); switchTo(view.dataset.id); }
    else if (view.matches('.pa-view') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); stepPushed(e.key === 'ArrowRight' ? 1 : -1); }
  });
  pane.addEventListener('click', e => {
    const b = e.target.closest('button[data-pa]:not([data-pa="row"])');
    if (!b || b.disabled) return;
    if (b.closest('.pa-crumb')) { if (b.dataset.pa === 'back') back(); else stepPushed(b.dataset.pa === 'next' ? 1 : -1); return; }
    const host = b.closest('.pa-row, .pa-view, .pa-detail');
    act(b.dataset.pa, host ? host.dataset.id || '' : '');
  });

  // the collapsed line (pa-scale): "3 groups · 2 PRs open"
  if (CB.pane.summary) CB.pane.summary(TAB, () => { const w = here(), d = w && stackOf(w.parent).data; return d ? U.summaryLine(list(d.groups), details) : ''; });

  // Refresh is in the slot head's ⋯, above the layout's items: no pane refreshes on a key.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu(TAB, (at, layout) => {
    const w = here();
    if (!w) return false;
    showMenu(at, [{ html: '<span class="mcheck"></span><span>Refresh</span>', title: 'Read the stack and its PRs again', action: refresh },
      ...(canBreakUp(w) ? [{ html: '<span class="mcheck"></span><span>Break up changes…</span>', title: 'Split the ticket\'s own space\'s changes into more pieces of the stack', action: () => breakUp(w) }] : []), 'sep', ...layout]);
    return true;
  });

  // breakUp opens Break Up Changes for the ticket's own space, shown first when a group is.
  function breakUp(w) {
    if (w.group) switchTo('');
    CB.breakup.open(w.parent);
  }

  // ---- Split Off

  // resultOf is a job record's result: a split's answer as POST /api/stacks/split gave it before it
  // was a job
  const resultOf = r => (r && r.job && r.job.result && typeof r.job.result === 'object' ? r.job.result : {});

  // openSplit is a split's Open: the new workspace, its way back leading to the one it was split from
  function openSplit(o) {
    const cameFrom = has(CB.ws, 'current') ? CB.ws.current() : '';
    if (cameFrom && o.path && CB.shell && CB.shell.tabs && has(CB.shell.tabs, 'openedFrom')) CB.shell.tabs.openedFrom(cameFrom, o.path);
    if (has(CB.ws, 'openTicket') && o.key) CB.ws.openTicket(o.key, o.path || undefined);
  }

  // afterSplit reads again what a split that ended changed, its dialog open or not: the projects and
  // its stack, this tab back on the ticket's space if it showed the group. What it could not finish
  // after the move is its record's also (stacksplitjob.go splitCaveat), on its own row and dialog.
  // Nothing opens by itself (bg-work 3.1).
  async function afterSplit(r) {
    const o = U.splitOutcome({ ok: r.state === 'done', status: r.state === 'done' ? 200 : 502, json: resultOf(r) });
    if (r.state !== 'done' && !o.moved.length) return;
    const w = here(), parent = w && stackOf(w.parent) ? w.parent : '';
    if (r.state === 'done' && w && w.group && r.place && r.place.ref === `${w.parent}-stack/${w.group}` && has(CB.ws, 'setStack')) CB.ws.setStack('');
    if (typeof loadProjects === 'function') await loadProjects().catch(() => {});
    for (const [p, st] of stacks) if (st) { st.at = 0; if (p === parent || st.data) load(p, true); }
  }
  document.addEventListener('cb:activity', e => {
    for (const r of (e.detail && e.detail.ended) || []) if (r && r.kind === 'job' && r.job && r.job.name === 'stack.split') afterSplit(r);
  });

  // splitDialog asks where a group of the stack splits off to and splits it (POST /api/stacks/split):
  // an existing ticket (the ledger's and Jira's, the branch's other key suggested), a new Jira issue
  // in the parent's project (created by the server first) or a new no-ticket item, its key suggested
  // from the parent's and the group's name. A 409 for sessions or runs inside the group offers End
  // them and split (force). Once split, this tab goes back to the ticket's space if it showed the
  // group, the projects are read again and the new workspace opens.
  async function splitDialog(id) {
    const w = here(), st = w && stackOf(w.parent);
    if (!w) return;
    if (st && !st.data) await load(w.parent);
    const data = st && st.data, g = data && list(data.groups).find(x => x.id === id);
    if (!g) { toast(st && st.err ? `Cannot read the stack: ${st.err}` : `No group ${id} in this stack`, 4000); return; }
    document.querySelector('.modal.sk-split')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const tickets = list(has(CB.dash, 'data') && CB.dash.data() && CB.dash.data().tickets);
    const firstTitle = U.titleOf(g) === g.name || U.titleOf(g) === g.id ? '' : U.titleOf(g);
    // New Jira issue is offered only where Jira is on: what is off is not shown
    const sides = [['link', 'Existing ticket', 'Record the group under a ticket you already have'], ...(jiraOn() ? [['jira', 'New Jira issue', 'Create an issue in Jira, then record the group under it']] : []),
      ['nt', 'No ticket', 'Record the group under a new item with no Jira issue']];
    let mode = g.keyHint ? 'link' : 'nt', busy = false, force = false, picked = g.keyHint ? { key: g.keyHint, title: (tickets.find(t => t.key === g.keyHint) || {}).title || '' } : null;
    let jira = null, jiraSeq = 0, jiraTimer = 0;
    let jiraOff = ''; // the server's 503 for New Jira issue: the side goes, its reason shown once as the error
    const m = document.createElement('div');
    m.className = 'modal dash-new sk-split';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'skSplitHead');
    m.innerHTML = `<div class="form"><h2 id="skSplitHead">Split off ${h(g.id)}</h2>
      <div class="dc-title">${h(U.titleOf(g))} · ${h(list(g.repos).map(r => r.repo).join(', '))} · from ${h(data.key)}'s stack</div>
      <div class="sk-io"><div class="dn-mode" role="radiogroup" aria-label="What the group splits off to">${sides.map(([s, label, tip]) => `<button type="button" role="radio" data-mode="${s}" title="${h(tip)}">${label}</button>`).join('')}</div>
      <div class="dn-part" data-part="link">
        <label for="skFind">Ticket</label><input id="skFind" class="sk-find" spellcheck="false" autocomplete="off" placeholder="Search your tickets${jiraOn() ? ' and Jira' : ''}, or type a key">
        <div class="sk-hits" role="listbox" aria-label="Tickets found"></div>
      </div>
      <div class="dn-part" data-part="jira">
        <div class="dn-row"><div class="dn-field"><label for="skProj">Project</label><input id="skProj" class="sk-proj" spellcheck="false" autocomplete="off" placeholder="ACME"></div>
        <div class="dn-field"><label for="skSum">Summary</label><input id="skSum" class="sk-sum" autocomplete="off" maxlength="255" placeholder="What the group's work is"></div></div>
      </div>
      <div class="dn-part" data-part="nt">
        <div class="dn-row"><div class="dn-field"><label for="skKey">Key</label><input id="skKey" class="sk-key" spellcheck="false" autocomplete="off"></div>
        <div class="dn-field"><label for="skTitle">Title</label><input id="skTitle" class="sk-title-in" autocomplete="off" placeholder="What the group's work is"></div></div>
      </div>
      <div class="dn-hint sk-plan"></div>
      <div class="as-status hidden" aria-live="polite">${SPIN}<span class="sk-status-text"></span></div>
      <div class="err" role="alert"></div></div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">Split off</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [find, hits, proj, sum, key, title, plan, status, err, ok] = ['.sk-find', '.sk-hits', '.sk-proj', '.sk-sum', '.sk-key', '.sk-title-in', '.sk-plan', '.as-status', '.err', '.ok'].map(s => $(s, m));
    const modes = $('.dn-mode', m);
    proj.value = U.projectOf(data.key);
    sum.value = firstTitle;
    key.value = U.suggestKey(data.key, g.name, g.id);
    title.value = firstTitle;
    find.value = g.keyHint || '';

    const close = () => {
      clearTimeout(jiraTimer);
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const dismiss = () => { if (!busy) close(); };
    const say = text => { status.classList.toggle('hidden', !text); $('.sk-status-text', status).textContent = text || ''; };
    const target = () => (mode === 'link' ? { mode, key: picked ? picked.key : wbutil.ticketKey(find.value), title: picked ? picked.title : '' }
      : mode === 'jira' ? { mode, project: proj.value, summary: sum.value, description: `Split off from ${data.key}'s stack ${g.id}${g.branch ? ` (branch ${g.branch})` : ''}.` }
      : { mode, key: key.value, title: title.value });

    // update shows the side picked, the tickets found and what Split Off will do.
    function update() {
      for (const b of modes.children) {
        const on = b.dataset.mode === mode;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
        b.classList.toggle('hidden', b.dataset.mode === 'jira' && !!jiraOff);
        b.title = sides.find(s => s[0] === b.dataset.mode)[2];
      }
      for (const p of m.querySelectorAll('.dn-part')) p.classList.toggle('hidden', p.dataset.part !== mode);
      if (mode === 'link') drawHits();
      const t = target(), why = U.splitCheck(t), p = U.splitPlan(g, data.parent, mode === 'jira' ? '' : t.key.trim());
      plan.textContent = mode === 'jira' && !why ? `Creates a ${U.SPLIT_TYPE} in ${t.project.trim()} in Jira. ${p.text}` : p.text;
      ok.disabled = busy || !!why;
      ok.title = why;
      ok.textContent = force ? 'End them and split' : mode === 'jira' ? 'Create and split off' : 'Split off';
      ok.classList.toggle('danger', force);
      ok.classList.toggle('primary', !force);
    }

    // drawHits lists the tickets the search finds: the ledger's, then Jira's, the one picked marked.
    function drawHits() {
      const q = find.value.trim(), typed = wbutil.ticketKey(q);
      const mine = U.ticketMatches(tickets, q, { exclude: data.key, hint: g.keyHint });
      const seen = new Set(mine.map(t => t.key));
      const rows = mine.map(t => ({ key: t.key, title: t.title || '', where: 'your board' }))
        .concat(list(jira && jira.q === dashutil.jiraQuery(q) ? jira.issues : []).filter(i => !seen.has(i.key) && i.key !== data.key).map(i => ({ key: i.key, title: i.summary || '', where: 'Jira' })));
      if (typed && typed !== data.key && !rows.some(r => r.key === typed)) rows.unshift({ key: typed, title: '', where: 'typed' });
      if (picked && !rows.some(r => r.key === picked.key)) picked = null;
      if (!picked && rows.length === 1) picked = rows[0];
      const searching = jira && jira.busy ? `<div class="sk-hit-note">${SPIN}Searching Jira…</div>` : jira && jira.error ? `<div class="sk-hit-note sk-err">Cannot search Jira: ${h(jira.error)}</div>` : '';
      hits.innerHTML = rows.map(r => `<div class="sk-hit${picked && picked.key === r.key ? ' sel' : ''}" role="option" aria-selected="${!!(picked && picked.key === r.key)}" data-key="${h(r.key)}" data-title="${h(r.title)}">` +
        `<span class="sk-hit-key">${h(r.key)}</span><span class="sk-hit-title">${h(r.title)}</span><span class="sk-hit-where">${r.key === g.keyHint ? 'branch names it' : h(r.where)}</span></div>`).join('') + searching ||
        `<div class="sk-hit-note">${q ? 'No ticket found' : 'Type a key or words of a title'}</div>`;
    }

    // searchJira asks Jira for the words typed, once typing pauses (dashutil.jiraQuery); an answer to
    // words typed over is dropped.
    function searchJira() {
      clearTimeout(jiraTimer);
      const q = dashutil.jiraQuery(find.value);
      if (!jiraOn() || !q || (jira && jira.q === q)) { if (!q) jira = null; return; }
      jiraTimer = setTimeout(async () => {
        const mine = ++jiraSeq;
        jira = { q, busy: true, issues: [], error: '' };
        drawHits();
        const found = dashutil.searchOutcome(await request('jira/search?' + new URLSearchParams({ q })));
        if (mine !== jiraSeq || !m.isConnected) return;
        jira = { q, busy: false, ...found };
        update();
      }, SEARCH_WAIT);
    }

    // split sends the split. A refusal stays in the form (a Jira issue created on the way stays the
    // target of the next press); a split that checks out is a job (stack.split), and the dialog becomes
    // its view (CB.jobs.watch, bg-work 3.1): its line, Run in background, then how it ended with Open
    // workspace, or Try again. What a split changes is read again once it ends (afterSplit).
    async function split() {
      const t = target();
      if (busy || U.splitCheck(t)) return;
      busy = true;
      // pressed, it holds the top it stands at (modal.js keepTop): neither its Checking… line nor the
      // job's view that follows moves it
      m.setAttribute('data-wm-keep-top', '');
      err.textContent = '';
      update();
      say(mode === 'jira' ? `Creating the issue in ${t.project.trim()}…` : `Checking ${g.id}…`);
      const r = await request('stacks/split', U.splitBody(data.parent, g.id, { ...t, force }));
      busy = false;
      say('');
      const job = r.status === 202 && r.json && r.json.job;
      if (job && CB.jobs) {
        CB.jobs.started(job);
        const body = document.createElement('div');
        $('.sk-io', m).replaceWith(body);
        CB.jobs.watch(m, job, { close, body, base: `Split off ${g.id}`, open: rec => openSplit(U.splitOutcome({ ok: true, json: resultOf(rec) })) });
        return;
      }
      const o = U.splitOutcome(r);
      const was = mode, created = mode === 'jira' && o.created && o.key ? o.key : '';
      if (created) { mode = 'link'; picked = { key: created, title: t.summary }; find.value = created; }
      if (mode === 'jira' && o.jiraOff) { jiraOff = o.error; mode = g.keyHint ? 'link' : 'nt'; }
      force = o.busy.length > 0;
      err.textContent = force ? `Still in use: ${o.busy.join(', ')}. End them and split?` : mode !== was && jiraOff ? `New Jira issue is off: ${jiraOff}` : U.failText(o, was);
      update();
    }

    back.onclick = dismiss;
    $('.cancel', m).onclick = dismiss;
    ok.onclick = split;
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT' && !ok.disabled) { e.preventDefault(); split(); }
    });
    modes.addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (!b || b.disabled || b.dataset.mode === mode || busy) return;
      mode = b.dataset.mode;
      force = false;
      err.textContent = '';
      update();
      ({ link: find, jira: sum, nt: key })[mode].focus();
    });
    modes.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || busy) return;
      e.preventDefault();
      const ids = sides.map(s => s[0]).filter(s => s !== 'jira' || !jiraOff), step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      mode = ids[(ids.indexOf(mode) + step + ids.length) % ids.length];
      force = false;
      update();
      $(`[data-mode="${mode}"]`, modes).focus();
    });
    hits.addEventListener('click', e => {
      const r = e.target.closest('[data-key]');
      if (!r) return;
      picked = { key: r.dataset.key, title: r.dataset.title };
      force = false;
      err.textContent = '';
      update();
    });
    find.addEventListener('input', () => { picked = null; force = false; err.textContent = ''; update(); searchJira(); });
    for (const x of [proj, sum, key, title]) x.addEventListener('input', () => { force = false; err.textContent = ''; update(); });
    update();
    searchJira();
    ({ link: find, jira: sum, nt: key })[mode].focus();
  }

  // ---- wiring

  // toggle shows or hides the tab from the keyboard (Alt+5), as Alt+3 does the Plan tab: one shown
  // takes the keyboard first.
  function toggle() {
    const showing = () => CB.rp.visible() && CB.rp.active() === TAB;
    const focus = () => ($('.pa-row[data-open] .tp-cr, .sk-here .tp-cr', pane) || pane).focus({ preventScroll: true });
    if (showing() && !pane.contains(document.activeElement)) { focus(); return; }
    CB.rp.toggle(TAB);
    if (showing()) focus();
  }

  CB.rpTabs[TAB] = {
    show() {
      open = true;
      const w = here();
      render();
      if (w) load(w.parent);
    },
    hide() { open = false; },
    offered,
  };

  // CB.stacks is the tool's API for the palette: whether the workspace shown has a stack, the group
  // shown, and Split Off… for a group (the one shown by default).
  CB.stacks = {
    offered,
    // details are the PRs' details the tab read from GitHub, by address (stackstatus.groupState's)
    details: () => details,
    group: () => { const w = here(); return w ? w.group : ''; },
    split: id => { const w = here(), g = id || (w && w.group); if (g) splitDialog(g); },
    // refresh reads the stack and its PRs again, as Refresh in the slot head's ⋯ does
    refresh,
  };

  // track follows the workspace shown, as the workspaces and the projects tell: the button offers
  // itself for a workspace with a stack; the tab shown reads the stack of another one, and draws again
  // as the group shown changes. The row picked is kept (a3-39): a 'projects' event comes every few
  // seconds, and took the open detail away with it.
  let tracked = '';             // the stack (its parent space) the row picked belongs to
  function track() {
    const w0 = here();
    // the row picked is the user's: it goes only with its stack, never on a refresh of the projects
    if ((w0 ? w0.parent : '') !== tracked) { tracked = w0 ? w0.parent : ''; pick = undefined; }
    if (w0 && !sameGroups(w0.parent)) stackOf(w0.parent).at = 0;
    follow();
    const w = here();
    if (shown() && w) { render(); load(w.parent); }
  }
  // Another workspace or group shows: the panel moves to its place first (app.js, on the same event),
  // then the tab follows it
  CB.on('workspace', () => queueMicrotask(track));
  CB.on('projects', track);
  addEventListener('focus', () => { const w = here(); if (shown() && w) load(w.parent); });

  // Alt+5 shows and hides the tab beside the editor of a workspace with a stack
  CB.chords.push({
    match: e => e.code === 'Digit5' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && offered(),
    run: toggle,
  });
  CB.help.push([U.SHORTCUT, 'Show / hide the Stacks tab: the groups of the ticket\'s stack and where each is at (focuses a shown one first)']);
  // a build check's record (internal/tickets/stackcheckjob.go) opens here, where its strip is drawn
  if (CB.jobs && CB.jobs.pane) CB.jobs.pane('stack.check', 'stacks', { line: '.sk-check .bk-prog-line' });
})();
