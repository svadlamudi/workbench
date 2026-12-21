'use strict';
// asks.js: CB.asks, the client of the ask model (internal/asks): it reads GET /api/asks as the
// dashboard polls (at most every POLL_EVERY), gives the server's asks to the inventory (source
// 'asks', which replaces the derived ask of the same session), and answers and dismisses asks. An
// answer waits undoMs behind an Undo toast, then goes as POST /api/asks/answer; it resolves to
// {status: delivered | queued | failed | undone, name, mode, error}.
(() => {
  const CB = window.CB;
  const POLL_EVERY = 5000;
  const DISMISSED = 'asks.dismissed';

  let server = [], fetchedAt = 0, loading = null, again = false, told = false;
  const pending = new Set();
  const answered = [];

  const dismissed = () => new Set((store.get(DISMISSED, []) || []).filter(x => typeof x === 'string'));
  const hiddenIds = () => new Set([...pending, ...dismissed(), ...answered.map(a => a.id)]);
  // An ask answered here stays hidden while it is still asked. One the server does not keep (a
  // session's derived ask, a step's) has the same id each time its session waits again, so it is
  // forgotten once the inventory no longer has it: the session moved on, and its next wait shows.
  if (CB.inventory) CB.on('inventory', () => {
    if (!answered.length) return;
    const asked = new Set(CB.inventory.asks().map(a => a.id));
    for (let i = answered.length - 1; i >= 0; i--) if (answered[i].source !== 'asks' && !asked.has(answered[i].id)) answered.splice(i, 1);
  });

  async function load(force = false) {
    if (loading) { again = again || force; return loading; }
    if (!force && Date.now() - fetchedAt < POLL_EVERY) return null;
    fetchedAt = Date.now();
    loading = (async () => {
      try {
        const r = await fetch('/api/asks');
        if (!r.ok) return;
        const j = await r.json();
        server = Array.isArray(j && j.asks) ? j.asks : [];
        if (CB.inventory) CB.inventory.refresh();
        CB.emit('asks', { n: server.length });
      } catch (err) {
        console.error(err);
      } finally {
        loading = null;
        // the first read answered, whatever it said (cb:asks-known): Home stops waiting on it
        if (!told) { told = true; CB.emit('asks-known', {}); }
        if (again) { again = false; load(true); }
      }
    })();
    return loading;
  }

  if (CB.inventory) {
    CB.inventory.addSource('asks', c => {
      const hide = hiddenIds();
      const paths = (c.cards || []).map(x => x.path);
      return { asks: needsutil.fromServer(server.filter(a => needsutil.isOpen(a) && !hide.has(a.id)), paths) };
    });
  }

  function list() {
    const hide = hiddenIds();
    return (CB.inventory ? CB.inventory.asks() : []).filter(a => !hide.has(a.id));
  }

  function obsolete() {
    const hide = dismissed();
    const paths = CB.inventory ? CB.inventory.all().map(i => i.path) : [];
    return needsutil.fromServer(needsutil.obsolete(server).filter(a => !hide.has(a.id)), paths);
  }

  // tmuxOf is the tmux session an ask goes to: the server's, or the dashboard session's of a
  // derived ask (whose session is the session's id or name).
  function tmuxOf(a) {
    if (a.tmux) return a.tmux;
    const data = CB.dash && CB.dash.data ? CB.dash.data() : null;
    const s = ((data && data.sessions) || []).find(x => x && (x.id === a.session || x.name === a.session));
    return (s && s.name) || a.session || '';
  }

  // undoToast says a reply is on its way with Undo for CB.asks.undoMs (the app's toast, CB.toast),
  // and resolves whether Undo was pressed
  function undoToast(text) {
    if (!(CB.asks.undoMs > 0) || !CB.toast) return Promise.resolve(false);
    return CB.toast(text, { ms: CB.asks.undoMs, actions: [{ label: 'Undo', run: () => {} }] }).closed.then(how => how === 'action');
  }

  // answer answers one ask or several (sent together as one message): choices per decision, or
  // text in the user's words.
  // request turns the {ids, choices, text, key, ref} form the plan, the hand-off and the rail preview
  // send into asks and the server's choices (an option index per decision) or a text of the user's.
  function request({ ids = [], choices = [], text = '', key = '', ref = '' }) {
    const known = new Map(list().map(a => [a.id, a]));
    const asks = ids.map(id => known.get(id) || { id, key, ref, title: '' });
    const indexOf = (a, c) => {
      if (typeof c === 'number') return c;
      const d = needsutil.decisionsOf(a)[0];
      return d ? d.options.findIndex(o => o.label === (c && typeof c === 'object' ? c.label : c)) : -1;
    };
    const picks = Array.isArray(choices) ? asks.map((a, i) => choices[i]) : asks.map(a => choices[a.id]);
    const own = picks.map((c, i) => (c && typeof c === 'object' && c.text ? c.text : typeof c === 'string' && indexOf(asks[i], c) < 0 ? c : ''));
    if (text || !own.some(Boolean)) return { asks, opts: { choices: picks.map((c, i) => indexOf(asks[i], c)).filter(i => i >= 0), text } };
    const words = asks.map((a, i) => [a.title, own[i] || (picks[i] && picks[i].label) || ''])
      .filter(([, w]) => w).map(([q, w]) => (q ? `${q}: ${w}` : w));
    return { asks, opts: { choices: [], text: words.length === 1 ? words[0] : 'Decisions: ' + words.map((w, i) => `${i + 1}) ${w}`).join(' ') } };
  }

  // A merge run's ask (merge:<KEY>) is answered by the run itself: Merge again starts from the PR that
  // failed, anything else sends the failure to the workspace agent.
  async function answerMerge(a, { choices = [], text = '' }) {
    const options = needsutil.decisionsOf(a)[0] ? needsutil.decisionsOf(a)[0].options : [];
    const label = text || ((options[choices[0]] || {}).label || '');
    const path = /^retry/i.test(label.trim()) ? '/api/tickets/merge/retry' : '/api/tickets/merge/send';
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: a.key }) });
      return r.ok ? { status: 'delivered' } : { status: 'failed', error: (await r.text()).trim() || r.statusText };
    } catch (err) {
      return { status: 'failed', error: err.message };
    }
  }

  async function answer(asks, { choices = [], text = '' } = {}) {
    if (asks && !Array.isArray(asks) && Array.isArray(asks.ids)) ({ asks, opts: { choices, text } } = request(asks));
    const as = (Array.isArray(asks) ? asks : [asks]).filter(Boolean);
    if (!as.length) return { status: 'failed', error: 'no ask' };
    const key = as[0].key || '';
    for (const a of as) pending.add(a.id);
    CB.emit('asks', { pending: pending.size });
    const n = as.reduce((k, a) => k + needsutil.decisionsOf(a).length, 0);
    const undone = await undoToast(text ? `Sending reply to ${key || 'the agent'}` : `Sending ${n > 1 ? n + ' answers' : 'answer'} to ${key || 'the agent'}`);
    if (undone) {
      for (const a of as) pending.delete(a.id);
      CB.emit('asks', { undone: true });
      return { status: 'undone' };
    }
    let out;
    if (String(as[0].id).startsWith('merge:')) out = await answerMerge(as[0], { choices, text });
    else try {
      const r = await fetch('/api/asks/answer', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: as.map(a => a.id), choices, text, session: tmuxOf(as[0]), key, title: as[0].title || '' }),
      });
      out = r.ok ? await r.json() : { status: 'failed', error: (await r.text()).trim() || r.statusText };
    } catch (err) {
      out = { status: 'failed', error: err.message };
    }
    for (const a of as) pending.delete(a.id);
    if (out.status === 'delivered' || out.status === 'queued') answered.push(...as.map(a => ({ ...a, state: 'answered', answeredAt: Date.now() })));
    if (CB.inventory) CB.inventory.refresh();
    CB.emit('asks', { answered: as.map(a => a.id), status: out.status });
    load(true);
    return out;
  }

  async function dismiss(a, why = '') {
    const id = a && a.id;
    if (!id) return;
    let ok = false;
    try {
      const r = await fetch('/api/asks/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, why }) });
      ok = r.ok;
    } catch { /* kept here instead */ }
    if (!ok) store.set(DISMISSED, [...dismissed(), id].slice(-200));
    server = server.filter(x => x.id !== id || (ok && x.state === 'open'));
    if (CB.inventory) CB.inventory.refresh();
    CB.emit('asks', { dismissed: id });
    load(true);
  }

  CB.asks = {
    undoMs: 10000,
    list,
    // known reports whether GET /api/asks answered once, whatever it said
    known: () => told,
    forWorkspace: path => list().filter(a => a.workspace === path),
    obsolete,
    answered: () => answered.slice(),
    pending: () => [...pending],
    answer,
    dismiss,
    load: () => load(true),
    terminalOf: a => tmuxOf(a || {}),
  };

  CB.on('dashboard', () => { load(); });
  load(true);
})();
