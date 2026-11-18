'use strict';
// settings.js: the Settings dialog (CB.settings.open: the strip's and the Tree's gear, the + menu and
// the palette). It picks how the workspaces are navigated (CB.ws.setNav: Tabs, Tree or Grid, one at a
// time), what they are grouped by (CB.ws.setGroupBy: the user's groups or Jira's epics) and the colour
// theme (CB.theme.set); a pick takes effect at once, and each is kept in this browser for the next
// page.
(() => {
  const CB = window.CB;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const svg = body => `<svg viewBox="0 0 32 24" width="48" height="36" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round">${body}</svg>`;

  // NAV_CHOICES describe each way to navigate the workspaces, with a sketch of the window.
  const NAV_CHOICES = [
    { id: 'tree', name: 'Tree', text: 'A side pane with every workspace in its groups, which drag into order. It folds away and resizes.',
      pic: svg('<rect x="1" y="1" width="30" height="22" rx="2"/><path d="M10 1v22"/><path d="M3 5h5M4.5 8h3.5M4.5 11h3.5M3 14.5h5M4.5 17.5h3.5" stroke-linecap="round"/>') },
    { id: 'tabs', name: 'Tabs', text: 'A tab per open workspace across the top, in their groups.',
      pic: svg('<rect x="1" y="1" width="30" height="22" rx="2"/><path d="M1 6h30"/><rect x="3" y="2.5" width="6" height="2.5" rx=".6" fill="currentColor" stroke="none"/><rect x="10.5" y="2.5" width="6" height="2.5" rx=".6" opacity=".45" fill="currentColor" stroke="none"/><rect x="18" y="2.5" width="6" height="2.5" rx=".6" opacity=".45" fill="currentColor" stroke="none"/>') },
    { id: 'grid', name: 'Grid', text: 'A button shows every workspace as a card over the window; Esc hides it.',
      pic: svg('<rect x="1" y="1" width="30" height="22" rx="2"/><rect x="4" y="4" width="7" height="6.5" rx="1"/><rect x="12.5" y="4" width="7" height="6.5" rx="1"/><rect x="21" y="4" width="7" height="6.5" rx="1"/><rect x="4" y="12.5" width="7" height="6.5" rx="1"/><rect x="12.5" y="12.5" width="7" height="6.5" rx="1"/>') },
  ];

  // BY_CHOICES are what the workspaces may be grouped by, in the Tabs, the Tree and the Grid alike.
  const BY_CHOICES = [
    { id: 'groups', name: 'My groups', text: 'The groups you make and drag workspaces into' },
    { id: 'epic', name: 'Epic', text: 'Each ticket under its Jira epic, a sub-task under its story' },
  ];

  let dialog = null;

  function open() {
    if (dialog) { dialog.focus(); return; }
    hideMenu();
    const back = $('#modalBack'), was = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal st-dialog';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'stTitle');
    m.setAttribute('data-own-keys', '');
    m.tabIndex = -1;
    m.innerHTML = `<div class="form">
        <h2 id="stTitle">Settings</h2>
        <section class="st-sec">
          <h3 id="stNav">Workspace navigation</h3>
          <p class="st-sub">How you move between workspaces. One at a time; Ctrl+Alt+W shows it.</p>
          <div class="st-navs" role="radiogroup" aria-labelledby="stNav">${NAV_CHOICES.map(c => `<button type="button" class="st-nav" role="radio" data-nav="${c.id}">${c.pic}<b>${esc(c.name)}</b><span>${esc(c.text)}</span></button>`).join('')}</div>
        </section>
        <section class="st-sec">
          <h3 id="stBy">Group workspaces by</h3>
          <p class="st-sub">In the tabs, the Tree and the Grid alike.</p>
          <div class="st-bys" role="radiogroup" aria-labelledby="stBy">${BY_CHOICES.map(c => `<button type="button" class="st-by" role="radio" data-by="${c.id}" title="${esc(c.text)}"><span class="st-radio"></span>${esc(c.name)}</button>`).join('')}</div>
        </section>
        <section class="st-sec">
          <h3 id="stTheme">Theme</h3>
          <div class="st-themes" role="radiogroup" aria-labelledby="stTheme">${themes.LIST.map(t => `<button type="button" class="st-theme" role="radio" data-theme-id="${esc(t.id)}"><span class="st-radio"></span>${esc(t.name)}</button>`).join('')}</div>
        </section>
        <div class="row-btns"><button type="button" class="btn primary st-done">Done</button></div>
      </div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    dialog = m;

    const paint = () => {
      const nav = CB.ws ? CB.ws.nav() : 'tree', theme = CB.theme.current(), by = CB.ws ? CB.ws.groupBy() : 'groups';
      for (const b of m.querySelectorAll('.st-by')) { const onNow = b.dataset.by === by; b.classList.toggle('on', onNow); b.setAttribute('aria-checked', String(onNow)); b.tabIndex = onNow ? 0 : -1; }
      for (const b of m.querySelectorAll('.st-nav')) { const onNow = b.dataset.nav === nav; b.classList.toggle('on', onNow); b.setAttribute('aria-checked', String(onNow)); b.tabIndex = onNow ? 0 : -1; }
      for (const b of m.querySelectorAll('.st-theme')) { const onNow = b.dataset.themeId === theme; b.classList.toggle('on', onNow); b.setAttribute('aria-checked', String(onNow)); b.tabIndex = onNow ? 0 : -1; }
    };
    paint();

    const close = () => {
      if (!dialog) return;
      dialog.remove(); dialog = null;
      back.classList.add('hidden'); back.onclick = null;
      offNav(); offTheme(); offBy();
      if (was && was.isConnected && typeof was.focus === 'function' && !was.inert) was.focus({ preventScroll: true });
    };
    const pick = b => {
      if (b.dataset.nav && CB.ws) CB.ws.setNav(b.dataset.nav);
      if (b.dataset.by && CB.ws) CB.ws.setGroupBy(b.dataset.by);
      if (b.dataset.themeId) CB.theme.set(b.dataset.themeId);
      paint();
      b.focus();
    };
    const offNav = CB.on('ws-nav', paint) || (() => {});
    const offTheme = CB.on('theme', paint) || (() => {});
    const offBy = CB.on('ws-groupby', paint) || (() => {});

    back.onclick = close;
    $('.st-done', m).onclick = close;
    m.addEventListener('click', e => { const b = e.target.closest('.st-nav, .st-by, .st-theme'); if (b) pick(b); });
    // A radio group: the arrows pick the next choice; Tab moves between the groups and Done
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      const b = e.target.closest('.st-nav, .st-by, .st-theme');
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (b && step) {
        e.preventDefault();
        const all = [...b.parentElement.children];
        pick(all[(all.indexOf(b) + step + all.length) % all.length]);
      } else if (b && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); pick(b); }
      e.stopPropagation();
    });
    ($('.st-nav.on', m) || m).focus();
  }

  CB.settings = { open, NAV_CHOICES, BY_CHOICES };
})();
