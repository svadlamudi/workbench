// bellutil.js: the bell's pure parts (bell.js draws them), read from the activity records
// (design/activity/CONTRACT.md section 2: a job, a hold, an undo, a result or a failure):
//
//   {id, kind, state, key, place: {view, ref}, text, also, at, changed, ended, until, auto,
//    go: {label, view, args}, seen, can: {undo, stop, retry}, ask, job: {...}, hold: {left, paused, hides, keep, into}}
//
// What is listed and in which section is CB.activity.sections()' (contract section 6: {pending,
// running, fresh, earlier}); here are the bell's marks read from those sections, a row's one action,
// its countdown by the server's clock, and a row read as one sentence.
const bellutil = (() => {
  const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const ENDED = ['done', 'failed', 'stopped'];
  const RUNS = ['queued', 'running', 'waiting'];
  const ended = r => ENDED.includes(r.state);
  const hold = r => r.hold || {};
  const pending = r => r.state === 'held';
  const running = r => (r.kind === 'job' && RUNS.includes(r.state)) || (r.kind === 'hold' && r.state === 'running');

  // about tells whether a record is about the workspace shown ({path, key, stack}): its place is the
  // workspace (or the ticket space of a stack group), or its key is the workspace's
  function about(r, ws) {
    if (!ws) return false;
    const ref = r.place && r.place.ref;
    if (ref && (ref === ws.path || (ws.stack && ref === ws.stack.parent))) return true;
    return !!r.key && r.key === ws.key;
  }

  const at = r => r.ended || r.changed || r.at || 0;
  // listed is every record the sections hold, in their order
  const listed = secs => [...(secs.pending || []), ...(secs.running || []), ...(secs.fresh || []), ...(secs.earlier || [])];
  // named is the sections as the list draws them, by name, those about the workspace given alone when
  // here is given, an empty one left out
  const named = (secs, here = null) => [['Pending', secs.pending], ['Running', secs.running], ['New', secs.fresh], ['Earlier', secs.earlier]]
    .map(([n, rows]) => [n, (rows || []).filter(r => !here || about(r, here))]).filter(([, rows]) => rows.length);

  // state is the bell's: the ring while a job runs (queued and waiting do not turn it), the number of
  // New, the red square while any listed record failed, seen or not. Its label says all three, and
  // whether the list is open.
  function state(secs, open = false) {
    const runs = (secs.running || []).filter(r => r.kind === 'job' && r.state === 'running').length;
    const unread = (secs.fresh || []).length;
    const failed = listed(secs).filter(r => r.state === 'failed').length;
    const parts = [runs && `${runs} running`, unread && `${unread} unread`, failed && `${failed} failed`].filter(Boolean);
    return {
      running: runs, unread, failed, n: unread > 99 ? '99+' : String(unread || ''),
      label: `Notifications${parts.length ? ': ' + parts.join(', ') : ', nothing new'}${open ? ', open' : ''}`,
      title: parts.join(' · ') || 'Notifications',
    };
  }

  // left is a hold's time left in ms by the server's clock (now), its own while paused
  const left = (r, now) => (hold(r).paused ? Math.max(0, hold(r).left || 0) : Math.max(0, (r.until || 0) - now));
  const seconds = (r, now) => Math.ceil(left(r, now) / 1000);
  // undoable is an undo record still inside its time
  const undoable = (r, now) => r.kind === 'undo' && r.state === 'done' && !!(r.can && r.can.undo) && (r.until || 0) > now;

  // action is a row's one action: Undo while it counts (or an undo inside its time), Stop for a job
  // that can stop, Retry for what can run again ("Send again" for a hold that failed), else Open where
  // it has somewhere to go (go.label)
  function action(r, now) {
    const can = r.can || {};
    if (pending(r) || undoable(r, now)) return { a: 'undo', label: 'Undo' };
    if (running(r)) return r.kind === 'job' && can.stop ? { a: 'stop', label: 'Stop' } : null;
    if (r.state !== 'done' && can.retry) return { a: 'retry', label: r.kind === 'hold' ? 'Send again' : 'Retry' };
    return r.go && r.go.label ? { a: 'open', label: r.go.label } : null;
  }

  // ago is an end's age as the list says it; clock a running job's time
  const ago = (t, now) => {
    const s = Math.max(0, now - t);
    return s < 45e3 ? 'now' : s < HOUR ? `${Math.round(s / MIN)} min` : s < DAY ? `${Math.round(s / HOUR)} h` : `${Math.round(s / DAY)} d`;
  };
  const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  // step is what a running job is at, said under its line
  const step = r => (r.kind !== 'job' ? '' : r.state === 'queued' ? 'queued' : r.state === 'waiting' ? (r.job && r.job.step) || 'waiting' : (r.job && r.job.step) || '');

  // say is a row read as one sentence, its ticket first
  function say(r, now) {
    const what = pending(r) ? `${r.text}, ${seconds(r, now)} seconds to undo${hold(r).paused ? ', paused' : ''}`
      : running(r) ? `${r.text}${step(r) && step(r) !== r.state ? ', ' + step(r) : ''}, ${r.state}`
        : r.state === 'failed' ? `${r.text}${r.also ? ': ' + r.also : ''}, failed`
          : r.state === 'stopped' ? `${r.text}, stopped` : r.text + (r.auto ? ', done by Workbench itself' : '');
    return r.key ? `${r.key}: ${what}` : what;
  }

  return { listed, named, about, state, left, seconds, undoable, action, ago, clock, step, say, ended, pending, running, at };
})();

if (typeof module !== 'undefined') module.exports = bellutil;
