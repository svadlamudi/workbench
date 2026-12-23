'use strict';
// jobsutil.js: the pure part of jobs.js (CB.jobs), the dialog after submit of design/bg-work/SPEC.md
// 3.1 over a job's record (design/activity/CONTRACT.md 2): how long a job usually takes in words, its
// line while it runs, how it ended and what its dialog's footer offers then, and where a record's
// Open goes. No DOM; the browser sees the global jobsutil.

const jobsutil = (() => {
  const RUNNING = ['queued', 'running', 'waiting'];
  // GUARD_MS: once a dialog's primary turns into a real action (Try again), it takes no key or click
  // for this long, so a press meant for Run in background does not land on it
  const GUARD_MS = 500;

  const str = v => (v == null ? '' : String(v));
  const runs = r => !!r && r.kind === 'job' && RUNNING.includes(r.state);

  // usually words how long a job usually takes (ms), said under its line as it starts
  function usually(ms) {
    const s = (+ms || 0) / 1000;
    if (!s) return '';
    if (s <= 20) return 'a few seconds';
    if (s <= 90) return 'a minute or so';
    if (s <= 300) return 'a few minutes';
    return `about ${Math.round(s / 60)} minutes`;
  }

  // line is a running job's line (CB.load.job): what it does, what it is at, and n of of, the meter
  // counting only for two or more
  function line(r) {
    const j = (r && r.job) || {};
    const of = +j.of > 1 ? +j.of : null;
    return { what: str(r && r.text), step: str(j.step), n: of ? +j.n || 0 : null, of };
  }

  // title is the dialog's title while it shows a job: its own, and the key it is about
  const title = (base, r) => `${base}${r && r.key ? ` · ${r.key}` : ''}`;

  // ended is how a job ended, null while it runs: kind done, failed or stopped, its words, its second
  // line, Open (the go label, or none: done or stopped, as the bell's row offers it, since a job stopped
  // midway made part of what it went to make) and whether Try again is offered; a record no longer kept
  // is gone.
  function ended(r) {
    if (!r) return { kind: 'gone', text: 'It is no longer kept: it ended long ago, or it was cleared.', also: '', open: '', retry: false };
    if (runs(r)) return null;
    const kind = r.state === 'failed' ? 'failed' : r.state === 'stopped' ? 'stopped' : 'done';
    return { kind, text: str(r.text), also: str(r.also), open: kind !== 'failed' && r.go && r.go.label ? str(r.go.label) : '', retry: kind === 'failed' && !!(r.can && r.can.retry) };
  }

  // footer is the dialog's buttons for a mode: running, Run in background alone; done or stopped,
  // Open (named for where it goes) and Done; failed, Close and Try again (or Done when it cannot run
  // again); gone, Done. The primary is last; key is its keyboard name.
  function footer(r) {
    const e = ended(r);
    if (!e) return [{ act: 'background', label: 'Run in background', primary: true }];
    if (e.kind === 'failed' && e.retry) return [{ act: 'close', label: 'Close' }, { act: 'retry', label: 'Try again', primary: true, guard: true }];
    return [...(e.open ? [{ act: 'open', label: e.open }] : []), { act: 'done', label: 'Done', primary: true }];
  }

  // took is how long a job ran, from its record's times (ms); 0 while it runs
  const took = r => (r && r.ended && r.at ? Math.max(0, r.ended - r.at) : 0);

  // route is where a record's go takes you: the Board (its mode), a workspace (its path), or a view
  function route(go) {
    if (!go || !go.view) return null;
    const args = go.args && typeof go.args === 'object' ? go.args : {};
    if (go.view === 'board') return { to: 'board', mode: str(args.mode) };
    if (go.view === 'workspace') return args.path ? { to: 'workspace', path: str(args.path) } : null;
    return { to: 'view', view: str(go.view), args };
  }

  // newEnd says whether a record's change is an end its dialog showed while you watched: it ran
  // before, it has ended now
  const newEnd = (before, after) => runs(before) && !!after && !runs(after);

  return { RUNNING, GUARD_MS, runs, usually, line, title, ended, footer, took, route, newEnd };
})();

if (typeof module !== 'undefined') module.exports = jobsutil;
