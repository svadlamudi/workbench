'use strict';
// narrowdrawercases.js (w134f): a workspace in a narrow window, run in narrowdrawer.html at the page's
// width, in run.mjs's 412px and 380px frames, and in frames of its own 1440px and 360px wide (the
// page at its own width frames itself again, ?sub=<width>, and widens and narrows the 360px one on its
// ask). Narrow (the sidebar beside the editor would leave it under 240px): the editor and the bottom
// slot have the window less the rail and one strip, at least 240px; the left strip sits over the right
// one; nothing passes the window; the sidebar is a drawer over the editor, shut until a left pane is
// asked for, which opens it and takes the keyboard into it; Esc, its strip button again, a press or the
// keyboard outside it shut it, the first two giving the keyboard back to the button, Esc from a field
// too (its own Esc first, w134g); the left slot keeps its state through it all (the user's choice for
// wide windows): what the drawer showed, or its hiding, is the drawer's alone, and a slot hidden is
// hidden again as the drawer shuts. Wide: the sidebar in the grid between the left strip and the editor, as
// before. A frame widened puts the sidebar back in the grid as it was left. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const settle = () => sleep(500); // the panes' push (--pane-dur) over
  const boxOf = el => el.getBoundingClientRect();
  const nameOf = e => String(e.getAttribute('aria-label') || e.title || e.id || e.className || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 30);
  const SUB = +new URLSearchParams(location.search).get('sub') || 0;
  const app = () => $1('#app'), side = () => $1('#sidebar'), center = () => $1('#center');
  const drawn = el => !!el && el.checkVisibility();
  const projBtn = () => $1('#toolstrip .vs-btn[data-view="project"]'), changesBtn = () => $1('#toolstrip .vs-btn[data-view="changes"]');
  const pressed = b => b.getAttribute('aria-pressed');
  const focusIn = el => el.contains(document.activeElement);
  const leftSlot = () => CB.panes.active('left') || '';
  const esc = () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  // past: what is drawn past the window's right edge, not inside a box that clips or scrolls it there
  const past = () => [...document.querySelectorAll('#app *')].filter(e => {
    if (!e.checkVisibility() || !boxOf(e).width || boxOf(e).right <= innerWidth + 0.5) return false;
    for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible' && boxOf(a).right <= innerWidth + 0.5) return false;
    return true;
  }).slice(0, 6).map(e => `${nameOf(e)} ${Math.round(boxOf(e).right)}`);
  // onTop: the element drawn at el's centre is el or in it
  const onTop = el => { const b = boxOf(el), t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!t && el.contains(t); };
  const stripBtns = () => [...document.querySelectorAll('#toolstrip .vs-btn, #rstrip .vs-btn')].filter(b => b.checkVisibility());
  // resize asks the page that framed this one (SUB) for another width, and waits for the window's
  // resize event (which the app lays out on): Chrome sends it at its next frame, which headless Chrome
  // under a virtual time budget draws late (0.4 to 1 s after the width changed)
  let resizes = 0;
  addEventListener('resize', () => { resizes++; });
  const resize = async w => {
    const n = resizes;
    window.parent.postMessage({ drawerResize: w }, '*');
    await until(() => innerWidth === w && resizes > n, 10000, `the frame ${w} wide, its resize event sent`);
    await settle();
  };

  async function wide(W) {
    const nav = boxOf($1('#wsnav')), ls = boxOf($1('#toolstrip')), sb = boxOf(side()), c = boxOf(center()), rs = boxOf($1('#rstrip'));
    check(`at ${W}: the sidebar in the grid between the left strip and the editor, as before: no drawer, nothing past the window`,
      { drawer: app().classList.contains('left-drawer'), strip: Math.round(ls.left) === Math.round(nav.right), sidebar: [drawn(side()), Math.round(sb.left) === Math.round(ls.right), Math.round(sb.width), getComputedStyle(side()).position], editor: Math.round(c.left) === Math.round(sb.right) && Math.round(c.right) === Math.round(rs.left), pressed: pressed(projBtn()), past: past() },
      { drawer: false, strip: true, sidebar: [true, true, 340, 'relative'], editor: true, pressed: 'true', past: [] });
    projBtn().click(); await settle();
    check(`at ${W}: Project's strip button hides the sidebar, the editor taking its room, and shows it again, as before`,
      [drawn(side()), pressed(projBtn()), leftSlot(), Math.round(boxOf(center()).left) === Math.round(boxOf($1('#toolstrip')).right)], [false, 'false', '', true]);
    projBtn().click(); await settle();
    check(`at ${W}: shown again`, [drawn(side()), pressed(projBtn()), leftSlot()], [true, 'true', 'project']);
  }

  // picks (w134g): Esc shuts the drawer from whatever has the keyboard in it, Find's field too (which
  // Find's strip button puts it in), the field's own Esc first; the keyboard goes back to the button that
  // opened it. And what the drawer showed is the drawer's alone: shut any way (Esc in a field, its
  // button again, a press outside, another workspace), the left slot is as the wide window has it
  // (Project), and the place keeps Project the while the drawer shows another pane
  async function picks(W) {
    const findBtn = () => $1('#toolstrip .vs-btn[data-lpane="find"]'), q = () => $1('.cb-find-q');
    const kept = () => { const p = JSON.parse(localStorage.getItem('cb.rp.places') || '{}')[`ws:${OV.P.a12}`]; return p && p.left ? [p.left.tab, p.left.shown] : null; };
    const shut = (b) => ({ drawer: drawn(side()), focus: document.activeElement === b, slot: leftSlot(), pressed: pressed(b), kept: kept() });
    const SHUT = { drawer: false, focus: true, slot: 'project', pressed: 'false', kept: ['project', true] };
    const outside = () => center().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    check(`at ${W}: the drawer shut on Project (the precondition)`, [drawn(side()), leftSlot(), kept()], [false, 'project', ['project', true]]);
    findBtn().click(); await settle();
    check(`at ${W}: Find's strip button opens the drawer on Find, the keyboard in its field; the place keeps Project`,
      [drawn(side()), leftSlot(), document.activeElement === q(), kept()], [true, 'find', true, ['project', true]]);
    esc(); await settle();
    check(`at ${W}: Esc in Find's field shuts the drawer, the keyboard back on Find's button, the slot on Project`, shut(findBtn()), SHUT);
    findBtn().click(); await settle();
    q().value = 'export';
    q().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    esc(); await settle();
    check(`at ${W}: with words in Find's field, Esc clears them first, the drawer open, the keyboard in the field`, [q().value, drawn(side()), document.activeElement === q()], ['', true, true]);
    esc(); await settle();
    check(`at ${W}: and Esc again shuts the drawer, the keyboard back on Find's button, the slot on Project`, shut(findBtn()), SHUT);
    // opened again with the same words in the field: Esc clears them first again
    findBtn().click(); await settle();
    q().value = 'export';
    q().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    esc(); await settle();
    check(`at ${W}: opened again, the same words in Find's field: Esc clears them first again, the drawer open`, [q().value, drawn(side())], ['', true]);
    esc(); await settle();
    // a field whose Esc does nothing of its own: the first Esc is its, the next shuts the drawer
    changesBtn().click(); await settle();
    const f = Object.assign(document.createElement('input'), { value: 'kept' });
    $1('#viewChanges').append(f);
    f.focus();
    esc(); await settle();
    const first = [drawn(side()), document.activeElement === f];
    esc(); await settle();
    check(`at ${W}: a field with words whose Esc does nothing: the first Esc is its, the drawer open; the next shuts it, the keyboard back on Changes' button, the slot on Project`,
      [first, shut(changesBtn())], [[true, true], SHUT]);
    f.remove();
    // Changes picked in the drawer: the place keeps Project; shut by its button again, a press outside
    changesBtn().click(); await settle();
    check(`at ${W}: Changes' strip button opens the drawer on Changes; the place keeps Project`, [drawn(side()), leftSlot(), kept()], [true, 'changes', ['project', true]]);
    changesBtn().click(); await settle();
    check(`at ${W}: shut by Changes' button again: the slot on Project`, shut(changesBtn()), SHUT);
    changesBtn().click(); await settle();
    outside(); await settle();
    check(`at ${W}: Changes shut by a press outside: the slot on Project`, [drawn(side()), leftSlot(), kept()], [false, 'project', ['project', true]]);
    findBtn().click(); await settle();
    outside(); await settle();
    check(`at ${W}: Find shut by a press outside: the slot on Project`, [drawn(side()), leftSlot(), kept()], [false, 'project', ['project', true]]);
    // shut by another workspace: ACME-14 comes as it was left (its slot hidden), not with ACME-12's
    // Project; ACME-12 kept on Project, and back on it the slot on Project, the drawer shut
    const go = async (path, pid) => { CB.ws.open(path); await until(() => S.pid === pid, 10000, `${pid} shows`); await settle(); };
    await go(OV.P.a14, 'acme-14');
    CB.views.show(''); await settle();
    check(`at ${W}: ACME-14's slot hidden, the drawer shut (the precondition)`, [drawn(side()), leftSlot()], [false, '']);
    await go(OV.P.a12, 'acme-12');
    changesBtn().click(); await settle();
    await go(OV.P.a14, 'acme-14');
    check(`at ${W}: ACME-14 from ACME-12 with the drawer open on Changes: the drawer shut, ACME-14's slot hidden as it was left, ACME-12 kept on Project`, [drawn(side()), leftSlot(), kept()], [false, '', ['project', true]]);
    await go(OV.P.a12, 'acme-12');
    check(`at ${W}: back on ACME-12: the drawer shut, the slot on Project`, [drawn(side()), leftSlot(), kept()], [false, 'project', ['project', true]]);
  }

  async function narrow(W) {
    const nav = () => boxOf($1('#wsnav')).width, strip = () => boxOf($1('#rstrip')).width;
    const layout = () => ({ drawer: app().classList.contains('left-drawer'), sidebar: drawn(side()), editor: Math.round(boxOf(center()).width), bottom: Math.round(boxOf($1('#bpanel')).width), past: past(), cut: window.NARROWGUARD ? NARROWGUARD.cut(document) : [] });
    const room = Math.round(W - nav() - strip());
    check(`at ${W}: the editor and the bottom slot have the window less the rail and one strip (${room}, at least 240), the drawer shut, nothing past the window or cut`,
      [layout(), room >= 240], [{ drawer: true, sidebar: false, editor: room, bottom: room, past: [], cut: [] }, true]);
    const ls = boxOf($1('#toolstrip')), rs = boxOf($1('#rstrip'));
    check(`at ${W}: the left strip sits over the right one in its column, every strip button inside the window and under nothing`,
      { column: Math.round(ls.left) === Math.round(rs.left) && Math.round(ls.width) === Math.round(rs.width), above: ls.bottom <= rs.top + 0.5, btns: stripBtns().filter(b => boxOf(b).right > innerWidth + 0.5 || boxOf(b).bottom > innerHeight + 0.5 || !onTop(b)).map(nameOf) },
      { column: true, above: true, btns: [] });
    // the left strip at the window's edge names its buttons to their left, as the right one does: its
    // tooltip, and its labels where the strips open on hover (Settings: expand), inside the window
    {
      const b = projBtn(), pop = () => $1('#pop'), br = boxOf(b);
      b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      await until(() => drawn(pop()) && pop().textContent.trim() !== '', 3000, 'Project\'s tooltip shown');
      const pr = boxOf(pop());
      check(`at ${W}: the left strip's tooltip opens to the button's left, inside the window`, [pr.right <= br.left + 0.5, pr.left >= -0.5], [true, true]);
      b.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      CB.shell.pop.hide();
      const strip = $1('#toolstrip'), was = app().dataset.stripHover;
      app().dataset.stripHover = 'expand';
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true }));
      b.focus();
      await sleep(600);
      const sr = boxOf(strip), lr = boxOf(b.querySelector('.vs-label') || b);
      check(`at ${W}: the left strip opened on hover (expand) grows to its left with its labels, inside the window`,
        [b.matches(':focus-visible'), sr.width > 38, Math.round(sr.right) === Math.round(boxOf($1('#rstrip')).right), sr.left >= -0.5, lr.right <= innerWidth + 0.5], [true, true, true, true, true]);
      b.blur();
      if (was === undefined) delete app().dataset.stripHover; else app().dataset.stripHover = was;
      await sleep(600);
    }
    // the drawer opens from Project's strip button, over the editor, taking the keyboard
    const btn = projBtn();
    btn.focus(); btn.click(); await settle();
    const sb = boxOf(side());
    check(`at ${W}: Project's strip button opens the drawer over the editor from the rail's edge, a strip of the editor left beside it, the keyboard in it, the button pressed, the slot as it was`,
      { sidebar: drawn(side()), from: Math.round(sb.left) === Math.round(nav()), room: sb.right <= boxOf(center()).right - 40 + 0.5, over: onTop(side()), editor: Math.round(boxOf(center()).width), focus: focusIn(side()), pressed: pressed(btn), slot: leftSlot() },
      { sidebar: true, from: true, room: true, over: true, editor: room, focus: true, pressed: 'true', slot: 'project' });
    esc(); await settle();
    check(`at ${W}: Esc shuts it, the keyboard back on the button, the slot as it was`, { sidebar: drawn(side()), focus: document.activeElement === btn, pressed: pressed(btn), slot: leftSlot() }, { sidebar: false, focus: true, pressed: 'false', slot: 'project' });
    btn.click(); await settle();
    btn.click(); await settle();
    check(`at ${W}: its strip button again shuts it, the keyboard back on the button`, { sidebar: drawn(side()), focus: document.activeElement === btn, pressed: pressed(btn), slot: leftSlot() }, { sidebar: false, focus: true, pressed: 'false', slot: 'project' });
    btn.click(); await settle();
    const at = boxOf(center());
    document.elementFromPoint(at.right - 10, at.top + 40).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    await settle();
    check(`at ${W}: a press outside it shuts it`, [drawn(side()), leftSlot()], [false, 'project']);
    btn.click(); await settle();
    const outside = [...document.querySelectorAll('#bpanel button, #center [tabindex]')].find(el => el.checkVisibility() && !side().contains(el));
    if (outside) outside.focus();
    await settle();
    check(`at ${W}: the keyboard going outside it (a file picked takes it to the editor) shuts it`, [!!outside, drawn(side()), leftSlot()], [true, false, 'project']);
    // another left pane asked for opens on it; asking for Find from its strip button opens Find in it
    changesBtn().click(); await settle();
    check(`at ${W}: Changes' strip button opens the drawer on Changes`, [drawn(side()), leftSlot(), pressed(changesBtn()), pressed(projBtn()), focusIn(side())], [true, 'changes', 'true', 'false', true]);
    projBtn().click(); await settle();
    check(`at ${W}: Project's while it is open swaps it to Project, open`, [drawn(side()), leftSlot(), pressed(projBtn())], [true, 'project', 'true']);
    esc(); await settle();
    CB.panes.show('changes', 'api'); await settle();
    check(`at ${W}: panes.show('changes') (the palette, a view's key) opens it on Changes`, [drawn(side()), leftSlot()], [true, 'changes']);
    CB.panes.show('project', 'api'); await settle();
    esc(); await settle();
    // the left slot maximized is the drawer open over the editor and the right slot, from the rail to
    // the strips (they stay in reach); Esc restores it, as it does a maximized slot, and Esc again
    // shuts the drawer
    CB.panes.maximize('left'); await settle();
    const mb = boxOf(side());
    check(`at ${W}: the left slot maximized: the drawer open from the rail to the strips, the keyboard in it`,
      [CB.panes.maximized('left'), drawn(side()), Math.round(mb.left), Math.round(mb.right), focusIn(side()), past()], [true, true, Math.round(nav()), Math.round(W - strip()), true, []]);
    esc(); await settle();
    check(`at ${W}: Esc on the maximized drawer restores the slot, the drawer open`, [CB.panes.maximized('left'), drawn(side()), Math.round(boxOf(side()).right) < W - strip() - 39, leftSlot()], [false, true, true, 'project']);
    esc(); await settle();
    check(`at ${W}: Esc again shuts it`, [drawn(side()), leftSlot()], [false, 'project']);
    // maximized, a press outside shuts the drawer and restores the slot
    CB.panes.maximize('left'); await settle();
    center().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    await settle();
    check(`at ${W}: maximized, a press outside shuts the drawer and restores the slot`, [drawn(side()), CB.panes.maximized('left'), leftSlot()], [false, false, 'project']);
    // a real press on its open strip button (the press, then the click) shuts it: the press is the
    // button's own, not one outside
    const press = el => { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); el.click(); };
    press(projBtn()); await settle();
    check(`at ${W}: a press on Project's strip button opens the drawer`, [drawn(side()), pressed(projBtn())], [true, 'true']);
    press(projBtn()); await settle();
    check(`at ${W}: a press on it again shuts the drawer, the keyboard back on the button`, [drawn(side()), pressed(projBtn()), document.activeElement === projBtn()], [false, 'false', true]);
    // a menu opened from the drawer (its head's ⋯) is over it, not outside it: a press in the menu leaves it open
    projBtn().click(); await settle();
    const more = side().querySelector('.pane-act[data-act="menu"], [data-act="menu"]');
    if (more) {
      more.click();
      await until(() => drawn($1('#menu')), 3000, 'the drawer\'s menu open');
      $1('#menu').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      await settle();
      check(`at ${W}: a press in a menu opened from the drawer leaves the drawer open`, [drawn($1('#menu')), drawn(side())], [true, true]);
      CB.menu.close();
      await settle();
    } else check(`at ${W}: the drawer's head has its ⋯`, false, true);
    esc(); await settle();
    // Find in files (its key: findinfiles.js shows the bottom group's Find) opens the drawer on Find;
    // shut (a press outside), the slot is as the wide window has it (Project: w134g), and asking for
    // Find opens it again; Esc in Find shuts the drawer, Find closed, the keyboard out of it
    window.showBottom('find'); await settle();
    check(`at ${W}: Find in files opens the drawer on Find`, [drawn(side()), leftSlot()], [true, 'find']);
    center().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); await settle();
    check(`at ${W}: a press outside shuts it, the slot as the wide window has it (Project), not Find`, [drawn(side()), leftSlot()], [false, 'project']);
    CB.panes.show('find', 'api'); await settle();
    check(`at ${W}: Find asked for again opens the drawer on it`, [drawn(side()), leftSlot()], [true, 'find']);
    esc(); await settle();
    check(`at ${W}: Esc in Find shuts the drawer: Find closed, the keyboard out of it`, [drawn(side()), leftSlot(), focusIn(side())], [false, 'project', false]);
    await part(() => picks(W));
    // the slots drawn again (the bottom slot hidden and shown) leave the shut drawer's button unpressed
    CB.panes.hide('terminal'); await settle();
    CB.panes.show('terminal', 'api'); await settle();
    check(`at ${W}: the slots drawn again, the drawer shut: Project's strip button not pressed`, [drawn(side()), leftSlot(), pressed(projBtn())], [false, 'project', 'false']);
    projBtn().click(); await settle();
    // the slot hidden while the drawer is open shuts it, the slot as the wide window has it (Project:
    // the drawer's hiding is the drawer's alone, w134g); Project opens it again, and as it shuts the
    // slot is on Project, as it was
    CB.views.show(''); await settle();
    check(`at ${W}: the slot hidden while the drawer is open shuts it, the slot as the wide window has it (Project)`, [drawn(side()), app().classList.contains('drawer-open'), leftSlot()], [false, false, 'project']);
    projBtn().click(); await settle();
    esc(); await settle();
    check(`at ${W}: opened again and shut: on Project, as it was`, [drawn(side()), leftSlot()], [false, 'project']);
    // a right pane takes the room beside the shut drawer: the window less the rail and one strip, the
    // editor and the bottom slot under it given up whole (no sliver of either)
    CB.panes.show('ticket', 'api'); await settle();
    check(`at ${W}: a right pane beside the shut drawer takes the window less the rail and one strip, the editor given up whole`,
      [Math.round(boxOf($1('#rpanel')).width), Math.round(boxOf(center()).width), Math.round(boxOf($1('#bpanel')).width), past()], [Math.round(W - nav() - strip()), 0, 0, []]);
    CB.panes.hide('ticket'); await settle();
    // the bottom slot keeps the height asked (280): its room is the strips' column, not the left strip's
    check(`at ${W}: the bottom slot keeps the height asked`, Math.round(boxOf($1('#bpanel')).height), 280);
    // a slot hidden (as a wide window left it) opens in the drawer and is hidden again as it shuts
    CB.views.show(''); await settle();
    check(`at ${W}: the slot hidden, the drawer shut (the precondition)`, [leftSlot(), drawn(side())], ['', false]);
    projBtn().click(); await settle();
    check(`at ${W}: hidden, Project's strip button opens the drawer on Project`, [drawn(side()), leftSlot()], [true, 'project']);
    esc(); await settle();
    check(`at ${W}: shut, the slot hidden again, as it was`, [drawn(side()), leftSlot(), pressed(projBtn())], [false, '', 'false']);
    // (w134g) hidden, Changes opened in the drawer and shut: hidden again, the place keeping the pane it
    // shows when shown again as it was (not the drawer's Changes)
    const was = JSON.parse(localStorage.getItem('cb.rp.places') || '{}')[`ws:${OV.P.a12}`].left;
    changesBtn().click(); await settle();
    const open = [drawn(side()), leftSlot()];
    esc(); await settle();
    CB.rp.refresh(); await settle();
    const now = JSON.parse(localStorage.getItem('cb.rp.places') || '{}')[`ws:${OV.P.a12}`].left;
    check(`at ${W}: hidden, Changes opened in the drawer and shut: hidden again, the place's pane to show again as it was (${was.tab})`, [open, drawn(side()), leftSlot(), [now.tab, now.shown]], [[true, 'changes'], false, '', [was.tab, false]]);
    CB.rp.slots.reopen('left'); await settle();
    const again = [drawn(side()), leftSlot()];
    esc(); await settle();
    check(`at ${W}: and shown again (reopen): the drawer opens on ${was.tab}, not the drawer's Changes; shut, hidden again`, [again, drawn(side()), leftSlot()], [[true, was.tab], false, '']);
  }

  // wider: the 360 frame, its slot left hidden (narrow's last case), widened to 1440: hidden still, as
  // the user's choice; shown there, narrowed to 360 the drawer is shut; opened, widened, the sidebar is
  // the grid's again
  async function wider() {
    await resize(1440);
    check('360 widened to 1440, the slot hidden at 360: no drawer, the sidebar hidden still', { drawer: app().classList.contains('left-drawer'), open: app().classList.contains('drawer-open'), sidebar: drawn(side()), slot: leftSlot(), pressed: pressed(projBtn()), past: past() },
      { drawer: false, open: false, sidebar: false, slot: '', pressed: 'false', past: [] });
    CB.views.show('project'); await settle();
    check('shown at 1440: in the grid', [drawn(side()), getComputedStyle(side()).position, leftSlot(), pressed(projBtn())], [true, 'relative', 'project', 'true']);
    await resize(360);
    check('narrowed to 360 again: the drawer shut, the slot on Project', { drawer: app().classList.contains('left-drawer'), sidebar: drawn(side()), slot: leftSlot(), pressed: pressed(projBtn()) }, { drawer: true, sidebar: false, slot: 'project', pressed: 'false' });
    CB.panes.maximize('left'); await settle();
    await resize(1440);
    check('maximized at 360 and widened to 1440: the grid\'s sidebar, maximized still', [app().classList.contains('left-drawer'), drawn(side()), CB.panes.maximized('left')], [false, true, true]);
    CB.panes.maximize('left', false); await settle();
    await resize(360);
    projBtn().click(); await settle();
    await resize(1440);
    check('opened and widened to 1440: the grid\'s sidebar', { drawer: app().classList.contains('left-drawer'), open: app().classList.contains('drawer-open'), sidebar: drawn(side()), position: getComputedStyle(side()).position, slot: leftSlot(), pressed: pressed(projBtn()), past: past() },
      { drawer: false, open: false, sidebar: true, position: 'relative', slot: 'project', pressed: 'true', past: [] });
    // w134g: Find over Project in the grid, Changes picked in the drawer at 360 and widened to 1440: Find
    // over Project again, as the wide window had it
    window.showBottom('find'); await settle();
    const under = () => (CB.views.current() || '');
    check('Find shown at 1440 over Project (the precondition)', [leftSlot(), under()], ['find', 'project']);
    await resize(360);
    changesBtn().click(); await settle();
    const onChanges = [drawn(side()), leftSlot(), under()];
    await resize(1440);
    check('Find over Project at 1440, Changes picked in the drawer at 360 and widened: Find over Project again', [onChanges, drawn(side()), leftSlot(), under()], [[true, 'changes', 'changes'], true, 'find', 'project']);
    $1('#bClose').click(); await settle();
    check('Find closed at 1440: Project under it', [leftSlot(), drawn(side())], ['project', true]);
    // w134g: Changes, then Find, picked in the drawer at 360 and widened to 1440: the grid's sidebar on
    // Project, as the wide window had it
    for (const [name, b] of [['Changes', changesBtn], ['Find', () => $1('#toolstrip .vs-btn[data-lpane="find"]')]]) {
      await resize(360);
      b().click(); await settle();
      const open = [drawn(side()), leftSlot()];
      await resize(1440);
      check(`${name} picked in the drawer at 360 and widened to 1440: the grid's sidebar on Project`, { open, drawer: app().classList.contains('left-drawer'), sidebar: drawn(side()), slot: leftSlot(), pressed: pressed(projBtn()), past: past() },
        { open: [true, name.toLowerCase()], drawer: false, sidebar: true, slot: 'project', pressed: 'true', past: [] });
    }
  }

  // frame opens this page again w wide (?sub=w), widening and narrowing it on its ask, and takes its
  // cases as its own
  async function frame(w) {
    const f = document.createElement('iframe');
    f.style.cssText = `position: fixed; left: 0; top: 0; width: ${w}px; height: 900px; border: 0; z-index: 2147483647; background: #000`;
    let got = null;
    const on = e => {
      if (e.source !== f.contentWindow) return;
      const d = e.data || {};
      if (d.drawerResize) { f.style.width = d.drawerResize + 'px'; return; }
      if (typeof d.narrowOut === 'string') { try { const o = JSON.parse(d.narrowOut); if (o.passed) got = o; } catch { /* written in parts */ } }
    };
    addEventListener('message', on);
    f.src = location.href.split('?')[0] + '?sub=' + w;
    document.body.appendChild(f);
    await until(() => got, 90000, `the ${w} frame's findings`);
    removeEventListener('message', on);
    f.remove();
    for (const c of (got && got.cases) || []) OUT.cases.push({ ...c, label: `(${w} frame) ${c.label}` });
    if (got && got.error) check(`(${w} frame) no error`, got.error, '');
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const W = innerWidth;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await settle();
      if (W > 440) await part(() => wide(W)); else await part(() => narrow(W));
      if (SUB === 360) await part(wider);
      check(`at ${W}: no uncaught errors`, window.ERRORS || [], []);
      if (!SUB && window.parent === window) for (const w of [1440, 360]) await frame(w);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
