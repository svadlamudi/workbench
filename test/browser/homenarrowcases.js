'use strict';
// homenarrowcases.js: w130a, Home at narrow widths, run in homenarrow.html (index.html on
// overviewstub.js and homestub.js, the plain project web named long). At its own width it frames itself
// at each width of the round (FRAMES: the Tree open or folded) and takes their findings; then Home here
// is narrowed to a phone's width and given its room back, its rows looked at each time. On live-w129h Home scrolled sideways at 380 and under
// (the keys hint "jk move ↵ go ⌘↵ send" kept one line, 182px, whatever the room), with the Tree open at
// 412 every verb was cut to 55-66px, and a name wordclip cut had no tooltip. Each frame holds: Home
// never scrolls sideways and nothing in it, the open row's detail included, runs past its box; the
// hint's pairs stay whole, inside its head; a verb shows its word whole where there is room and is
// otherwise its icon, still the row's working button, its label its aria-label and its tooltip's
// start; a name cut carries the whole name as its tooltip and a whole one none; the merge ladder's
// headings and parts, its wrap-up (homenarrow.html's merged ACME-16) with them, lie inside Home. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const all = s => [...document.querySelectorAll('#tabview section[data-tab="home"] ' + s)];
  const q = new URLSearchParams(location.search), framed = window.parent !== window;
  const box = el => el.getBoundingClientRect();
  const shows = el => !!el && el.getClientRects().length > 0;
  const cut = el => el.scrollWidth > el.clientWidth + 0.5;
  const nameOf = el => `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).split(' ')[0]}`;
  // FRAMES are the widths of the round: [width, the Tree, whether every verb folds to its icon there].
  // Home is the window less the Tree (half the window, 200px at least) when it is open: 206 at 412,
  // 180 at 380, 160 at 360, 120 at 320 (w131a); with it folded the rail's 76: 336, 304, 284, 244.
  const FRAMES = [[412, 'open', true], [412, 'folded', false], [380, 'folded', false], [360, 'folded', false], [320, 'folded', true], [380, 'open', true], [360, 'open', true], [320, 'open', true]];
  // ACME-12's agent stopped (Resume) and nt-tidy-docs's, its Resume refused (Start session…), as in
  // homeverbfitcases.js, so the rows carry each kind of verb
  const WHY = "the conversation's directory, ~/ws/nt-tidy-docs/docs, is gone, and claude --resume only continues it from there";
  const exited = (id, key) => [{ id, agent: 'claude', ticket: key, state: 'exited', detail: 'process gone', resume: `claude --resume ${id}`, lastActive: new Date(Date.now() - 3600e3).toISOString() }];
  DASH_TWEAKS.push(d => {
    d.sessions = d.sessions.filter(s => s.id !== 'snt' && s.id !== 's12');
    d.tickets = d.tickets.map(t => (t.key === 'nt-tidy-docs' ? { ...t, resumeCant: 'no-directory', resumeWhy: WHY, sessions: exited('3f2a9c1e-0000-4000-8000-000000000001', t.key) }
      : t.key === 'ACME-12' ? { ...t, sessions: exited('3f2a9c1e-0000-4000-8000-000000000012', t.key) } : t));
  });
  const rows = () => all('.hm-row').filter(shows).map(r => ({ r, v: r.querySelector('.hm-verb'), n: r.querySelector('.hm-name'), w: r.querySelector('.hm-wait') }));
  const tree = () => (CB.wsTree.folded() ? 'folded' : 'open');

  // names: each row's name cut or whole (wordclip.shown) and its tooltip, which a cut one has and a whole one not
  function names(tag) {
    const rs = rows(), long = rs.find(x => x.r.dataset.group === OV.P.web);
    const wrong = rs.filter(x => { const whole = x.n.textContent, isCut = wordclip.shown(x.n) !== whole; return isCut ? x.n.title !== whole : x.n.hasAttribute('title'); })
      .map(x => `${x.n.textContent}: shown "${wordclip.shown(x.n)}", title "${x.n.getAttribute('title')}"`);
    check(`${tag}: w130a a name wordclip cuts carries the whole name as its tooltip, and a whole one none`, wrong, []);
    return long;
  }
  // verbs: each row's verb its word whole, or (fold) its icon alone, its label its name and its tooltip's start
  function verbs(tag, fold) {
    const rs = rows();
    const looks = x => { const word = x.v.querySelector('.hm-verb-w'), ic = x.v.querySelector('svg'); return [shows(word) && !cut(x.v) && !cut(word), shows(ic) && box(ic).width > 0]; };
    check(`${tag}: w130a every verb ${fold ? 'folds to its icon, no word cut' : 'shows its word whole, no icon'}`, rs.filter(x => JSON.stringify(looks(x)) !== JSON.stringify([!fold, fold])).map(x => `${x.v.dataset.verb}: ${JSON.stringify(looks(x))} at ${Math.round(box(x.v).width)}px`), []);
    // a folded verb's tooltip is the verb whole, then where it goes (as homecases.js has a verb's tooltip)
    const tipOf = x => (fold ? `${x.v.dataset.verb} · ` : '');
    const goes = x => /^(Opens|Attaches|Open) /.test(x.v.title.slice(tipOf(x).length).replace(`${x.v.dataset.verb} `, ''));
    check(`${tag}: w130a each verb's label is its aria-label${fold ? ', its tooltip it then where it goes' : ', its tooltip where it goes'}`,
      rs.filter(x => x.v.getAttribute('aria-label') !== x.v.dataset.verb || !x.v.title.startsWith(tipOf(x)) || !goes(x) || (!fold && x.v.title.startsWith(`${x.v.dataset.verb} · `))).map(x => `${x.v.dataset.verb}: "${x.v.title}"`), []);
    return rs;
  }

  async function frameChecks() {
    await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
    CB.shell.tabs.show('home');
    await until(() => all('.hm-row .hm-verb[data-verb="Start session…"]').length > 0 && all('.hm-row .hm-verb[data-verb="Resume"]').length > 0, 15000, 'the stopped rows: Start session… and Resume');
    await until(() => !all('.hm[data-loading]').length);
    // A narrow window boots with the Tree folded (app.js fitTree: Home would be squeezed beside it); a
    // frame asked for it open unfolds it as its button does, and the app keeps it so. Home is told of
    // its new width by its resize observer, which Chrome calls in a frame at no set time: the wait is for
    // that call's tooltips, and fails the frame if it never comes.
    const want = q.get('tree') || 'open'; // this page's own: 1280 wide, the Tree open (overviewstub.js)
    if (want === 'open' && CB.wsTree.folded()) CB.wsTree.toggle();
    const fold = q.get('fold') === '1';
    await until(() => tree() === want && rows().every(x => x.v.title.startsWith(`${x.v.dataset.verb} · `) === fold && (wordclip.shown(x.n) !== x.n.textContent) === x.n.hasAttribute('title')), 10000, `Home told of its width (the Tree ${want}): its verbs' and names' tooltips`);
    const hm = all('.hm')[0], head = all('.hm-needs .hm-head')[0], tag = `at ${innerWidth}, the Tree ${tree()}`;
    check(`${tag}: the Tree is as the frame asked, an open row's detail drawn`, [tree() === want, all('.hm-detail').filter(shows).length > 0], [true, true]);
    check(`${tag}: w130a Home does not scroll sideways`, [hm.scrollWidth - hm.clientWidth, document.scrollingElement.scrollWidth - innerWidth].map(n => Math.max(0, n)), [0, 0]);
    const right = box(hm).right;
    check(`${tag}: w130a nothing in Home runs past its box`, [...hm.querySelectorAll('*')].filter(e => shows(e) && box(e).right > right + 0.5).map(e => `${nameOf(e)} "${e.textContent.trim().slice(0, 16)}" +${Math.round(box(e).right - right)}px`).slice(0, 8), []);
    // w131e: the merge ladder's headings and parts, its wrap-up ("Merged · clean up", homenarrow.html's
    // ACME-16) with them, lie inside Home
    const ladder = all('.hm-ladder')[0], parts = ladder ? [...ladder.querySelectorAll('.hm-head > *, .hm-rung-h, .hm-rung-h > *, .hm-wrap, .hm-wrap > *, .hm-wrap .hm-chip')].filter(shows) : [];
    check(`${tag}: w131e the merge ladder's wrap-up is drawn, and its headings and parts lie inside Home`,
      [all('.hm-wrap-h').filter(shows).map(h => h.textContent), parts.filter(e => box(e).right > right + 0.5 || box(e).left < box(hm).left - 0.5).map(e => `${nameOf(e)} "${e.textContent.trim().slice(0, 18)}" +${Math.round(box(e).right - right)}px`)],
      [['Merged · clean up'], []]);
    const d = all('.hm-detail').filter(shows)[0];
    if (d) { const dr = box(d).right - parseFloat(getComputedStyle(d).paddingRight); check(`${tag}: w130a nothing in the open row's detail runs past it`, [...d.querySelectorAll('*')].filter(e => shows(e) && box(e).right > dr + 0.5).map(e => `${nameOf(e)} "${e.textContent.slice(0, 24)}" +${Math.round(box(e).right - dr)}px`).slice(0, 8), []); }
    // room is Home's width inside its sides: under 150px (the Tree open at 360 and 320) the keys hint is
    // its icon, the whole hint its tooltip (w131a); above, its pairs under the title, two lines at most
    const room = hm.clientWidth - parseFloat(getComputedStyle(hm).paddingLeft) - parseFloat(getComputedStyle(hm).paddingRight);
    const keys = head.querySelector('.hm-keys'), pairs = [...head.querySelectorAll('.hm-keys .hm-key')], ic = head.querySelector('.hm-keys-ic');
    const inHead = el => shows(el) && box(el).right <= box(head).right + 0.5 && box(el).left >= box(head).left - 0.5;
    if (room < 150) check(`${tag}: w131a with ${Math.round(room)}px the keys hint folds to its icon, the whole hint its tooltip, inside its head`,
      [pairs.filter(shows).length, !!ic && inHead(ic), ic ? ['j k move', '↵ go', '⌘↵ send'].every(w => ic.title.includes(w)) : false], [0, true, true]);
    else {
      check(`${tag}: w130a the keys hint shows its three pairs, each whole on one line, inside its head`,
        [pairs.length, pairs.filter(p => shows(p) && !cut(p) && box(p).height < 24).length, inHead(keys), shows(ic)], [3, 3, true, false]);
      const tops = new Set(pairs.filter(shows).map(p => Math.round(box(p).top)));
      check(`${tag}: w130a with no room beside the title the hint goes under it, in two lines at most`, [tops.size <= 2, box(keys).top >= box(head.querySelector('h2')).bottom - 2 || tops.size === 1], [true, true]);
      const h2 = head.querySelector('h2'), sub = head.querySelector('.hm-headsub');
      check(`${tag}: w130a the head's subtitle keeps the title's line; only the hint goes under it`, Math.abs(box(sub).top + box(sub).height / 2 - (box(h2).top + box(h2).height / 2)) < 6, true);
    }
    // w131a: what a narrow Home cut to nothing, a fleet line's name and a task's words, has room: a
    // word at least (wordclip), or its text 40px wide and up
    const lines = all('.hm-fleet .hm-line').filter(shows).map(l => l.querySelector('b.wclip'));
    check(`${tag}: w131a each fleet line's name shows a word at least`, lines.length ? lines.filter(b => !(box(b).width > 0.5 && wordclip.shown(b))).map(b => `${b.textContent}: ${Math.round(box(b).width)}px`) : 'no fleet lines', []);
    // w131a: under 240px a fleet line is its name over its bar, the two apart; a task's due and actions
    // go under its words, the due where the words start and the actions at the row's end; an ask no longer
    // needed has its Dismiss at its row's end
    const meets = (a, b) => { const p = box(a), q = box(b); return Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5; };
    if (room < 240) {
      const fl = all('.hm-fleet .hm-line').filter(shows);
      check(`${tag}: w131a a fleet line's stage word gives way, its bar showing the stage`, fl.length ? fl.filter(l => shows(l.querySelector('.hm-line-stage')) || !shows(l.querySelector('.hm-stagebar'))).map(l => l.querySelector('b.wclip').textContent) : 'no fleet lines', []);
      check(`${tag}: w131a a fleet line's parts lie apart, its bar under its name`, fl.length ? fl.filter(l => { const parts = [...l.children].filter(e => shows(e) && box(e).width > 0.5), n = l.querySelector('b.wclip'), bar = l.querySelector('.hm-stagebar');
        return parts.some((a, i) => parts.slice(i + 1).some(b => meets(a, b))) || box(bar).top < box(n).bottom - 1 || Math.abs(box(bar).left - box(n).left) > 1; }).map(l => l.querySelector('b.wclip').textContent) : 'no fleet lines', []);
      await until(() => all('.hm-tasks .tk-due').filter(shows).length > 0, 10000, "Today's tasks with a due drawn");
      const tr = all('.hm-tasks .tk-row').filter(shows);
      check(`${tag}: w131a a task's due starts under its words, its actions at the row's end`, tr.filter(r => { const t = r.querySelector('.tk-text'), d = r.querySelector('.tk-due'), a = r.querySelector('.tk-acts'), end = box(r).right - parseFloat(getComputedStyle(r).paddingRight);
        return (d && (Math.abs(box(d).left - box(t).left) > 1 || box(d).top < box(t).bottom - 1)) || Math.abs(box(a).right - end) > 1; }).map(r => r.querySelector('.tk-text').textContent.slice(0, 20)), []);
      const ob = all('.hm-obs').filter(shows);
      check(`${tag}: w131a an ask no longer needed has its Dismiss at its row's end`, ob.length ? ob.filter(o => Math.abs(box(o.querySelector('.hm-b')).right - box(o).right) > 1).map(o => o.textContent.slice(0, 20)) : 'no asks no longer needed', []);
    }
    await until(() => all('.hm-tasks .tk-text').filter(shows).length > 0, 10000, "Today's tasks drawn");
    const tasks = all('.hm-tasks .tk-text').filter(shows);
    check(`${tag}: w131a each task's words have 40px at least`, tasks.length ? tasks.filter(t => box(t).width < 40 && t.scrollWidth > t.clientWidth + 0.5).map(t => `${t.textContent.slice(0, 20)}: ${Math.round(box(t).width)}px`) : 'no tasks', []);
    names(tag);
    const rs = verbs(tag, fold);
    check(`${tag}: w130a each verb is its row's working button, inside its row (disable, don't hide)`, rs.filter(x => { x.v.scrollIntoView({ block: 'center' }); const b = box(x.v), at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return x.v.disabled || x.v.dataset.act !== 'go' || !(at && x.v.contains(at)) || b.right > box(x.r).right + 0.5; }).map(x => x.v.dataset.verb), []);
    if (fold) check(`${tag}: w130a a wait bar keeps 6px from the name before it`, rs.filter(x => box(x.w).width > 0.5 && box(x.w).left < box(x.n).right + 5.5).map(x => `${x.n.textContent}: ${(box(x.w).left - box(x.n).right).toFixed(1)}px`), []);
    const long = rows().find(x => x.r.dataset.group === OV.P.web);
    if (innerWidth <= 440) check(`${tag}: the long name (web's) is cut here, so its tooltip is looked at`, long ? wordclip.shown(long.n) !== long.n.textContent : 'no row of web', true);
    check(`${tag}: no page errors`, ERRORS, []);
  }

  // frame runs this page at a width in a frame, the Tree as it asks from its boot, and takes its
  // findings. A frame is never resized: Chrome tells a frame's resize observers late or not at all
  // (w130a: a frame widened from 320 to 1280 had its observer called 0 or 1 times in 600ms), so what
  // Home does as its width changes is looked at on this page itself (resized, below).
  const frame = (w, treeAs, fold) => new Promise(resolve => {
    const f = document.createElement('iframe'), got = [];
    f.src = `${location.pathname}?tree=${treeAs}&fold=${fold ? 1 : 0}`;
    f.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:900px;border:0;visibility:hidden`;
    const t = setTimeout(() => { f.remove(); resolve([...got, { label: `the ${w} frame (the Tree ${treeAs}) wrote its findings in 60 s`, ok: false, got: 'no', want: 'yes' }]); }, 60000);
    addEventListener('message', function took(e) {
      if (e.source !== f.contentWindow || !e.data || !e.data.w130a) return;
      got.push(...e.data.cases);
      if (e.data.error) got.push({ label: `the ${w} frame ran`, ok: false, got: e.data.error, want: '' });
      clearTimeout(t);
      removeEventListener('message', took);
      f.remove();
      resolve(got);
    });
    document.body.append(f);
  });

  addEventListener('DOMContentLoaded', async () => {
    try {
      await frameChecks();
      if (!framed) {
        for (const [w, treeAs, fold] of FRAMES) OUT.cases.push(...await frame(w, treeAs, fold));
        // Home here narrowed to 244px (a 320 window's, the Tree folded) and given its room back: what its
        // width folds and cuts gives back its words as it changes, Home's resize observer told of each.
        // The waits are for that call's tooltips, failing the case if it never comes.
        const hm = all('.hm')[0], led = x => x.v.title.startsWith(`${x.v.dataset.verb} · `);
        hm.style.width = '244px';
        if (await until(() => rows().every(led), 5000, "the folded verbs' tooltips at 244px")) {
          const tag = `Home narrowed to ${Math.round(box(hm).width)}px`;
          verbs(tag, true);
          check(`${tag}: the long name (web's) is cut, so its tooltip is looked at`, (r => (r ? wordclip.shown(r.n) !== r.n.textContent : 'no row of web'))(rows().find(x => x.r.dataset.group === OV.P.web)), true);
          names(tag);
        }
        hm.style.width = '';
        if (await until(() => !rows().some(led), 5000, "the verbs' tooltips with their words back")) {
          const tag = `Home given its room back (${Math.round(box(hm).width)}px)`;
          verbs(tag, false);
          check(`${tag}: the long name (web's) shows whole again`, (r => (r ? wordclip.shown(r.n) === r.n.textContent : 'no row of web'))(rows().find(x => x.r.dataset.group === OV.P.web)), true);
          names(tag);
        }
      }
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    if (framed) { window.parent.postMessage({ w130a: true, cases: OUT.cases, error: OUT.error }, '*'); return; }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
