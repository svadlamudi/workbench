'use strict';
// envutil.js: the pure helpers of the Env tab (env.js): the environments a workspace's work runs on,
// as cards. Two sources feed it: what the skills and tools in the workspace set with `workbench env`
// (GET /api/envs), and what the ticket tool's ledger says of the workspace's ticket, its own sandbox
// and its place with the dev env and its lock (GET /api/dashboard's ticket). An env a skill set of the
// ledger's name lays over it: what the skill gives wins, the ledger filling in the rest, such as the
// live state of the dev env's lock under a skill's hosts and commands.

const envutil = (() => {
  const D = typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js');
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (typeof v === 'string' ? v : '');
  const TAB = 'env';
  const SHORTCUT = 'Alt+7';
  const TONES = ['ok', 'info', 'wait', 'warn', 'bad', 'dim'];
  const SOON_MS = 24 * 3600 * 1000; // an env expiring sooner than this warns
  const SOURCE_LEDGER = 'ledger', SOURCE_SET = 'set';

  // safeURL is u when it is an http or https URL, else ''.
  function safeURL(u) {
    try {
      const p = new URL(str(u));
      return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : '';
    } catch { return ''; }
  }

  // slug makes a name of words, as NameRe takes it: the dev env's name as the ledger's env's.
  function slug(s) {
    const v = str(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
    return /^[a-z]/.test(v) ? v : v ? 'env-' + v.slice(0, 28) : '';
  }

  // STATUS_TONES guess a status's tone from its words when the env gives none.
  const STATUS_TONES = [
    [/\b(fail(ed|ing|ure)?|errors?|errored|broken|down|gone|expired|deleted|dead|crash(ed)?)\b/i, 'bad'],
    [/\b(warn(ing)?|degraded|stale|blocked|waiting|parked|unknown)\b/i, 'warn'],
    [/\b(creating|provisioning|deploying|building|starting|pending|queued|updating|restarting|in progress)\b/i, 'info'],
    [/\b(ready|up|ok|running|healthy|active|created|live|deployed|holds)\b/i, 'ok'],
  ];

  // toneOf is the tone of an env's status: the one it gives, else 'bad' once it expired, else one
  // guessed from the status's words, else 'dim'.
  function toneOf(env, now = Date.now()) {
    const exp = Date.parse(str(env && env.expires));
    if (!Number.isNaN(exp) && exp <= now) return 'bad';
    if (TONES.includes(env && env.tone)) return env.tone;
    const s = str(env && env.status);
    for (const [re, tone] of STATUS_TONES) if (re.test(s)) return tone;
    return 'dim';
  }

  // expiresText is when an env goes: 'expires in 3h (15:00)', 'ran out 2h ago', '' without a time;
  // soon says it goes within SOON_MS.
  function expiresText(expires, now = Date.now()) {
    const exp = Date.parse(str(expires));
    if (Number.isNaN(exp)) return { text: '', soon: false, past: false };
    if (exp <= now) return { text: leftText(expires, now), soon: false, past: true };
    return { text: `expires ${leftText(expires, now)} (${D.clockAt(expires, now)})`, soon: exp - now < SOON_MS, past: false };
  }

  // leftText is when an env goes, in the words every view says it in: 'in 2d', 'ran out 5h ago', ''
  // without a time. expiresText's sentence and the Environments table's cell both say this.
  function leftText(expires, now = Date.now()) {
    const exp = Date.parse(str(expires));
    if (Number.isNaN(exp)) return '';
    return exp <= now ? `ran out ${D.ago(expires, now)}` : D.ago(expires, now);
  }

  // The characters of a commit every view shows: git's own short hash, the shortest a tool records, so
  // that builds recorded at 7 and at 8 characters read alike.
  const HASH_LEN = 7;

  // buildOf reads a deployed build's commit as every view shows it: {hash, full, dirty, text}, its
  // hash cut to HASH_LEN, whether uncommitted changes were deployed with it, and the two in words
  // ('fff2af20 + uncommitted'). A commit that is no hash shows as it is.
  function buildOf(commit) {
    const c = str(commit).trim(), m = /^([0-9a-f]{7,40})\b(.*)$/i.exec(c);
    if (!m) return { hash: c, full: c, dirty: false, text: c };
    const dirty = /uncommitted|dirty/i.test(m[2]), hash = m[1].slice(0, HASH_LEN);
    return { hash, full: m[1], dirty, text: hash + (dirty ? ' + uncommitted' : '') };
  }

  const SANDBOX_WORDS = { created: 'up', creating: 'being made', error: 'failed', gone: 'gone', deleted: 'deleted' };

  // sandboxEnv is the ticket's own sandbox, as the ledger says, null without one.
  function sandboxEnv(t, now = Date.now()) {
    const s = t && t.sandbox, m = D.sandboxMark(t, now);
    if (!s || !m) return null;
    return {
      name: 'sandbox', kind: 'sandbox', title: `Sandbox ${s.id}`, source: SOURCE_LEDGER,
      status: SANDBOX_WORDS[str(s.state)] || str(s.state) || 'state unknown', tone: m.tone,
      url: safeURL(s.url), expires: str(s.expires),
      fields: [{ label: 'Id', value: str(s.id) }, ...(str(s.label) ? [{ label: 'Made', value: s.label }] : [])],
      deployed: list(s.deployed).filter(d => d && str(d.app)).map(d => ({ app: d.app, commit: str(d.commit), at: str(d.at) })),
    };
  }

  // devEnvEnv is the ticket's place with the dev env named name, as the board says: its build there,
  // its hold on the lock, its place in the queue or its parking; null when it has none of them, or
  // there is no dev env. lock is the dev env's lock (GET /api/dashboard's devEnv.lock).
  function devEnvEnv(t, name, lock = null) {
    if (!t || !str(name)) return null;
    const d = t.deploy && t.deploy.at ? t.deploy : null;
    const hold = { active: ['holds the lock', 'ok'], pending: ['handed the lock, not taken up yet', 'warn'], expired: ['its lock expired', 'bad'] }[t.devEnvLock];
    let status = '', tone = 'dim';
    if (hold) [status, tone] = hold;
    else if (t.devEnvQueue > 0) [status, tone] = [`#${+t.devEnvQueue} in the queue`, 'wait'];
    else if (t.devEnvParked) [status, tone] = ['parked in the queue', 'warn'];
    else if (d && d.onDevEnv) [status, tone] = ['runs its build', 'ok'];
    else if (d) [status, tone] = ['ran its build before', 'dim'];
    else return null;
    const mine = hold && lock && lock.ticket === t.key;
    const fields = mine && str(lock.reason) ? [{ label: 'Why', value: lock.reason }] : [];
    return {
      name: slug(name) || 'dev-env', kind: 'dev-env', title: name, source: SOURCE_LEDGER, status, tone,
      expires: mine ? str(lock.expires) : '', fields,
      deployed: d ? list(d.apps).filter(a => str(a)).map(app => ({ app, at: str(d.at), here: !!d.onDevEnv })) : [],
    };
  }

  // fromTicket are the envs the ledger tells of ticket t: its sandbox, then its dev env.
  function fromTicket(t, devEnvName = '', lock = null, now = Date.now()) {
    return [sandboxEnv(t, now), devEnvEnv(t, devEnvName, lock)].filter(Boolean);
  }

  // byLabel is a's items, each replaced by b's of its key, then b's others.
  function byLabel(a, b, key = 'label') {
    const out = list(a).slice();
    for (const x of list(b)) {
      const i = out.findIndex(y => y && x && y[key] === x[key]);
      if (i >= 0) out[i] = x; else out.push(x);
    }
    return out;
  }

  // overlay is s, an env a skill set, laid over d, the ledger's of its name: s's title, kind, link, expiry
  // and note where it gives them, else d's; its status with its own tone, else d's status and tone; d's
  // links, fields and commands with s's in place of those of their label, then s's others; s's builds
  // when it lists any, else d's.
  function overlay(s, d) {
    const pick = f => (str(s[f]) ? s[f] : d[f]);
    const status = str(s.status) ? { status: s.status, tone: s.tone } : { status: d.status, tone: d.tone };
    return {
      ...d, ...s, ...status, title: pick('title'), kind: pick('kind'), url: pick('url'), expires: pick('expires'), note: pick('note'), credsFile: pick('credsFile'),
      links: byLabel(d.links, s.links), fields: byLabel(d.fields, s.fields), commands: byLabel(d.commands, s.commands),
      deployed: list(s.deployed).length ? s.deployed : list(d.deployed), source: SOURCE_SET, alsoLedger: true,
    };
  }

  // merge is the envs the tab shows: the ledger's first, each with the one a skill set of its name laid
  // over it (overlay), then the rest the skills set, in the order they were made.
  function merge(set, derived) {
    const mine = list(set).filter(e => e && str(e.name)).map(e => ({ ...e, source: SOURCE_SET }));
    const byName = new Map(mine.map(e => [e.name, e]));
    const out = [], used = new Set();
    for (const d of list(derived)) {
      const s = byName.get(d.name);
      if (s) { out.push(overlay(s, d)); used.add(d.name); } else out.push(d);
    }
    for (const e of mine) if (!used.has(e.name)) out.push(e);
    return out;
  }

  // shortURL is a URL as a card shows it: its host and path, without the scheme or a lone slash, cut
  // to max characters with an ellipsis.
  function shortURL(u, max = 56) {
    const s = str(u).replace(/^https?:\/\//, '').replace(/\/$/, '');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  const MASK = '••••••••••';

  // loginsView is how a card lists the logins GET /api/envs/creds answered: each with its label, user
  // and where to sign in (its own URL, else the env's main page), never its password, which the tab
  // keeps apart; the file they come from, and whether it is not there yet.
  function loginsView(answer, fallbackURL = '') {
    const a = answer || {};
    return {
      file: str(a.file), missing: !!a.missing,
      logins: list(a.logins).filter(l => l && str(l.user)).map(l => ({ label: str(l.label) || 'login', user: l.user, url: safeURL(l.url) || safeURL(fallbackURL) })),
    };
  }

  // card is how an env shows: its head (title, kind, status and tone, when it goes), its main page, its
  // other links, facts, logins file, commands, builds and note, and who told of it, when.
  function card(env, now = Date.now()) {
    const exp = expiresText(env.expires, now);
    const links = [];
    const main = safeURL(env.url);
    for (const l of list(env.links)) { const u = safeURL(l && l.url); if (u && str(l.label) && u !== main) links.push({ label: l.label, url: u }); }
    const tone = toneOf(env, now);
    return {
      name: env.name, title: str(env.title) || env.name, kind: str(env.kind), status: str(env.status), tone: exp.soon && tone === 'ok' ? 'warn' : tone,
      expires: exp.text, expiresSoon: exp.soon, expired: exp.past, url: main, urlText: shortURL(main), links, credsFile: str(env.credsFile),
      fields: list(env.fields).filter(f => f && str(f.label)).map(f => ({ label: f.label, value: str(f.value) })),
      commands: list(env.commands).filter(c => c && str(c.label) && str(c.cmd)).map(c => ({ label: c.label, cmd: c.cmd })),
      deployed: list(env.deployed).filter(d => d && str(d.app)).map(d => ({
        app: d.app, commit: str(d.commit), build: buildOf(d.commit), ref: str(d.ref), when: str(d.at) ? D.ago(d.at, now) : '', at: str(d.at), here: d.here !== false })),
      note: str(env.note),
      source: env.source || SOURCE_SET, alsoLedger: !!env.alsoLedger,
      by: env.source === SOURCE_LEDGER ? 'the ticket tool' : str(env.author),
      updated: str(env.updated) ? D.ago(env.updated, now) : '', updatedAt: str(env.updated),
    };
  }

  const GROUP_MIN = 3; // fields or commands sharing a word before a card gathers them

  // affixes is what every one of values starts and ends with, cut back so each keeps something of its
  // own: the parts a card dims so the rest stands out. Fewer than two values share nothing.
  function affixes(values) {
    const v = list(values).map(str);
    if (v.length < 2) return { pre: '', suf: '' };
    let pre = v[0], suf = v[0];
    for (const x of v) {
      while (!x.startsWith(pre)) pre = pre.slice(0, -1);
      while (!x.endsWith(suf)) suf = suf.slice(1);
    }
    const shortest = Math.min(...v.map(x => x.length));
    if (pre.length >= shortest) pre = pre.slice(0, Math.max(0, shortest - 1));
    while (suf && v.some(x => x.length - pre.length - suf.length < 1)) suf = suf.slice(1);
    return { pre, suf };
  }

  const titleWord = w => w.charAt(0).toUpperCase() + w.slice(1) + (/s$/i.test(w) ? '' : 's');

  // fieldSections are a card's fields in sections: those whose labels end in the same word, GROUP_MIN
  // or more ('auth host', 'cloud host', …), each its own section titled by that word ('Hosts') and
  // labelled by the rest, their shared start and end set apart (affixes); then the others as Details.
  // Each row keeps j, its place among the fields.
  function fieldSections(fields) {
    const rows = list(fields).map((f, j) => ({ label: str(f && f.label), value: str(f && f.value), j }));
    const byWord = new Map();
    for (const r of rows) {
      const m = /^(.+?)\s+(\S+)$/.exec(r.label.trim());
      if (!m) continue;
      const w = m[2].toLowerCase();
      if (!byWord.has(w)) byWord.set(w, []);
      byWord.get(w).push({ ...r, label: m[1] });
    }
    const out = [], used = new Set();
    for (const [w, rs] of byWord) {
      if (rs.length < GROUP_MIN) continue;
      const { pre, suf } = affixes(rs.map(r => r.value));
      out.push({ title: titleWord(w), rows: rs.map(r => ({ ...r, pre, mid: r.value.slice(pre.length, r.value.length - suf.length), suf })) });
      for (const r of rs) used.add(r.j);
    }
    const rest = rows.filter(r => !used.has(r.j)).map(r => ({ ...r, pre: '', mid: r.value, suf: '' }));
    if (rest.length) out.unshift({ title: 'Details', rows: rest });
    return out;
  }

  // commandSections are a card's commands in sections: those whose labels start with the same word,
  // GROUP_MIN or more ('SSH auth', 'SSH cloud', …), each a section of that word ('SSH') labelled by the
  // rest, their commands' shared start and end set apart (affixes); the others first, as Commands.
  // Each row keeps j, its place among the commands.
  function commandSections(commands) {
    const rows = list(commands).map((c, j) => ({ label: str(c && c.label), cmd: str(c && c.cmd), j: c && Number.isInteger(c.j) ? c.j : j }));
    const byWord = new Map();
    for (const r of rows) {
      const m = /^(\S+)\s+(.+)$/.exec(r.label.trim());
      if (!m) continue;
      if (!byWord.has(m[1])) byWord.set(m[1], []);
      byWord.get(m[1]).push({ ...r, label: m[2] });
    }
    const out = [], used = new Set();
    for (const [w, rs] of byWord) {
      if (rs.length < GROUP_MIN) continue;
      const { pre, suf } = affixes(rs.map(r => r.cmd));
      out.push({ title: w, rows: rs.map(r => ({ ...r, pre, mid: r.cmd.slice(pre.length, r.cmd.length - suf.length), suf })) });
      for (const r of rs) used.add(r.j);
    }
    const rest = rows.filter(r => !used.has(r.j)).map(r => ({ ...r, pre: '', mid: r.cmd, suf: '' }));
    if (rest.length) out.unshift({ title: 'Commands', rows: rest });
    return out;
  }

  // cardSections are a card's fields and commands in sections (fieldSections, commandSections), a
  // command labelled '<word> <name>' put beside the row of that name in a gathered section instead
  // ('SSH auth' on the row auth of Hosts) as its action, labelled by the word. Details takes none.
  function cardSections(fields, commands) {
    const fields_ = fieldSections(fields), used = new Set();
    const rowsByName = new Map();
    for (const sec of fields_) {
      if (sec.title === 'Details') continue;
      for (const r of sec.rows) { r.cmds = []; const k = r.label.toLowerCase(); if (!rowsByName.has(k)) rowsByName.set(k, r); }
    }
    list(commands).forEach((c, j) => {
      const m = /^(\S+)\s+(.+)$/.exec(str(c && c.label).trim()), r = m && rowsByName.get(m[2].toLowerCase());
      if (!r || !str(c.cmd)) return;
      r.cmds.push({ label: m[1], cmd: c.cmd, j });
      used.add(j);
    });
    const rest = list(commands).map((c, j) => ({ ...c, j })).filter(c => !used.has(c.j));
    return { fields: fields_, commands: commandSections(rest) };
  }

  // model is the tab's view of a workspace: its cards, and how many are in trouble.
  function model(set, derived, now = Date.now()) {
    const cards = merge(set, derived).map(e => card(e, now));
    return { cards, bad: cards.filter(c => c.tone === 'bad').length, warn: cards.filter(c => c.tone === 'warn').length };
  }

  // stripTitle is the strip button's tip: the tab's name and shortcut, then each env's title and status.
  function stripTitle(cards) {
    const head = `Env (${SHORTCUT})`;
    const lines = list(cards).map(c => `${c.title}${c.status ? ': ' + c.status : ''}${c.expires ? ', ' + c.expires : ''}`);
    return `${head}\n${lines.length ? lines.join('\n') : 'none set for this workspace'}`;
  }

  // stripTone is the strip button's dot: the worst tone of the cards (a wait on others below a
  // warning), '' while there are none.
  function stripTone(cards) {
    const tones = list(cards).map(c => c.tone);
    return ['bad', 'warn', 'wait'].find(t => tones.includes(t)) || (tones.length ? 'ok' : '');
  }

  // workspaceOf is the workspace whose envs show beside the editor of ws ({path, stack}): a stack's
  // group shows its ticket's.
  const workspaceOf = ws => (!ws ? '' : ws.stack && str(ws.stack.parent) ? ws.stack.parent : str(ws.path));

  // ---- the pane (D39: one environment per tab, in the shared pane anatomy)

  const cap = s => { const v = str(s).trim(); return v ? v.charAt(0).toUpperCase() + v.slice(1) : ''; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  // PANE_TONES are a card's tone as the pane head's state word shows it: green done, blue at work,
  // red failed, yellow only for a wait on someone else; a warning stays grey, its words say it.
  const PANE_TONES = { ok: 'done', info: 'prog', bad: 'fail', wait: 'wait', warn: '', dim: '' };

  // steps are what a card being made has so far, as the rows a pane shows while it waits: the env
  // itself, then its links, logins and builds, each ok once the card has it, the first it lacks the
  // one at work, the others open. [] for a card that is not being made (its tone is not info).
  function steps(card) {
    if (!card || card.tone !== 'info') return [];
    const parts = [['env', 'Environment', true, card.title], ['links', 'Links', !!card.url || list(card.links).length > 0, ''],
      ['logins', 'Logins', !!card.credsFile, ''], ['deployed', 'Builds', list(card.deployed).length > 0, '']];
    let live = false;
    return parts.map(([id, label, done, note]) => {
      const state = done ? 'ok' : live ? 'open' : 'run';
      if (state === 'run') live = true;
      return { id, label, state, note: state === 'run' ? str(card.status) : note };
    });
  }

  // headState is the pane head of a card: its title, its kind as the one chip, one state word with
  // its tone ("Ready", "Creating · 2 of 4", "Failed"), and at the right when it goes ("expires in
  // 1d", stale once it ran out) or, without an expiry, when it was set.
  function headState(card) {
    const c = card || {}, st = steps(c), done = st.filter(s => s.state === 'ok').length;
    const word = cap(c.status) || (c.expired ? 'Expired' : '');
    const exp = str(c.expires).replace(/\s*\(.*\)$/, '');
    return { key: str(c.title), chip: kindSaid(c) ? '' : str(c.kind), status: st.length ? `${word} · ${done} of ${st.length}` : word, tone: PANE_TONES[c.tone] || '',
      right: exp || str(c.updated), rightTip: str(c.expires), stale: !!c.expired };
  }
  // kindSaid is whether a card's title names its kind already ("Sandbox e1" of kind sandbox): the
  // head then carries no chip saying it again.
  const kindSaid = c => { const k = str(c.kind).trim().toLowerCase(); return !k || str(c.title).trim().toLowerCase().split(/\s+/).includes(k); };

  // summaryLine is the pane's collapsed line (pa-scale, D43): the env's short name and its state,
  // and for one that goes, in how long: "e1 ready · 1d left", at most 24 chars; '' with no env. The short name is the title without its kind
  // ("Sandbox e1" of kind sandbox is "e1"), else its name.
  function summaryLine(card) {
    if (!card) return '';
    const title = str(card.title).trim(), kind = str(card.kind).trim();
    const short = kind && title.toLowerCase().startsWith(kind.toLowerCase() + ' ') ? title.slice(kind.length + 1).trim() : title || str(card.name);
    const word = (str(card.status) || (card.expired ? 'expired' : '')).toLowerCase();
    const line = [short, word].filter(Boolean).join(' '), left = card.expired ? null : /^expires in (\S+)/.exec(str(card.expires)), full = left ? `${line} · ${left[1]} left` : line;
    return full.length <= 24 ? full : line.length > 24 ? line.slice(0, 23) + '…' : line;
  }

  // TAB_GLYPHS are a tab's state glyph by its card's tone (paneutil.glyph's states).
  const TAB_GLYPHS = { ok: 'ok', info: 'run', bad: 'fail', wait: 'wait', warn: 'open', dim: 'none' };
  // tabWord is what a tab says beside its env's name: its state, whole (the tab cuts it where the row is full), and for one that goes, in how
  // long ("ready · 1d left"): with more than one env the tabs are the pane's head.
  function tabWord(card) {
    const c = card || {}, word = (str(c.status) || (c.expired ? 'expired' : '')).toLowerCase(), left = c.expired ? null : /^expires in (\S+)/.exec(str(c.expires));
    return [word, left ? `${left[1]} left` : ''].filter(Boolean).join(' · ');
  }

  // paneTabs are the pane's tabs, one per env: [{id, label, st, count, on, tip}], st the state glyph
  // and count the tab's words; cur names the one shown, the first when it names none. pick is the
  // name shown.
  function paneTabs(cards, cur = '') {
    const cs = list(cards), pick = (cs.find(c => c.name === cur) || cs[0] || {}).name || '';
    return { pick, tabs: cs.map(c => ({ id: c.name, label: c.title, st: c.expired ? 'fail' : TAB_GLYPHS[c.tone] || 'open', count: tabWord(c), on: c.name === pick,
      tip: [`${c.title}${c.status ? ': ' + c.status : ''}`, c.expires].filter(Boolean).join(', ') })) };
  }

  // linkRows are a card's pages as rows: its main page first, then its others: [{label, url, text, j}],
  // j the link's place among the card's links, -1 for the main page.
  function linkRows(card) {
    const c = card || {};
    return (c.url ? [{ label: 'Main', url: c.url, text: shortURL(c.url), j: -1 }] : []).concat(list(c.links).map((l, j) => ({ label: l.label, url: l.url, text: shortURL(l.url), j })));
  }

  // foldSummary is the dim count of a fold line ("Details 11"): its rows are the labels, the line
  // does not repeat them.
  function foldSummary(sections) {
    const n = list(sections).reduce((k, s) => k + list(s.rows).length, 0);
    return n ? String(n) : '';
  }

  // labelWidth is the label column's width (px) for labels as ink measures them: the longest, from
  // 52 to 200.
  const labelWidth = (labels, ink) => Math.min(200, Math.max(52, Math.ceil(Math.max(0, ...list(labels).map(l => ink(str(l))))) + 2));

  // setBy is the pane's foot line, a whole sentence: who told of the env, when (the pane's moment in
  // words, paneutil.when), and what it replaces.
  function setBy(card, when = (card || {}).updated) {
    const c = card || {};
    if (c.source === SOURCE_LEDGER) return 'From the ticket tool';
    return `Set${c.by ? ' by ' + c.by : ''}${when ? ' ' + when : ''}${c.alsoLedger ? ' (replaces the ticket tool\'s values)' : ''}`;
  }

  // failure is what a pane says of an env in trouble: {title, why}, null for one that is not.
  function failure(card) {
    const c = card || {};
    if (c.tone !== 'bad') return null;
    return { title: `${c.title}: ${c.status || 'expired'}`, why: c.expired ? c.expires : '' };
  }

  // EXAMPLE is what the empty tab shows a skill would run.
  const EXAMPLE = 'workbench env <KEY or path> set sandbox --kind sandbox --status ready --url https://… --cmd "SSH=ssh …"';

  // cutAddress fits a login address on one line of room pixels, measured by ink(text): [head, mid,
  // tail], mid '' where it fits whole. Its "@domain" stays whole while it can, the local part giving
  // way ("verylongmail…@accounts.example.test"); where the domain alone is too wide the local part
  // keeps its first letters and the domain its last labels ("ve…@…sandbox.example.test"); an address
  // with no "@" is cut at its end. The row's copy button still copies all of it.
  const DOTS = '\u2026', LOCAL_MIN = 2;
  function cutAddress(addr, room, ink) {
    const text = String(addr == null ? '' : addr), at = text.lastIndexOf('@');
    if (!text || !(room > 0) || ink(text) <= room) return [text, '', ''];
    const longest = (from, fits) => { let n = 0; for (let i = 1; i <= from.length; i++) { if (fits(from.slice(0, i))) n = i; else break; } return n; };
    if (at < 1) { const n = Math.max(1, longest(text, h => ink(h + DOTS) <= room)); return [text.slice(0, n), DOTS, '']; }
    const local = text.slice(0, at), domain = text.slice(at);
    const n = longest(local, h => ink(h + DOTS + domain) <= room);
    if (n >= 1 && n < local.length) return [local.slice(0, n), DOTS, domain];
    if (n === local.length) return [text, '', ''];
    // the domain alone is too wide: the last labels that fit, the last one whatever the room
    const head = local.slice(0, Math.min(LOCAL_MIN, local.length)), labels = domain.slice(1).split('.'), mid = `${head.length < local.length ? DOTS : ''}@${DOTS}`;
    let keep = 1;
    for (let k = 2; k < labels.length; k++) { if (ink(head + mid + labels.slice(-k).join('.')) <= room) keep = k; else break; }
    return [head, mid, labels.slice(-keep).join('.')];
  }

  return { cutAddress, leftText, buildOf, SOON_MS, TAB, SHORTCUT, TONES, SOURCE_LEDGER, SOURCE_SET, EXAMPLE, safeURL, slug, toneOf, expiresText, sandboxEnv, devEnvEnv, fromTicket, byLabel, overlay, merge, card, model,
    stripTitle, stripTone, workspaceOf, shortURL, MASK, loginsView, affixes, fieldSections, commandSections, cardSections,
    PANE_TONES, steps, headState, tabWord, paneTabs, linkRows, foldSummary, labelWidth, setBy, failure, summaryLine, plural };
})();

if (typeof module !== 'undefined') module.exports = envutil;
