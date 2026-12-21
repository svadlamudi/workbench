'use strict';
// foldcard.js (NAV): the card a folded rail section's tile shows (CB.foldCard), a regular hover on the
// one hover card (hovercards.js): the workspaces the fold hides, under how many and where ("3 more in
// Exports"), each a row with its state dot, key, short title and step, the ones that need you first,
// up to MAX_ROWS, then "+N more". A row opens its workspace; one whose workspace offers Clean Up…
// wears the broom on hover (D37). A click on the tile itself still unfolds (rail.js).
(() => {
  const CB = window.CB;
  const U = shellutil, J = wsjumputil;
  const MAX_ROWS = 8, CLS = 'pop-fold';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const rowOf = i => ({ path: i.path, name: i.key || i.name, title: i.title, state: i.state, step: J.restStep(J.stepOf(i), i) });
  const cleanOf = path => (CB.railPreview && CB.railPreview.cleanOf ? CB.railPreview.cleanOf(path) : null);
  const rowHTML = r => `<button type="button" class="fold-row" data-path="${esc(r.path)}" aria-label="${esc([r.name, r.title, J.stepTip(r.step)].filter(Boolean).join(': '))}">`
    + `${U.dotHTML(r.step.tone === 'idle' && r.state === 'wait' ? 'idle' : r.state).replace(/ title="[^"]*"/, '')}<span class="fold-name">${esc(r.name)}</span>`
    + `<span class="fold-title">${esc(r.title)}</span>${J.stepPill(r.step)}</button>`;
  const broomHTML = r => `<button type="button" class="rpv-ico fold-clean" data-clean="${esc(r.path)}" aria-label="Clean up ${esc(r.name)}…">${CB.railPreview.BROOM}</button>`;

  // html is the card of a fold {name, items, how}: the items it hides.
  function html({ name, items, how }) {
    const all = (items || []).filter(Boolean), rows = J.byStep(all).slice(0, MAX_ROWS).map(rowOf), more = all.length - rows.length;
    return `<div class="fold-card">`
      + `<b class="fold-head">${esc(railfoldutil.title(all, name, how))}</b>`
      + `<div class="fold-rows">${rows.map(r => `<div class="fold-rw">${rowHTML(r)}${cleanOf(r.path) ? broomHTML(r) : ''}</div>`).join('')}</div>`
      + (more > 0 ? `<div class="fold-more">+${more} more</div>` : '')
      + '</div>';
  }

  function element(fold) {
    const box = document.createElement('div');
    box.innerHTML = html(fold);
    const card = box.firstElementChild;
    card.addEventListener('click', e => {
      const broom = e.target.closest('.fold-clean'), row = e.target.closest('.fold-row');
      if (!broom && !row) return;
      CB.hoverCards.closeAll();
      if (broom) { const clean = cleanOf(broom.dataset.clean); if (clean) clean(); return; }
      if (CB.direct) CB.direct.toWorkspace(row.dataset.path); else CB.inventory.activate(row.dataset.path);
    });
    return card;
  }

  // attach shows the card of each fold's tile in container; foldOf(id) is the fold of the section
  // id ({name, items, how}), null for none.
  function attach(container, foldOf) {
    if (!container) return;
    container._foldOf = foldOf;
    if (container.dataset.foldAttached) return;
    container.dataset.foldAttached = '1';
    CB.hoverCards.attach(container, '.rail-fold[data-grp]', {
      cls: CLS,
      key: a => 'fold ' + a.dataset.grp,
      build: a => { const f = container._foldOf(a.dataset.grp); return f && f.items.length ? element(f) : null; },
    });
  }

  CB.foldCard = { MAX_ROWS, html, attach };
})();
