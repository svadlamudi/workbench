'use strict';
// stacks.js: the Stacks tool, a tab of the right panel beside a ticket's workspace whose work is split
// into a stack (<spaces>/<KEY>-stack/G1..Gn, each group a folder of worktrees on one branch;
// CB.rpTabs.stacks, its strip button "Stacks: <n>", Alt+5). Its button shows while the projects list
// groups of the workspace's stack (CB.ws.stacks, else /api/projects' stack marks), with no request. As
// the tab shows, and with its refresh, it reads the stack (GET /api/stacks: each group's branch, repos
// and their local facts, its PRs and the group they chain on), then the open PRs' details from GitHub
// (GET /api/prs, PRS_PER_ASK at a time, as prs.js reads them), never in the background. It lists the
// ticket's own space, then a card per group drawn as the chain its PRs make, each with where it is at
// (stackstatus.groupState), its branch, PR chips and local facts; the group shown is highlighted, and a
// click on a card shows that group (CB.ws.setStack). A card's actions: Switch, Open PRs (the group, then
// its PRs tab), Copy branch and Split Off…, a dialog that moves the group's worktrees into a workspace
// and ticket of their own (POST /api/stacks/split): an existing ticket, found in the ledger or Jira; a
// new Jira issue, which the server creates first; or a new no-ticket item. The pure helpers are
// stackstatus's.

(() => {
  const U = stackstatus;
  const TAB = 'stacks';
  const STACK_FRESH = 30000;   // ms a stack read shows again as the tab comes back without reading it again
  const DETAILS_FRESH = 60000; // ms the PRs' details show without reading GitHub again
  const SEARCH_WAIT = 300;     // ms the Split Off search waits for typing to pause before asking Jira
  const TOOL_WAIT = 3000;      // ms Open PRs waits for the group's PRs tab to offer itself

  const svg = (d, w = 13) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.6-3.7M13 2.8v2.6h-2.6"/>', 14),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2"/>', 12),
    home: svg('<path d="M2.5 7.5L8 3l5.5 4.5M4 6.5v6.5h8V6.5"/>', 12),
  };
  const SPIN = '<span class="spin"></span>';

  const pane = $('#rpStacks'), strip = $('#rstrip [data-rtool="stacks"]');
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
  const shown = () => open && !!CB.rp && CB.rp.place() === 'editor' && CB.rp.visible() && CB.rp.active() === TAB;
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
  // groups, as the stack read last says (a 404 says it has none), else as the projects list them.
  function offered() {
    const w = here();
    if (!w || !CB.rp || CB.rp.place() !== 'editor') return false;
    const st = stacks.get(w.parent);
    if (st && st.at && !st.err) return !!(st.data && list(st.data.groups).length);
    return groupsKnown(w.parent).length > 0;
  }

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
    st.ask = request('stacks?' + new URLSearchParams({ ws: parent })).then(r => {
      st.ask = null;
      st.at = Date.now();
      if (r.ok && r.json) { st.data = r.json; st.err = ''; } else if (r.status === 404) { st.data = null; st.err = ''; } else st.err = r.status === 503 ? `the stack routes are off here: ${said(r)}` : said(r);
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

  // render draws the tab for the workspace shown: its head, the ticket's space and a card per group.
  function render() {
    if (!pane) return;
    const w = here(), st = w ? stackOf(w.parent) : null, data = st && st.data;
    if (!w || (!data && !st.ask && !st.err)) { pane.innerHTML = '<div class="sk-empty">This workspace has no stack.</div>'; return; }
    if (!data) {
      pane.innerHTML = headHTML(w, null, !!st.ask) + (st.err ? `<div class="sk-note sk-err">Cannot read the stack: ${h(st.err)}</div>` : `<div class="sk-empty">${SPIN}Reading the stack…</div>`);
      return;
    }
    const groups = list(data.groups), states = groups.map(g => U.groupState(g, details)), chain = U.chainOf(groups);
    const notes = [data.error ? `<span class="sk-err">GitHub: ${h(data.error)}</span>` : '', data.github === false ? '<span>GitHub is off: PRs are not read</span>' : '', st.err ? `<span class="sk-err">${h(st.err)}</span>` : ''].filter(Boolean);
    const errs = [...new Set(groups.flatMap(g => list(g.prs)).map(p => details.get(p.url)).filter(d => d && d.error).map(d => d.error))];
    if (errs.length) notes.push(`<span class="sk-err">PR details: ${h(errs[0])}</span>`);
    const scroll = $('.sk-list', pane), top = scroll ? scroll.scrollTop : 0, focused = document.activeElement && pane.contains(document.activeElement) ? document.activeElement.closest('[data-group]') : null;
    pane.innerHTML = headHTML(w, U.summaryText(states), !!st.ask || detailsBusy) +
      (notes.length ? `<div class="sk-note">${notes.join('')}</div>` : '') +
      `<div class="sk-list" role="list">${parentHTML(w, data)}${groups.map((g, i) => cardHTML(w, data, g, states[i], chain[i])).join('')}</div>`;
    const list2 = $('.sk-list', pane);
    if (list2) list2.scrollTop = top;
    if (focused) { const again = pane.querySelector(`[data-group="${CSS.escape(focused.dataset.group)}"]`); if (again) again.focus({ preventScroll: true }); }
  }

  function headHTML(w, summary, busy) {
    return `<div class="sk-head"><span class="sk-title">Stacks</span><span class="sk-sum">${h(summary || '')}</span>` +
      (CB.breakup && CB.breakup.takes(w.parent) ? `<button class="tbtn sk-breakup" data-act="breakup" title="Split the ticket's own space's changes into more pieces of the stack">Break Up…</button>` : '') +
      `<button class="icon-btn sk-refresh" data-act="refresh" title="Read the stack and its PRs again"${busy ? ' disabled' : ''}>${busy ? SPIN : ICON.refresh}</button></div>`;
  }

  // parentHTML is the ticket's own space, first in the list, which a click shows again.
  function parentHTML(w, data) {
    const on = !w.group;
    return `<div class="sk-parent${on ? ' active' : ''}" role="listitem" tabindex="0" data-group="" title="${h(tilde(data.parent))}${on ? '\nShown' : '\nShow the ticket\'s own space'}">` +
      `${ICON.home}<span class="sk-id">${h(data.key)}</span><span class="sk-name">ticket's space</span>${on ? '<span class="sk-here">shown</span>' : ''}</div>`;
  }

  // cardHTML is a group's card: id, name and state; the group it chains on; its branch; its PR chips;
  // its local facts; its actions.
  function cardHTML(w, data, g, state, link) {
    const active = w.group === g.id, chips = U.prChips(g, details), f = U.localFacts(g);
    const facts = [
      f.dirty ? '<span class="sk-dirty" title="Changes not committed">★</span>' : '',
      f.ahead ? `<span title="Commits not pushed">↑${f.ahead}</span>` : '',
      f.behind ? `<span title="Commits on the remote branch not pulled">↓${f.behind}</span>` : '',
      f.age ? `<span title="${h(new Date(f.at).toLocaleString())}">${h(f.age)}</span>` : '',
    ].filter(Boolean).join('');
    const repos = list(g.repos).map(r => r.repo).filter(Boolean);
    const base = U.baseChip(g, link), on = base ? `<span class="sk-on" title="${h(base.title)}">${h(base.text)}</span>` : '';
    const hint = g.keyHint ? `<span class="sk-hint" title="The branch names another ticket">${h(g.keyHint)}</span>` : '';
    const prs = chips.length ? chips.map(c => `<a class="sk-pr pr-st" data-st="${h(c.tone)}" href="${h(c.url)}" target="_blank" rel="noopener noreferrer" title="${h(c.title)}">${c.ci ? `<span class="ci-dot" data-ci="${h(c.ci)}"></span>` : ''}${h(c.text)}</a>`).join('')
      : `<span class="sk-dim">${h(repos.join(', ') || 'no repos')}</span>`;
    const acts = [
      active ? '' : `<button class="tbtn" data-act="switch" title="Show this group in the workspace">Switch</button>`,
      chips.length ? `<button class="tbtn" data-act="prs" title="Show this group and its PRs tab">Open PRs</button>` : '',
      g.branch ? `<button class="tbtn" data-act="copy" title="Copy ${h(g.branch)}">${ICON.copy}Copy branch</button>` : '',
      `<button class="tbtn" data-act="split" title="Move this group's worktrees into a workspace and ticket of their own">Split Off…</button>`,
    ].join('');
    return `<div class="sk-card${active ? ' active' : ''}${link.after ? ' after' : ''}" role="listitem" tabindex="0" data-group="${h(g.id)}" style="--sk-indent:${link.indent}" title="${h(tilde(g.path))}">` +
      `<div class="sk-top"><span class="sk-id">${h(g.id)}</span><span class="sk-name">${h(g.name || g.id)}</span>${hint}${on}<span class="sk-state" data-tone="${h(state.tone)}">${h(state.label)}</span></div>` +
      (g.branch ? `<div class="sk-branch" title="${h(g.branch)}">${h(g.branch)}</div>` : '<div class="sk-branch sk-dim">its repos are on different branches</div>') +
      `<div class="sk-prs">${prs}${facts ? `<span class="sk-facts">${facts}</span>` : ''}</div>` +
      `<div class="sk-acts">${acts}</div></div>`;
  }

  // ---- actions

  const groupOf = id => { const w = here(), d = w && stackOf(w.parent).data; return d ? list(d.groups).find(g => g.id === id) || null : null; };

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

  pane.addEventListener('click', e => {
    if (e.target.closest('a')) return;
    const b = e.target.closest('[data-act]'), item = e.target.closest('[data-group]'), id = item ? item.dataset.group : null;
    if (b) {
      const act = b.dataset.act, w = here();
      if (act === 'refresh' && w) { details.clear(); load(w.parent, true); }
      else if (act === 'breakup' && w) breakUp(w);
      else if (act === 'switch') switchTo(id);
      else if (act === 'prs') openPRs(id);
      else if (act === 'copy') { const g = groupOf(id); if (g && g.branch) copy(g.branch, 'branch'); }
      else if (act === 'split') splitDialog(id);
      return;
    }
    if (id !== null && !(getSelection() && String(getSelection()).length)) switchTo(id);
  });
  pane.addEventListener('keydown', e => {
    const item = e.target.closest && e.target.closest('[data-group]');
    if (!item || e.target !== item || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTo(item.dataset.group); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...pane.querySelectorAll('[data-group]')], at = items.indexOf(item);
    const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); }
  });

  // breakUp opens Break Up Changes for the ticket's own space, shown first when a group is.
  function breakUp(w) {
    if (w.group) switchTo('');
    CB.breakup.open(w.parent);
  }

  // ---- Split Off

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
    const firstTitle = (list(g.prs).find(p => p && p.title) || {}).title || '';
    const sides = [['link', 'Existing ticket', 'Record the group under a ticket you already have'], ['jira', 'New Jira issue', 'Create an issue in Jira, then record the group under it'],
      ['nt', 'No-ticket item', 'Record the group under a new no-ticket item']];
    let mode = g.keyHint ? 'link' : 'nt', busy = false, force = false, picked = g.keyHint ? { key: g.keyHint, title: (tickets.find(t => t.key === g.keyHint) || {}).title || '' } : null;
    let jira = null, jiraSeq = 0, jiraTimer = 0;
    let jiraOff = jiraOn() ? '' : 'Jira is off in this Workbench\'s profile'; // why New Jira issue cannot be used, or the server's 503
    const m = document.createElement('div');
    m.className = 'modal dash-new sk-split';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'skSplitHead');
    m.innerHTML = `<div class="form"><h2 id="skSplitHead">Split Off ${h(g.id)} ${h(g.name || '')}</h2>
      <div class="dn-hint">${g.branch ? `<code>${h(g.branch)}</code> · ` : ''}${h(list(g.repos).map(r => r.repo).join(', '))} · from ${h(data.key)}'s stack</div>
      <div class="dn-mode" role="radiogroup" aria-label="What the group splits off to">${sides.map(([s, label, tip]) => `<button type="button" role="radio" data-mode="${s}" title="${h(tip)}">${label}</button>`).join('')}</div>
      <div class="dn-hint sk-jira-off hidden"></div>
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
      <div class="err" role="alert"></div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">Split Off</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [find, hits, proj, sum, key, title, plan, status, err, ok] = ['.sk-find', '.sk-hits', '.sk-proj', '.sk-sum', '.sk-key', '.sk-title-in', '.sk-plan', '.as-status', '.err', '.ok'].map(s => $(s, m));
    const modes = $('.dn-mode', m), jiraNote = $('.sk-jira-off', m);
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
        const on = b.dataset.mode === mode, off = b.dataset.mode === 'jira' && !!jiraOff;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
        b.disabled = off;
        b.title = off ? `New Jira issue is off: ${jiraOff}` : sides.find(s => s[0] === b.dataset.mode)[2];
      }
      jiraNote.textContent = jiraOff ? `New Jira issue is off: ${jiraOff}` : '';
      jiraNote.classList.toggle('hidden', !jiraOff);
      for (const p of m.querySelectorAll('.dn-part')) p.classList.toggle('hidden', p.dataset.part !== mode);
      if (mode === 'link') drawHits();
      const t = target(), why = U.splitCheck(t), p = U.splitPlan(g, data.parent, mode === 'jira' ? '' : t.key.trim());
      plan.textContent = mode === 'jira' && !why ? `Creates a ${U.SPLIT_TYPE} in ${t.project.trim()} in Jira. ${p.text}` : p.text;
      ok.disabled = busy || !!why;
      ok.title = why;
      ok.textContent = force ? 'End Them and Split' : mode === 'jira' ? 'Create and Split Off' : 'Split Off';
      ok.classList.toggle('danger', force);
      ok.classList.toggle('primary', !force);
    }

    // drawHits lists the tickets the search finds: the ledger's, then Jira's, the one picked marked.
    function drawHits() {
      const q = find.value.trim(), typed = wbutil.ticketKey(q);
      const mine = U.ticketMatches(tickets, q, { exclude: data.key, hint: g.keyHint });
      const seen = new Set(mine.map(t => t.key));
      const rows = mine.map(t => ({ key: t.key, title: t.title || '', where: 'ledger' }))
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

    // split sends the split; a Jira issue created on the way stays the target of a retry.
    async function split() {
      const t = target();
      if (busy || U.splitCheck(t)) return;
      busy = true;
      err.textContent = '';
      update();
      say(mode === 'jira' ? `Creating the issue in ${t.project.trim()}, then moving the worktrees…` : `Moving the worktrees to ${t.key.trim()}…`);
      const o = U.splitOutcome(await request('stacks/split', U.splitBody(data.parent, g.id, { ...t, force })));
      busy = false;
      say('');
      if (!o.ok) {
        const was = mode, created = mode === 'jira' && o.created && o.key ? o.key : '';
        if (created) { mode = 'link'; picked = { key: created, title: t.summary }; find.value = created; }
        if (mode === 'jira' && o.jiraOff) { jiraOff = o.error; mode = g.keyHint ? 'link' : 'nt'; }
        force = o.busy.length > 0;
        err.textContent = force ? `Still in use: ${o.busy.join(', ')}. End them and split?` : U.failText(o, was);
        update();
        if (o.moved.length) { // worktrees moved before the failure: the projects and the stack changed
          stackOf(data.parent).at = 0;
          if (typeof loadProjects === 'function') loadProjects().catch(() => {});
          load(data.parent, true);
        }
        return;
      }
      close();
      const wasShown = here() && here().parent === data.parent && here().group === g.id;
      if (wasShown && has(CB.ws, 'setStack')) CB.ws.setStack('');
      toast(`${g.id} split off to ${o.key}${o.notes.length ? ': ' + o.notes[0] : ''}`, o.notes.length ? 6000 : 3000);
      stackOf(data.parent).at = 0;
      if (typeof loadProjects === 'function') await loadProjects().catch(() => {});
      await load(data.parent, true); // the last group gone, a 404: the tab goes
      if (has(CB.ws, 'openTicket') && o.key) CB.ws.openTicket(o.key, o.path || undefined);
      follow();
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
    const focus = () => ($('.sk-card.active, .sk-parent.active', pane) || pane).focus({ preventScroll: true });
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
  };

  // track follows the workspace shown, as the workspaces and the projects tell: the button offers
  // itself for a workspace with a stack; the tab shown reads the stack of another one, and draws again
  // as the group shown changes.
  function track() {
    const w0 = here();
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
})();
