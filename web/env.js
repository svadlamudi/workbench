'use strict';
// env.js: the Env tool, a tab of the right panel beside a workspace (CB.rpTabs.env, Alt+7): the
// environments the workspace's work runs on, a card each. The skills and tools working in the
// workspace set them with `workbench env` (GET /api/envs); the ticket tool's ledger tells of the
// ticket's own sandbox and its place with the dev env (the board's data), an env a skill set of the
// same name laid over the ledger's (envutil.overlay). A card shows the env's status, when it goes, its main page
// in full (open or copy), its other pages, facts, its logins (read from the file its tool keeps them in,
// GET /api/envs/creds, as the card shows: each user and a masked password to copy, reveal, or copy as
// its sign-in page opens), the commands to run against it (copied, or typed into a new terminal of the
// workspace, never run), the builds on it and a note. The strip's button carries a dot of the worst status, and its tip
// each env's. The pure helpers are envutil's.

(() => {
  const U = envutil;
  const TAB = U.TAB;
  const SHOWN_EVERY = 15000; // ms between reads while the tab shows
  const IDLE_EVERY = 60000;  // ms between reads for the strip's dot while it hides
  const FRESH = 5000;        // ms a read stays fresh for a workspace shown again

  const svg = (d, w = 13) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  // The one name of the act that copies a login's password and opens its page: the card, the pane and the menu.
  const LOGIN_OPEN = 'Open login';
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.6-3.7M13 2.8v2.6h-2.6"/>', 14),
    open: svg('<path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v4H2.5V4h4"/>', 12),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.2"/><path d="M10.5 5.5V3.2a.7.7 0 00-.7-.7H3.2a.7.7 0 00-.7.7v6.6c0 .4.3.7.7.7h2.3"/>', 12),
    term: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4.5 6l2 2-2 2M8.5 10.5h3"/>', 12),
    eye: svg('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>', 12),
    eyeOff: svg('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 13.5l11-11"/>', 12),
    check: svg('<path d="M3 8.5l3.2 3L13 4.5"/>', 12),
    chevron: svg('<path d="M6 4l4 4-4 4"/>', 12),
  };
  const CREDS_FRESH = 60000; // ms the logins read stay fresh

  const pane = $('#rpEnv'), strip = $('#rstrip [data-rtool="env"]');
  if (window.wordclip) wordclip.watch(pane); // a row's words cut where a word ends (wordclip.js)
  const reads = new Map(); // workspace → {data, err, at, ask}
  const creds = new Map(); // `${workspace}#${env}` → {data, err, at, ask}; data.logins hold the passwords, never drawn but revealed
  const revealed = new Set(); // `${workspace}#${env}#${i}`: the logins whose password shows
  let open = false, timer = 0;

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const h = v => esc(String(v == null ? '' : v));
  // inSlot says whether the pane is the one its own slot shows, wherever it is docked (right, bottom or left).
  const inSlot = id => { const slot = (CB.dock && typeof CB.dock.slotOf === 'function' && CB.dock.slotOf(id)) || 'right'; return CB.panes && typeof CB.panes.visible === 'function' ? CB.panes.visible(slot) && CB.panes.active(slot) === id : CB.rp.visible() && CB.rp.active() === id; };
  const shown = () => open && !!CB.rp && CB.rp.place() === 'editor' && inSlot(TAB);
  const here = () => U.workspaceOf(CB.ws && CB.ws.active());
  const readOf = ws => {
    if (!reads.has(ws)) reads.set(ws, { data: null, err: '', at: 0, ask: null });
    return reads.get(ws);
  };

  // offered says whether the strip offers the tab: beside the editor of any workspace, whose envs a
  // skill may set at any time.
  const offered = () => !!here() && !!CB.rp && CB.rp.place() === 'editor';

  // ---- reading

  async function request(method, path, body) {
    try {
      const res = await fetch('/api/' + path, body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  // load reads ws's envs, unless read within maxAge.
  function load(ws, { maxAge = 0 } = {}) {
    const r = readOf(ws);
    if (r.ask) return r.ask;
    if (r.at && Date.now() - r.at < maxAge) return Promise.resolve(r.data);
    if (!r.at) r.asked = r.asked || Date.now();
    r.ask = request('GET', 'envs?' + new URLSearchParams({ workspace: ws })).then(res => {
      r.ask = null;
      r.at = Date.now();
      if (res.ok && res.json) { r.data = res.json; r.err = ''; } else r.err = (res.json && res.json.error) || res.text || 'no answer';
      if (here() === ws) track();
      return r.data;
    });
    if (shown() && here() === ws) render();
    return r.ask;
  }

  // derived are the envs the ledger tells of ws's ticket, from the board's data.
  function derived(ws) {
    const data = CB.dash && has(CB.dash, 'data') ? CB.dash.data() : null;
    if (!data || !ws) return [];
    const active = CB.ws && CB.ws.active(), ask = CB.ws && has(CB.ws, 'askSpace') ? CB.ws.askSpace(ws) : null;
    const key = (active && active.key) || dashutil.workspaceTicket(data, ws, ask);
    const t = key && (data.tickets || []).find(x => x.key === key);
    if (!t) return [];
    const prof = typeof wbprofile !== 'undefined' && has(wbprofile, 'get') ? wbprofile.get() : null;
    const name = (prof && prof.devEnv && prof.devEnv.name) || '';
    return U.fromTicket(t, name, data.devEnv && data.devEnv.lock);
  }

  const modelOf = ws => U.model((readOf(ws).data || {}).envs, derived(ws));

  // loadCreds reads the logins of ws's env name from its tool's file, unless read within CREDS_FRESH.
  function loadCreds(ws, name, force = false) {
    const k = ws + '#' + name;
    if (!creds.has(k)) creds.set(k, { data: null, err: '', at: 0, ask: null });
    const c = creds.get(k);
    if (c.ask || (!force && c.at && Date.now() - c.at < CREDS_FRESH)) return;
    c.ask = request('GET', 'envs/creds?' + new URLSearchParams({ workspace: ws, name })).then(res => {
      c.ask = null;
      c.at = Date.now();
      if (res.ok && res.json) { c.data = res.json; c.err = ''; } else {
        c.err = (res.json && res.json.error) || res.text || 'no answer';
        if (!P.unreached({ message: c.err })) c.data = null; // out of reach, what was read stays
      }
      if (shown() && here() === ws) render();
      CB.emit('env-creds', { workspace: ws, name });
    });
  }
  const credsOf = (ws, name) => creds.get(ws + '#' + name) || { data: null, err: '', at: 0, ask: null };

  // ---- drawing

  const markdown = text => {
    const box = document.createElement('div');
    box.className = 'ev-md';
    if (typeof renderMarkdownDoc === 'function' && typeof sanitizeMarkdownHTML === 'function') {
      const frag = sanitizeMarkdownHTML(renderMarkdownDoc(text));
      box.append(typeof dropForeignClasses === 'function' ? dropForeignClasses(frag) : frag);
    } else box.textContent = text;
    return box.outerHTML;
  };

  // FOLDED holds the sections the person folded, by title, kept between visits; Commands starts folded.
  const FOLD_KEY = 'cb.env.folded';
  const folded = (() => { try { const v = JSON.parse(localStorage.getItem(FOLD_KEY)); return new Set(Array.isArray(v) ? v : ['Commands']); } catch { return new Set(['Commands']); } })();
  const saveFolds = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* private mode */ } };

  // section is one part of a card: a head to fold it by, with a count, then its rows.
  const section = (title, rows, { count = 0, extra = '', cls = '' } = {}) => {
    const shut = folded.has(title);
    return `<section class="ev-sec${cls ? ' ' + cls : ''}${shut ? ' folded' : ''}">` +
      `<button class="ev-sec-head" data-act="fold" data-sec="${h(title)}" aria-expanded="${!shut}" title="${shut ? 'Show' : 'Fold'} ${h(title)}">` +
      `${ICON.chevron}<span class="ev-sec-title">${h(title)}</span>${count ? `<span class="ev-count">${count}</span>` : ''}${extra}</button>` +
      (shut ? '' : `<div class="ev-rows">${rows}</div>`) + `</section>`;
  };

  // val is a value to copy by clicking it: its text, then the copy mark a hover or a copy shows.
  const val = (act, i, j, inner, title, cls = '') =>
    `<button class="ev-val${cls ? ' ' + cls : ''}" data-act="${act}" data-i="${i}"${j == null ? '' : ` data-j="${j}"`} title="${h(title)}"><span class="ev-v">${inner}</span><span class="ev-cp">${ICON.copy}${ICON.check}</span></button>`;
  const row = (label, body, title = label) => `<div class="ev-row"><span class="ev-label" title="${h(title)}">${h(label)}</span>${body}</div>`;
  const openIcon = (url, what) => `<a class="ev-icon" href="${h(url)}" target="_blank" rel="noopener noreferrer" title="Open ${h(what)}">${ICON.open}</a>`;
  const affixed = (r, esc = h) => (r.pre ? `<span class="ev-aff">${esc(r.pre)}</span>` : '') + `<span class="ev-mid">${esc(r.mid)}</span>` + (r.suf ? `<span class="ev-aff">${esc(r.suf)}</span>` : '');
  // tokens is a value (a URL, host, id or user) that wraps only at a token's end, after a . / - @ _ or :
  // (a token wider than its box still wraps where it must)
  const tokens = text => h(text).replace(/([./\-@_:])(?=.)/g, '$1<wbr>');

  function cardHTML(c, i, ws = here()) {
    const by = c.source === U.SOURCE_LEDGER ? 'From the ticket tool' : `Set${c.by ? ' by ' + c.by : ''}${c.updated ? ', ' + c.updated : ''}${c.alsoLedger ? ', in place of the ticket tool\'s values' : ''}`;
    const kind = c.kind && !c.title.toLowerCase().startsWith(c.kind) ? `<span class="ev-kind">${h(c.kind)}</span>` : '';
    const head = `<div class="ev-card-head">` +
      `<span class="ev-dot" data-tone="${h(c.tone)}"></span>` +
      `<span class="ev-title" title="${h(c.name)}">${h(c.title)}</span>${kind}` +
      (c.status ? `<span class="ev-status" data-tone="${h(c.tone)}">${h(c.status)}</span>` : '') +
      `</div>` +
      (c.expires ? `<div class="ev-exp${c.expired ? ' past' : c.expiresSoon ? ' soon' : ''}">${h(c.expires)}</div>` : '');

    const linkRows = (c.url ? [row('Main', val('copy-url', i, null, tokens(c.urlText), `Copy ${c.url}`, 'ev-url') + openIcon(c.url, c.url))] : [])
      .concat(c.links.map((l, j) => row(l.label, val('copy-link', i, j, tokens(U.shortURL(l.url)), `Copy ${l.url}`, 'ev-url') + openIcon(l.url, l.url))));
    const links = linkRows.length ? section('Links', linkRows.join('')) : '';

    const parts = U.cardSections(c.fields, c.commands);
    // a row's own commands (SSH to a host): one quiet icon at the row's end, named by its row
    const rowCmd = (m, r) => `<button class="ev-icon ev-rowcmd" data-act="type-cmd" data-i="${i}" data-j="${m.j}" aria-label="${h(m.label)} ${h(r.label)}" ` +
      `title="${h(m.label)} ${h(r.label)}: types ${h(m.cmd)} into a new terminal of this workspace (not run: press Enter there)">${ICON.term}</button>`;
    const fields = parts.fields.map(sec => section(sec.title,
      sec.rows.map(r => row(r.label, val('copy-field', i, r.j, affixed(r, tokens), `Copy ${r.value}`) + (r.cmds || []).map(m => rowCmd(m, r)).join(''))).join(''),
      { count: sec.rows.length, extra: sec.rows.some(r => (r.cmds || []).length) ? `<span class="ev-hint">${h([...new Set(sec.rows.flatMap(r => (r.cmds || []).map(m => m.label)))].join(', '))} from each row</span>` : '' })).join('');

    const deps = c.deployed.length ? section('Deployed', c.deployed.map(d => row(d.app,
      `<span class="ev-dep${d.here ? '' : ' gone'}">${d.commit ? `<code class="ev-commit" title="${h(d.commit)}">${h(d.build.text)}</code>` : ''}${d.ref ? `<span class="ev-ref">${h(d.ref)}</span>` : ''}</span>` +
      (d.when ? `<span class="ev-when" title="${h(d.at)}">${h(d.when)}</span>` : ''))).join(''), { count: c.deployed.length }) : '';

    const termIcon = j => `<button class="ev-icon" data-act="type-cmd" data-i="${i}" data-j="${j}" title="Type it into a new terminal of this workspace (not run: press Enter there)">${ICON.term}</button>`;
    const cmds = parts.commands.map(sec => section(sec.title,
      sec.rows.map(r => row(r.label, val('copy-cmd', i, r.j, affixed(r), `Copy ${r.cmd}`, 'ev-cmd-text') + termIcon(r.j))).join(''), { count: sec.rows.length })).join('');

    const note = c.note ? `<section class="ev-sec ev-note">${markdown(c.note)}</section>` : '';
    const foot = `<div class="ev-foot"><span class="ev-by">${h(by)}</span>` +
      (c.source === U.SOURCE_SET ? `<button type="button" class="ev-remove" data-act="remove" data-i="${i}" title="Remove this env from the workspace; the skill may set it again">Remove</button>` : '') + `</div>`;
    return `<div class="ev-card" data-tone="${h(c.tone)}">${head}<div class="ev-body">${links}${loginsHTML(c, i, ws)}${fields}${deps}${cmds}${note}${foot}</div></div>`;
  }

  // loginsHTML is a card's Logins section: each login's label, its user to copy, its password masked
  // (revealed while asked) to copy, and Open login, which copies the password and opens its page.
  function loginsHTML(c, i, ws = here()) {
    if (!c.credsFile) return '';
    const cr = credsOf(ws, c.name);
    loadCreds(ws, c.name);
    const v = U.loginsView(cr.data, c.url);
    let body;
    if (cr.err) body = `<div class="ev-err-sm">Cannot read the logins: ${h(cr.err)}</div>`;
    else if (v.missing) body = `<div class="ev-dim">Not fetched yet: its tool writes them to ${h(v.file)}${c.commands.some(m => /login|cred/i.test(m.label)) ? ' (see Commands)' : ''}.</div>`;
    else if (!cr.at) body = '';
    else if (!v.logins.length) body = `<div class="ev-dim">${h(v.file)} holds no logins.</div>`;
    else {
      body = v.logins.map((l, j) => {
        const on = revealed.has(`${ws}#${c.name}#${j}`), pw = on ? ((cr.data.logins[j] || {}).password || '') : U.MASK;
        return `<div class="ev-row ev-login"><span class="ev-label ev-role" title="${h(l.label)}">${h(l.label)}</span>` +
          val('copy-user', i, j, tokens(l.user), 'Copy the user', 'ev-user') +
          val('copy-pass', i, j, h(pw), 'Copy the password', 'ev-pw' + (on ? ' on' : '')) +
          `<button class="ev-icon" data-act="reveal" data-i="${i}" data-j="${j}" title="${on ? 'Hide' : 'Show'} the password" aria-pressed="${on}">${on ? ICON.eyeOff : ICON.eye}</button>` +
          (l.url ? `<button class="ev-signin" data-act="sign-in" data-i="${i}" data-j="${j}" title="Copies the password first, then opens ${h(l.url)}">${ICON.open}${LOGIN_OPEN}</button>` : '') +
          `</div>`;
      }).join('');
    }
    return section('Logins', body, { count: v.logins.length, extra: cr.ask ? '<span class="ld-spin"></span>' : '', cls: 'ev-logins' });
  }

  // ---- the pane (D39): one environment per tab, in the shared pane anatomy (paneutil.js, pane.js)

  const P = paneutil;
  const OPEN_KEY = 'cb.env.pane.open'; // the fold lines left open (Details, Commands), kept between visits
  const unfolded = (() => { try { const v = JSON.parse(localStorage.getItem(OPEN_KEY)); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); } })();
  const picked = new Map(); // workspace → the name of the env its tab shows
  const root = () => pane.querySelector(':scope > .pa');

  // kvRow is a key and value row that takes the focus (J / K), copies on a click or Enter and has a
  // menu: kind names what it is (link, login, dep, field, cmd), j its place among the card's.
  const kvRow = (kind, j, k, v, opts = {}) => P.kv(k, v, opts).replace('<div class="pa-kv"', `<div class="pa-kv en-row" tabindex="-1" data-row="${kind}" data-j="${j}"`);
  // paneVal is a login's value to copy by clicking it: its text, then the copy mark, always shown,
  // which a copy turns into a check for a moment.
  const paneVal = (act, inner, title, cls) => `<button class="ev-val en-val ${cls}" data-pa="${act}" title="${h(title)}"><span class="ev-v">${inner}</span><span class="ev-cp">${ICON.copy}${ICON.check}</span></button>`;
  // addrVal is a login's address: one line, cut in its middle where the row is short (fitAddrs), all
  // of it in the tooltip and to a screen reader; the button copies all of it.
  const addrVal = user => `<button class="ev-val en-val ev-user" data-pa="copy-user" title="${h(user)} · Copy the user" aria-label="Copy the user ${h(user)}"><span class="ev-v en-addr" data-addr="${h(user)}">${h(user)}</span><span class="ev-cp">${ICON.copy}${ICON.check}</span></button>`;
  const monoV = (text, title) => `<span class="en-v wclip wclip-id" title="${h(title || text)}">${text}</span>`;
  const sec = (id, label, n, rows) => `<section class="en-sec" data-sec="${id}">${P.sectionHead(label, n)}${rows}</section>`;

  function linksHTML(c) {
    const rows = U.linkRows(c);
    if (!rows.length) return '';
    return sec('links', 'Links', rows.length, rows.map(l => kvRow('link', l.j, l.label, monoV(h(l.text), l.url), { mono: true,
      action: `<a class="pa-ib" href="${h(l.url)}" target="_blank" rel="noopener noreferrer" title="Open ${h(l.url)}" aria-label="Open ${h(l.label)}">${P.ic('ext', 12)}</a>` })).join(''));
  }

  // paneLogins is the Logins section: each login's role and user, a copy icon whose menu copies the
  // user or the password (never drawn), and a grey Open login, which copies the password and opens its page.
  function paneLogins(c, ws) {
    if (!c.credsFile) return '';
    const cr = credsOf(ws, c.name);
    loadCreds(ws, c.name);
    const v = U.loginsView(cr.data, c.url);
    // with Workbench out of reach the pane says so once, in its own block: the logins keep what was
    // read, or say nothing
    const down = !!cr.err && P.unreached({ message: cr.err }) && P.unreached({ message: readOf(ws).err });
    let body;
    if (down && !cr.data) return '';
    if (cr.err && !down) body = P.unreached({ message: cr.err }) ? P.unreachable().replace('data-pa="retry"', 'data-pa="creds"') : P.err({ title: 'Cannot read the logins', why: cr.err, actions: P.btn('Try again', { act: 'creds' }) });
    else if (v.missing) body = `<p class="tnote en-pad">Not fetched yet: its tool writes them to ${h(v.file)}${c.commands.some(m => /login|cred/i.test(m.label)) ? ' (see Commands)' : ''}.</p>`;
    else if (!cr.at) body = P.skeleton(2);
    else if (!v.logins.length) body = `<p class="tnote en-pad">${h(v.file)} holds no logins.</p>`;
    else body = v.logins.map((l, j) => {
      const on = revealed.has(`${ws}#${c.name}#${j}`), pw = on ? ((cr.data.logins[j] || {}).password || '') : U.MASK;
      return `<div class="pa-kv en-row en-login" tabindex="-1" data-row="login" data-j="${j}"><span class="k" title="${h(l.label)}">${h(l.label)}</span>`
        + addrVal(l.user) + paneVal('copy-pass', h(pw), 'Copy the password', 'ev-pw' + (on ? ' on' : ''))
        + `<span class="a"><button class="pa-ib" data-pa="reveal" title="${on ? 'Hide' : 'Show'} the password" aria-label="${on ? 'Hide' : 'Show'} the password" aria-pressed="${on}">${on ? ICON.eyeOff : ICON.eye}</button>`
        + `${l.url ? P.btn(LOGIN_OPEN, { act: 'sign-in', tip: `Copies the password first, then opens ${l.url}` }) : ''}</span></div>`;
    }).join('');
    return sec('logins', 'Logins', v.logins.length || '', body);
  }

  function deployedHTML(c) {
    if (!c.deployed.length) return '';
    return sec('deployed', 'Deployed', c.deployed.length, c.deployed.map((d, j) => kvRow('dep', j, d.app,
      `<span class="en-v wclip wclip-id${d.here ? '' : ' gone'}" title="${h([d.commit, d.ref].filter(Boolean).join(' · '))}">${h([d.commit, d.ref].filter(Boolean).join(' · '))}</span>`,
      { mono: true, action: d.at ? P.age(P.when(d.at), { tip: P.whenTip(d.at) }) : '' })).join(''));
  }

  const termBtn = (j, label, cmd) => `<button class="pa-ib${label ? ' en-cmd' : ''}" data-pa="type-cmd" data-j="${j}" title="Type ${h(cmd)} into a new terminal of this workspace (not run: press Enter there)" aria-label="Type ${h(label || 'it')} into a new terminal">${ICON.term}${label ? h(label) : ''}</button>`;

  // foldsHTML are the fold lines under the sections: Details (the card's facts, gathered as
  // envutil.cardSections has them) and Commands, each with how many it holds and the first of them.
  function foldsHTML(c, cols = false) {
    const parts = U.cardSections(c.fields, c.commands);
    const sub = (s, top) => (s.title === top ? '' : P.sectionHead(s.title, s.rows.length));
    const fields = parts.fields.map(s => sub(s, 'Details') + s.rows.map(r => kvRow('field', r.j, r.label, `<span class="en-v wclip wclip-id" title="${h(r.value)}">${affixed(r)}</span>`,
      { mono: true, action: (r.cmds || []).map(m => termBtn(m.j, m.label, m.cmd)).join('') })).join('')).join('');
    const cmds = parts.commands.map(s => sub(s, 'Commands') + s.rows.map(r => kvRow('cmd', r.j, r.label, `<span class="en-v wclip wclip-id" title="${h(r.cmd)}">${affixed(r)}</span>`, { mono: true, action: termBtn(r.j, '', r.cmd) })).join('')).join('');
    return (fields ? P.fold('Details', h(U.foldSummary(parts.fields)), { open: cols || unfolded.has('Details'), body: fields, id: 'Details' }) : '')
      + (cmds ? P.fold('Commands', h(U.foldSummary(parts.commands)), { open: cols || unfolded.has('Commands'), body: cmds, id: 'Commands' }) : '');
  }

  // makingHTML is an env being made: what it has so far as rows, the one at work picked, and the
  // sections still to come as loading lines.
  function makingHTML(c, steps) {
    const rows = steps.map(s => P.row({ id: s.id, st: s.state, text: s.label, ev: s.note ? h(s.note) : '', evTone: s.state === 'run' ? 'run' : '', cls: s.state === 'run' ? 'sel' : '', data: { step: s.id } })).join('');
    const coming = steps.filter(s => s.state !== 'ok' && s.id !== 'env').map(s => `<section class="en-sec">${P.sectionHead(s.label)}${P.skeleton(2)}</section>`).join('');
    return `<div class="en-steps">${rows}</div>${coming}`;
  }

  // tier is the pane's pa-scale tier (D43): short and wide lay the sections out as three columns (links
  // and logins | deployed | commands and details, shown open), narrow and medium as one with the folds.
  let scaler = null;
  const tier = () => (scaler ? scaler.tier() : 'narrow');

  function envHTML(c, ws) {
    const steps = U.steps(c), fail = U.failure(c);
    const failed = fail ? P.err({ title: fail.title, why: fail.why, actions: P.btn('Read again', { act: 'refresh' }) + (c.source === U.SOURCE_SET ? P.btn('Remove', { act: 'remove', quiet: true }) : '') }) : '';
    const note = c.note ? `<section class="en-sec en-note">${P.sectionHead('Note')}${markdown(c.note)}</section>` : '';
    return failed + (steps.length ? makingHTML(c, steps) : '') + `<div class="en-cols"><div class="en-col" data-col="access">${linksHTML(c)}${paneLogins(c, ws)}${note}</div><div class="en-col" data-col="deployed">${deployedHTML(c)}</div><div class="en-col" data-col="more">${foldsHTML(c, P.colsAt(tier()))}</div></div>`
      + `<p class="tnote en-foot"${c.updatedAt ? ` title="${h(P.whenTip(c.updatedAt))}"` : ''}>${h(U.setBy(c, c.updatedAt ? P.when(c.updatedAt) : ''))}</p>`;
  }

  const tabsHTML = tabs => '<div class="tp-tabs en-tabs" role="tablist" aria-label="Environments">' + tabs.map(t =>
    `<button class="tp-tab" role="tab" data-en-tab="${h(t.id)}" aria-selected="${!!t.on}" tabindex="${t.on ? 0 : -1}" data-word="${h(t.count)}" title="${h(t.tip)}">${P.glyph(t.st, '')}<span class="en-tn">${h(t.label)}</span></button>`).join('') + '</div>';

  // downOr is what a call that failed shows: one sentence and Try again when Workbench could not be
  // reached (the same in every pane, paneutil.unreachable), else what the server said.
  const downOr = (why, stale, said) => (P.unreached({ message: why }) ? P.unreachable({ stale }).replace('data-pa="retry"', 'data-pa="refresh"') : said());
  // emptyHTML is the server's own answer of none: one plain sentence (the pane starts no sandbox
  // itself, so it offers no action).
  const emptyHTML = () => P.empty({ title: 'No environment yet', rows: [{ icon: 'qa', text: 'It appears when QA starts.' }],
    foot: 'Its links, logins and deploys land here, one environment per tab.' });

  // drawn is the pane's HTML as last drawn: a render that would draw the same leaves the page alone, so
  // the board's poll every few seconds keeps a hover, the focus and a fold where they are.
  let cards = [], cur = null, drawn = '';
  // fitAddrs cuts each login address its row cannot hold (envutil.cutAddress), measured in the
  // address's own font so the "…" sits on the head's last letter; again as the pane is resized.
  let inkOf = null;
  const measureIn = font => { inkOf = inkOf || document.createElement('canvas').getContext('2d'); inkOf.font = font; return text => inkOf.measureText(text).width; };
  const FIT_TRIES = 4;
  function fitAddrs() {
    for (const el of pane.querySelectorAll('.en-addr[data-addr]')) {
      const addr = el.dataset.addr, btn = el.closest('.ev-val');
      if (el.classList.contains('cut')) { el.classList.remove('cut'); el.textContent = addr; }
      if (!btn || !btn.clientWidth) continue;
      const cs = getComputedStyle(btn), room = btn.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (el.getBoundingClientRect().width <= room + 0.5) continue;
      const fs = getComputedStyle(el), ink = measureIn(`${fs.fontStyle} ${fs.fontWeight} ${fs.fontSize} ${fs.fontFamily}`);
      for (let i = 0, want = room; i < FIT_TRIES; i++) {
        const [head, mid, tail] = U.cutAddress(addr, want, ink);
        if (!mid) break;
        el.classList.add('cut');
        el.innerHTML = `<span class="h">${h(head)}</span><span class="m">${h(mid)}</span><span class="t">${h(tail)}</span>`;
        const over = el.getBoundingClientRect().width - room;
        if (over <= 0.5) break;
        want -= over + 1;
      }
    }
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => fitAddrs()).observe(pane);
  window.addEventListener('resize', () => fitAddrs());

  // keepFolds takes how the fold lines are left from the page before a draw replaces them: a fold's
  // toggle event comes a task after its click, so a draw in between (a refresh, a poll) would lose it
  function keepFolds() {
    const ds = [...pane.querySelectorAll('details[data-fold]')];
    if (!ds.length || P.colsAt(tier())) return;
    const was = JSON.stringify([...unfolded]);
    for (const d of ds) { if (d.open) unfolded.add(d.dataset.fold); else unfolded.delete(d.dataset.fold); }
    if (JSON.stringify([...unfolded]) !== was) try { localStorage.setItem(OPEN_KEY, JSON.stringify([...unfolded])); } catch { /* private mode */ }
  }

  const foldless = html => html.replace(/(<details class="tp-fold pa-fold") open(?= )/g, '$1');

  function render() {
    if (!pane || !shown()) return;
    keepFolds();
    if (!scaler && CB.pane && CB.pane.scale) { scaler = CB.pane.scale(pane, () => render()); if (CB.pane.counts) CB.pane.counts(pane); }
    const ws = here(), r = readOf(ws), m = modelOf(ws);
    cards = m.cards;
    const t = U.paneTabs(cards, picked.get(ws) || '');
    cur = cards.find(c => c.name === t.pick) || null;
    let html;
    if (!cur) {
      // empty only once the server answered with none; before any answer the one loading contract
      const state = P.answerOf({ answered: !!r.at && !r.err, error: r.err ? { message: r.err, name: P.unreached({ message: r.err }) ? 'TypeError' : '' } : null });
      const w = state === 'loading' && ws ? CB.pane.waiting(`env ${ws}`, render) : null;
      if (!w) CB.pane.answered(`env ${ws}`);
      html = (r.err ? downOr(r.err, false, () => P.err({ title: 'Cannot read the environments', why: r.err, actions: P.btn('Try again', { act: 'refresh' }) })) : '')
        + `<div class="tp-body" tabindex="-1">${state === 'empty' ? emptyHTML() : w ? P.loading({ rows: 4, waited: w.waited() }) : ''}</div>`;
    } else {
      CB.pane.answered(`env ${ws}`);
      const hs = U.headState(cur), steps = U.steps(cur);
      // one env: the head names it; more: the tabs are the head, each with its state and when it goes
      // a tab is the env's name and its state's dot; the state in words and when it goes is one line under them
      html = (t.tabs.length > 1 ? tabsHTML(t.tabs) + `<div class="pa-meta en-st" data-tone="${h(hs.tone)}"><span>${h((t.tabs.find(x => x.on) || {}).count || hs.status)}</span></div>`
        : P.head({ key: hs.key, ui: true, chip: hs.chip, status: hs.status, tone: hs.tone, tip: cur.name, right: P.age(cur.expires || !cur.updatedAt ? hs.right : P.when(cur.updatedAt), { stale: false, tip: cur.expires || !cur.updatedAt ? hs.rightTip : P.whenTip(cur.updatedAt) }).replace('class="pa-age"', `class="pa-age${hs.stale ? ' stale' : ''}"`) }))
        + (steps.length ? `<div class="pa-meta">${P.seg(steps.map(s => ({ id: s.id, state: s.state, tip: s.label })))}</div>` : '')
        + (r.err ? downOr(r.err, true, () => P.err({ title: 'Cannot read the environments again', why: r.err, actions: P.btn('Try again', { act: 'refresh' }) })) : '')
        + `<div class="tp-body" tabindex="-1">${envHTML(cur, ws)}</div>`;
    }
    html = `<div class="tp pa en" data-tier="${tier()}"${cur ? ` data-tone="${h(cur.tone)}" data-env="${h(cur.name)}"` : ''}>${html}</div>`;
    // a draw that differs from the last only in which folds are open (keepFolds read them off the
    // page) leaves the nodes alone
    if (html !== drawn && pane.firstChild && foldless(html) === foldless(drawn)) drawn = html;
    if (html !== drawn || !pane.firstChild) {
      const at = document.activeElement, row = at && pane.contains(at) ? at.closest('.en-row, .pa-row') : null;
      const key = row ? (row.matches('.en-row') ? `.en-row[data-row="${row.dataset.row}"][data-j="${row.dataset.j}"]` : `.pa-row[data-step="${row.dataset.step}"] .tp-cr`) : '';
      const top = (pane.querySelector('.tp-body') || {}).scrollTop || 0, had = at && pane.contains(at);
      drawn = html;
      pane.innerHTML = html;
      // the label column fits its longest label (to 200px), so no label is cut while there is room:
      // measured in the label's font from its text, so a label in a closed fold counts too
      const ks = [...pane.querySelectorAll('.en-row .k')], root = pane.firstElementChild;
      if (root && ks.length) {
        const cs = getComputedStyle(ks.find(k => k.offsetParent) || ks[0]);
        root.style.setProperty('--en-k', `${U.labelWidth(ks.map(k => k.textContent), measureIn(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`))}px`);
      }
      const body = pane.querySelector('.tp-body');
      if (body) body.scrollTop = top;
      fitAddrs();
      const to = key && pane.querySelector(key);
      if (to) to.focus({ preventScroll: true }); else if (had) pane.focus({ preventScroll: true });
    }
    if (CB.pane) CB.pane.busy(root(), !!r.ask);
  }

  // showTab shows another env's tab of the workspace shown.
  function showTab(name) {
    const ws = here();
    if (!ws || !cards.some(c => c.name === name)) return false;
    picked.set(ws, name);
    render();
    const tab = pane.querySelector('.tp-tab[aria-selected="true"]');
    if (tab && pane.contains(document.activeElement)) tab.focus({ preventScroll: true });
    return true;
  }

  // ---- acting

  const copy = (text, what) => (CB.actions && has(CB.actions, 'copyText') ? CB.actions.copyText(text, what)
    : navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast(`Copied ${what}`), () => toast(text)) : toast(text));

  // copySecret copies a password: on failure it says so, never showing it as copy does.
  const copySecret = (text, what) => (CB.actions && has(CB.actions, 'copyText') ? CB.actions.copyText(text, what, null, { failed: `Could not copy ${what}: show it and copy it by hand` })
    : navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast(`Copied ${what}`), () => CB.notify.fail({ text: `Could not copy ${what}` })) : CB.notify.fail({ text: `Could not copy ${what}` }));

  // loginOf is login j of card c as the logins read hold it, password included.
  const loginOf = (c, j, ws = here()) => { const cr = c && credsOf(ws, c.name); return (cr && cr.data && (cr.data.logins || [])[j]) || null; };

  // typeCmd types cmd into a new shell of the workspace, without Enter: the person reads it and runs it.
  async function typeCmd(cmd, ws = here()) {
    if (ws && ws !== here() && CB.inventory && has(CB.inventory, 'activate')) CB.inventory.activate(ws);
    if (!CB.term || !has(CB.term, 'newSession')) { copy(cmd, 'the command'); return; }
    const name = await CB.term.newSession('shell');
    if (!name) return;
    setTimeout(() => CB.term.input(name, cmd.replace(/[\r\n]+/g, ' ')), 400);
  }

  // RESTORED are the fields of an env that POST /api/envs/set takes to put a removed card back.
  const RESTORED = ['kind', 'title', 'status', 'tone', 'url', 'expires', 'note', 'links', 'fields', 'commands', 'deployed', 'credsFile', 'author'];

  // remove takes a card off the workspace's Env tab at once, with no question first: it can be undone,
  // as the environment itself is not touched and the card is only what its skill set. Its toast offers
  // Undo, which sets the env again as it was read (POST /api/envs/set, replace), its logins file's
  // path with it.
  async function remove(c, ws = here(), after = track) {
    const was = ((readOf(ws).data || {}).envs || []).find(e => e && e.name === c.name) || null;
    const res = await request('POST', 'envs/remove', { workspace: ws, name: c.name });
    if (!res.ok) { CB.notify.fail({ text: `Cannot remove ${c.title}: ${(res.json && res.json.error) || res.text}` }); return; }
    const took = envs => {
      const r = readOf(ws);
      r.data = { ...(r.data || {}), envs: envs || [] };
      r.at = Date.now();
      after();
    };
    took(res.json && res.json.envs);
    CB.emit('env-removed', { workspace: ws, name: c.name });
    const said = `Removed ${c.title} from the Env tab`;
    if (!was) { toast(said); return; }
    const env = { name: c.name, replace: true };
    for (const k of RESTORED) if (was[k] != null && was[k] !== '' && !(Array.isArray(was[k]) && !was[k].length)) env[k] = was[k];
    CB.notify.undo({ key: (CB.inventory && CB.inventory.get && (CB.inventory.get(ws) || {}).key) || '', place: { view: 'env', ref: c.name }, text: said, undone: `${c.title} is back`, undo: { method: 'POST', url: '/api/envs/set', body: { workspace: ws, env } } })
      .then(o => { if (o.state === 'undone') load(ws).then(after, () => {}); });
  }

  // flash marks b copied for a moment: its copy mark turns into a tick.
  function flash(b) {
    b.classList.add('copied');
    setTimeout(() => b.classList.remove('copied'), 1500);
  }

  // act runs a card's control b among the cards of workspace ws, rerender drawing them again: the pane's
  // own cards, or the Environments tab's drawer.
  function act(b, cards, ws, rerender) {
    const c = cards[+b.dataset.i];
    if (b.classList.contains('ev-val')) flash(b);
    switch (b.dataset.act) {
      case 'fold': { const t = b.dataset.sec; if (folded.has(t)) folded.delete(t); else folded.add(t); saveFolds(); rerender(); break; }
      case 'refresh': { load(ws); for (const x of cards) if (x.credsFile) loadCreds(ws, x.name, true); break; }
      case 'copy-url': if (c) copy(c.url, 'the URL'); break;
      case 'copy-link': { const l = c && c.links[+b.dataset.j]; if (l) copy(l.url, 'the URL'); break; }
      case 'copy-user': { const l = loginOf(c, +b.dataset.j, ws); if (l) copy(l.user, `the ${l.label || 'login'} user`); break; }
      case 'copy-pass': { const l = loginOf(c, +b.dataset.j, ws); if (l) copySecret(l.password, `the ${l.label || 'login'} password`); break; }
      case 'reveal': { const k = `${ws}#${c.name}#${b.dataset.j}`; if (revealed.has(k)) revealed.delete(k); else revealed.add(k); rerender(); break; }
      case 'sign-in': {
        const l = loginOf(c, +b.dataset.j, ws), url = l && (U.safeURL(l.url) || c.url);
        if (!l || !url) break;
        copySecret(l.password, `the ${l.label || 'login'} password`);
        window.open(url, '_blank', 'noopener,noreferrer');
        break;
      }
      case 'copy-field': { const f = c && c.fields[+b.dataset.j]; if (f) copy(f.value, f.label); break; }
      case 'copy-cmd': { const m = c && c.commands[+b.dataset.j]; if (m) copy(m.cmd, 'the command'); break; }
      case 'type-cmd': { const m = c && c.commands[+b.dataset.j]; if (m) typeCmd(m.cmd, ws); break; }
      case 'remove': if (c) remove(c, ws, () => { track(); rerender(); }); break;
    }
  }

  // ---- the pane's rows: one behaviour per gesture (Rule 0.7)

  const refresh = () => { const ws = here(); if (!ws) return; load(ws); for (const x of cards) if (x.credsFile) loadCreds(ws, x.name, true); };
  const signIn = (c, j, ws = here()) => {
    const l = loginOf(c, j, ws), url = l && (U.safeURL(l.url) || c.url);
    if (!l || !url) return;
    copySecret(l.password, `the ${l.label || 'login'} password`);
    window.open(url, '_blank', 'noopener,noreferrer');
  };
  // toggleReveal shows or masks login j's password in the pane, the eye keeping the focus.
  function toggleReveal(c, j, ws = here()) {
    const k = `${ws}#${c.name}#${j}`;
    if (revealed.has(k)) revealed.delete(k); else revealed.add(k);
    drawn = '';
    render();
    const eye = pane.querySelector(`.en-login[data-j="${j}"] [data-pa="reveal"]`);
    if (eye) eye.focus({ preventScroll: true });
  }
  const item = (label, action, title = '') => ({ html: `<span class="mcheck"></span><span>${h(label)}</span>`, title, action });

  // rowItems are a row's actions, its first the one a click or Enter runs: the same list its ⋯ (the
  // copy icon of a login) and a right click show.
  function rowItems(el) {
    const c = cur, ws = here(), j = +el.dataset.j;
    if (!c) return [];
    switch (el.dataset.row) {
      case 'link': { const l = U.linkRows(c).find(x => x.j === j); return l ? [item('Copy URL', () => copy(l.url, 'the URL'), l.url), item('Open', () => window.open(l.url, '_blank', 'noopener,noreferrer'), `Open ${l.url}`)] : []; }
      case 'login': {
        const l = loginOf(c, j, ws), v = U.loginsView(credsOf(ws, c.name).data, c.url).logins[j];
        if (!l) return [];
        return [item('Copy email', () => copy(l.user, `the ${l.label || 'login'} user`)), item('Copy password', () => copySecret(l.password, `the ${l.label || 'login'} password`)),
          item(revealed.has(`${ws}#${c.name}#${j}`) ? 'Hide password' : 'Show password', () => toggleReveal(c, j, ws)),
          ...(v && v.url ? [item(LOGIN_OPEN, () => signIn(c, j, ws), `Copies the password first, then opens ${v.url}`)] : [])];
      }
      case 'dep': { const d = c.deployed[j]; return d && d.commit ? [item('Copy commit', () => copy(d.commit, 'the commit'))] : []; }
      case 'field': {
        const f = c.fields[j];
        if (!f) return [];
        const row = U.cardSections(c.fields, c.commands).fields.flatMap(x => x.rows).find(r => r.j === j);
        return [item(`Copy ${f.label}`, () => copy(f.value, f.label)), ...((row && row.cmds) || []).map(m => item(`Type ${m.label} into a terminal`, () => typeCmd(m.cmd, ws), m.cmd))];
      }
      case 'cmd': { const m = c.commands[j]; return m ? [item('Copy command', () => copy(m.cmd, 'the command'), m.cmd), item('Type into a new terminal', () => typeCmd(m.cmd, ws), 'Not run: press Enter there')] : []; }
    }
    return [];
  }

  function flashRow(el) {
    el.classList.add('copied');
    setTimeout(() => el.classList.remove('copied'), 1200);
  }

  if (CB.pane) CB.pane.rows(pane, {
    row: '.en-row:not(details:not([open]) .en-row), .en-steps .pa-row', // a closed fold's rows are laid out (content-visibility) but not shown
    open: el => { if (!el.matches('.en-row')) return; const first = rowItems(el)[0]; if (first) { first.action(); flashRow(el); } },
    close: () => { const at = document.activeElement; if (at && pane.contains(at) && at !== pane && at.closest('.en-row, .pa-row')) { pane.focus({ preventScroll: true }); return true; } return false; },
    menu: el => (el.matches('.en-row') ? rowItems(el) : []),
    action: el => { if (el.dataset.row !== 'login' || !cur) return false; signIn(cur, +el.dataset.j); return true; },
    tab: dir => { const t = U.paneTabs(cards, cur ? cur.name : ''); return t.tabs.length > 1 && showTab(P.tabStep(t.tabs.map(x => x.id), t.pick, dir)); },
  });
  // its head keeps its words whole as the pane narrows: its chip, its age, then its state word give way (pane.js fitHead)
  if (CB.pane && CB.pane.tabsFit) CB.pane.tabsFit(pane);

  pane.addEventListener('click', e => {
    const tab = e.target.closest('[data-en-tab]');
    if (tab) { showTab(tab.dataset.enTab); return; }
    const seg = e.target.closest('[data-pa-seg]');
    if (seg) { const row = pane.querySelector(`.pa-row[data-step="${CSS.escape(seg.dataset.paSeg)}"] .tp-cr`); if (row) { row.focus({ preventScroll: true }); row.scrollIntoView({ block: 'nearest' }); } return; }
    const b = e.target.closest('button[data-pa]'), row = b && b.closest('.en-row');
    if (b && b.dataset.pa === 'retry') { refresh(); return; }
    if (!b || !cur) return;
    switch (b.dataset.pa) {
      case 'refresh': refresh(); break;
      case 'creds': loadCreds(here(), cur.name, true); render(); break;
      case 'remove': remove(cur); break;
      case 'sign-in': if (row) signIn(cur, +row.dataset.j); break;
      case 'copy-user': { const l = row && loginOf(cur, +row.dataset.j); if (l) { copy(l.user, `the ${l.label || 'login'} user`); flash(b); } break; }
      case 'copy-pass': { const l = row && loginOf(cur, +row.dataset.j); if (l) { copySecret(l.password, `the ${l.label || 'login'} password`); flash(b); } break; }
      case 'reveal': if (row) toggleReveal(cur, +row.dataset.j); break;
      case 'type-cmd': { const m = cur.commands[+b.dataset.j]; if (m) typeCmd(m.cmd); break; }
    }
  });
  // a fold line keeps how it was left
  pane.addEventListener('toggle', e => {
    const d = e.target.closest && e.target.closest('details[data-fold]');
    if (!d || P.colsAt(tier())) return; // in columns they are drawn open, which is not how they were left
    if (d.open) unfolded.add(d.dataset.fold); else unfolded.delete(d.dataset.fold);
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...unfolded])); } catch { /* private mode */ }
    drawn = '';
  }, true);

  // Refresh and Remove are in the slot head's ⋯, above the layout's items: no pane refreshes on a key.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu(TAB, (at, layout) => {
    if (!here()) return false;
    const c = cur;
    showMenu(at, [{ html: '<span class="mcheck"></span><span>Refresh</span>', title: 'Read the environments and their logins again', action: refresh },
      ...(c && c.source === U.SOURCE_SET ? [{ html: `<span class="mcheck"></span><span>Remove ${h(c.title)}</span>`, title: 'Remove this env from the workspace; the skill may set it again', action: () => remove(c) }] : []),
      'sep', ...layout]);
    return true;
  });

  // ---- wiring

  // follow brings the strip's button in line with the workspace shown: its tip each env's status, its
  // dot the worst of them.
  function follow() {
    if (!strip) return;
    const ws = here(), m = ws ? modelOf(ws) : { cards: [] };
    strip.dataset.tip = wbutil.keyTip(U.stripTitle(m.cards));
    const tone = U.stripTone(m.cards);
    if (tone) strip.dataset.envTone = tone; else delete strip.dataset.envTone;
  }

  function track() {
    follow();
    if (shown()) render();
  }

  // tick reads the workspace's envs again: often while the tab shows, now and then for the dot.
  function tick() {
    clearTimeout(timer);
    const ws = here();
    if (ws && !document.hidden) load(ws, { maxAge: shown() ? SHOWN_EVERY - 1000 : IDLE_EVERY - 1000 }).catch(() => {});
    timer = setTimeout(tick, shown() ? SHOWN_EVERY : IDLE_EVERY);
  }

  function toggle() {
    const showing = () => CB.rp.visible() && CB.rp.active() === TAB;
    const focus = () => pane.focus({ preventScroll: true });
    if (showing() && !pane.contains(document.activeElement)) { focus(); return; }
    CB.rp.toggle(TAB);
    if (showing()) focus();
  }

  CB.rpTabs[TAB] = {
    show() {
      open = true;
      const ws = here();
      render();
      if (ws) load(ws, { maxAge: FRESH }).catch(() => {});
      tick();
    },
    hide() { open = false; revealed.clear(); },
    offered,
  };

  // CB.env is the tool's API: showing it, and reading the workspace's envs again after a change.
  // cardHTML(card, i, ws) and act(button, cards, ws, rerender) draw and run another view's cards of an
  // env of workspace ws (the Environments tab's drawer) as the tab's own; forget(ws) hides its revealed
  // passwords.
  // the collapsed line (pa-scale): the env its tab shows, else the workspace's first: "e1 ready"
  if (CB.pane && CB.pane.summary) CB.pane.summary(TAB, () => { const ws = here(), cs = ws ? modelOf(ws).cards : []; return U.summaryLine(cs.find(c => c.name === picked.get(ws)) || cs[0]); });

  CB.env = {
    offered, show: () => CB.rp && CB.rp.show(TAB), refresh, tab: showTab, remove: () => (cur ? remove(cur) : Promise.resolve()), reload: () => { const ws = here(); return ws ? load(ws) : Promise.resolve(null); },
    cardHTML, act, forget: ws => { for (const k of [...revealed]) if (k.startsWith(ws + '#')) revealed.delete(k); },
  };

  CB.on('workspace', () => queueMicrotask(() => { const ws = here(); track(); if (ws) load(ws, { maxAge: FRESH }).catch(() => {}); }));
  CB.on('projects', track);
  CB.on('dashboard', track);
  addEventListener('focus', () => { const ws = here(); if (ws) load(ws, { maxAge: FRESH }).catch(() => {}); });
  tick();

  // Alt+7 shows and hides the tab beside the editor of a workspace
  CB.chords.push({
    match: e => e.code === 'Digit7' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && offered(),
    run: toggle,
  });
  CB.help.push([U.SHORTCUT, 'Show / hide the Env tab: the environments the workspace\'s work runs on (focuses a shown one first)']);
})();
