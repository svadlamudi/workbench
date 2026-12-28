'use strict';
// homeverbfitcases.js: w129d, the verb of each Home row in a narrow window, run in homeverbfit.html
// (index.html on overviewstub.js and homestub.js) at its own width and, framed by run.mjs, at 412 and
// 380 (narrow.js); at its own width it frames itself at 360 too and takes that frame's findings. At
// 380 a row's verb read "S…" or "R…": below 440 its column had what the name and a fixed 40px wait
// bar left. The rows: the asks of homestub.js (Answer), ACME-12's agent stopped (Resume) and
// nt-tidy-docs's, whose Resume the server refuses (Start session…, shown "Start…"); the plain project
// web named long. Each verb shows its word whole and lies inside its row and the window; a name cut
// has no wait bar beside it (the bar gives way first), and a bar is none or 12px to 40px, never a
// sliver of its colour. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const all = s => [...document.querySelectorAll('#tabview section[data-tab="home"] ' + s)];
  const W = () => window.NARROW || innerWidth;
  const framed = window.parent !== window;
  const box = el => el.getBoundingClientRect();
  const cut = el => el.scrollWidth > el.clientWidth + 0.5;
  // ACME-12's agent stopped and nt-tidy-docs's too, its Resume refused (homecantcases.js's ticket)
  const WHY = "the conversation's directory, ~/ws/nt-tidy-docs/docs, is gone, and claude --resume only continues it from there";
  const exited = (id, key) => [{ id, agent: 'claude', ticket: key, state: 'exited', detail: 'process gone', resume: `claude --resume ${id}`, lastActive: new Date(Date.now() - 3600e3).toISOString() }];
  DASH_TWEAKS.push(d => {
    d.sessions = d.sessions.filter(s => s.id !== 'snt' && s.id !== 's12');
    d.tickets = d.tickets.map(t => (t.key === 'nt-tidy-docs' ? { ...t, resumeCant: 'no-directory', resumeWhy: WHY, sessions: exited('3f2a9c1e-0000-4000-8000-000000000001', t.key) }
      : t.key === 'ACME-12' ? { ...t, sessions: exited('3f2a9c1e-0000-4000-8000-000000000012', t.key) } : t));
  });
  // rows are the rows of Home drawn: each one's verb, its word shown, whether it is cut, and its box
  const rows = () => all('.hm-row').filter(r => r.getClientRects().length).map(r => ({ r, v: r.querySelector('.hm-verb'), n: r.querySelector('.hm-name'), w: r.querySelector('.hm-wait') }));

  // the 360 frame: this page again, 360 wide, its findings posted by narrow.js
  const at360 = () => new Promise(resolve => {
    const f = document.createElement('iframe');
    f.src = location.href;
    f.style.cssText = 'position:fixed;left:0;top:0;width:360px;height:900px;border:0;visibility:hidden';
    const t = setTimeout(() => resolve({ error: 'the 360 frame wrote no findings in 40 s' }), 40000);
    addEventListener('message', function took(e) {
      if (e.source !== f.contentWindow) return;
      let out;
      try { out = JSON.parse(e.data.narrowOut); } catch { return; }
      if (!out || !out.passed) return;
      clearTimeout(t);
      removeEventListener('message', took);
      f.remove();
      resolve(out);
    });
    document.body.append(f);
  });

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      CB.shell.tabs.show('home');
      await until(() => all('.hm-row .hm-verb[data-verb="Start session…"]').length > 0 && all('.hm-row .hm-verb[data-verb="Resume"]').length > 0, 15000, 'the stopped rows: Start session… and Resume');
      await until(() => !all('.hm[data-loading]').length);
      await sleep(300);
      const rs = rows();
      check(`at ${W()}: its rows carry Answer, Start session… (shown Start…) and Resume`, ['Answer', 'Start session…', 'Resume'].map(v => rs.some(x => x.v.dataset.verb === v)), [true, true, true]);
      check(`at ${W()}: w129d each row's verb shows its word whole, never "S…" or "R…"`, rs.filter(x => cut(x.v)).map(x => `${x.v.dataset.verb}: ${Math.round(x.v.clientWidth)}px of ${x.v.scrollWidth}`), []);
      check(`at ${W()}: w129d each verb's whole label is its name and its tooltip's start`, rs.filter(x => x.v.getAttribute('aria-label') !== x.v.dataset.verb || !(x.v.dataset.tip || x.v.title || '').startsWith(x.v.dataset.verb === x.v.textContent ? '' : x.v.dataset.verb)).map(x => x.v.dataset.verb), []);
      check(`at ${W()}: w129d each verb lies inside its row and the window`, rs.filter(x => { const v = box(x.v), r = box(x.r); return v.left < r.left - 0.5 || v.right > r.right + 0.5 || v.right > innerWidth + 0.5; }).map(x => x.v.dataset.verb), []);
      check(`at ${W()}: w129d a row whose name is cut has no wait bar beside it (the bar gives way first)`, rs.filter(x => cut(x.n) && box(x.w).width > 0.5).map(x => `${x.n.textContent}: bar ${Math.round(box(x.w).width)}px`), []);
      check(`at ${W()}: w129d a wait bar is none or 12px and up, never a sliver of its colour`, rs.filter(x => x.w.dataset.tone !== 'none' && box(x.w).width > 0.5 && box(x.w).width < 11.5).map(x => `${x.n.textContent}: ${box(x.w).width.toFixed(1)}px`), []);
      if (W() <= 440) check(`at ${W()}: w129d a wait bar is 40px at most, what is left past 40px staying space`, rs.filter(x => box(x.w).width > 40.5).map(x => `${x.n.textContent}: ${Math.round(box(x.w).width)}px`), []);
      const web = rs.find(x => x.r.dataset.group === OV.P.web);
      if (W() <= 440) check(`at ${W()}: w129d the long name (web's) gives way, its row's verb whole`, web ? [cut(web.n), cut(web.v)] : 'no row of web', [true, false]);
      if (W() > 440) check(`at ${W()}: every row's name shows whole`, rs.filter(x => cut(x.n)).map(x => x.n.textContent), []);
      check(`at ${W()}: no page errors`, ERRORS, []);
      if (!framed) {
        const out = await at360();
        if (out.error) check('the 360 frame ran', out.error, '');
        for (const c of out.cases || []) OUT.cases.push(c);
      }
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
