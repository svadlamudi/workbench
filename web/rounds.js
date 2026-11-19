'use strict';
// rounds.js: the Rounds tool, a tab of the right panel beside a workspace with a review (CB.rpTabs.rounds,
// its strip button "Rounds: <n>", Alt+6). It shows the review's history from the state review.js keeps
// (CB.reviews.state, GET /api/reviews): the drafts of the round being written, then a card per round
// sent, newest first, with its verdict, who sent it, how it reached the agent, what it covered, its
// summary, what came of it as the agent that took it recorded it, and its comments as they stand now
// (open, outdated or resolved; a click opens one where it was written). A round's "Changes after this round" reads, as it unfolds, what changed in the code
// from the round's snapshot to the next round's, or to the work tree now for the newest
// (GET /api/reviews/rounds/changes): its files, a click on one showing that diff of rounds in the
// Changes view (CB.roundView) and the file in the review tab, with the rounds' comments in place. The
// Changes view's review bar opens the tab on its rounds. The pure helpers are roundsutil's.

(() => {
  const U = roundsutil, R = reviewutil;
  const TAB = U.TAB;
  const CHANGES_FRESH = 15000; // ms the changes up to now show again without asking anew

  const svg = (d, w = 13) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.6-3.7M13 2.8v2.6h-2.6"/>', 14),
    chev: svg('<path d="M6 4l4 4-4 4"/>', 12),
    doc: svg('<path d="M4 1.5h5l3 3v10H4z"/><path d="M9 1.5v3h3"/>', 12),
  };
  const SPIN = '<span class="spin"></span>';

  const pane = $('#rpRounds'), strip = $('#rstrip [data-rtool="rounds"]');
  const unfolded = new Map(); // workspace → Set of round keys unfolded: 'r<n>', 'c<n>' (comments), 'x<n>' (changes), 'd' (drafts)
  const changes = new Map();  // `${workspace}#${n}` → {data, err, at, ask}
  const roundsSig = new Map(); // workspace → the rounds' numbers and snapshots the changes were read for
  let open = false, wasOffered = false;

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const h = v => esc(String(v == null ? '' : v));
  const fullTime = ms => (ms ? new Date(ms).toLocaleString() : '');
  const ago = ms => (ms ? timeAgo(ms) : '');
  const shown = () => open && !!CB.rp && CB.rp.place() === 'editor' && CB.rp.visible() && CB.rp.active() === TAB;
  const here = () => (CB.reviews && CB.reviews.available() ? CB.reviews.workspace() : '');
  const state = ws => (ws && CB.reviews ? CB.reviews.state(ws) : null);
  const repoLabel = repo => repo || 'root';

  // folds is the workspace's unfolded set; the newest round, its comments and its changes start
  // unfolded, as do the drafts.
  function folds(ws, st) {
    if (!unfolded.has(ws)) {
      const rounds = (st && st.rounds) || [], last = rounds[rounds.length - 1];
      unfolded.set(ws, new Set(last ? ['d', 'r' + last.n, 'c' + last.n, 'x' + last.n] : ['d']));
    }
    return unfolded.get(ws);
  }

  // offered says whether the strip offers the tab: beside the editor of a workspace whose review has
  // rounds or comments; a review space's comments are drafts of GitHub reviews, which go in no round.
  function offered() {
    const ws = here();
    if (!ws || !CB.rp || CB.rp.place() !== 'editor') return false;
    const mark = CB.ws && has(CB.ws, 'askSpace') ? CB.ws.askSpace(ws) : null;
    return !(mark && mark.kind === 'review') && U.offered(state(ws));
  }

  // follow offers the strip's button while the workspace's review has something to show, and hides
  // the tab once it no longer does.
  function follow() {
    const now = offered();
    if (strip) strip.title = U.stripTitle(state(here()));
    if (now !== wasOffered) { wasOffered = now; if (CB.rp) CB.rp.refresh(); }
    if (!now && shown()) CB.rp.hide();
  }

  // ---- reading the changes

  async function request(path) {
    try {
      const res = await fetch('/api/' + path);
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  const changesOf = (ws, n) => {
    const k = ws + '#' + n;
    if (!changes.has(k)) changes.set(k, { data: null, err: '', at: 0, ask: null });
    return changes.get(k);
  };

  // loadChanges reads what changed after round n; those up to now are read again after CHANGES_FRESH,
  // those up to a later round once (they no longer change), unless force.
  function loadChanges(ws, n, force = false) {
    const c = changesOf(ws, n);
    if (c.ask) return c.ask;
    const stale = !c.at || force || (c.data && !c.data.to && Date.now() - c.at > CHANGES_FRESH) || c.err;
    if (!stale) return Promise.resolve(c.data);
    const to = nextOf(ws, n);
    c.ask = request('reviews/rounds/changes?' + new URLSearchParams({ workspace: ws, from: String(n), to: to ? String(to) : 'now' })).then(r => {
      c.ask = null;
      c.at = Date.now();
      if (r.ok && r.json) { c.data = r.json; c.err = ''; } else c.err = (r.json && r.json.error) || r.text || 'no answer';
      if (shown() && here() === ws) render();
      return c.data;
    });
    if (shown() && here() === ws) render();
    return c.ask;
  }

  // nextOf is the round after n whose snapshot the changes after n run to, 0 for now.
  function nextOf(ws, n) {
    const r = U.snapRounds(state(ws)).find(x => x.n > n);
    return r ? r.n : 0;
  }

  // forget drops the changes read for a workspace once its rounds changed: the newest round's ran to
  // the work tree, and now run to the round after it.
  function forget(ws, st) {
    const sig = JSON.stringify(((st && st.rounds) || []).map(r => [r.n, r.snapshots || null]));
    if (roundsSig.get(ws) === sig) return;
    roundsSig.set(ws, sig);
    for (const k of [...changes.keys()]) if (k.startsWith(ws + '#') && !changes.get(k).ask) changes.delete(k);
  }

  // ---- drawing

  const markdown = text => {
    const box = document.createElement('div');
    box.className = 'rd-md';
    if (typeof renderMarkdownDoc === 'function' && typeof sanitizeMarkdownHTML === 'function') {
      const frag = sanitizeMarkdownHTML(renderMarkdownDoc(text));
      box.append(typeof dropForeignClasses === 'function' ? dropForeignClasses(frag) : frag);
    } else box.textContent = text;
    return box.outerHTML;
  };

  function commentHTML(c) {
    const tone = c.status === 'submitted' ? 'open' : c.status;
    return `<div class="rd-cm" data-rd="comment" data-id="${h(c.id)}" tabindex="0" title="Open the comment where it was written">`
      + `<div class="rd-cm-top"><span class="rd-st ${h(tone)}">${h(c.statusLabel)}</span><span class="rd-where">${h(c.where)}</span>${c.author ? `<span class="rd-by">${h(c.author)}</span>` : ''}</div>`
      + `<div class="rd-cm-body">${h(c.body)}</div></div>`;
  }

  function draftsHTML(ws, m, f) {
    if (!m.drafts.length) return '';
    const on = f.has('d'), submit = CB.reviewMode && has(CB.reviewMode, 'submit');
    return `<section class="rd-card rd-next${on ? ' on' : ''}"><div class="rd-card-head" data-rd="fold" data-k="d" tabindex="0">`
      + `<span class="rd-chev">${ICON.chev}</span><span class="rd-n">Round ${m.next}</span><span class="rd-verdict draft">Drafting</span>`
      + `<span class="rd-meta">${h(m.drafts.length.toLocaleString())} draft${m.drafts.length === 1 ? '' : 's'}</span>`
      + `${submit ? '<button class="tbtn rd-submit" data-rd="submit" title="Send the drafts to the agent as this round">Submit Review…</button>' : ''}</div>`
      + (on ? `<div class="rd-card-body"><div class="rd-cms">${m.drafts.map(commentHTML).join('')}</div></div>` : '')
      + '</section>';
  }

  function changesHTML(ws, card, f) {
    const on = f.has('x' + card.n), c = changes.get(ws + '#' + card.n);
    let summary = '', body = '';
    if (!card.snapshots) summary = '<span class="rd-dim">No snapshot: the round went out before Workbench kept one</span>';
    else if (c && c.err) summary = `<span class="rd-err">${h(c.err)}</span>`;
    else if (c && c.data) {
      const t = U.changesTotals(c.data);
      summary = `<span class="rd-sum2" title="${h(U.changesTitle(card.n, t.to))}">${h(U.changesText(t))}</span>${c.ask ? SPIN : ''}`;
      if (on) body = repoChangesHTML(ws, card.n, c.data, t);
    } else summary = c && c.ask ? `${SPIN}<span class="rd-dim">Reading…</span>` : '<span class="rd-dim">Unfold to see what changed</span>';
    const reload = card.snapshots && on ? `<button class="tbtn rd-inchanges" data-rd="inchanges" data-n="${card.n}" title="Show these changes in the Changes view, the files opening as a diff of the rounds">Show in Changes</button><button class="icon-btn rd-reload" data-rd="reload" data-n="${card.n}" title="Read the changes again">${ICON.refresh}</button>` : '';
    return `<div class="rd-sec${on ? ' on' : ''}"><div class="rd-sec-head" data-rd="fold" data-k="x${card.n}" tabindex="0"><span class="rd-chev">${ICON.chev}</span>`
      + `<span class="rd-sec-title">Changes after this round</span>${summary}${reload}</div>${body}</div>`;
  }

  function repoChangesHTML(ws, n, data, t) {
    const repos = (data.repos || []).filter(r => (r.files || []).length || r.error);
    if (!repos.length) return '';
    const many = (data.repos || []).length > 1;
    const out = [];
    for (const r of repos) {
      if (many) out.push(`<div class="rd-repo">${h(repoLabel(r.repo))}</div>`);
      if (r.error) out.push(`<div class="rd-err rd-pad">${h(r.error)}</div>`);
      for (const f of r.files || []) out.push(fileHTML(n, f));
      if (r.cut) out.push('<div class="rd-dim rd-pad">More files changed than are listed here.</div>');
    }
    if (t.cut && !out.length) out.push('<div class="rd-dim rd-pad">Too many changes to list.</div>');
    return `<div class="rd-files">${out.join('')}</div>`;
  }

  // fileHTML is a file of a round's changes: a click shows it as a diff of the rounds.
  function fileHTML(n, f) {
    const name = f.path.slice(f.path.lastIndexOf('/') + 1), dir = f.path.slice(0, f.path.length - name.length);
    const stat = f.binary ? '<span class="rd-dim">binary</span>' : `<span class="rd-add">+${f.adds}</span> <span class="rd-del">−${f.dels}</span>`;
    return `<div class="rd-file" data-rd="file" data-n="${n}" data-rel="${h(f.rel)}" tabindex="0" title="${h(U.STATUS_WORDS[f.status] || f.status)}: ${h(f.rel)}: show the diff of the rounds">`
      + `<span class="rd-fs s-${h(f.status)}">${h(f.status)}</span>`
      + `<span class="rd-fname">${h(name)}</span><span class="rd-fdir">${h(dir)}</span><span class="rd-fstat">${stat}</span></div>`;
  }

  function roundHTML(ws, card, f) {
    const on = f.has('r' + card.n), st = card.state;
    const stTitle = [st.at ? `${st.text}, ${fullTime(st.at)}` : st.text, st.error ? `Last try: ${st.error}` : ''].filter(Boolean).join('\n');
    const counts = card.github ? `${card.github.toLocaleString()} from GitHub` : `${(card.comments.length + card.missing).toLocaleString()} comment${card.comments.length + card.missing === 1 ? '' : 's'}`;
    const head = `<div class="rd-card-head" data-rd="fold" data-k="r${card.n}" tabindex="0"><span class="rd-chev">${ICON.chev}</span>`
      + `<span class="rd-n">Round ${card.n}</span><span class="rd-verdict ${h(card.kind)}">${h(card.label)}</span>`
      + (card.by ? `<span class="rd-by">${h(card.by)}</span>` : '')
      + `<span class="rd-meta">${h(counts)}</span><span class="rd-when" title="${h(fullTime(card.at))}">${h(ago(card.at))}</span></div>`;
    if (!on) return `<section class="rd-card">${head}</section>`;
    const facts = [`<span class="rd-state ${h(st.id)}" title="${h(stTitle)}">${h(st.text)}${st.at && st.id === 'sent' ? ` · ${h(ago(st.at))}` : ''}</span>`];
    if (card.covers) facts.push(`<span class="rd-dim" title="What the round covers">covers ${h(card.covers)}</span>`);
    if (card.feedback) facts.push(`<button class="rd-link" data-rd="feedback" data-n="${card.n}" title="${h(card.feedback)}">${ICON.doc} ${card.kind === 'approved' ? 'Approval' : 'Feedback'} file</button>`);
    const error = st.error ? `<div class="rd-err rd-pad">Last try: ${h(st.error)}</div>` : '';
    const summary = card.summary ? markdown(card.summary) : '';
    if (card.outcome) facts.push(`<span class="rd-dim" title="What came of the round, as the agent that took it recorded it, ${h(fullTime(card.outcome.at))}">outcome ${h(ago(card.outcome.at))}</span>`);
    const outcome = outcomeHTML(card, !f.has('xo' + card.n));
    const cOn = f.has('c' + card.n), total = card.comments.length + card.missing;
    const commentsWord = card.kind === 'approved' ? 'Comments it resolved' : 'Comments';
    const comments = total ? `<div class="rd-sec${cOn ? ' on' : ''}"><div class="rd-sec-head" data-rd="fold" data-k="c${card.n}" tabindex="0"><span class="rd-chev">${ICON.chev}</span>`
      + `<span class="rd-sec-title">${commentsWord}</span><span class="rd-dim">${total.toLocaleString()}</span></div>`
      + (cOn ? `<div class="rd-cms">${card.comments.map(commentHTML).join('')}${card.missing ? `<div class="rd-dim rd-pad">${card.missing.toLocaleString()} resolved long ago, no longer kept here: the round's file has ${card.missing === 1 ? 'it' : 'them'}.</div>` : ''}</div>` : '')
      + '</div>' : '';
    return `<section class="rd-card on">${head}<div class="rd-card-body"><div class="rd-facts">${facts.join('')}</div>${error}${summary}${outcome}${comments}${changesHTML(ws, card, f)}</div></section>`;
  }

  // outcomeHTML is the section of what came of a round, shown unless folded (on): the agent's account
  // of it, kept with the round by `workbench review KEY --round N --outcome`; none while it has none.
  function outcomeHTML(card, on) {
    if (!card.outcome) return '';
    return `<div class="rd-sec rd-outcome${on ? ' on' : ''}"><div class="rd-sec-head" data-rd="fold" data-k="xo${card.n}" tabindex="0"><span class="rd-chev">${ICON.chev}</span>`
      + '<span class="rd-sec-title">Outcome</span></div>'
      + (on ? markdown(card.outcome.text) : '') + '</div>';
  }

  function render() {
    if (!pane) return;
    const ws = here(), st = state(ws);
    if (!ws || !st) { pane.innerHTML = '<div class="rd-empty">This workspace has no review yet.</div>'; return; }
    forget(ws, st);
    const m = U.model(st, { repoName: repoLabel }), f = folds(ws, st);
    const list = $('.rd-list', pane), top = list ? list.scrollTop : 0;
    const body = m.rounds.length || m.drafts.length ? draftsHTML(ws, m, f) + m.rounds.map(c => roundHTML(ws, c, f)).join('')
      : '<div class="rd-empty">No round sent yet: comments you leave on the changes go out with the first.</div>';
    pane.innerHTML = `<div class="rd-head"><span class="rd-title">Rounds</span><span class="rd-sumtext">${h(U.headText(m))}</span>`
      + `<button class="icon-btn" data-rd="refresh" title="Read the review again">${ICON.refresh}</button></div><div class="rd-list">${body}</div>`;
    $('.rd-list', pane).scrollTop = top;
    for (const c of m.rounds) if (c.snapshots && f.has('r' + c.n) && f.has('x' + c.n)) loadChanges(ws, c.n);
  }

  // ---- acting

  function findComment(ws, id) {
    const st = state(ws);
    return st ? (st.comments || []).find(c => c.id === id) : null;
  }

  // openComment opens a comment where it was written: a file's in its review tab, a capture's in the
  // Artifacts lightbox, the plan's in the Plan tab, a QA report's or the hand-off's in the Report view.
  function openComment(ws, c) {
    if (!c) return;
    if (R.isLines(c)) { if (CB.reviews) CB.reviews.open(ws + '/' + c.file, c.id); return; }
    if (R.isMedia(c)) { if (CB.artifacts) CB.artifacts.open(c.media && c.media.name); return; }
    if (R.isDoc(c)) {
      const role = c.doc && c.doc.role;
      if ((role === 'plan' || role === 'brief') && CB.rp) CB.rp.show('plan');
      else if (CB.artifacts && has(CB.artifacts, 'report')) CB.artifacts.report(c.doc.name);
    }
  }

  // showInChanges shows the changes after round n in the Changes view, as the diff of round n and the
  // round after it (or now), and, given rel, that file's diff in the review tab.
  function showInChanges(ws, n, rel) {
    if (!CB.roundView) return;
    CB.roundView.show(ws, { from: n, to: nextOf(ws, n) });
    if (rel && CB.groups) CB.groups.open(ws + '/' + rel, { kind: 'review', preview: true, focus: true, push: true }).catch(() => {});
  }

  function toggleFold(ws, k) {
    const f = folds(ws, state(ws));
    if (f.has(k)) f.delete(k); else f.add(k);
    if (/^r\d+$/.test(k) && f.has(k)) { f.add('c' + k.slice(1)); }
    render();
  }

  pane.addEventListener('click', e => {
    const el = e.target.closest('[data-rd]');
    if (!el || !pane.contains(el)) return;
    const ws = here();
    if (!ws) return;
    const act = el.dataset.rd;
    if (act !== 'fold') e.stopPropagation();
    switch (act) {
      case 'fold': toggleFold(ws, el.dataset.k); break;
      case 'inchanges': showInChanges(ws, +el.dataset.n); break;
      case 'file': showInChanges(ws, +el.dataset.n, el.dataset.rel); break;
      case 'comment': openComment(ws, findComment(ws, el.dataset.id)); break;
      case 'feedback': {
        const r = ((state(ws) || {}).rounds || []).find(x => String(x.n) === el.dataset.n);
        if (r && r.feedback && typeof openFile === 'function') openFile(r.feedback).catch(err => toast(`Cannot open ${r.feedback}: ${err.message || err}`, 6000));
        break;
      }
      case 'reload': loadChanges(ws, +el.dataset.n, true); break;
      case 'refresh': if (CB.reviews) CB.reviews.load(ws).catch(err => toast(`Cannot read the review: ${err.message}`, 6000)); for (const k of [...changes.keys()]) if (k.startsWith(ws + '#')) changesOf(ws, +k.slice(ws.length + 1)).at = 0; render(); break;
      case 'submit': if (CB.reviewMode) CB.reviewMode.submit(); break;
    }
  });
  pane.addEventListener('keydown', e => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.target.tagName === 'BUTTON') return;
    const el = e.target.closest('[data-rd]');
    if (!el) return;
    e.preventDefault();
    el.click();
  });

  // ---- wiring

  function toggle() {
    const showing = () => CB.rp.visible() && CB.rp.active() === TAB;
    const focus = () => ($('.rd-card-head', pane) || pane).focus({ preventScroll: true });
    if (showing() && !pane.contains(document.activeElement)) { focus(); return; }
    CB.rp.toggle(TAB);
    if (showing()) focus();
  }

  // show shows the tab, unfolding round n (the newest by default) and its comments
  function show(n) {
    const ws = here(), st = state(ws);
    if (!ws || !CB.rp) return;
    if (n) { const f = folds(ws, st); f.add('r' + n); f.add('c' + n); }
    CB.rp.show(TAB);
    render();
    const el = n && $(`[data-k="r${n}"]`, pane);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  CB.rpTabs[TAB] = {
    show() {
      open = true;
      const ws = here();
      render();
      if (ws && CB.reviews) CB.reviews.load(ws, { maxAge: 5000 }).catch(() => {});
    },
    hide() { open = false; },
    offered,
  };

  // CB.rounds is the tool's API: whether the workspace shown has rounds to show, and showing them
  CB.rounds = { offered, show };

  function track() {
    follow();
    if (shown()) render();
  }
  CB.on('workspace', () => queueMicrotask(track));
  CB.on('projects', track);
  CB.on('reviews', e => { if (!e || !e.workspace || e.workspace === here()) track(); });
  addEventListener('focus', () => { const ws = here(); if (shown() && ws && CB.reviews) CB.reviews.load(ws, { maxAge: 5000 }).catch(() => {}); });

  // Alt+6 shows and hides the tab beside the editor of a workspace with a review
  CB.chords.push({
    match: e => e.code === 'Digit6' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && offered(),
    run: toggle,
  });
  CB.help.push([U.SHORTCUT, 'Show / hide the Rounds tab: the review\'s rounds, their comments and what changed after each (focuses a shown one first)']);
})();
