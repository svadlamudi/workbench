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
  const TONES = ['ok', 'info', 'warn', 'bad', 'dim'];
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
    if (exp <= now) return { text: `ran out ${D.ago(expires, now)}`, soon: false, past: true };
    return { text: `expires ${D.ago(expires, now)} (${D.clockAt(expires, now)})`, soon: exp - now < SOON_MS, past: false };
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
    else if (t.devEnvQueue > 0) [status, tone] = [`#${+t.devEnvQueue} in the queue`, 'info'];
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
        app: d.app, commit: str(d.commit), ref: str(d.ref), when: str(d.at) ? D.ago(d.at, now) : '', at: str(d.at), here: d.here !== false })),
      note: str(env.note),
      source: env.source || SOURCE_SET, alsoLedger: !!env.alsoLedger,
      by: env.source === SOURCE_LEDGER ? 'the ticket tool' : str(env.author),
      updated: str(env.updated) ? D.ago(env.updated, now) : '',
    };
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
    return lines.length ? `${head}\n${lines.join('\n')}` : `${head}: none set for this workspace`;
  }

  // stripTone is the strip button's dot: the worst tone of the cards, '' while none is in trouble or
  // there are none.
  function stripTone(cards) {
    const tones = list(cards).map(c => c.tone);
    return tones.includes('bad') ? 'bad' : tones.includes('warn') ? 'warn' : tones.length ? 'ok' : '';
  }

  // workspaceOf is the workspace whose envs show beside the editor of ws ({path, stack}): a stack's
  // group shows its ticket's.
  const workspaceOf = ws => (!ws ? '' : ws.stack && str(ws.stack.parent) ? ws.stack.parent : str(ws.path));

  // EXAMPLE is what the empty tab shows a skill would run.
  const EXAMPLE = 'workbench env <KEY or path> set sandbox --kind sandbox --status ready --url https://… --cmd "SSH=ssh …"';

  return { TAB, SHORTCUT, TONES, SOURCE_LEDGER, SOURCE_SET, EXAMPLE, safeURL, slug, toneOf, expiresText, sandboxEnv, devEnvEnv, fromTicket, byLabel, overlay, merge, card, model,
    stripTitle, stripTone, workspaceOf, shortURL, MASK, loginsView };
})();

if (typeof module !== 'undefined') module.exports = envutil;
