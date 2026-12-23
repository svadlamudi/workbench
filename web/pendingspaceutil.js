'use strict';
// pendingspaceutil.js: the entry the rail and the Tree show for a space being made (design/bg-work/
// SPEC.md 4: "the new space's rail entry appears with the spinner"), from its job's record (CB.jobs):
// Create Workspace (space.create), an ask, review or main space opened (space.open), a task started
// (task.start). While the job runs the entry turns its spinner; once it is done it stays until the
// inventory holds the space's own row, HOLD_MS at most. A failed job's entry stays, "Not made", with
// Retry where the record offers it; a stopped one's says "Stopped", the same. Neither goes until
// its record is forgotten (its ✕, or the bell's) or a Retry makes the space. A space that is there
// already (an open that updates it) has its own row, so no entry. No DOM; the browser sees the
// global pendingspaceutil.

const pendingspaceutil = (() => {
  const KINDS = ['space.create', 'space.open', 'task.start'];
  const RUNNING = ['queued', 'running', 'waiting'];
  // HOLD_MS is how long a done job's entry waits for the inventory's row before it goes anyway (the
  // bell keeps the record)
  const HOLD_MS = 60000;
  const str = v => (v == null ? '' : String(v));
  const base = p => str(p).replace(/\/+$/, '').split('/').pop();
  // TASK_WORDS is how a task start's record says what it makes (taskjob.go taskText), the task's
  // title after it: a start has no key
  const TASK_WORDS = /^Making (?:the task space|a no-ticket item) for /;

  const kindOf = r => (r && r.kind === 'job' && r.job && KINDS.includes(r.job.name) ? r.job.name : '');

  // NAMES keeps a task's title as its start's words gave it while it ran: once it ends its words say
  // how ("Not started: …", "Stopped: …"), and the title is not in them
  const NAMES = new Map();
  // nameOf is the entry's name: the ticket's key or the space's name, else the task's title (from
  // names, once its words no longer say it), else what it makes
  function nameOf(r, names = NAMES) {
    if (str(r.key)) return str(r.key);
    const text = str(r.text);
    if (TASK_WORDS.test(text)) { const title = text.replace(TASK_WORDS, ''); names.set(str(r.id), title); return title; }
    return names.get(str(r.id)) || (kindOf(r) === 'task.start' ? 'Task space' : 'New workspace');
  }

  // pathOf is the space's path once the job says it: its Open's, or its result's
  function pathOf(r) {
    const args = r.go && r.go.args && typeof r.go.args === 'object' ? r.go.args : null;
    const res = r.job && r.job.result && typeof r.job.result === 'object' ? r.job.result : null;
    return str((args && args.path) || (res && res.path));
  }

  // made tells the inventory holds the space's own row: by its path, else by the key or name the
  // job was given (a ticket's key, or the folder an open makes)
  function made(r, items) {
    const path = pathOf(r), key = str(r.key);
    return (Array.isArray(items) ? items : []).some(it => !!it && ((path && it.path === path) || (key && (it.key === key || base(it.path) === key))));
  }

  // rows are the entries, newest first: {id, kind, name, state ('running' | 'failed' | 'stopped'),
  // words, tip, retry}; names keeps the tasks' titles (NAMES, the page's)
  function rows(records, items, now = Date.now(), names = NAMES) {
    const out = [];
    for (const r of Array.isArray(records) ? records : []) {
      const kind = kindOf(r);
      if (!kind || made(r, items)) continue;
      const running = RUNNING.includes(r.state);
      if (r.state === 'done' && now - (+r.ended || +r.changed || 0) >= HOLD_MS) continue;
      const state = running || r.state === 'done' ? 'running' : r.state === 'failed' ? 'failed' : r.state === 'stopped' ? 'stopped' : '';
      if (!state) continue;
      const words = state === 'running' ? 'Being made' : state === 'failed' ? 'Not made' : 'Stopped';
      out.push({ id: str(r.id), kind, name: nameOf(r, names), state, words, tip: [str(r.text), str(r.also)].filter(Boolean).join('\n'), retry: state !== 'running' && !!(r.can && r.can.retry), at: +r.at || 0 });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  return { KINDS, HOLD_MS, rows, nameOf, pathOf, made };
})();

if (typeof module !== 'undefined') module.exports = pendingspaceutil;
