// bellutil.js: the bell's pure parts (bell.js draws them), read from the activity records
// (design/activity/CONTRACT.md section 2: a job, a hold, an undo, a result or a failure):
//
//   {id, kind, state, key, place: {view, ref}, text, also, at, changed, ended, until, auto,
//    go: {label, view, args}, seen, can: {undo, stop, retry}, ask, job: {...}, hold: {left, paused, hides, keep, into}}
//
// What is listed is CB.activity.sections()' (contract section 6: {pending, running, fresh, earlier});
// here the list's triage of those (design/bell2, option A): what failed, what is ready for you, what
// runs, what ran without you (folded by job name), what you have seen; each job name's tier in one
// table (NAMES); the bell's marks; a row's one action and what its Retry says it runs again; a
// failure's pips; its countdown by the server's clock; and a row read as one sentence.
const bellutil = (() => {
  const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const ENDED = ['done', 'failed', 'stopped'];
  const RUNS = ['queued', 'running', 'waiting'];
  const ended = r => ENDED.includes(r.state);
  const hold = r => r.hold || {};
  const pending = r => r.state === 'held';
  const running = r => (r.kind === 'job' && RUNS.includes(r.state)) || (r.kind === 'hold' && r.state === 'running');

  const at = r => r.ended || r.changed || r.at || 0;

  // about tells whether a record is about the workspace shown ({path, key, stack}): its place is the
  // workspace (or the ticket space of a stack group), or its key is the workspace's
  function about(r, ws) {
    if (!ws) return false;
    const ref = r.place && r.place.ref;
    if (ref && (ref === ws.path || (ws.stack && ref === ws.stack.parent))) return true;
    return !!r.key && r.key === ws.key;
  }

  // listed is every record the sections hold, in their order
  const listed = secs => [...(secs.pending || []), ...(secs.running || []), ...(secs.fresh || []), ...(secs.earlier || [])];

  // NAMES is each job name's place in the list (design/bell2 "What it changes in the rules"): its tier,
  // ready (its end is something of yours to open) or routine (Workbench started or sent something;
  // nothing to do); its icon; fold, what n ends of it did, said once over a chip per ticket when two or
  // more ran without you (chips: 'parts', a chip a part of the job, one record holding several: Add
  // PRs' cards, addParts); retry, what its Retry runs again. A record that is no job goes by its kind.
  // A job whose result waits to be looked at (job.review) is ready whatever its name.
  const NAMES = {
    'walkthrough':     { tier: 'ready',   icon: 'route',   retry: 'Write it again' },
    'breakup.propose': { tier: 'ready',   icon: 'layers',  retry: 'Suggest again' },
    'review.reword':   { tier: 'ready',   icon: 'comment', retry: 'Reword again' },
    'stack.check':     { tier: 'ready',   icon: 'qa',      retry: 'Check again' },
    'review.add':      { tier: 'routine', icon: 'eye',     retry: 'Add again',      fold: 'Started {n} reviews', chips: 'parts' },
    'review.post':     { tier: 'routine', icon: 'send',    retry: 'Post again',     fold: 'Posted {n} reviews to GitHub' },
    'space.create':    { tier: 'routine', icon: 'folder',  retry: 'Make it again',  fold: 'Made {n} workspaces' },
    'space.open':      { tier: 'routine', icon: 'folder',  retry: 'Make it again',  fold: 'Made or updated {n} spaces' },
    'task.start':      { tier: 'routine', icon: 'plus',    retry: 'Start it again', fold: 'Made {n} task spaces' },
    'tickets.push':    { tier: 'routine', icon: 'upload',  retry: 'Push again',     fold: 'Pushed {n} times' },
    'merge.run':       { tier: 'routine', icon: 'merge',   retry: 'Merge again',    fold: 'Ran {n} merges' },
    'stack.split':     { tier: 'routine', icon: 'branch',  retry: 'Split again',    fold: 'Split off {n} groups' },
    'breakup.create':  { tier: 'routine', icon: 'layers',  retry: 'Make them again' },
    'cleanup':         { tier: 'routine', icon: 'trash',   retry: 'Clean up again' },
    'sessions.resume': { tier: 'routine', icon: 'play',    retry: 'Resume again' },
    hold:              { tier: 'routine', icon: 'send',    retry: 'Send again' },
    undo:              { tier: 'routine', icon: 'refresh' },
    result:            { tier: 'routine', icon: 'check' },
    fail:              { tier: 'routine', icon: 'alert',   retry: 'Try again' },
  };
  const OTHER = { tier: 'routine', icon: 'list' };
  const nameOf = r => (r.kind === 'job' ? (r.job && r.job.name) || '' : r.kind || '');
  const info = r => NAMES[nameOf(r)] || OTHER;
  // pinned is a failure kept in Failed until it works or is cleared: one that can run again or has
  // somewhere to go. One with neither (a note such as "Could not copy…") is a plain row ready for you
  // that drops to Already seen once seen.
  const pinned = r => r.state === 'failed' && (!!(r.can && r.can.retry) || !!(r.go && (r.go.label || r.go.view)));
  // tier is where an ended record goes: failed, ready or routine (one stopped is routine: nothing of
  // it waits for you)
  const tier = r => (pinned(r) ? 'failed' : r.state === 'failed' ? 'ready' : r.state === 'stopped' ? 'routine' : r.job && r.job.review ? 'ready' : info(r).tier);
  const newest = (a, b) => at(b) - at(a);

  // chipsOf is a record's tickets on a folded line, {key, id} (id its record's): a part each that went
  // (state done or started) for a name whose chips are its parts, else the record's key
  function chipsOf(r) {
    const parts = info(r).chips === 'parts' && r.job && r.job.parts ? r.job.parts.filter(p => p.key && (p.state === 'started' || p.state === 'done')) : [];
    return parts.length ? parts.map(p => ({ key: p.key, id: r.id })) : r.key ? [{ key: r.key, id: r.id }] : [];
  }
  // folds are the routine rows with those of one job name that ended well about a ticket folded into
  // one line, {fold, id, rows, chips, words}, where they come to two chips or more; the line at its
  // newest one's place, its count of chips
  const foldable = r => r.state === 'done' && !!info(r).fold && chipsOf(r).length > 0;
  const foldWords = (r, n) => info(r).fold.replace('{n}', n);
  function folds(rows) {
    const by = new Map();
    for (const r of rows) if (foldable(r)) by.set(nameOf(r), [...(by.get(nameOf(r)) || []), r]);
    const out = [], put = new Set();
    for (const r of rows) {
      const group = foldable(r) ? by.get(nameOf(r)) : null, chips = group ? group.flatMap(chipsOf) : [];
      if (chips.length > 1) {
        if (!put.has(nameOf(r))) { put.add(nameOf(r)); out.push({ fold: nameOf(r), id: 'fold:' + nameOf(r), rows: group, chips, words: foldWords(r, chips.length) }); }
      } else out.push(r);
    }
    return out;
  }

  // triage is the list in the order of the questions (design/bell2, option A): held (counting, drawn
  // in the foot with Undo), failed (seen or not, until it works or is cleared), ready for you (unseen),
  // running, ran without you (unseen routine, folded) and already seen; counts for the header
  function triage(secs) {
    const fresh = secs.fresh || [], earlier = secs.earlier || [];
    const failed = [...fresh, ...earlier].filter(pinned).sort(newest);
    return {
      held: secs.pending || [],
      failed,
      ready: fresh.filter(r => tier(r) === 'ready'),
      running: secs.running || [],
      routine: folds(fresh.filter(r => tier(r) === 'routine')),
      seen: earlier.filter(r => !pinned(r)),
    };
  }
  // rowsOf is the records of a section's items, a fold's each
  const rowsOf = items => items.flatMap(x => (x.fold ? x.rows : [x]));
  // endedOf is every ended record the triage lists: what Clear all clears
  const endedOf = t => [...t.failed, ...t.ready, ...rowsOf(t.routine), ...t.seen];

  // state is the bell's: the ring while a job runs (queued and waiting do not turn it); the number of
  // what needs you, what failed (pinned, seen or not) and what is ready for you, not what runs or ran
  // without you; the red square while a pinned failure is listed. Its label says all three, and
  // whether the list is open.
  function state(secs, open = false) {
    const runs = (secs.running || []).filter(r => r.kind === 'job' && r.state === 'running').length;
    const t = triage(secs), failed = t.failed.length, need = failed + t.ready.length;
    const parts = [runs && `${runs} running`, need && `${need} need${need === 1 ? 's' : ''} you`, failed && `${failed} failed`].filter(Boolean);
    return {
      running: runs, need, failed, n: need > 99 ? '99+' : String(need || ''),
      label: `Notifications${parts.length ? ': ' + parts.join(', ') : ', nothing needs you'}${open ? ', open' : ''}`,
      title: parts.join(' · ') || 'Notifications',
    };
  }

  // left is a hold's time left in ms by the server's clock (now), its own while paused
  const left = (r, now) => (hold(r).paused ? Math.max(0, hold(r).left || 0) : Math.max(0, (r.until || 0) - now));
  const seconds = (r, now) => Math.ceil(left(r, now) / 1000);
  // undoable is an undo record still inside its time
  const undoable = (r, now) => r.kind === 'undo' && r.state === 'done' && !!(r.can && r.can.undo) && (r.until || 0) > now;

  // retryLabel says what a failure's Retry runs again: the parts not done yet when some went
  // ("Retry the 1 left"), else its job name's words ("Send again" for a hold), else Retry
  function retryLabel(r) {
    const parts = (r.job && r.job.parts) || [], left = parts.filter(p => p.state !== 'done').length;
    if (left && left < parts.length) return `Retry the ${left} left`;
    return info(r).retry || 'Retry';
  }

  // action is a row's one action: Undo while it counts (or an undo inside its time), Stop for a job
  // that can stop, Retry for what can run again (retryLabel), else Open where it has somewhere to go
  // (go.label)
  function action(r, now) {
    const can = r.can || {};
    if (pending(r) || undoable(r, now)) return { a: 'undo', label: 'Undo' };
    if (running(r)) return r.kind === 'job' && can.stop ? { a: 'stop', label: 'Stop' } : null;
    if (r.state !== 'done' && can.retry) return { a: 'retry', label: retryLabel(r) };
    return r.go && r.go.label ? { a: 'open', label: r.go.label } : null;
  }

  // pips are a failure's size, one a part (job.parts) or a count (job.n of job.of): ok for one that
  // went, bad for one that did not, todo for one never reached; none for fewer than two or more than
  // PIPS (its words say the count then)
  const PIPS = 12;
  function pips(r) {
    if (r.state !== 'failed' || !r.job) return [];
    const parts = r.job.parts || [];
    if (parts.length) return parts.length < 2 || parts.length > PIPS ? [] : parts.map(p => (p.state === 'done' ? 'ok' : p.state === 'failed' ? 'bad' : 'todo'));
    const of = +r.job.of || 0, n = Math.min(of, +r.job.n || 0);
    return of < 2 || of > PIPS ? [] : Array.from({ length: of }, (_, i) => (i < n ? 'ok' : i === n ? 'bad' : 'todo'));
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

  return { NAMES, listed, about, nameOf, info, pinned, tier, chipsOf, folds, triage, rowsOf, endedOf, state, left, seconds, undoable, retryLabel, action, pips, ago, clock, step, say, ended, pending, running, at };
})();

if (typeof module !== 'undefined') module.exports = bellutil;
