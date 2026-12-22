'use strict';
// help.js (SETUP): the Help overlay, CB.helpOverlay.open(section): the status bar's ? (click only, no
// key), the palette's Help (with the keyboard's words) and openHelp. Keyboard is every row the old dialog
// listed (app.js's own and CB.help's, read from it as it renders), one line each in a key table per
// area, the area of the pane that had the keyboard first; Colours & marks renders live samples with
// the shell's own avatar and dot; Where things live is a map of the shell, its regions numbered, each
// row a link that closes Help and flashes its region; What's new the redesign's. Tab stays inside it,
// and Esc gives the keyboard back where it was.
(() => {
  const CB = window.CB;
  const H = () => helputil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isMac = () => !!(CB.actions && CB.actions.isMac) || /Mac/.test(navigator.platform || '');
  const label = spec => wbutil.keyText(spec, isMac());
  const legacyOpen = typeof openHelp === 'function' ? openHelp : null;

  let modal = null, section = 'keyboard', query = '', rowsCache = null, area = '', opener = null, painted = '';
  const opened = new Set(); // the Keyboard areas opened by hand, kept open while the page lives
  const FOCUSABLE = 'a[href]:not([hidden]), button:not([disabled]), input, summary, [tabindex="0"]';

  // legacyRows are the rows the old shortcuts dialog shows, read from it as it renders and closed at
  // once, so every row any script pushed onto CB.help is in Help.
  function legacyRows() {
    if (!legacyOpen) return (CB.help || []).map(r => [r[0], r[1]]);
    const back = document.getElementById('modalBack'), hidden = back ? back.classList.contains('hidden') : true, onclick = back ? back.onclick : null;
    legacyOpen();
    const m = document.querySelector('.modal.helpm');
    const rows = [];
    if (m) for (const k of m.querySelectorAll('.help kbd')) rows.push([k.textContent, k.nextElementSibling ? k.nextElementSibling.textContent : '']);
    document.querySelectorAll('.modal.helpm').forEach(x => x.remove());
    if (back) { back.classList.toggle('hidden', hidden); back.onclick = onclick; }
    return rows;
  }

  const allRows = () => (rowsCache = rowsCache || H().categorize(legacyRows(), label));

  // areaOf is the Keyboard area of the place that had the keyboard when Help opened.
  function areaOf(el) {
    if (!el || !el.closest) return '';
    if (el.closest('#viewChanges')) return 'Changes';
    if (el.closest('.xterm, #bpanel')) return 'Agent & terminal';
    if (el.closest('#rpanel')) { const tab = document.querySelector('#rpTabs [aria-selected="true"], #rpTabs .active'); const id = tab ? (tab.dataset.tab || tab.id || '') : ''; return /walk|comment/i.test(id) ? 'Comments' : /plan/i.test(id) ? 'Plan & Report' : /artifact|qa/i.test(id) ? 'QA & captures' : 'Workspaces & panes'; }
    if (el.closest('.monaco-diff-editor')) return 'Review';
    if (el.closest('.monaco-editor, #center')) return 'Editor';
    if (el.closest('#tabview, #dash')) return 'Home & Board';
    return '';
  }

  const kbdHTML = keys => esc(keys).replace(/ \/ /g, '<i>/</i>');

  // keyboardHTML is a key table per area, key and what it does on one line each; Everywhere and the
  // area that had the keyboard stand open, the others fold to their name and count until opened
  // (a search opens them all).
  // tipOf is a row's tooltip: its full key cell when the cell was cut or reworded, and its full words
  // when they were.
  const tipOf = r => [r.allKeys && r.allKeys !== r.keys ? r.allKeys : '', r.full && r.full !== r.text ? r.full : ''].filter(Boolean).join(': ');
  function keyboardHTML(rows) {
    const groups = H().byGroup(rows, area);
    if (!groups.length) return '';
    const open = g => !!query || g === area || g === 'Everywhere' || opened.has(g);
    return `<div class="hp-keys">${groups.map(g => `<details class="hp-group" data-group="${esc(g.group)}"${open(g.group) ? ' open' : ''}><summary><h3>${esc(g.group)}</h3><span class="hp-count">${g.rows.length} key${g.rows.length === 1 ? '' : 's'}</span>${g.group === area ? '<em class="hp-here">where you were</em>' : ''}</summary>`
      + `<div class="hp-tbl" role="table" aria-label="${esc(g.group)} keys">${g.rows.map(r => `<div class="hp-row" role="row"${tipOf(r) ? ` title="${esc(tipOf(r))}"` : ''}><kbd role="cell">${kbdHTML(r.keys)}</kbd><span role="cell">${esc(r.text)}</span>${r.isNew ? '<em class="hp-new">new</em>' : ''}</div>`).join('')}</div></details>`).join('')}</div>`;
  }

  function marksHTML(marks, elsewhere = H().ELSEWHERE) {
    const av = m => (typeof shellutil !== 'undefined' ? shellutil.avatarHTML({ initials: '104', state: m.state, askCount: m.badge }, { sel: !!m.sel, size: 30 }) : '');
    const other = elsewhere.map(e => {
      const sample = e.kind === 'primary' ? `<span class="bp" tabindex="-1">${esc(e.sample)}</span>`
        : e.kind === 'next' ? '<span class="next" data-actor="you">Next: You…</span>'
          : e.kind === 'groups' ? '<span class="hp-bars"><i style="background:var(--grp-purple)"></i><i style="background:var(--grp-blue)"></i><i style="background:var(--grp-pink)"></i><i style="background:var(--grp-cyan)"></i></span>'
            : `<span class="kd hp-pass">PASS</span> <span class="hp-fail">${CB.icon ? CB.icon('x', 12) : ''}CI</span>`;
      return `<div class="hp-else">${sample}<span>${esc(e.text)}</span></div>`;
    }).join('');
    const left = marks.length ? `<section class="hp-group"><h3>Workspace marks (rail, Tree, tabs, map)</h3>${marks.map(m => `<div class="hp-mark" data-state="${m.state}">${av(m)}<b>${esc(m.name)}</b><span>${esc(m.text)}</span></div>`).join('')}</section>` : '';
    const right = other ? `<section class="hp-group"><h3>Elsewhere</h3>${other}${query ? '' : `<p class="hp-note">Shape backs up colour: pulse = working, dashed = blocked, ✓ = done, ✕ = failed. ${typeof shellutil !== 'undefined' ? shellutil.dotHTML('work') + ' ' + shellutil.dotHTML('done') + ' ' + shellutil.dotHTML('fail') : ''}</p>`}</section>` : '';
    return left || right ? `<div class="hp-cols">${left}${right}</div>` : '';
  }

  // mapHTML is the shell drawn small, each region with its number; hl lights the region a row points at.
  const mapHTML = () => `<div class="hp-map" aria-hidden="true">${H().REGIONS.map(r => `<span class="hp-rg" data-rg="${r.id}"><b>${esc(r.n)}</b></span>`).join('')}</div>`;

  // shown reports whether a region is on the page now, so its row can flash it.
  const shown = sel => { const el = sel && document.querySelector(sel); return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0; };

  function placesHTML(places, withMap = true) {
    if (!places.length) return '';
    const rows = places.map(p => {
      const here = p.sel && shown(p.sel);
      const tag = p.sel ? `button type="button" class="hp-place" data-rg="${p.region}" data-sel="${esc(p.sel)}"${here ? ` title="Show the ${esc(p.where.toLowerCase())}"` : ' aria-disabled="true" title="Not on screen now: open a workspace to see it"'}` : 'div class="hp-place hp-plain"';
      return `<${tag}><span class="hp-n">${esc(p.n)}</span><b>${esc(p.where)}</b><span>${esc(p.what)}</span></${tag.split(' ')[0]}>`;
    }).join('');
    return `<div class="hp-where">${withMap ? mapHTML() : ''}<div class="hp-places">${rows}</div></div>`;
  }

  // flash closes Help and draws the eye to a region of the page for a moment.
  let flashTimer = 0;
  function flash(sel) {
    const el = document.querySelector(sel);
    close();
    if (!el) return;
    clearTimeout(flashTimer);
    document.querySelectorAll('.hp-flash').forEach(x => x.classList.remove('hp-flash', 'on'));
    el.classList.add('hp-flash');
    void el.offsetWidth;
    el.classList.add('on');
    const fade = CB.motion ? CB.motion.speed('page') : 0;
    flashTimer = setTimeout(() => { el.classList.remove('on'); flashTimer = setTimeout(() => el.classList.remove('hp-flash'), fade); }, 1200);
  }

  const newHTML = () => `<ul class="hp-newlist">${H().WHATS_NEW.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`;

  const FOOTS = { keyboard: 'Mac keys shown; Ctrl stands in for ⌘ elsewhere. Hover a row for the whole story; type to filter.', search: 'Esc clears the search; Esc again closes Help.', colours: 'The same marks everywhere: rail, Tree, ⌘J, tab groups, the map, Home.', places: 'Click a row to see that place on the page. Each capability has one home.', new: 'Everything that was there before is still there.' };

  function paint() {
    if (!modal) return;
    const body = modal.querySelector('.hp-body');
    if (query) {
      const r = H().search(allRows(), query);
      const kb = keyboardHTML(r.keyboard), mk = marksHTML(r.marks, r.elsewhere), pl = placesHTML(r.places, false);
      body.innerHTML = H().found(r) ? `<div class="hp-results">${kb ? `<h3 class="hp-sub">Keyboard</h3>${kb}` : ''}${mk ? `<h3 class="hp-sub">Colours & marks</h3>${mk}` : ''}${pl ? `<h3 class="hp-sub">Where things live</h3>${pl}` : ''}</div>`
        : `<p class="hp-empty">Nothing matches “${esc(query)}”. Try a key (F7), a pane (Comments) or a colour (orange).</p>`;
    } else {
      body.innerHTML = section === 'colours' ? marksHTML(H().MARKS) : section === 'places' ? placesHTML(H().PLACES) : section === 'new' ? newHTML() : keyboardHTML(allRows());
    }
    body.scrollTop = 0;
    // another section (or the search's results) fades in over --motion-fast, as a view does (tabview.js)
    const now = query ? 'search' : section;
    if (painted && painted !== now && CB.motion) CB.motion.enter(body, { grow: false, dy: 0 });
    painted = now;
    modal.querySelectorAll('.hp-nav button[data-sec]').forEach(b => b.setAttribute('aria-current', String(!query && b.dataset.sec === section)));
    modal.querySelector('.hp-foot').textContent = FOOTS[query ? 'search' : section] || '';
  }

  // trap keeps Tab inside Help: from the last stop it goes round to the first, and back.
  function trap(e) {
    const stops = [...modal.querySelectorAll(FOCUSABLE)].filter(el => el.getClientRects().length && el.getAttribute('aria-disabled') !== 'true');
    const at = stops.indexOf(document.activeElement);
    if (at >= 0 && !(e.shiftKey ? at === 0 : at === stops.length - 1)) return;
    e.preventDefault();
    const to = stops[modalutil.trapNext(at, stops.length, e.shiftKey)];
    if (to) to.focus({ preventScroll: true });
  }

  function close() {
    if (!modal) return;
    if (CB.motion) CB.motion.dismiss(modal); // a still copy fades out; Help goes now
    modal.remove();
    modal = null;
    query = '';
    painted = '';
    const back = document.getElementById('modalBack');
    if (back && !document.querySelector('.modal')) { if (CB.motion) CB.motion.dismiss(back); back.classList.add('hidden'); back.onclick = null; }
    const o = opener;
    opener = null;
    if (o && o !== document.body && o.isConnected && typeof o.focus === 'function') o.focus({ preventScroll: true });
  }

  function open(sec) {
    if (typeof sec === 'string' && H().SECTIONS.some(s => s.id === sec)) section = sec;
    rowsCache = null;
    if (modal) { paint(); modal.querySelector('.hp-search').focus(); return; }
    if (typeof hideMenu === 'function') hideMenu();
    opener = document.activeElement;
    area = areaOf(opener);
    const report = typeof wbprofile !== 'undefined' && wbprofile.isLoaded() ? wbprofile.text('help.report') : '';
    const guide = typeof wbprofile !== 'undefined' && wbprofile.isLoaded() ? wbprofile.text('help.guide') : '';
    modal = document.createElement('div');
    modal.className = 'modal hp-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'hpTitle');
    modal.setAttribute('data-own-keys', '');
    modal.innerHTML = `<div class="hp-head"><h2 class="hp-title" id="hpTitle">Help</h2><input class="hp-search" type="search" placeholder="Search shortcuts, colours, features…" aria-label="Search help" spellcheck="false"><span class="hp-esc">Esc closes</span></div>
      <div class="hp-main"><nav class="hp-nav">${H().SECTIONS.map(s => `<button type="button" data-sec="${s.id}">${esc(s.name)}</button>`).join('')}
        <div class="hp-links"><a class="hp-guide" href="${esc(guide)}" target="_blank" rel="noopener"${guide ? '' : ' hidden'}>Guide ↗</a>${report ? `<a class="hp-report" href="${esc(report)}" target="_blank" rel="noopener">Report a problem</a>` : ''}</div></nav>
      <div class="hp-body" tabindex="0" aria-label="Help content"></div></div><div class="hp-foot"></div>`;
    document.body.appendChild(modal);
    const back = document.getElementById('modalBack'), backHidden = !!back && back.classList.contains('hidden');
    if (back) { back.classList.remove('hidden'); back.onclick = close; }
    // as the app's dialogs (modal.js): Help fades in and settles 6px, its scrim fades in under it
    if (CB.motion) { CB.motion.enter(modal, { grow: false, dy: -6 }); if (backHidden) CB.motion.enter(back, { grow: false, dy: 0 }); }
    modal.addEventListener('click', e => {
      const b = e.target.closest('button[data-sec]');
      if (b) { section = b.dataset.sec; query = ''; modal.querySelector('.hp-search').value = ''; paint(); return; }
      const p = e.target.closest('button.hp-place');
      if (p && p.getAttribute('aria-disabled') !== 'true') flash(p.dataset.sel);
    });
    modal.addEventListener('toggle', e => { const d = e.target; if (!query && d.matches && d.matches('details.hp-group')) { if (d.open) opened.add(d.dataset.group); else opened.delete(d.dataset.group); } }, true);
    modal.addEventListener('mouseover', e => { const p = e.target.closest('.hp-place[data-rg]'); const map = modal.querySelector('.hp-map'); if (map) map.dataset.hl = p ? p.dataset.rg : ''; });
    modal.addEventListener('focusin', e => { const p = e.target.closest('.hp-place[data-rg]'); const map = modal.querySelector('.hp-map'); if (map) map.dataset.hl = p ? p.dataset.rg : ''; });
    modal.addEventListener('keydown', e => {
      const s = modal.querySelector('.hp-search');
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (query) { query = ''; s.value = ''; paint(); s.focus(); } else close();
        return;
      }
      if (e.key === 'Tab') { trap(e); e.stopPropagation(); return; }
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && document.activeElement !== s && !(e.key === ' ' && document.activeElement && document.activeElement.matches('button'))) s.focus();
      e.stopPropagation();
    });
    modal.querySelector('.hp-search').addEventListener('input', e => { query = e.target.value; paint(); });
    paint();
    modal.querySelector('.hp-search').focus();
  }

  CB.helpOverlay = { open, close, isOpen: () => !!modal };
  if (legacyOpen) window.openHelp = () => CB.helpOverlay.open('keyboard');
})();
