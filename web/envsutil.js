'use strict';
// envsutil.js: pure helpers of the Environments tab (envs.js) and the per-workspace "Waiting for <env>"
// page: the one table of every workspace's envs joined with the ledger's sandboxes (GET /api/envs/all),
// short expiry text, the tab's badge (the dev env queue's waiting count), and the wait banner and the
// queue scoped to one ticket. No DOM, so node tests load it.

const envsutil = (() => {
  const E = typeof envutil !== 'undefined' ? envutil : require('./envutil.js');
  const D = typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js');
  // PU is paneutil, the shared clock of moments (when), looked up when a build is read.
  const PU = () => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js'));
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (typeof v === 'string' ? v : '');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const baseName = p => str(p).replace(/\/+$/, '').split('/').pop();
  const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;

  // shortSpan is a span in the table's words: 25 m, 3 h, 2 d.
  function shortSpan(ms) {
    const a = Math.abs(ms);
    if (a < HOUR) return `${Math.max(1, Math.round(a / MIN))} m`;
    if (a < 2 * DAY) return `${Math.round(a / HOUR)} h`;
    return `${Math.round(a / DAY)} d`;
  }

  const FULL_LIFE = 7 * DAY; // the time left that fills an env's bar

  // expiry is an env's Expires cell, {text, tone, tip, pct}: the words the Env card says it in
  // (envutil.leftText: 'in 3h', warn within a day; 'ran out 2h ago', bad), '–' with none; pct is the
  // time left as a share of a week, for its bar.
  function expiry(expires, now = Date.now()) {
    const t = Date.parse(str(expires));
    if (Number.isNaN(t)) return { text: '–', tone: 'dim', tip: 'No expiry recorded', pct: 0 };
    const tip = `${t > now ? 'Expires' : 'Ran out'} ${D.clockAt(expires, now)}`;
    if (t <= now) return { text: E.leftText(expires, now), tone: 'bad', tip, pct: 0 };
    return { text: E.leftText(expires, now), tone: t - now < E.SOON_MS ? 'warn' : 'dim', tip, pct: Math.max(4, Math.min(100, Math.round(((t - now) / FULL_LIFE) * 100))) };
  }

  // commitURL is the page of a commit on the host of a pull request of the same repo; '' when pr is no
  // pull request's URL or hash no hash.
  function commitURL(pr, hash) {
    const m = /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+/.exec(str(pr));
    return m && /^[0-9a-f]{7,40}$/i.test(str(hash)) ? `${m[1]}/commit/${hash}` : '';
  }

  const STALE_BUILD = DAY; // a build deployed longer ago than this dims

  // builds are an env's builds as the table lists them, one per app: {app, hash, dirty, text, label,
  // when, stale, url, tip}: the commit as the Env card shows it (envutil.buildOf, text), the app and
  // the age of its deploy (label, by the shared clock, paneutil.when: "api 2h ago", the app alone
  // with no time), a link to the commit when the ticket has a pull request in a repo of the app's
  // name (prs: repo name → PR URL), and a tooltip saying it all in words, the commit's hash first.
  function builds(deployed, { prs = new Map(), now = Date.now() } = {}) {
    return list(deployed).filter(d => d && d.app).map(d => {
      const b = d.build || E.buildOf(d.commit), at = Date.parse(str(d.at)), url = commitURL(prs.get(d.app), b.full);
      const when = Number.isNaN(at) ? '' : PU().when(d.at, now);
      const tip = [`${d.app}: ${b.hash ? 'commit ' + b.full : 'no commit recorded'}`, b.dirty && 'with uncommitted changes of its worktree', when && `deployed ${when} (${D.clockAt(d.at, now)})`,
        url ? 'Click to open the commit' : ''].filter(Boolean).join('\n');
      return { app: d.app, hash: b.hash, dirty: b.dirty, text: `${d.app}${b.text ? ' ' + b.text : ''}`, label: when ? `${d.app} ${when}` : d.app, when,
        stale: !Number.isNaN(at) && now - at > STALE_BUILD, url, tip };
    });
  }

  // buildsText is an env's builds in a line, by app and age: "api 2h ago · web Thu 23:20".
  const buildsText = (deployed, now = Date.now()) => builds(deployed, { now }).map(b => b.label).join(' · ');

  // BUILDS_SHOWN are the builds a row of the table shows; the rest fold into a chip "+N".
  const BUILDS_SHOWN = 2;
  // buildCell is a row's builds as its cell shows them: {shown, more: {text, tip} or null}, more the
  // chip of those past BUILDS_SHOWN, its tooltip listing them a line each.
  function buildCell(list) {
    if (list.length <= BUILDS_SHOWN) return { shown: list, more: null };
    const rest = list.slice(BUILDS_SHOWN);
    return { shown: list.slice(0, BUILDS_SHOWN), more: { text: `+${rest.length}`, tip: rest.map(b => b.label).join('\n') } };
  }

  // COLUMNS are the table's columns, each with what its tooltip says of it.
  const COLUMNS = [['Workspace', 'The workspace the environment belongs to: click its key to open it'], ['Name', 'The environment'],
    ['Kind', 'A ticket\'s own sandbox, the shared dev env, or what a skill set'], ['Status', 'How it stands, as its tool last said'],
    ['Expires', 'When it is torn down: the bar is the time left, of a week'], ['URL', 'Its main page'],
    ['Builds', 'What is deployed there: each app and how long ago, its commit in its tooltip; + marks uncommitted changes, a dimmed one is older than a day']];
  const KIND_TIPS = { sandbox: 'A sandbox of this ticket alone, made by the ticket tool', 'dev-env': 'The shared dev env: one ticket at a time, by its lock' };
  const kindTip = kind => KIND_TIPS[kind] || (kind && kind !== '–' ? `Set by a skill as ${kind}` : 'No kind given');
  const TONE_WORDS = { ok: 'fine', info: 'on its way', wait: 'waiting', warn: 'needs a look', bad: 'in trouble', dim: 'idle' };
  // statusTip says a row's status in a sentence: its words, how that stands, and who told of it.
  const statusTip = r => `${r.status}: ${TONE_WORDS[r.tone] || 'unknown'}${r.card && r.card.by ? `, as ${r.card.by} says` : ''}`;

  const TONE_ORDER = ['bad', 'warn', 'info', 'ok', 'dim'];
  const toneRank = t => { const i = TONE_ORDER.indexOf(t); return i < 0 ? TONE_ORDER.length : i; };

  // rows is the table: every workspace's envs, the ledger's sandbox of its ticket laid under a set env
  // of its name (envutil.merge), and the sandboxes of tickets whose space is gone (gone). Worst status
  // first. tickets are the board's, naming each key's title.
  // said reports a row that says something: a status, an expiry, a URL, a build, or anything its card
  // would show. The shared dev env noted in a workspace that is not on it is no row: its record there
  // holds the env's standing hosts and commands alone (fields, commands), the same in every workspace,
  // and says nothing of this one, so those two do not make a row of that kind.
  const STANDING = ['fields', 'commands'];
  const said = r => r.status !== '–' || r.expires.text !== '–' || !!r.url || r.buildList.length > 0 || !!(r.card && r.card.note) ||
    ['links', 'logins', ...STANDING].some(k => !(r.kind === 'dev-env' && STANDING.includes(k)) && list(r.card && r.card[k]).length > 0);

  function rows(all, { tickets = [], now = Date.now() } = {}) {
    const titles = new Map(list(tickets).filter(t => t && t.key).map(t => [t.key, str(t.title)]));
    const prsOf = key => new Map(list((list(tickets).find(t => t && t.key === key) || {}).repos).filter(r => r && r.name && r.pr && r.pr.url).map(r => [r.name, r.pr.url]));
    const groups = new Map();
    const groupOf = (ws, key) => {
      const id = ws || `ledger:${key}`;
      if (!groups.has(id)) groups.set(id, { workspace: ws, key: key || '', set: [], derived: [] });
      const g = groups.get(id);
      if (!g.key && key) g.key = key;
      return g;
    };
    for (const w of list(all && all.workspaces)) if (w && w.workspace) groupOf(w.workspace, str(w.key)).set.push(...list(w.envs));
    for (const s of list(all && all.sandboxes)) {
      if (!s || !s.key) continue;
      const env = E.sandboxEnv({ key: s.key, sandbox: s.sandbox }, now);
      if (env) groupOf(str(s.workspace), s.key).derived.push(env);
      if (s.title && !titles.get(s.key)) titles.set(s.key, s.title);
    }
    const out = [];
    for (const g of groups.values()) {
      const raw = new Map(E.merge(g.set, g.derived).map(e => [e.name, e]));
      for (const c of E.model(g.set, g.derived, now).cards) {
        out.push({
          id: `${g.workspace || 'ledger:' + g.key}#${c.name}`, workspace: g.workspace, key: g.key, title: titles.get(g.key) || '',
          wsName: g.key || baseName(g.workspace) || '–', name: c.name, envTitle: c.title, kind: c.kind || '–', status: c.status || '–', tone: c.tone,
          expires: expiry((raw.get(c.name) || {}).expires, now), url: c.url, urlText: c.urlText, builds: buildsText(c.deployed, now), buildList: builds(c.deployed, { prs: prsOf(g.key), now }),
          gone: !g.workspace, card: c,
        });
      }
    }
    return out.filter(said).sort((a, b) => toneRank(a.tone) - toneRank(b.tone) || a.wsName.localeCompare(b.wsName) || a.name.localeCompare(b.name));
  }

  // summary is the tab head's line: counts with their units, then what needs a look.
  function summary(rs) {
    const ws = new Set(list(rs).map(r => r.workspace || r.key)).size;
    const bad = rs.filter(r => r.tone === 'bad').length, soon = rs.filter(r => r.expires.tone === 'warn').length;
    return [`${plural(rs.length, 'environment')} in ${plural(ws, 'workspace')}`, bad ? `${bad} in trouble` : '', soon ? `${soon} expiring within a day` : ''].filter(Boolean).join(' · ');
  }

  // badge is the tab's badge: the tickets waiting for the dev env's lock, null at 0.
  function badge(data, envName) {
    const n = D.queueCount(data);
    if (!n) return null;
    const waiters = D.queueView(data).waiters.map(w => `#${w.pos} ${w.key}`).join(', ');
    return { n, you: false, tip: `${plural(n, 'ticket')} waiting for the ${envName} lock: ${waiters}` };
  }

  // waiting is how ticket key stands in the dev env's queue while it waits in line: {pos, of,
  // holderKey, left, reason}; null when it holds the lock, is parked or is not in the queue.
  function waiting(data, key, now = Date.now()) {
    const v = D.queueView(data), me = v.waiters.find(w => w.key === key);
    if (!me) return null;
    const h = v.holder, exp = h ? Date.parse(h.expires) : NaN;
    return { pos: me.pos, of: v.waiters.length, holderKey: h ? h.key : '', reason: me.reason, left: Number.isNaN(exp) || exp <= now ? '' : `~${shortSpan(exp - now)}` };
  }

  // whoOf names the agent working a ticket's workspace (D20): 'this workspace' for this one, else
  // its crew name when the board has one, else the workspace key's agent.
  const whoOf = (data, key, mine) => {
    if (key === mine) return 'this workspace';
    const t = list(data && data.tickets).find(x => x && x.key === key);
    return str(t && t.crew && t.crew.name) || `${key}'s agent`;
  };

  // banner is the yellow wait line: "Waiting: dev queue #2 · PROJ-9 holds it for ~25 m · <meanwhile>".
  function banner(w, envName, { holderName = '', meanwhile = '' } = {}) {
    if (!w) return '';
    const who = holderName ? `${holderName} holds it (${w.holderKey})` : `${w.holderKey} holds it`;
    const holder = w.holderKey ? ` · ${who}${w.left ? ` for ${w.left}` : ''}` : ' · nobody holds it';
    return `Waiting: ${envName} queue #${w.pos}${holder}${meanwhile ? ' · ' + meanwhile : ''}`;
  }

  // scopedQueue is the wait page's table: the holder, then the waiters up to one after this ticket,
  // each {pos, who, key, what, when, me, holder}.
  function scopedQueue(data, key, now = Date.now()) {
    const v = D.queueView(data), out = [];
    if (v.holder) {
      const exp = Date.parse(v.holder.expires), left = Number.isNaN(exp) || exp <= now ? '' : ` · ~${shortSpan(exp - now)} left`;
      out.push({ pos: 1, who: whoOf(data, v.holder.key, key), key: v.holder.key, what: `holds it${v.holder.reason ? ' · ' + v.holder.reason : ''}`,
        when: `since ${D.clockAt(v.holder.since, now)}${left}`, me: v.holder.key === key, holder: true });
    }
    const mine = v.waiters.findIndex(w => w.key === key);
    const shown = mine < 0 ? v.waiters.slice(0, 3) : v.waiters.slice(0, mine + 2);
    shown.forEach((w, i) => out.push({
      pos: out.length + 1, who: whoOf(data, w.key, key), key: w.key, what: w.reason || w.title || '', me: w.key === key, holder: false,
      when: w.key === key ? (i === 0 ? 'next' : `#${w.pos}`) : mine >= 0 && i > mine ? 'after you' : `#${w.pos}`,
    }));
    return out;
  }

  // turnText is the WHEN IT'S YOUR TURN card, as today's rule has it: a missed turn goes to the back
  // of the line.
  function turnText(envName, minutes) {
    return { lead: `You: sign in on ${envName}`,
      rest: `, the rail badge turns orange and Home lists it with the exact sign-in. Miss it for ${minutes} minutes and you go to the back of the line, not out.` };
  }

  // granted says the lock was handed to ticket key and waits to be taken up: "Sign in & go".
  function granted(data, key) {
    const t = list(data && data.tickets).find(x => x && x.key === key);
    return !!t && t.devEnvLock === 'pending';
  }

  // kindsDiffer says the rows are of more than one kind: else the Kind column says nothing
  const kindsDiffer = rows => new Set((rows || []).map(r => r.kind)).size > 1;

  return { COLUMNS, kindTip, kindsDiffer, statusTip, shortSpan, expiry, commitURL, builds, buildsText, BUILDS_SHOWN, buildCell, rows, summary, badge, waiting, banner, scopedQueue, turnText, granted };
})();

if (typeof module !== 'undefined') module.exports = envsutil;
