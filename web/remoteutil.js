'use strict';
// remoteutil.js: pure helpers of the status bar's Remote Control item (remote.js), which shows the
// state of the `claude remote-control` server Workbench keeps running (GET /api/remote-control):
// what the item reads (view), the lines atop its menu (headLines) and the question before a restart
// (restartWords), with the permission mode it runs in and where that comes from (modeLine). No DOM, so the node tests load it; the browser sees it as the global remoteutil.

const remoteutil = (() => {
  const str = v => (v == null ? '' : String(v));
  const plural = (n, word) => `${n} ${n === 1 ? word : word + 's'}`;
  const clock = secs => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js')).clock(secs * 1000);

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

  // modeLine says the permission mode the server runs in and where it comes from: Settings' Agent
  // permissions, which it follows as sessions do, remote_control.args in the config, which wins, or
  // Workbench's default; '' from a server that does not say.
  function modeLine(st) {
    const mode = str(st && st.permissionMode);
    if (!mode) return '';
    const from = { args: 'set by remote_control.args in the config', settings: 'from Settings › Agent permissions', default: 'Workbench\'s default, as Settings › Agent permissions has none' }[st.modeSource];
    return `Permission mode: ${mode}${from ? ' · ' + from : ''}`;
  }

  // pendingLine says a change of mode waits for the remote session in use to end (pendingMode), which
  // a restart now would cut off; '' when none waits.
  const pendingLine = st => (st && st.pendingMode ? `Restarts with ${str(st.pendingMode)} when the remote session ends` : '');

  // headLines are the menu's first, inert lines: the state, the permission mode, a change waiting, then where it runs
  // and since when.
  function headLines(st, nowSecs) {
    const v = view(st, nowSecs);
    if (v.hidden) return [];
    const lines = [v.title];
    if (modeLine(st)) lines.push(modeLine(st));
    if (pendingLine(st)) lines.push(pendingLine(st));
    if (st.running && st.startedAt) lines.push(`Since ${clock(st.startedAt)} · ${plural(Number(st.starts) || 0, 'start')} by this Workbench`);
    if (st.lastExit && st.running) lines.push(`Last exit: ${st.lastExit}`);
    return lines;
  }

  // restartWords are the restart's hold (CB.notify): what it ends, the sessions running through the
  // server, as its second line.
  function restartWords(st) {
    const n = Number(st && st.sessions) || 0;
    return { text: 'Restarting Remote Control', done: 'Remote Control restarted', failed: 'Not restarted', undone: 'Remote Control keeps running',
      also: n ? `It ends the ${plural(n, 'session')} running through it, here and on claude.ai/code.` : 'claude.ai/code and the Claude app lose it until it is back.' };
  }

  return { view, modeLine, pendingLine, headLines, restartWords };
})();

if (typeof module !== 'undefined') module.exports = remoteutil;
