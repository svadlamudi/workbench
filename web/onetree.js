'use strict';
// onetree.js (NAV): the One tree nav mode (ws.nav 'one'). The Tree pane (wstree.js) shows unfolded
// with Work / Reviews / All, and the current workspace's row unfolds inline with its Project |
// Changes tabs: the left slot (#sidebar) moves under that row while the mode lasts, its height capped
// so the other rows stay reachable, and goes back where it was on leaving the mode. The left strip's
// Project and Changes buttons hide (nav.css); the row's tabs press them.
(() => {
  const CB = window.CB;
  const side = document.getElementById('sidebar');
  if (!side) return;
  const home = { parent: side.parentNode, next: side.nextSibling };
  let slot = null;

  const on = () => !!CB.ws && CB.ws.nav() === 'one';
  const viewBtn = v => document.querySelector(`#toolstrip [data-view="${v}"]`);
  const activeView = () => (viewBtn('changes') && viewBtn('changes').classList.contains('active') ? 'changes' : 'project');

  function tabsHTML() {
    const at = activeView();
    return ['project', 'changes'].map(v => `<button class="one-tab" data-one="${v}" role="tab" aria-selected="${v === at}">${v === 'project' ? 'Project' : 'Changes'}</button>`).join('');
  }

  // park puts the left slot back where index.html has it, before the Tree redraws its rows or as the
  // mode ends.
  function park() {
    if (side.parentNode === home.parent) return;
    if (home.next && home.next.parentNode === home.parent) home.parent.insertBefore(side, home.next);
    else home.parent.appendChild(side);
    if (slot) { slot.remove(); slot = null; }
  }

  // place moves the left slot under the current workspace's row of the Tree's body.
  function place(body) {
    if (!on() || !body) { park(); return; }
    const cur = CB.ws.current();
    const row = cur && body.querySelector(`.wn-row[data-path="${CSS.escape(cur)}"]`);
    if (!row) { park(); return; }
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'one-slot';
      slot.innerHTML = '<div class="one-tabs" role="tablist"></div>';
      slot.addEventListener('click', e => {
        const b = e.target.closest('[data-one]');
        if (!b) return;
        e.stopPropagation();
        const btn = viewBtn(b.dataset.one);
        if (btn) btn.click();
        syncTabs();
      });
    }
    syncTabs();
    if (row.nextSibling !== slot) row.after(slot);
    if (side.parentNode !== slot) slot.appendChild(side);
  }

  function syncTabs() { if (slot) slot.querySelector('.one-tabs').innerHTML = tabsHTML(); }

  const placed = () => !!slot && slot.isConnected && side.parentNode === slot;

  CB.on('ws-nav', () => { if (!on()) park(); });
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#toolstrip [data-view]')) setTimeout(syncTabs, 0); }, true);

  CB.oneTree = { place, park, placed, home: () => home.parent };
})();
