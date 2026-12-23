'use strict';
// taskwork.js: Work on this ▸ for a task of today's list. The Work on task dialog (CB.taskWork.open),
// styled as Start Ticket Session, starts the work through POST /api/taskspaces (taskspace.go): a
// Code task becomes a no-ticket item whose ticket session starts, shown as the board shows a new
// item's session; a Research or Other task becomes a task space, <spaces_dir>/task-<slug>/, which
// opens as a workspace tab in the agent layout (app.js) with a new chat whose first question is the
// instructions (CB.agent.newChat). The title, kind and instructions come filled in from the task
// (taskworkutil.js); the agent, model and effort picked last come back. An image pasted or dropped
// on the instructions goes in as its absolute path (CB.attach.textarea), and with the first question
// of a task space's chat. CB.taskWork is the API: open(task, day, {kind}) and openWork(work), which
// shows the work a task has.

(() => {
  const PICK = 'taskWork.pick'; // the agent, model and effort picked last, as wtutil.walkSettings keeps them
  const WARN_AT = 0.85;         // of the instructions' limit, from where the dialog counts their bytes
  const KIND_TIPS = {
    code: 'Work on code: a no-ticket item and its ticket session, as New ticket workspace makes them',
    research: 'Find things out: a task space with TASK.md, whose agent searches the web and writes its notes there',
    other: 'Anything else: a task space with TASK.md and its agent, as for research',
  };
  const CODEX_TIP = 'A Code task starts a ticket session, which runs Claude';
  const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  const CODE = taskworkutil.CODE;
  let translit = null; // web/translit.json once asked for: a promise of the table the previews spell names with

  const list = v => (Array.isArray(v) ? v : []);
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const board = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  // changed tells today's list that a task's work changed, so that it loads again.
  const changed = day => CB.emit('today-changed', { day });

  // A start runs as a job (taskjob.go, the kind task.start): the dialog becomes its view (watchStart),
  // and today's list loads again once one ends, in every tab.
  const TASK_JOB = 'task.start';
  CB.on('activity', d => { if (list(d && d.ended).some(r => r && r.job && r.job.name === TASK_JOB)) changed(); });
  if (CB.jobs) CB.jobs.kind(TASK_JOB, { dialog: r => showStart(r), land: r => openStart(r) });

  // watchStart makes the dialog m its job's view (CB.jobs.watch, bg-work 3.1): the line and Run in
  // background, focused; ended, what it made with Open workspace and Done, or why not with Close and
  // Try again. Open shows the work as a start did (follow); nothing opens by itself.
  function watchStart(m, record, close, base = 'Work on task') {
    for (const x of m.querySelectorAll('.form > :not(h2):not(.wm-hd):not(.row-btns)')) x.remove();
    CB.jobs.watch(m, record, { close: () => close(true), base, open: r => openStart(r) });
    const b = m.querySelector('.row-btns .btn.ok');
    if (b) b.focus({ preventScroll: true });
  }

  // openStart shows what a start's job made, as a start did: the item (and its session) or the task
  // space, whose agent then gets the instructions the job kept.
  function openStart(r) {
    const a = r && r.job && r.job.result;
    if (!a) return;
    if (a.error) { showItem(a); return; }
    follow(a, { title: a.title || '', instructions: a.instructions || '', agent: a.agent, model: a.model, effort: a.effort });
  }

  // showStart brings a start's dialog back as it stands: from the bell, or Open on its record.
  function showStart(record) {
    document.querySelector('.modal.tw-dialog')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new tw-dialog';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'twHead');
    m.innerHTML = '<div class="form"><h2 id="twHead">Work on task</h2><div class="row-btns"></div></div>';
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const close = giveBack => {
      m.remove();
      if (document.querySelector('.modal')) return;
      back.classList.add('hidden');
      back.onclick = null;
      if (giveBack && opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    back.onclick = () => close(true);
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } });
    watchStart(m, record, close);
  }

  // post sends a request as JSON: {ok, status, json, text}, also when the network fails; a 401 goes to
  // the login page as api() does.
  async function post(path, body) {
    try {
      const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  function loadTranslit() {
    if (!translit) translit = fetch('translit.json').then(r => (r.ok ? r.json() : {})).catch(() => ({}));
    return translit;
  }

  // loadClones asks for the clones (under clones_dir) a Code task's item may be noted to work in.
  async function loadClones() {
    const res = await fetch('/api/taskspaces/repos');
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    if (!res.ok) throw new Error((json && json.error) || text.trim() || res.statusText);
    return list(json && json.repos).filter(x => typeof x === 'string');
  }

  // open shows the Work on task dialog for a task of day's list (the Today page's day when not given),
  // an item as GET /api/today/tasks has it: its title, kind (opts.kind, the tidy agent's guess, else
  // the task's own kind, else research), instructions, the repos of a Code task, and the agent, model
  // and effort. A task with work shows its work instead.
  function open(task, day, opts = {}) {
    if (!task || typeof task !== 'object' || typeof task.id !== 'string' || !task.id) return;
    if (task.work && task.work.kind) { openWork(task.work); return; }
    if (!day && CB.today && typeof CB.today.day === 'function') day = CB.today.day();
    document.querySelector('.modal.tw-dialog')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const saved = wtutil.walkSettings(store.get(PICK, null));
    const picks = { claude: { ...saved.claude }, codex: { ...saved.codex } }; // what each agent's model and effort read
    let kind = taskworkutil.kindOf(task, opts && opts.kind), agent = saved.agent, busy = false, repos = null, table = null;
    const radios = (items, attr) => items.map(([id, label, tip]) => `<button type="button" role="radio" data-${attr}="${esc(id)}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(label)}</button>`).join('');
    const m = document.createElement('div');
    m.className = 'modal dash-new tw-dialog';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'twHead');
    m.innerHTML = `<div class="form"><h2 id="twHead">Work on task</h2>
      <label for="twTitle">Title</label><input id="twTitle" class="tw-title" maxlength="${taskworkutil.LIMITS.title}" autocomplete="off">
      <label id="twKindHead">Kind</label>
      <div class="dn-mode tw-kind" role="radiogroup" aria-labelledby="twKindHead">${radios(taskworkutil.kinds().map(k => [k, taskworkutil.KIND_LABELS[k], KIND_TIPS[k]]), 'kind')}</div>
      <div class="dn-hint tw-plan"></div>
      <label for="twIns">Instructions <span class="dn-sub">the work starts from them</span></label>
      <textarea id="twIns" class="tw-ins" rows="8" spellcheck="false"></textarea>
      <div class="dn-hint tw-ins-hint"></div>
      <div class="dn-part" data-part="${CODE}"><label id="twReposHead">Repos <span class="dn-sub">noted in the item's brief, optional</span></label>
        <div class="cw-repos tw-repos" data-wm-fit="grid" role="group" aria-labelledby="twReposHead"><div class="dn-hint"><span class="ld-spin"></span>Looking for the clones${esc(taskworkutil.clonesUnder())}…</div></div></div>
      <label id="twAgentHead">Agent</label>
      <div class="dn-mode tw-agent" role="radiogroup" aria-labelledby="twAgentHead">${radios(wtutil.AGENTS.map(a => [a, wtutil.agentLabel(a)]), 'agent')}</div>
      <div class="dn-row">
        <div class="dn-field"><label for="twModel">Model</label><input id="twModel" class="model" spellcheck="false" autocomplete="off" placeholder="default" list="twModels"></div>
        <div class="dn-field"><label for="twEffort">Effort</label><select id="twEffort" class="effort"></select></div>
      </div>
      <div class="tw-status hidden" aria-live="polite"><span class="ld-spin"></span><span class="tw-status-text"></span></div>
      <div class="err" role="alert"></div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">Start</button></div></div>
      <datalist id="twModels"></datalist>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [title, plan, ins, insHint, reposBox, model, effort, status, statusText, err, ok, kinds, agents, models] =
      ['.tw-title', '.tw-plan', '.tw-ins', '.tw-ins-hint', '.tw-repos', '.model', '.effort', '.tw-status', '.tw-status-text', '.err', '.ok', '.tw-kind', '.tw-agent', '#twModels'].map(s => $(s, m));
    title.value = taskworkutil.titleOf(task);
    ins.value = taskworkutil.instructions(task);
    CB.attach?.textarea(ins, { kind: 'instructions' });
    const first = { title: title.value, ins: ins.value, kind };
    const dirty = () => title.value !== first.title || ins.value !== first.ins || kind !== first.kind;

    // close takes the dialog away; giving the keyboard back to what opened it suits a cancel, not a
    // start, which shows the work elsewhere.
    const close = giveBack => {
      m.remove();
      if (document.querySelector('.modal')) return;
      back.classList.add('hidden');
      back.onclick = null;
      if (giveBack && opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    // dismiss is a click outside or Esc, which could be a slip: with something changed the dialog goes
    // at once, its Undo bringing it back as it was (CB.modal.aside).
    const dismiss = () => {
      if (m.dataset.job) { close(true); return; } // its job runs on
      if (busy) return;
      if (!dirty()) { close(true); return; }
      CB.modal.aside(m, { text: 'Closed Work on task: what you changed is dropped', close: () => close(true), open: () => { back.classList.remove('hidden'); back.onclick = dismiss; } });
    };

    // shown is the agent the work runs on: a Code task's ticket session runs Claude, whatever was picked.
    const shown = () => (kind === CODE ? wtutil.AGENTS[0] : agent);
    const keepPick = () => { picks[shown()] = { model: model.value.trim(), effort: effort.value }; };

    function syncAgent() {
      const a = shown();
      for (const b of agents.children) {
        const on = b.dataset.agent === a, off = kind === CODE && !on;
        b.setAttribute('aria-checked', String(on));
        b.setAttribute('aria-disabled', String(off));
        b.tabIndex = on ? 0 : -1;
        if (off) b.title = CODEX_TIP; else b.removeAttribute('title');
      }
      models.innerHTML = wtutil.modelsOf(a).map(x => `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join('');
      effort.innerHTML = '<option value="">Default</option>' + wtutil.effortsOf(a).map(x => `<option value="${esc(x)}">${esc(wtutil.effortLabel(x))}</option>`).join('');
      model.value = picks[a].model;
      effort.value = picks[a].effort;
    }

    function setAgent(a, focus) {
      keepPick();
      agent = a;
      syncAgent();
      if (focus) $(`[data-agent="${a}"]`, agents).focus();
    }

    function setKind(k, focus) {
      keepPick();
      kind = k;
      for (const b of kinds.children) { const on = b.dataset.kind === k; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
      for (const p of m.querySelectorAll('.dn-part')) p.classList.toggle('hidden', p.dataset.part !== k);
      if (k === CODE && !repos) loadRepos();
      syncAgent();
      update();
      err.textContent = '';
      if (focus) $(`[data-kind="${k}"]`, kinds).focus();
    }

    // update says what Start makes, and counts the instructions' bytes as they near the limit.
    function update() {
      const t = title.value.trim(), data = board();
      if (kind === CODE) {
        const n = taskworkutil.criteria(ins.value).length;
        const key = t && table && typeof dashutil.noTicketKey === 'function' && typeof dashutil.boardKeys === 'function' ? dashutil.noTicketKey(t, dashutil.boardKeys(data), table) : '';
        plan.innerHTML = `Makes a no-ticket item${key ? ` <code>${esc(key)}</code>` : ''} and starts its ticket session, as New ticket workspace does: `
          + `the instructions are its guidance${n ? `, their ${n} list item${n === 1 ? '' : 's'} its acceptance criteria` : ''}.`;
      } else {
        const dir = taskworkutil.spacesDir(data), name = taskworkutil.spaceName(t, task.id, table || {});
        const taken = !!dir && S.projects.some(p => p.path === dir + '/' + name);
        // the path reads as words, breaking after a slash or a hyphen, never inside a word
        const path = `${dir ? tilde(dir) + '/' : ''}${name}/`.split('/').map(esc).join('/<wbr>');
        plan.innerHTML = `Makes <span class="tw-path">${path}</span>${taken ? ' (a number follows: the name is taken)' : ''} `
          + 'with TASK.md, the task\'s files in resources/ and notes/ for what the agent finds, then opens it beside its agent and asks it the instructions.';
      }
      const size = taskworkutil.bytes(ins.value.replace(/\r\n?/g, '\n').trim()), max = taskworkutil.LIMITS.instructions;
      insHint.textContent = size > max * WARN_AT ? `${size.toLocaleString()} of ${max.toLocaleString()} bytes` : '';
      insHint.classList.toggle('warn', size > max * WARN_AT && size <= max);
      insHint.classList.toggle('over', size > max);
    }

    async function loadRepos() {
      repos = [];
      try {
        const clones = await loadClones();
        if (!m.isConnected) return;
        repos = taskworkutil.repoChoices(clones, task, board());
        reposBox.innerHTML = repos.length
          ? repos.map(r => `<label class="ds-check"><input type="checkbox" value="${esc(r.name)}"${r.on ? ' checked' : ''}><span>${esc(r.name)}</span></label>`).join('')
          : `<div class="dn-hint">${esc(taskworkutil.noClonesText())}</div>`;
      } catch (e) {
        if (m.isConnected) reposBox.innerHTML = `<div class="dn-hint dn-warn">Cannot list the clones${esc(taskworkutil.clonesUnder())}: ${esc(e.message)}</div>`;
      }
    }
    const pickedRepos = () => [...reposBox.querySelectorAll('input:checked')].map(b => b.value);

    // remember keeps the models and efforts typed for each agent, and the agent picked: a Code task's
    // Claude is no pick.
    function remember() {
      let w = saved;
      for (const a of wtutil.AGENTS) w = wtutil.pickWalk(wtutil.pickWalk(w, { agent: a }), picks[a]);
      store.set(PICK, { ...w, agent: kind === CODE ? saved.agent : agent });
    }

    async function submit() {
      if (busy || m.dataset.job) return;
      err.textContent = '';
      keepPick();
      const a = shown(), typed = model.value.trim();
      if (typed && !wtutil.modelOf(typed)) { err.textContent = 'A model is an alias such as opus, or a full model name'; model.focus(); return; }
      const req = taskworkutil.request({ title: title.value, kind, instructions: ins.value, agent: a, model: wtutil.modelOf(typed), effort: wtutil.effortOf(a, effort.value), repos: pickedRepos() });
      if (req.message) {
        err.textContent = req.message;
        ({ title, kind: $('[aria-checked="true"]', kinds), instructions: ins, repos: reposBox.querySelector('input') || ok })[req.field].focus();
        return;
      }
      remember();
      busy = true;
      ok.disabled = true;
      statusText.textContent = kind === CODE ? 'Making the no-ticket item and starting its ticket session…' : 'Making the task space…';
      status.classList.remove('hidden');
      const { cols, rows } = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : { cols: 120, rows: 32 };
      const r = await post('taskspaces', { ...req.body, day, id: task.id, cols, rows, job: true });
      busy = false;
      ok.disabled = false;
      status.classList.add('hidden');
      const j = r.json || {};
      if (r.ok && j.job && CB.jobs) { CB.jobs.started(j.job); watchStart(m, j.job, close); return; }
      if (r.status === 409 && j.work) { close(false); changed(day); toast('The task has work already: showing it', 5000); openWork(j.work); return; }
      err.textContent = wtutil.errorText(r);
    }

    back.onclick = dismiss;
    title.addEventListener('input', update);
    ins.addEventListener('input', update);
    kinds.addEventListener('click', e => { const b = e.target.closest('[data-kind]'); if (b && b.dataset.kind !== kind) setKind(b.dataset.kind); });
    kinds.addEventListener('keydown', e => {
      if (!ARROWS.includes(e.key)) return;
      e.preventDefault();
      const all = taskworkutil.kinds(), step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      setKind(all[(all.indexOf(kind) + step + all.length) % all.length], true);
    });
    agents.addEventListener('click', e => {
      const b = e.target.closest('[data-agent]');
      if (b && b.getAttribute('aria-disabled') !== 'true' && b.dataset.agent !== shown()) setAgent(b.dataset.agent);
    });
    agents.addEventListener('keydown', e => {
      if (!ARROWS.includes(e.key) || kind === CODE) return;
      e.preventDefault();
      const all = wtutil.AGENTS, step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      setAgent(all[(all.indexOf(agent) + step + all.length) % all.length], true);
    });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); }
      else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && (e.target.tagName !== 'TEXTAREA' || e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
    $('.cancel', m).onclick = () => { if (!busy) close(true); };
    ok.onclick = submit;
    setKind(kind);
    loadTranslit().then(t => { table = t; if (m.isConnected) update(); });
    title.focus();
  }

  // follow shows what a start made: a Code task's item and its session, or the task space with its
  // agent asked the instructions.
  async function follow(a, body) {
    if (a.kind === CODE) {
      showItem(a);
      toast(`Started ${a.key}`);
      return;
    }
    await showSpace(a, body.title);
    startChat(a, body);
    toast(`Made ${a.path.slice(a.path.lastIndexOf('/') + 1)}: its agent has the instructions`, 5000);
  }

  // showItem shows a Code task's item as the board shows a new item's session: the tab of its
  // workspace, which waits while its ticket session makes the space, and its session's terminal.
  function showItem(a) {
    if (CB.ws && typeof CB.ws.openTicket === 'function') CB.ws.openTicket(a.key, a.workspace);
    else if (CB.dash && typeof CB.dash.hide === 'function') CB.dash.hide();
    if (CB.term && typeof CB.term.show === 'function' && a.name) CB.term.show(a.name, { keepDashboard: true, workspace: a.workspace });
  }

  // showSpace opens a task space's tab, once the project list has its project, marked a task space
  // first so that it opens in the agent layout.
  async function showSpace(a, title) {
    if (!CB.ws) return;
    if (typeof CB.ws.markTask === 'function') CB.ws.markTask(a.path, title);
    try { await loadProjects(); } catch { /* its tab waits for the next reload */ }
    await CB.ws.open(a.path);
  }

  // startChat starts the task space's chat: a new chat in its scope, named by its folder, which
  // CB.agent.newChat waits on until Workbench lists it as a project, whose first question is the
  // instructions with the images pasted into them (CB.attach.imagesIn), which its claude, held to the
  // folder, could not open, the panel maximized.
  async function startChat(a, body) {
    if (!CB.agent || typeof CB.agent.newChat !== 'function') { toast('The agent is off here: work from TASK.md in the task space', 6000); return; }
    const images = CB.attach ? await CB.attach.imagesIn(body.instructions) : [];
    try {
      CB.agent.newChat({ scope: a.path, ask: body.instructions, images, maximize: true, agent: body.agent, model: body.model, effort: body.effort });
    } catch (err) {
      console.error(err);
    }
    if (CB.rp && typeof CB.rp.maximize === 'function') CB.rp.maximize(true);
  }

  // openWork shows the work a task has: a Code task's item as Attach on its card does (its own
  // session, else its workspace's tab), a task space's tab.
  function openWork(work) {
    if (!work || typeof work !== 'object') return;
    if (work.kind === CODE && work.key) {
      const r = CB.dash && typeof CB.dash.attach === 'function' ? CB.dash.attach(work.key) : null;
      if ((!r || !r.ok) && CB.ws) CB.ws.openTicket(work.key);
      return;
    }
    if (typeof work.path === 'string' && CB.ws) CB.ws.open(work.path);
  }

  const oneLine = v => String(v || '').replace(/\s+/g, ' ').trim();
  const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  // askTitle asks what a scratch space is for, in a small dialog of the one modal system: its first
  // line, '' when cancelled.
  // scratch is New scratch space: one small dialog whose one field says what the space is for.
  // Create space adds that to today's list and starts its task space at once (kind Other, its
  // instructions the words typed, the agent, model and effort picked last), the dialog becoming the
  // job's view as Work on task's does; a refusal says why in it, the field kept.
  function scratch() {
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal tw-scratch';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = '<div class="form"><h2>New scratch space</h2>'
      + '<label for="twScratchTitle">What is it for?</label>'
      + '<input id="twScratchTitle" class="tw-scratch-title" spellcheck="false" placeholder="e.g. try the new CSV parser" maxlength="200">'
      + '<div class="err" role="alert"></div>'
      + '<div class="row-btns"><button type="button" class="btn cancel" data-sc="cancel">Cancel</button><button type="button" class="btn primary ok" data-sc="ok" title="Adds it to today\'s list and makes its space" disabled>Create space</button></div></div>';
    let dressed = null, busy = false;
    const close = giveBack => {
      if (!m.isConnected) return;
      if (dressed) dressed.release();
      m.remove();
      if (back && !document.querySelector('body > .modal')) { back.classList.add('hidden'); back.onclick = null; }
      if (giveBack && opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const input = m.querySelector('input'), ok = m.querySelector('[data-sc="ok"]'), err = m.querySelector('.err');
    const refuse = text => { busy = false; ok.disabled = !input.value.trim(); err.textContent = text; input.focus(); };
    async function create() {
      const title = input.value.trim();
      if (!title || busy || m.dataset.job) return;
      busy = true;
      ok.disabled = true;
      err.textContent = '';
      const day = CB.today && typeof CB.today.day === 'function' ? CB.today.day() || localDay() : localDay();
      const r = await post('today/tasks', { day, op: 'add', text: title, ref: { ticket: '', pr: '' }, source: 'typed' });
      const items = list(r.json && r.json.items);
      const task = items.find(t => t.id === (r.json && r.json.duplicate)) || [...items].reverse().find(t => oneLine(t.text) === oneLine(title));
      if (!r.ok || !task) { refuse(`Cannot add it to today's list: ${wtutil.errorText(r)}`); return; }
      changed(day);
      const saved = wtutil.walkSettings(store.get(PICK, null)), agent = saved.agent, pick = saved[agent] || {};
      const req = taskworkutil.request({ title: taskworkutil.titleOf(task) || title, kind: 'other', instructions: taskworkutil.instructions(task) || title, agent,
        model: wtutil.modelOf(pick.model || ''), effort: wtutil.effortOf(agent, pick.effort || '') });
      if (req.message) { close(false); open(task, day, { kind: 'other' }); return; } // the whole dialog says what to fix
      const { cols, rows } = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : { cols: 120, rows: 32 };
      const s2 = await post('taskspaces', { ...req.body, day, id: task.id, cols, rows, job: true });
      const j = s2.json || {};
      if (s2.ok && j.job && CB.jobs) { busy = false; CB.jobs.started(j.job); watchStart(m, j.job, close, 'New scratch space'); return; }
      if (s2.status === 409 && j.work) { close(false); toast('The task has work already: showing it', 5000); openWork(j.work); return; }
      refuse(wtutil.errorText(s2));
    }
    input.addEventListener('input', () => { if (!busy) ok.disabled = !input.value.trim(); });
    m.addEventListener('click', e => {
      const b = e.target.closest('[data-sc]');
      if (!b || b.disabled || m.dataset.job) return;
      if (b.dataset.sc === 'ok') create(); else if (!busy) close(true);
    });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy || m.dataset.job) close(true); return; }
      if (e.key === 'Enter' && !e.isComposing && !e.metaKey && !e.ctrlKey && !m.dataset.job && e.target === input) { e.preventDefault(); create(); }
      e.stopPropagation();
    });
    document.body.appendChild(m);
    if (back) { back.classList.remove('hidden'); back.onclick = () => { if (!busy || m.dataset.job) close(true); }; }
    if (window.CB.modal) dressed = window.CB.modal.adopt(m, { size: 's', icon: 'plus', sub: 'An agent and a folder; no ticket flow, no PR', close: () => { if (!busy || m.dataset.job) close(true); }, reason: () => (m.dataset.job ? '' : 'Say what it is for') });
    input.focus();
  }

  window.CB.taskWork = { open, openWork, scratch };
})();
