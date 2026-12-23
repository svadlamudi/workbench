'use strict';
// remote.js: the status bar's Remote Control item (#sbRemote). It follows GET /api/remote-control,
// hidden while Remote Control is off or the server has no such route (terminals off), and its menu
// opens the server's terminal, copies or opens its claude.ai/code link, and restarts it (POST
// /api/remote-control/restart). remoteutil words it.

(() => {
  const EVERY = 10000;     // ms between reads while the page shows
  const OFF_EVERY = 60000; // ms between reads while it is off or unreachable
  const btn = $('#sbRemote');
  let st = null, timer = 0;

  const nowSecs = () => Math.floor(Date.now() / 1000);

  function render() {
    const v = remoteutil.view(st, nowSecs());
    btn.className = `sb-remote ${v.tone}${v.hidden ? ' hidden' : ''}`;
    btn.textContent = v.label;
    btn.title = v.title;
  }

  async function load() {
    clearTimeout(timer);
    try { st = await api('remote-control'); } catch { st = null; }
    render();
    if (!document.hidden) timer = setTimeout(load, st && st.enabled ? EVERY : OFF_EVERY);
  }

  // restart is a hold (CB.notify): it ends the sessions running through the server, so it goes out
  // only once the hold ends, its Undo sending nothing.
  let restarting = false;
  async function restart() {
    if (restarting) return;
    restarting = true;
    const o = await CB.notify.hold({ ...remoteutil.restartWords(st), commit: { method: 'POST', url: '/api/remote-control/restart', body: {} } });
    restarting = false;
    if (o.state !== 'undone') load();
  }

  function copyLink() {
    navigator.clipboard.writeText(st.url).then(() => toast('Copied the claude.ai/code link'), err => CB.notify.fail({ text: 'Cannot copy: ' + err.message }));
  }

  function openMenu() {
    if (!st || !st.enabled) return;
    const items = remoteutil.headLines(st, nowSecs()).map(label => ({ label, disabled: true }));
    items.push('-',
      { label: 'Open terminal', action: () => CB.term.show(st.session), disabled: !st.running || !CB.term },
      { label: 'Copy claude.ai/code link', action: copyLink, hidden: !st.url },
      { label: 'Open claude.ai/code', action: () => window.open(st.url, '_blank', 'noopener'), hidden: !st.url },
      '-',
      { label: 'Restart', action: restart });
    CB.menu.openAt(btn, items);
  }

  btn.addEventListener('click', async () => { await load(); openMenu(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  load();
})();
