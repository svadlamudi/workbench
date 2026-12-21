'use strict';
// jumppreview.js (NAV): the large preview of ⌘J's list (D36, option B), CB.jumpPreview. For one
// workspace it draws who it is with its lane, the state chip as its header shows it (chiputil.js),
// its sessions where it has several (each ask said once: the chip is then brief), what the ask or
// the next step adds, the last things that happened, its changed files and its PRs with their
// checks. The files and PRs are its entries: → steps into them in ⌘J, and land() opens the
// workspace on that exact one. What it reads: the inventory item, the Changes list the app holds for
// the workspace shown, one GET /api/changes for another loaded one and one GET
// /api/sessions/transcript per workspace picked, both kept for a while; nothing is polled.
//   html(item, {drill})  the preview, entry number drill picked (-1 none)
//   caption(item)        one line of it (key, title, lane, chip) for a strip under a grid
//   entries(path)        its entries, [{kind: 'file', path, name, dir, letter} | {kind: 'pr', url, ref, state, ci}]
//   load(path)           reads what is not held yet; resolves true when the preview changed
//   land(path, entry)    opens the workspace on the entry
//   rowChip(item)        its chip for a row
(() => {
  const CB = window.CB;
  const J = wsjumputil;
  const U = shellutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const list = v => (Array.isArray(v) ? v : []);
  const FILES_MAX = 6, LINES = 5, TRANSCRIPT_LINES = 12, FRESH_MS = 30000, SETTLE_MS = 4000;

  const changes = new Map();     // by workspace path: {at, files, deleted}
  const transcripts = new Map(); // by session id: {at, messages}
  const reading = new Map();     // by workspace path: the read under way

  const cleanOf = path => (CB.railPreview && CB.railPreview.cleanOf ? CB.railPreview.cleanOf(path) : null);
  const sessionOf = it => (CB.crew && CB.crew.session ? CB.crew.session(it.path) : null);
  const sessionId = s => (s && ((s.tmux && s.tmux.claudeSession) || s.id)) || '';
  const isSessionId = id => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id);
  const shownHere = it => !!it.pid && typeof S !== 'undefined' && S.pid === it.pid && !!S.changes;
  const fresh = e => !!e && Date.now() - e.at < FRESH_MS;

  function chipOf(it) {
    if (CB.crew && CB.crew.chip) { const c = CB.crew.chip(it.path); if (c) return c; }
    return chiputil.chipOf(it, { primary: CB.shell && CB.shell.primary ? CB.shell.primary.current(it.path) : null, canClean: !!cleanOf(it.path) });
  }

  const changesOf = it => (shownHere(it) ? S.changes : changes.get(it.path) || null);

  const CI = { red: 'no', fail: 'no', green: 'ok', pass: 'ok', running: 'run', pending: 'run' };
  function prsOf(it) {
    if (it.kind === 'review' || it.kind === 'review-request') {
      const own = list(it.review && it.review.prs), from = it.kind === 'review-request' ? it.card : it.mark;
      return (own.length ? own : list(from && from.prs)).filter(p => p && p.url);
    }
    const sum = it.ticket && typeof dashutil !== 'undefined' ? dashutil.prSummary(it.ticket) : null;
    return sum ? sum.prs : [];
  }

  function entriesOf(it) {
    const c = changesOf(it) || {};
    return J.previewEntries({ files: c.files, deleted: c.deleted, prs: prsOf(it), max: FILES_MAX });
  }

  const same = (a, b) => !!a && String(a).trim().toLowerCase() === String(b || '').trim().toLowerCase();

  // nextOf is what the block under the chip adds to it, null when that is nothing: the first ask's
  // detail line and what it offers (its title is the chip's, or a session row's when listed), else
  // the step's own sentence where the chip does not say it.
  function nextOf(it, chip, listed) {
    const st = J.stepOf(it), asks = list(it.asks).filter(J.isOpenAsk).filter(a => a.source !== 'step' && a.kind !== 'primary');
    const ask = st.actor === 'you' ? asks[0] : null;
    const said = [chip.detail, chip.word, [chip.word, chip.detail].filter(Boolean).join(': '), ...(listed ? it.sess.rows.flatMap(r => [r.text, `${r.label}: ${r.text}`]) : [])];
    const fresh = text => (text && !said.some(x => same(x, text)) ? text : '');
    if (ask) return J.askBlock(ask, said, listed ? it.sess.rows.flatMap(r => [r.text, `${r.label}: ${r.text}`]) : []);
    const text = fresh(String(st.next || '').replace(/^(You|Agent|Stopped|Waiting|Blocked):\s*/i, '')) && st.next;
    return text ? { label: st.tone === 'you' || st.tone === 'fail' ? 'Next step' : 'Now', title: '', detail: text, opts: [] } : null;
  }

  // linesOf are the last things that happened; the open asks are the chip's and the rows' to say.
  function linesOf(it) {
    const held = transcripts.get(sessionId(sessionOf(it)));
    return J.recentActivity(it, held ? held.messages : [], { max: LINES, asked: false });
  }

  function laneHTML(it) {
    const stage = J.previewOf(it).stage;
    // the header's rule (CB.wsHeader.hasLane): a scratch space, a folder or main walks no pipeline (Z4-11)
    if (!stage.segs.length || it.kind === 'project' || (CB.wsHeader && CB.wsHeader.hasLane && !CB.wsHeader.hasLane(it))) return '';
    return `<span class="jp-lane" title="${esc(stage.segs.map(s => s.label).join(' › '))}"><span class="jp-segs">${stage.segs.map(s => `<i${s.done ? ' data-done' : ''}${s.cur ? ' data-cur' : ''}></i>`).join('')}</span>`
      + `<b>${esc(stage.label === 'Done' && it.kind !== 'review' ? 'Shipped' : stage.label)}</b></span>`;
  }

  const CI_MARK = { ok: '✓', no: '✕', run: '○' };
  const CI_WORD = { ok: 'checks pass', no: 'checks fail', run: 'checks running' };

  function entryHTML(e, i, drill) {
    const on = i === drill ? ' aria-selected="true"' : '';
    if (e.kind === 'file') {
      return `<div class="jp-f" data-jp-i="${i}" role="option"${on} title="${esc([e.dir, e.name].filter(Boolean).join('/'))}: opens its diff">${CB.icon('diff', 12)}`
        + `<span class="jp-nm">${e.dir ? `<span class="jp-dm">${esc(e.dir)}/</span>` : ''}${esc(e.name)}</span><span class="jp-st" data-st="${esc(e.letter)}">${esc(e.letter)}</span></div>`;
    }
    const ci = CI[e.ci] || '';
    return `<div class="jp-f jp-pr" data-jp-i="${i}" role="option"${on} title="${esc(e.ref)}: opens the PRs pane">${CB.icon('pr', 12)}`
      + `<span class="jp-nm"><b>${esc(e.ref)}</b>${e.state ? ` <span class="jp-dm">${esc(e.state)}</span>` : ''}</span>`
      + (ci ? `<span class="jp-ci" data-ci="${ci}">${CI_MARK[ci]}</span><span class="jp-dm">${CI_WORD[ci]}</span>` : '') + '</div>';
  }

  function html(item, { drill = -1 } = {}) {
    const it = item || {}, chip = chipOf(it), listed = !!it.sess && it.sess.rows.length > 1, next = nextOf(it, chip, listed), m = entriesOf(it), lines = linesOf(it);
    const nextHTML = next ? `<div class="jp-next">${next.title ? `<b>${esc(next.title)}</b>` : ''}${next.detail ? `<div>${esc(next.detail)}</div>` : ''}${next.opts.map((o, i) => `<div class="jp-o"><span class="jp-n">${i + 1}</span><span>${esc(o)}</span></div>`).join('')}</div>` : '';
    const files = m.entries.filter(e => e.kind === 'file'), held = !!changesOf(it), count = held ? m.files : +it.changed || 0;
    const none = !held && count ? `${count} changed file${count === 1 ? '' : 's'}: listed once it is open` : !held && !it.pid ? 'Listed once it is open' : 'No changes against the base';
    const fileRows = files.map((e, i) => entryHTML(e, i, drill)).join('') + (m.more > 0 ? `<div class="jp-f"><span class="jp-dm">+${m.more} more</span></div>` : '')
      || `<div class="jp-f"><span class="jp-dm">${esc(none)}</span></div>`;
    const prRows = m.entries.map((e, i) => (e.kind === 'pr' ? entryHTML(e, i, drill) : '')).join('') || '<div class="jp-f jp-pr"><span class="jp-dm">No PR yet</span></div>';
    return `<div class="jp" data-path="${esc(it.path)}"${drill >= 0 ? ' data-drill' : ''}>`
      + `<div class="jp-id">${U.avatarHTML(it, { size: 32 })}<div class="jp-names"><b class="jp-key">${esc(it.key || it.name)}</b><span class="jp-title">${esc(it.title)}</span></div>${laneHTML(it)}</div>`
      + chiputil.html({ ...chiputil.afar(chip, it), count: null }, { full: true, brief: listed, icon: CB.icon, label: chiputil.verb })
      + (listed ? `<div class="jp-blk"><div class="jp-lbl">Sessions · ${it.sess.rows.length}</div>${sessutil.html(it.sess.rows, { icon: CB.icon })}${nextHTML}</div>`
        : next ? `<div class="jp-blk"><div class="jp-lbl">${next.label}</div>${nextHTML}</div>` : '')
      + `<div class="jp-blk"><div class="jp-lbl">Recent</div><div class="jp-term">${lines.map(l => `<div><span class="jp-ago">${esc(l.ago)}</span>${esc(l.text)}</div>`).join('') || '<div>Nothing recorded yet</div>'}</div></div>`
      + `<div class="jp-cols"><div class="jp-col" role="listbox" aria-label="Changed files"><div class="jp-lbl">Changed files${count ? ' · ' + count : ''}</div>${fileRows}</div>`
      + `<div class="jp-col" role="listbox" aria-label="PRs and CI"><div class="jp-lbl">PRs and CI</div>${prRows}</div></div></div>`;
  }

  function caption(item) {
    const it = item || {};
    return `<b class="jp-key">${esc(it.key || it.name)}</b><span class="jp-title">${esc(it.title)}</span>${laneHTML(it)}<span class="jp-sp"></span>${chiputil.html({ ...chiputil.afar(chipOf(it), it), count: null }, { icon: CB.icon })}`;
  }

  // rowChip is the chip a row carries: the same chip, which the row's CSS draws bare (its word and
  // age). No chip of ⌘J draws the stepper: nothing here steps through the asks. As the row shows no
  // detail, a question that reads as one keeps its word too (r15fable-1: else only its dot was left).
  const rowChip = item => chiputil.html({ ...chipOf(item || {}), count: null, bare: false }, { icon: CB.icon }).replace(' role="button" tabindex="0"', '');

  async function readChanges(it) {
    if (!it.pid || shownHere(it) || fresh(changes.get(it.path))) return false;
    try {
      const r = await fetch('/api/changes?' + new URLSearchParams({ project: it.pid }));
      if (!r.ok) return false;
      const c = await r.json();
      changes.set(it.path, { at: Date.now(), files: list(c.files), deleted: list(c.deleted) });
      return true;
    } catch { return false; }
  }

  async function readTranscript(it) {
    const id = sessionId(sessionOf(it));
    if (!isSessionId(id) || fresh(transcripts.get(id))) return false;
    try {
      const r = await fetch('/api/sessions/transcript?' + new URLSearchParams({ id, limit: String(TRANSCRIPT_LINES) }));
      if (!r.ok) return false;
      transcripts.set(id, { at: Date.now(), messages: (await r.json()).messages || [] });
      return true;
    } catch { return false; }
  }

  function load(path) {
    const it = CB.inventory && CB.inventory.get(path);
    if (!it) return Promise.resolve(false);
    if (reading.has(path)) return reading.get(path);
    const sessions = CB.crew && CB.crew.loadSessions && it.sess && it.sess.rows.length > 1 ? CB.crew.loadSessions(path) : Promise.resolve(false);
    const p = Promise.all([readChanges(it), readTranscript(it), sessions]).then(r => r.some(Boolean)).finally(() => reading.delete(path));
    reading.set(path, p);
    return p;
  }

  const frame = () => new Promise(r => requestAnimationFrame(r));
  // shown opens the workspace and resolves once the app shows it, false if it never does
  async function shown(path) {
    await Promise.resolve(CB.inventory.activate(path)).catch(() => {});
    const t0 = performance.now();
    for (;;) {
      const it = CB.inventory.get(path);
      if (it && CB.ws.current() === path && (!it.pid || (typeof S !== 'undefined' && S.pid === it.pid))) return true;
      if (performance.now() - t0 > SETTLE_MS) return false;
      await frame();
    }
  }

  async function land(path, entry) {
    const e = entry || {};
    if (!path || !CB.inventory || !await shown(path)) return false;
    if (e.kind === 'file') { await CB.groups.open(e.path, { kind: 'review', preview: true, focus: true, push: true }).catch(() => {}); return true; }
    if (e.kind !== 'pr') return true;
    CB.panes.show('prs', 'jump');
    await frame();
    const row = [...document.querySelectorAll('.pp-pr[data-url], .ps-row[data-url]')].find(el => el.dataset.url === e.url);
    if (row) row.scrollIntoView({ block: 'nearest' });
    return true;
  }

  CB.jumpPreview = {
    html, caption, rowChip, load, land,
    entries: path => { const it = CB.inventory && CB.inventory.get(path); return it ? entriesOf(it).entries : []; },
    FILES_MAX,
  };
})();
