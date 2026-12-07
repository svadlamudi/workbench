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
  const reads = new Map(); // workspace → {data, err, at, ask}
  const creds = new Map(); // `${workspace}#${env}` → {data, err, at, ask}; data.logins hold the passwords, never drawn but revealed
  const revealed = new Set(); // `${workspace}#${env}#${i}`: the logins whose password shows
  let open = false, timer = 0;

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const h = v => esc(String(v == null ? '' : v));
  const shown = () => open && !!CB.rp && CB.rp.place() === 'editor' && CB.rp.visible() && CB.rp.active() === TAB;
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
      if (res.ok && res.json) { c.data = res.json; c.err = ''; } else { c.data = null; c.err = (res.json && res.json.error) || res.text || 'no answer'; }
      if (shown() && here() === ws) render();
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
  const affixed = r => (r.pre ? `<span class="ev-aff">${h(r.pre)}</span>` : '') + `<span class="ev-mid">${h(r.mid)}</span>` + (r.suf ? `<span class="ev-aff">${h(r.suf)}</span>` : '');

  function cardHTML(c, i) {
    const by = c.source === U.SOURCE_LEDGER ? 'From the ticket tool' : `Set${c.by ? ' by ' + c.by : ''}${c.updated ? ', ' + c.updated : ''}${c.alsoLedger ? ', over the ticket tool\'s' : ''}`;
    const kind = c.kind && !c.title.toLowerCase().startsWith(c.kind) ? `<span class="ev-kind">${h(c.kind)}</span>` : '';
    const head = `<div class="ev-card-head">` +
      `<span class="ev-dot" data-tone="${h(c.tone)}"></span>` +
      `<span class="ev-title" title="${h(c.name)}">${h(c.title)}</span>${kind}` +
      (c.status ? `<span class="ev-status" data-tone="${h(c.tone)}">${h(c.status)}</span>` : '') +
      `</div>` +
      (c.expires ? `<div class="ev-exp${c.expired ? ' past' : c.expiresSoon ? ' soon' : ''}">${h(c.expires)}</div>` : '');

    const linkRows = (c.url ? [row('Main', val('copy-url', i, null, h(c.urlText), `Copy ${c.url}`, 'ev-url') + openIcon(c.url, c.url))] : [])
      .concat(c.links.map((l, j) => row(l.label, val('copy-link', i, j, h(U.shortURL(l.url)), `Copy ${l.url}`, 'ev-url') + openIcon(l.url, l.url))));
    const links = linkRows.length ? section('Links', linkRows.join('')) : '';

    const parts = U.cardSections(c.fields, c.commands);
    const rowCmd = m => `<button class="ev-act" data-act="type-cmd" data-i="${i}" data-j="${m.j}" title="Type ${h(m.cmd)} into a new terminal of this workspace (not run: press Enter there)">${ICON.term}${h(m.label)}</button>`;
    const fields = parts.fields.map(sec => section(sec.title,
      sec.rows.map(r => row(r.label, val('copy-field', i, r.j, affixed(r), `Copy ${r.value}`) + (r.cmds || []).map(rowCmd).join(''))).join(''), { count: sec.rows.length })).join('');

    const deps = c.deployed.length ? section('Deployed', c.deployed.map(d => row(d.app,
      `<span class="ev-dep${d.here ? '' : ' gone'}">${d.commit ? `<code class="ev-commit">${h(d.commit)}</code>` : ''}${d.ref ? `<span class="ev-ref">${h(d.ref)}</span>` : ''}</span>` +
      (d.when ? `<span class="ev-when" title="${h(d.at)}">${h(d.when)}</span>` : ''))).join(''), { count: c.deployed.length }) : '';

    const termIcon = j => `<button class="ev-icon" data-act="type-cmd" data-i="${i}" data-j="${j}" title="Type it into a new terminal of this workspace (not run: press Enter there)">${ICON.term}</button>`;
    const cmds = parts.commands.map(sec => section(sec.title,
      sec.rows.map(r => row(r.label, val('copy-cmd', i, r.j, affixed(r), `Copy ${r.cmd}`, 'ev-cmd-text') + termIcon(r.j))).join(''), { count: sec.rows.length })).join('');

    const note = c.note ? `<section class="ev-sec ev-note">${markdown(c.note)}</section>` : '';
    const foot = `<div class="ev-foot"><span class="ev-by">${h(by)}</span>` +
      (c.source === U.SOURCE_SET ? `<button class="ev-remove" data-act="remove" data-i="${i}" title="Remove this env from the workspace; the skill may set it again">Remove</button>` : '') + `</div>`;
    return `<div class="ev-card" data-tone="${h(c.tone)}">${head}<div class="ev-body">${links}${loginsHTML(c, i)}${fields}${deps}${cmds}${note}${foot}</div></div>`;
  }

  // loginsHTML is a card's Logins section: each login's label, its user to copy, its password masked
  // (revealed while asked) to copy, and Sign in, which copies the password and opens its page.
  function loginsHTML(c, i) {
    if (!c.credsFile) return '';
    const ws = here(), cr = credsOf(ws, c.name);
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
          val('copy-user', i, j, h(l.user), 'Copy the user', 'ev-user') +
          val('copy-pass', i, j, h(pw), 'Copy the password', 'ev-pw' + (on ? ' on' : '')) +
          `<button class="ev-icon" data-act="reveal" data-i="${i}" data-j="${j}" title="${on ? 'Hide' : 'Show'} the password" aria-pressed="${on}">${on ? ICON.eyeOff : ICON.eye}</button>` +
          (l.url ? `<button class="ev-signin" data-act="sign-in" data-i="${i}" data-j="${j}" title="Copy the password and open ${h(l.url)}">${ICON.open}Sign in</button>` : '') +
          `</div>`;
      }).join('');
    }
    return section('Logins', body, { count: v.logins.length, extra: cr.ask ? '<span class="spin"></span>' : '', cls: 'ev-logins' });
  }

  // drawn is the pane's HTML as last drawn: a render that would draw the same leaves the page alone, so
  // the board's poll every few seconds keeps a hover, a selection and a copy's tick where they are.
  let cards = [], drawn = '';
  function render() {
    if (!pane || !shown()) return;
    const ws = here(), r = readOf(ws), m = modelOf(ws);
    cards = m.cards;
    const sum = !cards.length ? '' : [`${cards.length} env${cards.length === 1 ? '' : 's'}`, m.bad ? `${m.bad} in trouble` : '', m.warn ? `${m.warn} to watch` : ''].filter(Boolean).join(' · ');
    const head = `<div class="ev-head"><span class="ev-htitle">Env</span><span class="ev-sum">${h(sum)}</span>` +
      (r.ask ? '<span class="spin"></span>' : '') +
      `<button class="ev-icon" data-act="refresh" title="Read the envs again">${ICON.refresh}</button></div>`;
    const err = r.err ? `<div class="ev-err">Cannot read the envs: ${h(r.err)}</div>` : '';
    const body = cards.length ? cards.map(cardHTML).join('')
      : r.at || r.err ? `<div class="ev-empty"><p>No environment is set for this workspace.</p>` +
        `<p class="ev-dim">A skill or tool working here sets one with</p><code class="ev-example">${h(U.EXAMPLE)}</code>` +
        `<p class="ev-dim">and the ticket tool's sandbox and dev env lock show here by themselves.</p></div>`
      : '<div class="ev-empty"><span class="spin"></span></div>';
    const html = head + err + `<div class="ev-list">${body}</div>`;
    if (html === drawn && pane.firstChild) return;
    drawn = html;
    pane.innerHTML = html;
  }

  // ---- acting

  const copy = (text, what) => (CB.actions && has(CB.actions, 'copyText') ? CB.actions.copyText(text, what)
    : navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast(`Copied ${what}`), () => toast(text)) : toast(text));

  // copySecret copies a password: on failure it says so, never showing it as copy does.
  const copySecret = (text, what) => (CB.actions && has(CB.actions, 'copyText') ? CB.actions.copyText(text, what, null, { failed: `Could not copy ${what}: show it and copy it by hand` })
    : navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast(`Copied ${what}`), () => toast(`Could not copy ${what}`)) : toast(`Could not copy ${what}`));

  // loginOf is login j of card c as the logins read hold it, password included.
  const loginOf = (c, j) => { const cr = c && credsOf(here(), c.name); return (cr && cr.data && (cr.data.logins || [])[j]) || null; };

  // typeCmd types cmd into a new shell of the workspace, without Enter: the person reads it and runs it.
  async function typeCmd(cmd) {
    if (!CB.term || !has(CB.term, 'newSession')) { copy(cmd, 'the command'); return; }
    const name = await CB.term.newSession('shell');
    if (!name) return;
    setTimeout(() => CB.term.input(name, cmd.replace(/[\r\n]+/g, ' ')), 400);
  }

  async function remove(c) {
    const ws = here();
    const ok = CB.confirm ? await CB.confirm({ title: `Remove ${c.title}?`, text: 'It goes from this workspace\'s Env tab. The environment itself is not touched, and the skill that set it may set it again.', ok: 'Remove', danger: true }) : true;
    if (!ok) return;
    const res = await request('POST', 'envs/remove', { workspace: ws, name: c.name });
    if (!res.ok) { toast(`Cannot remove ${c.title}: ${(res.json && res.json.error) || res.text}`); return; }
    const r = readOf(ws);
    r.data = { ...(r.data || {}), envs: (res.json && res.json.envs) || [] };
    r.at = Date.now();
    track();
  }

  // flash marks b copied for a moment: its copy mark turns into a tick.
  function flash(b) {
    b.classList.add('copied');
    setTimeout(() => b.classList.remove('copied'), 1200);
  }

  pane.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const c = cards[+b.dataset.i];
    if (b.classList.contains('ev-val')) flash(b);
    switch (b.dataset.act) {
      case 'fold': { const t = b.dataset.sec; if (folded.has(t)) folded.delete(t); else folded.add(t); saveFolds(); render(); break; }
      case 'refresh': { const ws = here(); load(ws); for (const x of cards) if (x.credsFile) loadCreds(ws, x.name, true); break; }
      case 'copy-url': if (c) copy(c.url, 'the URL'); break;
      case 'copy-link': { const l = c && c.links[+b.dataset.j]; if (l) copy(l.url, 'the URL'); break; }
      case 'copy-user': { const l = loginOf(c, +b.dataset.j); if (l) copy(l.user, `the ${l.label || 'login'} user`); break; }
      case 'copy-pass': { const l = loginOf(c, +b.dataset.j); if (l) copySecret(l.password, `the ${l.label || 'login'} password`); break; }
      case 'reveal': { const k = `${here()}#${c.name}#${b.dataset.j}`; if (revealed.has(k)) revealed.delete(k); else revealed.add(k); render(); break; }
      case 'sign-in': {
        const l = loginOf(c, +b.dataset.j), url = l && (U.safeURL(l.url) || c.url);
        if (!l || !url) break;
        copySecret(l.password, `the ${l.label || 'login'} password`);
        window.open(url, '_blank', 'noopener,noreferrer');
        break;
      }
      case 'copy-field': { const f = c && c.fields[+b.dataset.j]; if (f) copy(f.value, f.label); break; }
      case 'copy-cmd': { const m = c && c.commands[+b.dataset.j]; if (m) copy(m.cmd, 'the command'); break; }
      case 'type-cmd': { const m = c && c.commands[+b.dataset.j]; if (m) typeCmd(m.cmd); break; }
      case 'remove': if (c) remove(c); break;
    }
  });

  // ---- wiring

  // follow brings the strip's button in line with the workspace shown: its tip each env's status, its
  // dot the worst of them.
  function follow() {
    if (!strip) return;
    const ws = here(), m = ws ? modelOf(ws) : { cards: [] };
    strip.title = U.stripTitle(m.cards);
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
  CB.env = { offered, show: () => CB.rp && CB.rp.show(TAB), reload: () => { const ws = here(); return ws ? load(ws) : Promise.resolve(null); } };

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
