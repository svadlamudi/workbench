'use strict';
// remoteutil.js: pure helpers of the status bar's Remote Control item (remote.js), which shows the
// state of the `claude remote-control` server Workbench keeps running (GET /api/remote-control):
// what the item reads (view), the lines atop its menu (headLines) and the question before a restart
// (restartQuestion). No DOM, so the node tests load it; the browser sees it as the global remoteutil.

const remoteutil = (() => {
  const str = v => (v == null ? '' : String(v));
  const plural = (n, word) => `${n} ${n === 1 ? word : word + 's'}`;
  const clock = secs => new Date(secs * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // view is the status bar item for a state: hidden when Remote Control is off, else its label, its
  // tone (ok running, busy starting or waiting to start again, err failing) and its tooltip.
  function view(st, nowSecs) {
    if (!st || !st.enabled) return { hidden: true, label: '', tone: '', title: '' };
    if (st.running) {
      const n = Number(st.sessions) || 0;
      return { hidden: false, label: n ? `Remote · ${n}` : 'Remote', tone: 'ok',
        title: `Remote Control is running in ${str(st.dir)}${n ? ` with ${plural(n, 'session')}` : ''}` };
    }
    if (st.lastError) return { hidden: false, label: 'Remote', tone: 'err', title: `Remote Control is not running: ${st.lastError}` };
    if (st.nextStart) {
      const wait = Math.max(0, st.nextStart - nowSecs);
      return { hidden: false, label: 'Remote', tone: 'busy', title: `Remote Control exited (${str(st.lastExit) || 'unknown'}); it starts again in ${wait}s` };
    }
    return { hidden: false, label: 'Remote', tone: 'busy', title: 'Remote Control is starting' };
  }

  // headLines are the menu's first, inert lines: the state, then where it runs and since when.
  function headLines(st, nowSecs) {
    const v = view(st, nowSecs);
    if (v.hidden) return [];
    const lines = [v.title];
    if (st.running && st.startedAt) lines.push(`Since ${clock(st.startedAt)} · ${plural(Number(st.starts) || 0, 'start')} by this Workbench`);
    if (st.lastExit && st.running) lines.push(`Last exit: ${st.lastExit}`);
    return lines;
  }

  // restartQuestion is what the restart asks first: it ends the sessions running through the server.
  function restartQuestion(st) {
    const n = Number(st && st.sessions) || 0;
    return { title: 'Restart Remote Control?',
      text: n ? `It ends the ${plural(n, 'session')} running through it, here and on claude.ai/code.` : 'claude.ai/code and the Claude app lose it until it is back.',
      ok: 'Restart', danger: n > 0 };
  }

  return { view, headLines, restartQuestion };
})();

if (typeof module !== 'undefined') module.exports = remoteutil;
