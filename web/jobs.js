'use strict';
// jobs.js: CB.jobs, jobs on the activity store (design/bg-work/SPEC.md 3.1 and 3.5,
// design/activity/CONTRACT.md 7), and CB.activity.open, Open for any record.
//   CB.jobs.kind(name, { open(r), dialog(r), land(r) })   how a kind's Open goes: its dialog back, or
//                                                its place; land, where a done one's dialog Open goes
//   CB.jobs.land(id)                             a done job's pill Open: where it went, no dialog
//   CB.jobs.pane(name, tab, { then(r), line, retry(r) })   a kind whose place is a pane tab of its
//                                                workspace; retry tries a failed one again from there
//   CB.jobs.canRetry(r), CB.jobs.retry(id)       a failed job its kind tries again (its tab's Try again)
//   CB.jobs.started(record)                      a start route's 202 {job}: taken in at once
//   CB.jobs.watch(m, record, opts)               the dialog after submit: m becomes the job's view
//   CB.jobs.line(el, { key, name })              a job's line where its work lands, while it runs
//   CB.jobs.open(id)                             a job's Open: its dialog back, else its place
//   CB.activity.open(id)                         a job through CB.jobs.open, any other record to its go
// Views draw from CB.activity and cb:activity; nothing here polls, and nothing raises a toast:
// CB.notify draws the one pill for a job that ends unseen. A job that ends while its dialog shows, in
// a tab in sight, is seen.
(() => {
  const J = jobsutil;
  const kinds = new Map();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const A = () => (window.CB && CB.activity) || null;
  const recordOf = id => { const a = A(); return (a && a.all().find(r => r.id === id)) || null; };
  const visible = () => document.visibilityState !== 'hidden';
  const seen = ids => { const a = A(); if (a && ids.length) a.seen(ids); };
  const GLYPH = { running: '<span class="ld-spin" aria-hidden="true"></span>', failed: '<span class="jb-g" aria-hidden="true">✕</span>', done: '<span class="jb-g" aria-hidden="true">✓</span>',
    left: '<span class="jb-g jb-left" aria-hidden="true">–</span>' };

  // goTo takes you where a record's go says: the Board in its mode, a workspace, or a view
  function goTo(go) {
    const to = J.route(go);
    if (!to) return false;
    if (to.to === 'board' && CB.dash) {
      CB.dash.show();
      if (CB.dash.setView) CB.dash.setView('board');
      if (to.mode && CB.dash.setBoardMode) CB.dash.setBoardMode(to.mode);
    } else if (to.to === 'workspace' && CB.ws && CB.ws.open) CB.ws.open(to.path);
    else if (to.to === 'view' && CB.views && CB.views.show) CB.views.show(to.view, to.args);
    else return false;
    return true;
  }

  const kind = (name, spec = {}) => { kinds.set(name, spec); };

  // pane is a kind with no dialog whose place is the pane tab of its record's workspace (go.args.path)
  // that draws it: a server source's (the merge run on PRs, the build check on Stacks, a walkthrough
  // on its tab), then then(r) once it shows (the PRs tab's Merge), and the arrival cue on line, the
  // tab's own line for the job, once it is drawn. Without a workspace its Open is its go. A kind
  // whose tab tries a failed one again (retry) does it from there, the tab showing the new run.
  const pane = (name, tab, { then = null, line = '', retry = null } = {}) => {
    const land = (r, after) => {
      const path = r.go && r.go.args && r.go.args.path;
      if (!path || !CB.direct || !CB.direct.toPane) return after ? false : goTo(r.go);
      CB.direct.toPane(path, tab).then(ok => {
        if (!ok) return;
        if (after) after(r);
        if (line) cue(line);
      });
      return true;
    };
    kind(name, { open: r => land(r, then), ...(retry ? { retry: r => land(r, retry) } : {}) });
  };

  // cue draws the eye to the line a job's Open landed on: the first of sel shown, once its tab draws
  // it (CB.motion.spot), kept on the line its tab draws anew while the cue runs
  const CUE_WAIT_MS = 4000;
  const shownOf = sel => [...document.querySelectorAll(sel)].find(el => el.offsetHeight > 0) || null;
  async function cue(sel) {
    if (!CB.motion || !CB.motion.spot) return;
    const t0 = performance.now();
    let el;
    while (!(el = shownOf(sel))) {
      if (performance.now() - t0 > CUE_WAIT_MS) return;
      await new Promise(r => requestAnimationFrame(r));
    }
    const anims = CB.motion.spot(el);
    if (!anims.length) return;
    const follow = new MutationObserver(() => {
      if (el.isConnected) return;
      const now = shownOf(sel);
      if (now) { CB.motion.carry(el, now); el = now; }
    });
    follow.observe(document.body, { childList: true, subtree: true });
    anims[0].finished.catch(() => {}).finally(() => follow.disconnect());
  }

  // started takes a start route's job record in at once, without waiting for the next read
  function started(record) {
    const a = A();
    if (a && record && record.id) a.put(record);
    return record;
  }

  // open is a job's Open: its kind's dialog brought back as it stands, else its kind's place, else its
  // go; one that ended is seen
  function open(id) {
    const r = recordOf(id);
    if (!r) return false;
    if (!J.runs(r)) seen([id]);
    const k = kinds.get(r.job && r.job.name) || {};
    if (k.dialog) return k.dialog(r) !== false;
    if (k.open) return k.open(r) !== false;
    return goTo(r.go);
  }

  // canRetry says whether a job that ended failed or stopped is one its kind tries again, where its
  // store offers no Retry; retry does it, the record seen
  const canRetry = r => !!r && r.kind === 'job' && (r.state === 'failed' || r.state === 'stopped') && !!(kinds.get(r.job && r.job.name) || {}).retry;
  function retry(id) {
    const r = recordOf(id);
    if (!canRetry(r)) return false;
    seen([id]);
    return kinds.get(r.job.name).retry(r) !== false;
  }

  // land is a done job's pill Open, its button named for where it went ("Open workspace"): it goes
  // there as its dialog's Open would (its kind's land: the agent asked its instructions, its terminal
  // shown), else its kind's place, else its go; seen. The list's Open brings the dialog back instead.
  function land(id) {
    const r = recordOf(id);
    if (!r) return false;
    seen([id]);
    const k = kinds.get(r.job && r.job.name) || {};
    if (k.land) { k.land(r); return true; }
    if (k.open) return k.open(r) !== false;
    return goTo(r.go);
  }

  // activityOpen is Open for any record of the list: a job through open, any other to its go, seen
  function activityOpen(id) {
    const r = recordOf(id);
    if (!r) return false;
    if (r.kind === 'job') return open(id);
    seen([id]);
    return goTo(r.go);
  }

  // partsHTML lists parts ({key, title, text, state}), each with its mark, its name, its title and its
  // words: ✓ done, ✕ failed, the turning ring only on a part at work while its job runs; one waiting
  // its turn, undone, or never finished once the job ended (o.ended) a still dash, and those an ended
  // job left say so after their words (o.left, else "not started"); a record's are its job's
  const AT_WORK = ['reading', 'starting', 'running'];
  const partsHTML = (parts, o = {}) => (parts || []).map(p => {
    const left = !!o.ended && (p.state === 'queued' || AT_WORK.includes(p.state));
    const st = p.state === 'failed' ? 'failed' : left || p.state === 'queued' || p.state === 'undone' ? 'left' : AT_WORK.includes(p.state) ? 'running' : 'done';
    const words = [p.text || p.error, left ? `(${o.left || 'not started'})` : ''].filter(Boolean).join(' ');
    return `<div class="jb-part" data-state="${esc(p.state)}"${left ? ' data-left=""' : ''}>${GLYPH[st]}<span class="jb-name">${esc(p.key)}</span>` +
      `${p.title ? `<span class="jb-title">${esc(p.title)}</span>` : ''}<span class="jb-words">${esc(words)}</span></div>`;
  }).join('');
  const recordParts = (r, o) => partsHTML(r && r.job && r.job.parts, o);

  // watch makes the dialog m the view of a job (bg-work 3.1), which keeps the top the dialog had: its
  // title with the key; while it runs its line (CB.load.job, with Stop where the job can stop), its
  // parts under it, "Usually a minute or so. It keeps going if you leave." and one button, Run in
  // background, focused; ended, how (✓ or ✕ and its words, its time),
  // with Open (named for where it goes) and Done, or Close and Try again, which takes no key or click
  // for GUARD_MS after it shows, or Done. Shown, its primary takes the keyboard wherever it was.
  // Enter is the primary, O is Open; Esc, ✕ and a click outside
  // are the caller's close, as Run in background and Done are. A retry from anywhere brings the line
  // back. It never opens what it made, nor moves you, by itself. opts: close (closes the dialog, focus
  // back where it was), dressed (CB.modal.adopt's, to refresh the footer), base (the dialog's title),
  // body (where the view goes), parts(r) (the parts' HTML, else the record's), more ({label, run}: a
  // button beside the keep line), open(r) (Open, else the record's go), also(r) (a hint under how it
  // ended, else the record's also), offers(r) (whether Open is offered, else always), left (what a
  // part the job ended before reads as: "not made"; else "not started"), buttons(r, list) (the
  // footer's buttons as the kind has them, from jobsutil's footer list; quiet, a button drawn as
  // Cancel is) and acts ({act: run(r)}: what a button of its own does).
  function watch(m, record, opts = {}) {
    const { close = () => m.remove(), dressed = null, base = '', more = null } = opts;
    const id = record.id, form = m.querySelector('.form') || m, h2 = form.querySelector('h2'), ft = form.querySelector('.row-btns');
    let body = opts.body || form.querySelector('.jb-job');
    if (!body) { body = document.createElement('div'); form.insertBefore(body, ft); }
    body.classList.add('jb-job');
    m.dataset.job = id;
    m.setAttribute('data-wm-keep-top', ''); // the form it was eases into the view where it stood
    let mode = '', line = null, guard = 0, last = recordOf(id) || record, endKey = '', shown = false;
    const primary = () => ft.querySelector('.btn.ok');
    const footer = r => {
      const list = J.footer(r).filter(b => b.act !== 'open' || !opts.offers || opts.offers(r));
      ft.innerHTML = (opts.buttons ? opts.buttons(r, list) : list).map(b => `<button type="button" class="btn ${b.primary ? 'primary ok' : b.act === 'close' || b.quiet ? 'cancel' : b.act}" data-act="${b.act}">${esc(b.label)}</button>`).join('');
      if (dressed && dressed.refresh) dressed.refresh();
    };
    const focusPrimary = () => { const at = document.activeElement, b = primary(); if (b && (!at || at === document.body || at === m || m.contains(at) || !at.isConnected)) b.focus({ preventScroll: true }); };
    const t0Of = r => performance.now() - Math.max(0, (A() ? A().now() : Date.now()) - (r.at || 0));
    const partsOf = r => (opts.parts ? opts.parts(r, mode) : recordParts(r, { ended: mode === 'end', left: opts.left }));
    const paintParts = r => { const el = body.querySelector('.jb-parts'), html = partsOf(r); if (el && html != null && el.innerHTML !== html) el.innerHTML = html; };
    // Stop keeps its place while the job runs, off while it cannot stop: "Can't stop" (w127b)
    const lineOpts = r => ({ ...J.line(r), t0: t0Of(r), cancel: r.can && r.can.stop ? { label: 'Stop', run: () => A() && A().stop(id) } : { label: 'Can\'t stop', off: 'It can\'t be stopped now' } });
    const keepWords = r => { const u = J.usually(r.job && r.job.usually); return (u ? `Usually ${u}. ` : '') + 'It keeps going if you leave.'; };

    function running(r) {
      if (mode !== 'run' || (!!(r.can && r.can.stop) !== !!body.querySelector('.ld-cancel:not(:disabled)'))) {
        mode = 'run';
        endKey = '';
        if (line) line.end();
        body.innerHTML = '<div class="jb-line"></div><div class="jb-parts"></div><div class="jb-keep"><span class="wm-hint">' + esc(keepWords(r)) + '</span>' +
          (more ? `<button type="button" class="tbtn jb-more">${esc(more.label)}</button>` : '') + '</div>';
        line = CB.load.job(body.querySelector('.jb-line'), lineOpts(r));
        if (more) body.querySelector('.jb-more').onclick = () => more.run();
        footer(r);
        focusPrimary();
      } else line.set(J.line(r));
    }
    function ended(r, e) {
      const key = `${e.kind}|${e.text}|${r ? r.ended : ''}`;
      if (mode === 'end' && endKey === key) return;
      mode = 'end';
      endKey = key;
      if (line) { line.end(); line = null; }
      const took = J.took(r), also = opts.also ? opts.also(r) : e.also;
      body.innerHTML = `<div class="jb-end" role="status" data-end="${esc(e.kind)}">${e.kind === 'failed' ? GLYPH.failed : e.kind === 'done' ? GLYPH.done : ''}` +
        `<span class="jb-t">${esc(e.text)}</span>${took ? `<span class="jb-took">${esc(paneutil.took(took))}</span>` : ''}</div>` +
        (also ? `<div class="wm-hint jb-also">${esc(also)}</div>` : '') + '<div class="jb-parts"></div>';
      footer(r);
      if (e.kind === 'failed' && e.retry) guard = performance.now() + J.GUARD_MS;
      focusPrimary();
    }
    function draw() {
      if (!m.isConnected) return false;
      const r = recordOf(id);
      if (J.newEnd(last, r) && visible()) seen([id]);
      if (r) last = r;
      if (h2 && base) h2.textContent = J.title(base, last);
      const e = J.ended(r);
      m.dataset.state = e ? e.kind : 'running';
      if (e) ended(r, e); else running(r);
      paintParts(r || last);
      // shown, it was asked for (submitted, or brought back from the bell, a card or a line): it takes
      // the keyboard on its primary wherever the keyboard was; later redraws only keep it there
      if (!shown) { shown = true; const b = primary(); if (b) b.focus({ preventScroll: true }); }
      return true;
    }
    ft.addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'retry') { if (performance.now() >= guard && A()) A().retry(id); return; }
      if (opts.acts && opts.acts[act]) { opts.acts[act](recordOf(id) || last); return; }
      if (act === 'open') { close(); if (opts.open) opts.open(recordOf(id) || last); else goTo((recordOf(id) || last).go); return; }
      close();
    });
    m.addEventListener('keydown', e => {
      if (!mode || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const field = e.target.closest && e.target.closest('textarea, input');
      if (e.key === 'Enter' && !field && !(e.target.closest && e.target.closest('button'))) { e.preventDefault(); const b = primary(); if (b) b.click(); }
      else if ((e.key === 'o' || e.key === 'O') && mode === 'end' && !field) { const b = ft.querySelector('[data-act="open"]'); if (b) { e.preventDefault(); b.click(); } }
    });
    const onChange = ev => { if (!m.isConnected) { document.removeEventListener('cb:activity', onChange); return; } if (!ev.detail || !ev.detail.changed || ev.detail.changed.includes(id)) draw(); };
    document.addEventListener('cb:activity', onChange);
    draw();
    return { id, m, draw };
  }

  // line draws, in el, the line of the job of name about key while one runs, and empties el once none
  // does; it answers { stop() }
  function bindLine(el, { key, name } = {}) {
    let job = null, id = '';
    const draw = () => {
      const a = A(), r = a ? a.of({ key, name, kind: 'job' }).find(J.runs) : null;
      if (!r) { if (job) { job.end(); job = null; id = ''; el.innerHTML = ''; el.classList.remove('ld-job'); } return; }
      if (job && id === r.id) { job.set(J.line(r)); return; }
      if (job) job.end();
      id = r.id;
      job = CB.load.job(el, { ...J.line(r), usually: J.usually(r.job && r.job.usually), t0: performance.now() - Math.max(0, a.now() - (r.at || 0)) });
    };
    const onChange = () => { if (!el.isConnected) { stop(); return; } draw(); };
    function stop() { document.removeEventListener('cb:activity', onChange); if (job) job.end(); job = null; }
    document.addEventListener('cb:activity', onChange);
    draw();
    return { stop };
  }

  window.CB = window.CB || {};
  CB.jobs = { kind, pane, started, watch, line: bindLine, open, land, goTo, partsHTML, canRetry, retry };
  if (CB.activity) CB.activity.open = activityOpen;
})();
