// jobs.mjs waits on jobs of Workbench's activity runner, reading the list (read, as GET /api/activity
// answers it) every `every` ms. jobAnswer waits on the job a route started (202 {job}) until its record
// has ended, and answers its result when it is done; failed, stopped or gone, or not ended within
// `within` ms, it throws, saying why as the record does. settled waits until no job of the key runs,
// as the jobs one starts (a making's stack check) do after it, so that none is cut off.
const ENDED = ['done', 'failed', 'stopped', 'undone'];

export async function jobAnswer(read, id, { every = 250, within = 120000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const until = now() + within;
  for (;;) {
    const r = ((await read()) || {}).records?.find(x => x.id === id);
    if (!r) throw new Error(`job ${id} is not in the activity list`);
    if (ENDED.includes(r.state)) {
      if (r.state !== 'done') throw new Error(`job ${id} ${r.state}: ${[r.text, r.also].filter(Boolean).join('; ')}`);
      return (r.job && r.job.result) ?? null;
    }
    if (now() >= until) throw new Error(`job ${id} has not ended within ${within} ms: ${r.state}, ${r.text}`);
    await sleep(every);
  }
}

export async function settled(read, key, { every = 250, within = 120000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const until = now() + within;
  for (;;) {
    const busy = (((await read()) || {}).records || []).filter(r => r.kind === 'job' && r.key === key && !ENDED.includes(r.state));
    if (!busy.length) return;
    if (now() >= until) throw new Error(`${key}'s jobs have not ended within ${within} ms: ${busy.map(r => r.text).join(', ')}`);
    await sleep(every);
  }
}
