'use strict';
// today.js: the day's own data and Home's Today's list card (CB.today). Today is no page of its own
// (D-30): Home holds the one card Home lacked, today's list (Add a task, the open tasks with their
// deadlines, a tick, Work on this, Delete with Undo), drawn into the host Home gives it (mount). It
// reads, while that card shows, GET /api/today (the day digest: the logical day, when each ticket
// entered its status, the yesterday window and its recap) and /api/today/tasks; GET /api/inbox at boot
// and every INBOX_HIDDEN_EVERY whatever shows, every INBOX_EVERY while the card shows, for the asks,
// Home's PR pips and merge ladder and the badges. Copy standup and Copy detailed (the palette) read the
// digest and the yesterday window's lists when asked, so they work wherever you are. The Agent tab's
// day chat reads context(). Pure helpers live in todayutil.js.

(() => {
  const TODAY_EVERY = 60000;            // ms between reads of the day digest while the card shows
  const TASKS_EVERY = 60000;            // … of today's list
  const INBOX_EVERY = 60000;            // … of the PR inbox
  const INBOX_BUSY = 6000;              // … of the PR inbox while GitHub is being read for it
  const INBOX_HIDDEN_EVERY = 5 * 60000; // … of the PR inbox while the card does not show, as often as the server reads GitHub (inboxTTL)
  const ROLLOVER_PAD = 2000;            // ms after the next day starts that the card reads it
  const SHOW = 6;                       // the open tasks the card lists; "+N more" counts the rest
  const KEEP = { dayStart: 'today.dayStart' };
  const u = todayutil;
  const P = wbprofile;

  const h = v => esc(String(v ?? ''));
  const list = v => (Array.isArray(v) ? v : []);
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const oneLine = s => String(s ?? '').split(/\s+/).filter(Boolean).join(' ');
  const svg = (body, size = 14) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    play: svg('<path d="M5 3.3v9.4l7.3-4.7z"/>', 12),
    trash: svg('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.6 4.5l.6 8.5h5.6l.6-8.5M6.9 7v3.8M9.1 7v3.8"/>', 13),
  };

  const st = {
    host: null, card: null, parts: null,
    today: null, todayErr: '', todayOff: false,
    tasks: null, tasksErr: '', tasksOff: false, taskSeq: 0,
    inbox: null, inboxErr: '', inboxOff: false, inboxAt: 0,
    pastTasks: new Map(), inflight: {}, timers: {}, rollover: 0, refreshAt: null, undo: null, lastHTML: '',
  };

  // ---- requests

  // request sends a call as JSON: {ok, status, json, text}, json null for a plain message. A 401 goes
  // to the login page as api() does.
  async function request(method, path, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch('/api/' + path, opts);
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });
  const said = r => oneLine((r.json && r.json.error) || r.text || 'request failed');

  // once runs a load unless the same one runs already, which it then answers with.
  function once(name, fn) {
    if (st.inflight[name]) return st.inflight[name];
    const p = Promise.resolve().then(fn).catch(err => console.error(err)).finally(() => { st.inflight[name] = null; });
    st.inflight[name] = p;
    return p;
  }

  // schedule runs a load again after ms while the card shows on a visible page.
  function schedule(name, ms, fn) {
    clearTimeout(st.timers[name]);
    st.timers[name] = active() ? setTimeout(() => { st.timers[name] = 0; if (active()) fn(); }, ms) : 0;
  }

  // ---- what shows

  const shown = () => !!st.card && st.card.isConnected;
  const active = () => shown() && !document.hidden;
  const dashData = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  const day = () => (st.today && st.today.day) || null;
  // taskDay is the day today's list is read for: the server's, or the browser's while the day
  // digest cannot answer.
  const taskDay = () => day() || (st.todayOff || st.todayErr ? u.dayKey(Date.now(), store.get(KEEP.dayStart, u.DAY_START)) : null);
  const task = id => list(st.tasks && st.tasks.items).find(i => i.id === id) || null;
  const canEdit = () => !!st.tasks && !st.tasks.readOnly && !st.tasksErr && !st.tasksOff;
  const knownPRs = () => {
    const ib = st.inbox || {}, out = [];
    for (const n of ['mine', 'requested', 'replied', 'quiet', 'activity']) for (const r of list(ib[n])) if (r && u.isPR(r.url)) out.push(r.url);
    for (const t of list(dashData() && dashData().tickets)) for (const r of list(t && t.repos)) if (r && r.pr && u.isPR(r.pr.url)) out.push(r.pr.url);
    return [...new Set(out)];
  };

  // ---- loading

  // loadToday reads the day digest.
  function loadToday() {
    return once('today', async () => {
      const r = await request('GET', 'today').catch(failed);
      const before = day();
      if (r.status === 404) { st.todayOff = true; st.todayErr = ''; }
      else if (!r.ok || !r.json || !r.json.day) st.todayErr = said(r);
      else {
        st.today = r.json;
        st.todayErr = '';
        st.todayOff = false;
        if (/^\d{2}:\d{2}$/.test(r.json.dayStart || '')) store.set(KEEP.dayStart, r.json.dayStart);
        scheduleRollover();
        if (before && before !== r.json.day) newDay();
      }
      render();
      schedule('today', TODAY_EVERY, loadToday);
    });
  }

  // newDay forgets the day before's list once the server's day moved on, and reads the new one.
  function newDay() {
    st.pastTasks.clear();
    st.tasks = null;
    st.tasksErr = '';
    loadTasks();
  }

  // scheduleRollover reads the day digest again once the next day starts (nextDayAt).
  function scheduleRollover() {
    clearTimeout(st.rollover);
    const at = Date.parse((st.today && st.today.nextDayAt) || '');
    if (!at) return;
    st.rollover = setTimeout(() => { st.rollover = 0; if (active()) loadToday(); }, Math.max(0, at - Date.now()) + ROLLOVER_PAD);
  }

  // loadTasks reads today's list. A read is the day's own: one for the day before that is still on
  // its way neither stands in for it nor, once it answers, counts.
  async function loadTasks() {
    const d = taskDay();
    if (!d) return undefined;
    return once('tasks@' + d, async () => {
      const seq = st.taskSeq;
      const r = await request('GET', 'today/tasks?day=' + encodeURIComponent(d)).catch(failed);
      if (d !== taskDay()) return;
      if (r.status === 404 && !(r.json && r.json.error)) st.tasksOff = true;
      else if (!r.ok || !r.json || !Array.isArray(r.json.items)) st.tasksErr = said(r);
      else if (seq === st.taskSeq) { st.tasks = r.json; st.tasksErr = ''; st.tasksOff = false; }
      render();
      schedule('tasks', TASKS_EVERY, loadTasks);
    });
  }

  // loadPast reads the task lists of the yesterday window's days (those the digest says hold tasks),
  // which the standup's finished tasks come from; it answers once all are in.
  function loadPast() {
    const groups = list(st.today && st.today.recap && st.today.recap.yesterday && st.today.recap.yesterday.groups);
    const days = groups.filter(x => x && x.kind === 'tasks').flatMap(g => list(g.days).map(x => x && x.day)).filter(d => d && d !== taskDay() && !st.pastTasks.has(d));
    return Promise.all(days.map(d => request('GET', 'today/tasks?day=' + encodeURIComponent(d)).then(r => {
      if (r.ok && r.json && Array.isArray(r.json.items)) st.pastTasks.set(d, r.json);
    }).catch(() => {})));
  }
  const pastLists = () => Object.fromEntries([...st.pastTasks].filter(([, v]) => v));

  // loadInbox reads the PR inbox (fresh: GitHub read again). Before the profile is in it reads nothing
  // and says nothing of GitHub, so that the generic defaults never latch it off; the profile's arrival
  // reads it (cb:profile).
  async function loadInbox(fresh = false) {
    if (!P.isLoaded()) return;
    if (!P.feature('github')) { st.inboxOff = true; return; }
    if (fresh && st.inflight.inbox) { await st.inflight.inbox; return loadInbox(true); }
    return once('inbox', async () => {
      const r = await request('GET', 'inbox' + (fresh ? '?fresh=1' : '')).catch(failed);
      if (r.status === 404) st.inboxOff = true;
      else if (!r.ok || !r.json) st.inboxErr = said(r);
      else { st.inbox = r.json; st.inboxErr = ''; st.inboxOff = false; }
      st.inboxAt = Date.now();
      CB.emit('inbox', { at: st.inboxAt });
      schedule('inbox', st.inbox && st.inbox.refreshing ? INBOX_BUSY : INBOX_EVERY, loadInbox);
    });
  }

  function refresh() {
    if (!active()) return;
    loadToday().then(() => loadTasks());
    loadInbox();
  }

  // ---- the card

  // mount puts the card into host (Home's side column), or takes it away (null).
  function mount(host) {
    if (st.host === host && shown()) return;
    st.host = host;
    st.lastHTML = '';
    if (!host) { st.card = null; for (const name of Object.keys(st.timers)) clearTimeout(st.timers[name]); return; }
    host.innerHTML = '<div class="hm-head"><h2>Today\'s list</h2><b class="hm-n tk-n"></b><span class="hm-dim hm-headsub tk-sub"></span></div>'
      + '<div class="tk-add"><input class="tk-add-in" type="text" spellcheck="false" autocomplete="off" maxlength="' + (u.TEXT_MAX * 2) + '" aria-label="Add a task"'
      + ' placeholder="Add a task… a key or PR links it, “by Friday” sets a deadline"></div><ul class="tk-rows" aria-label="Today\'s open tasks"></ul><div class="tk-more"></div>';
    st.card = host;
    st.parts = Object.fromEntries(['n', 'sub', 'rows', 'more'].map(k => [k, host.querySelector('.tk-' + k)]));
    st.parts.add = host.querySelector('.tk-add-in');
    host.onclick = onClick;
    host.onchange = e => { const c = e.target.closest('.tk-check'); if (c) setDone(c.closest('.tk-row').dataset.id, c.checked); };
    st.parts.add.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addTyped(st.parts.add); } };
    host.onkeydown = onRowKey;
    render();
    loadToday().then(() => loadTasks());
  }

  // A task's start as a job (taskjob.go, the kind task.start): the latest about a task of the list,
  // by the place its start names.
  const TASK_JOB = 'task.start';
  const taskJobs = () => (CB.activity ? CB.activity.of({ kind: 'job', name: TASK_JOB }) : []);
  const taskJobOf = id => taskJobs().filter(r => r.place && r.place.ref === `task:${taskDay() || ''} ${id}`).sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;
  const jobRuns = r => !!r && typeof jobsutil !== 'undefined' && jobsutil.runs(r);

  // jobLine is a task's start on its row (bg-work 3.4): while it runs, the spinner and its step; once
  // it failed, "Not started" and Retry, until it is retried or cleared. A click on it brings its dialog
  // back as it stands.
  function jobLine(t) {
    const r = taskJobOf(t.id);
    if (!r || (!jobRuns(r) && r.state !== 'failed')) return '';
    const runs = jobRuns(r), words = runs ? (r.job && r.job.step ? 'Starting · ' + r.job.step : 'Starting its work…') : 'Not started';
    return `<span class="tk-jobrow"><button type="button" class="tk-job${runs ? '' : ' bad'}" data-tk="job" data-job="${h(r.id)}" title="${h(r.text + ': show it')}">` +
      `${runs ? '<span class="ld-spin" aria-hidden="true"></span>' : ''}<span class="tk-job-t">${h(words)}</span></button>` +
      `<button type="button" class="tbtn" data-tk="job-retry" data-job="${h(r.id)}"${runs ? ' disabled title="Still starting: it can be retried if it fails"' : ' title="Start it again, as it was asked"'}>Retry</button>` + '</span>';
  }

  // row is an open task: its box, its words, its deadline (orange only when due today or overdue: a
  // task on your list is yours) and, on hover or focus, Work on this and Delete.
  function rowHTML(t) {
    const d = u.dueInfo(t.due, { day: taskDay() || '', now: Date.now() });
    const due = d ? `<span class="tk-due"${d.tier < 2 ? ' data-you' : ''} title="${h(d.tip)}">${h(d.text)}</span>` : '';
    const workTip = t.work ? 'Open its work' : 'Work on this: a session or a task space';
    return `<li class="tk-row" data-id="${h(t.id)}" tabindex="-1"><label class="tk-tick"><input type="checkbox" class="tk-check" aria-label="${h('Done: ' + t.text)}"${canEdit() ? '' : ' disabled'}></label>`
      + `<span class="tk-text" title="${h(t.text)}">${h(t.text)}</span>${jobLine(t)}${due}`
      + `<span class="tk-acts"><button class="tk-ico" data-tk="work" title="${workTip}" aria-label="${h(workTip + ': ' + t.text)}">${ICON.play}</button>`
      + `<button class="tk-ico" data-tk="delete" title="Delete (Del)" aria-label="${h('Delete: ' + t.text)}"${canEdit() ? '' : ' disabled'}>${ICON.trash}</button></span></li>`;
  }

  // render draws the card from today's list, only what changed since it last drew.
  function render() {
    if (!shown()) return;
    const items = list(st.tasks && st.tasks.items), open = u.orderTasks(items, { day: taskDay() || '', now: Date.now() }), done = items.length - open.length;
    const why = st.tasksOff ? 'Today\'s list is not available here' : st.tasksErr ? `Cannot read today's list: ${st.tasksErr}` : '';
    const rows = open.slice(0, SHOW).map(rowHTML).join('');
    const empty = why ? `<li class="tk-empty">${h(why)}</li>` : !st.tasks ? '<li class="tk-empty">Reading today\'s list…</li>' : !open.length ? '<li class="tk-empty">Nothing on today\'s list</li>' : '';
    const sub = done ? `${done} done today` : '';
    const html = JSON.stringify([open.length, sub, rows + empty, open.length - SHOW, canEdit()]);
    if (html === st.lastHTML) return;
    st.lastHTML = html;
    st.parts.n.textContent = st.tasks ? String(open.length) : '';
    st.parts.sub.textContent = sub;
    const had = st.card.contains(document.activeElement) && document.activeElement.closest('.tk-row');
    const at = had ? had.dataset.id : '';
    // a task that comes in eases in, one that goes leaves where it stood, the rest slide to their
    // places and the list's height eases with them (CB.motion.list); the list's first paint just draws
    const draw = () => { st.parts.rows.innerHTML = rows + empty; };
    if (CB.motion) CB.motion.list(st.parts.rows, draw, r => r.dataset.id || '', { box: st.parts.rows });
    else draw();
    st.parts.more.textContent = open.length > SHOW ? `+${open.length - SHOW} more` : '';
    st.parts.add.disabled = !canEdit();
    if (at) focusRow(at);
  }

  const focusRow = id => { const r = st.card && st.card.querySelector(`.tk-row[data-id="${CSS.escape(id)}"]`); if (r) r.focus({ preventScroll: true }); };

  function onClick(e) {
    const b = e.target.closest('[data-tk]');
    if (!b || b.disabled) return;
    const id = b.closest('.tk-row').dataset.id;
    if (b.dataset.tk === 'job') { if (CB.jobs) CB.jobs.open(b.dataset.job); return; }
    if (b.dataset.tk === 'job-retry') { if (CB.activity) CB.activity.retry(b.dataset.job); return; }
    if (b.dataset.tk === 'work') work(id);
    else if (b.dataset.tk === 'delete') remove(id);
  }

  // onRowKey: Space ticks the focused task, Del deletes it, ↑↓ move between tasks.
  function onRowKey(e) {
    const row = e.target.closest && e.target.closest('.tk-row');
    if (!row || e.target !== row || e.altKey || e.metaKey || e.ctrlKey) return;
    const rows = [...st.card.querySelectorAll('.tk-row')], i = rows.indexOf(row);
    if (e.key === ' ') setDone(row.dataset.id, true);
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(row.dataset.id);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const to = rows[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (to) to.focus(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // ---- tasks: operations

  // op posts an operation on today's list and takes the list it answers: {ok, json} or {ok: false,
  // status, text}. A newer day's list (409 with day) reads the day again.
  async function op(body) {
    const d = taskDay();
    if (!d) return { ok: false, status: 0, text: 'the day is not known yet' };
    st.taskSeq++;
    const r = await request('POST', 'today/tasks', { day: d, ...body }).catch(failed);
    if (r.ok && r.json && Array.isArray(r.json.items)) {
      if (d === taskDay()) st.tasks = r.json;
      return { ok: true, json: r.json };
    }
    if (r.status === 409 && r.json && r.json.day) loadToday();
    return { ok: false, status: r.status, text: said(r) };
  }

  // addTyped adds what was typed (todayutil.parseTaskText: refs, the deadline); the text stays in the
  // box when the add fails.
  async function addTyped(inp) {
    const typed = inp.value.trim();
    if (!typed || !canEdit()) return;
    const pre = u.parseTaskText(typed, { day: taskDay(), prs: knownPRs(), projects: u.projectsOf(dashData()) });
    inp.value = '';
    const r = await op({ op: 'add', text: pre.text, ref: pre.ref || { ticket: '', pr: '' }, source: 'typed', ...(pre.due ? { due: pre.due } : {}) });
    if (!r.ok) { if (!inp.value) inp.value = typed; CB.notify.fail({ text: `Cannot add “${clip(pre.text, 60)}”: ${r.text}` }); }
    else if (r.json.duplicate) toast('Already on today\'s list');
    render();
  }

  // setDone ticks a task at once, and puts it back as it was when the server refuses.
  async function setDone(id, done) {
    const before = st.tasks, at = new Date().toISOString();
    if (before) { st.tasks = { ...before, items: list(before.items).map(i => (i.id === id ? { ...i, done, doneAt: done ? at : '' } : i)) }; render(); }
    const r = await op({ op: 'update', id, done });
    if (!r.ok) { st.tasks = before; CB.notify.fail({ text: `Cannot ${done ? 'check' : 'uncheck'} it: ${r.text}` }); loadTasks(); }
    render();
  }

  // remove deletes a task at once, with an Undo (CB.notify.undo) that puts it back where it was.
  async function remove(id) {
    const before = st.tasks, items = list(before && before.items), at = items.findIndex(i => i.id === id), t = items[at];
    if (!t || !canEdit()) return;
    st.tasks = { ...before, items: items.filter(i => i.id !== id) };
    render();
    const r = await op({ op: 'delete', id });
    if (!r.ok) { st.tasks = before; CB.notify.fail({ text: `Cannot delete “${clip(oneLine(t.text), 60)}”: ${r.text}` }); loadTasks(); render(); return; }
    render();
    const item = r.json.deleted || t;
    // Undo (and ⌘Z, CB.notify's) puts it back where it was: the restore op
    CB.notify.undo({ text: `Deleted “${clip(oneLine(t.text), 60)}”`, undone: 'The task is back', undo: { method: 'POST', url: '/api/today/tasks', body: { day: taskDay(), op: 'restore', item, index: at } } })
      .then(o => { if (o.state === 'undone') { loadTasks(); render(); } });
  }

  // work opens a task's work: its ticket's session, its task space, or a new one (CB.taskWork).
  function work(id) {
    const t = task(id);
    if (!t) return;
    const w = obj(t.work);
    if (w.kind === 'code' && w.key) {
      const r = CB.dash && typeof CB.dash.attach === 'function' ? CB.dash.attach(w.key) : null;
      if (!r || !r.ok) { if (r && r.text) toast(r.text); if (CB.dash && CB.dash.details) CB.dash.details(w.key); }
      return;
    }
    if (w.kind && w.path) { if (CB.ws) CB.ws.open(w.path); return; }
    if (!CB.taskWork || typeof CB.taskWork.open !== 'function') { toast('Work on this needs the task workspaces, which this Workbench does not have'); return; }
    CB.taskWork.open(t, taskDay());
  }


  // ---- the standup

  // copyText puts text on the clipboard, saying so (done) or showing it to copy by hand.
  async function copyText(text, done) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      // the Clipboard API needs a secure context: plain http on another host falls back to execCommand
      const back = document.activeElement, ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
    }
    toast(ok ? done : `Cannot copy to the clipboard: ${text}`, ok ? 2600 : 8000);
    return ok;
  }

  // copy puts yesterday on the clipboard: the standup's bullets, or the day in detail (detailed). It
  // reads what it needs first (the digest, today's list and the yesterday window's lists), and says
  // why when the day cannot be read.
  async function copy(detailed = false) {
    if (!st.today) await loadToday();
    if (!st.today) { CB.notify.fail({ text: `Cannot read yesterday: ${st.todayErr || 'the day digest is not available here'}` }); return false; }
    if (!st.tasks) await loadTasks();
    await loadPast();
    const yday = u.yesterdayView({ today: st.today, inbox: st.inbox, data: dashData(), tasks: st.tasks, pastTasks: pastLists() });
    return detailed ? copyText(u.detailText(yday, { win: st.today.windows && st.today.windows.yesterday }), 'Detailed day copied')
      : copyText(u.standupText(yday.standup), 'Standup copied');
  }

  // ---- following the app

  function hiddenInboxDue() {
    if (document.hidden || st.inboxOff || st.inflight.inbox) return false;
    return Date.now() - st.inboxAt >= (st.inbox && st.inbox.refreshing ? INBOX_BUSY : INBOX_HIDDEN_EVERY);
  }

  // followDashboard reads the inbox when it is due while the card does not show, and again once a
  // refresh of the board finished while it does.
  function followDashboard(detail) {
    if (!shown() && hiddenInboxDue()) loadInbox();
    const data = (detail && detail.data) || dashData(), fin = (data && data.refresh && data.refresh.finishedAt) || '';
    if (st.refreshAt !== null && fin && fin !== st.refreshAt && shown()) loadInbox();
    st.refreshAt = fin;
  }

  CB.on('dashboard', followDashboard);
  CB.on('profile', () => { if (shown() || !st.inboxAt) loadInbox(); });
  // the inbox is read at boot (cb:booted), not first when Home shows: a reload into a workspace leads
  // its header and ⌘J with the same PR ask Home would (r14fable-1)
  const bootInbox = () => { if (!st.inboxAt) loadInbox(); };
  if (CB.boot && CB.boot.done) bootInbox(); else CB.on('booted', bootInbox);
  CB.on('today-changed', () => { if (shown()) loadTasks(); });
  // a change to a task's job, its removal (Clear in the list) too, draws the rows again
  let taskJobIds = new Set();
  document.addEventListener('cb:activity', e => {
    const ids = list(e.detail && e.detail.changed), was = taskJobIds;
    taskJobIds = new Set(taskJobs().map(r => r.id));
    if (ids.some(id => was.has(id) || taskJobIds.has(id))) render();
  });
  // The Agent tab or the PRs tab's Ready for review changed a pull request, or may have where Ready for
  // review got no answer, and the server reads GitHub for the inbox again
  CB.on('github-changed', () => { if (shown()) loadInbox(); });
  // A merge run merged a PR (cb:pr-merged, prs.js), and the server read the inbox again as GitHub said
  // so: read here too, Home shown or not, as a workspace header's and ⌘J's "Merge …" ask is the inbox's
  // (C5: it stood minutes after the merge, to the inbox's next read)
  CB.on('pr-merged', () => loadInbox());
  addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  CB.help.push(['Space / Del / ↑↓', "On a task of Home's Today's list: check / delete / move"]);

  window.CB.today = {
    // inboxKnown reports whether the PR inbox answered once, or is off (no GitHub)
    inboxKnown: () => !!st.inboxAt || st.inboxOff,
    // copyStandup and copyDetailed copy yesterday (copy): a promise of whether it was copied
    copyStandup: () => copy(false),
    copyDetailed: () => copy(true),
    // day is the logical day of the last GET /api/today, null before one answered
    day,
    // context is the day as the Agent tab's day chat reads it with each question (todayutil.agentContext);
    // '' before there is anything to read
    context: ({ max = u.CONTEXT_MAX } = {}) => u.agentContext({ now: Date.now(), data: dashData(), today: st.today, inbox: st.inbox, tasks: st.tasks }, { max }),
    // mount draws Today's list card into host, Home's (null: none)
    mount,
    // refresh reads the day, the list and the inbox again
    refresh: () => refresh(),
    // task is a task of today's list by id, null for none
    task,
    // inbox is the last GET /api/inbox, null before one answered: the inventory's asks read its actions
    inbox: () => st.inbox,
    // statusSince is when each ticket entered its status, as the last GET /api/today read it
    statusSince: () => obj(st.today && st.today.statusSince),
  };
})();
