// notifyfake-answers.mjs: what notifyfake.js answers a sequence of /api/activity requests, for
// internal/activity's TestActivityFakeAnswers to hold beside the store's own answers to the same.
//
// stdin: {steps: [{name, method, path, body, keep, advance}], send: {url: {status, body}}}. A step's
// path and body may name an id an earlier step kept ({hold}); body is JSON text, "" for none; advance
// is how many ms the clock moves first, every timer then due run. send answers the requests the fake
// makes (a hold's commit, an undo's way back) by url, as the store's routes answered them.
// stdout: [{status, body}], one per step: the fake's route() answer.
//
// The fake runs as a page has it, in a context of its own: window is the context, its clock and
// timers are this script's, and document is a stub for its refused mark.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const fakeFile = process.argv[2] || new URL('./browser/notifyfake.js', import.meta.url);
const { steps, send } = JSON.parse(readFileSync(0, 'utf8'));

let now = Date.UTC(2026, 11, 1, 9), last = 0;
const timers = new Map();
class FakeDate extends Date {
  constructor(...a) { super(...(a.length ? a : [now])); }
  static now() { return now; }
}
const ctx = {
  Date: FakeDate,
  TextEncoder,
  setTimeout: (fn, ms = 0) => { timers.set(++last, { at: now + Math.max(0, Number(ms) || 0), fn }); return last; },
  clearTimeout: id => timers.delete(id),
  document: { documentElement: { dataset: {} } },
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(fakeFile, 'utf8'), ctx, { filename: String(fakeFile) });
const fake = ctx.FAKE;
fake.state.send = q => send[q.url] || { status: 404, body: { error: `nothing answers ${q.method} ${q.url}` } };

const settle = () => new Promise(resolve => setImmediate(resolve));
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    await settle();
    const due = [...timers].filter(([, x]) => x.at <= end).sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
    if (!due) break;
    timers.delete(due[0]);
    now = Math.max(now, due[1].at);
    due[1].fn();
  }
  now = end;
  await settle();
}

const ids = {};
const fill = s => s.replace(/\{(\w+)\}/g, (all, name) => ids[name] ?? all);
const out = [];
for (const s of steps) {
  if (s.advance) await advance(s.advance);
  const a = await fake.route(s.method, fill(s.path), s.body ? JSON.parse(fill(s.body)) : undefined);
  await settle();
  if (s.keep && a.json && a.json.record) ids[s.keep] = a.json.record.id;
  out.push({ status: a.status, body: a.json });
}
process.stdout.write(JSON.stringify(out));
