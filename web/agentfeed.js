'use strict';
// agentfeed.js (CREW): the Agent pane's head and feed. The head says "claude <state>" with a
// switcher, Feed | Chats | Open terminal, and ■ Stop while the agent works. Feed shows the workspace's
// agent session as it goes, from GET /api/sessions/transcript, as activity in plain words: what it
// asks of you pinned first and whole, its own words, its tool calls folded into runs that open in
// place and, red, how it ended. Chats shows agent.js's conversations; Open terminal the raw claude terminal, for
// permission prompts and pickers. The strip's agent icon gets a blue dot while the agent works.
(() => {
  const CB = window.CB;
  const C = crewutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const POLL = 3000;
  const MODE = 'crew.agentMode';
  let mode = (typeof store !== 'undefined' && store.get(MODE, 'feed')) || 'feed';
  let host = null, headEl = null, feedEl = null, timer = 0, lastHTML = '', lastKey = '', lastSid = '';
  const transcripts = new Map(); // by claude session id: {size, modified, messages}
  const asked = new Set();       // the session ids whose transcript was asked for once: no skeleton after

  const current = () => {
    if (CB.shell && CB.shell.tabs.current()) return null;
    const p = CB.ws && CB.ws.current ? CB.ws.current() : null;
    return p ? CB.inventory.get(p) : null;
  };
  const sessionOf = it => (it && CB.crew ? CB.crew.session(it.path) : null);
  const idOf = s => (s && ((s.tmux && s.tmux.claudeSession) || s.id)) || '';

  function ensure() {
    const pane = document.getElementById('rpAgent');
    if (!pane) return false;
    if (host === pane && pane.contains(headEl)) return true;
    host = pane;
    headEl = document.createElement('div');
    headEl.className = 'af-head';
    feedEl = document.createElement('div');
    feedEl.className = 'af-feed';
    feedEl.setAttribute('tabindex', '-1');
    pane.prepend(headEl, feedEl);
    headEl.addEventListener('click', onClick);
    // its border box, the width the pane gives it: fitHead's own padding (snug) leaves that as it was,
    // where its content box would change in its own telling (Chrome's loop error, w126d)
    new ResizeObserver(fitHead).observe(headEl, { box: 'border-box' });
    feedEl.addEventListener('toggle', onToggle, true);
    feedEl.addEventListener('click', onQuestion);
    feedEl.addEventListener('keydown', onQuestion);
    lastHTML = '';
    return true;
  }

  // stateWord is the session's state in a word, read from the same source as the header (Z7-03):
  // a session that is not running says so, whatever the last state it reported.
  function stateWord(it, a) {
    if (!it || !it.key) return '';
    if (steputil.sessionGone(it)) return steputil.neverRan(it) ? 'not started' : 'stopped';
    return { work: it.stage && it.stage.cur === 'research' ? 'researching' : 'working', fail: 'stopped', you: 'waiting', waitYou: 'waiting', wait: 'waiting', done: 'done' }[it.state] || (a && a.dead ? 'stopped' : 'idle');
  }

  // The pane's collapsed line (its strip icon's tooltip): the session's state in a word, "Working".
  if (CB.pane && CB.pane.summary) CB.pane.summary('agent', () => { const it = current(), w = stateWord(it, it && CB.crew ? CB.crew.activity(it.path) : null); return w ? w[0].toUpperCase() + w.slice(1) : ''; });

  const TAB_ICON = { feed: 'list', chats: 'comment', terminal: 'terminal' };
  // headHTML is the session's head: its title, Feed, Chats and Open terminal, and Stop, each drawn in
  // every state, a control that cannot act disabled with why as its tooltip (w127c): with no session
  // Feed and Open terminal, the chat shown; Stop, with no agent working, reads "Not running"
  const NO_SESSION = 'No agent session in this workspace';
  function headHTML(it, s) {
    const a = it && CB.crew ? CB.crew.activity(it.path) : null;
    const word = stateWord(it, a), feed = !!s, shown = mode === 'feed' && !feed ? 'chats' : mode;
    const tabs = [['feed', 'Feed', !feed ? NO_SESSION : ''], ['chats', 'Chats', ''], ['terminal', 'Open terminal', !feed ? NO_SESSION : '']];
    const label = (icon, text) => `${CB.icon(icon, 12)}<span class="af-tab-l" data-whole="${esc(text)}">${esc(text)}</span>`;
    const working = !!(it && it.state === 'work' && feed), stopWhy = !feed ? NO_SESSION : "The agent isn't working: nothing to stop";
    const stop = working ? `<button class="btn af-stop" data-af="stop" title="Interrupts the agent at once (Esc Esc)" data-af-tip="Interrupts the agent at once (Esc Esc)">${label('stop', 'Stop')}</button>`
      : `<button class="btn af-stop" data-af="stop" disabled title="${esc(stopWhy)}" data-af-tip="${esc(stopWhy)}">${label('stop', 'Not running')}</button>`;
    // D-02: this line is the ticket session's, named so beside the chats: "Session · waiting"
    return `<span class="af-title" title="The workspace's agent session, not the chat below">${CB.icon('bot', 12)}<b>Session</b>${word ? ` <span class="af-state" data-st="${esc(it.state)}" data-mo="">${esc(word)}</span>` : ''}</span>`
      + `<span class="af-switch" role="tablist">${tabs.map(([id, name, off]) => `<button class="af-tab" role="tab" data-af="${id}" aria-selected="${shown === id ? 'true' : 'false'}"${off ? ` disabled title="${esc(off)}" data-af-tip="${esc(off)}"` : ''}>${label(TAB_ICON[id], name)}</button>`).join('')}</span>`
      + `<span class="af-tools">${stop}</span>`;
  }

  // ---- the feed: the question pinned first and whole, the agent's words, its tool calls folded into
  // runs (crewutil.feedModel). The chip owns the action: a click on the question goes where the
  // chip's does (CB.direct.toAsk), and there is no second button.

  const P = typeof paneutil !== 'undefined' ? paneutil : null;
  const toggled = new Map(); // `${session}|${run id}` → open, as the user left a run
  let shownQuestions = [];
  let shownLines = []; // the lines drawn: {key, html, el}

  // mdHTML is the agent's own words as Markdown (mdCommentFragment: sanitized, web links only), any
  // raw "<" outside code kept as text so that no tag it wrote becomes an element. Memoized: the feed
  // is drawn again as a string and compared on every read.
  const mdMemo = new Map();
  const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
  const textLt = line => line.split(/(`+[^`]*?`+)/).map((part, i) => (i % 2 ? part : part.replace(/</g, '&lt;'))).join('');
  function plainLt(md) {
    let fence = '';
    return String(md).split('\n').map(line => {
      const f = FENCE.exec(line);
      if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = ''; return line; }
      if (f) { fence = f[1]; return line; }
      return textLt(line);
    }).join('\n');
  }
  function mdHTML(text) {
    if (typeof mdCommentFragment !== 'function') return esc(text);
    if (mdMemo.has(text)) return mdMemo.get(text);
    if (mdMemo.size > 500) mdMemo.clear();
    const div = document.createElement('div');
    div.appendChild(mdCommentFragment(plainLt(text)));
    linkRefs(div);
    const html = div.innerHTML.trim();
    mdMemo.set(text, html);
    return html;
  }

  // linkRefs makes the file:line references of the agent's words (wtutil.findRefs) links that open
  // the file in the workspace, as a chat answer's are (agent.js linkRefs, Z7-11): openRef.
  function linkRefs(root) {
    if (typeof wtutil === 'undefined') return;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement && n.parentElement.closest('a, pre, .af-ref') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n);
    for (const n of nodes) {
      const refs = wtutil.findRefs(n.data);
      if (!refs.length) continue;
      let html = '', at = 0;
      for (const r of refs) {
        html += esc(n.data.slice(at, r.start)) + `<span class="af-ref" role="link" tabindex="0" data-ref="${esc(r.target)}" title="Open ${esc(r.target)}">${esc(n.data.slice(r.start, r.end))}</span>`;
        at = r.end;
      }
      const tpl = document.createElement('template');
      tpl.innerHTML = html + esc(n.data.slice(at));
      n.replaceWith(tpl.content);
    }
  }
  // openRef opens a reference of the feed in the feed's workspace, its lines marked, as a chat's
  // reference opens (agent.js openRef): the workspace comes up first when another one shows.
  async function openRef(target) {
    const it = current(), r = it && typeof wtutil !== 'undefined' ? wtutil.resolveRef(target, { root: it.path }) : null;
    if (!r || typeof openFile !== 'function') return;
    const shownWs = CB.ws && CB.ws.active();
    if (CB.ws && (!shownWs || shownWs.path !== it.path)) await CB.ws.open(it.path, { activate: true });
    const go = () => openFile(r.path, { line: r.a, col: 0, center: true }).then(f => {
      if (typeof setMarks === 'function') setMarks(f, [[r.a, r.b]]);
      if (typeof revealRange === 'function') revealRange(f, r.a, r.b);
    }).catch(() => CB.notify.fail({ text: `Cannot open ${r.path}` }));
    if (CB.pane && CB.pane.reveal) CB.pane.reveal(go); else go();
  }

  // codeText is a line of a decision's question or option with its `code` spans as code, the rest
  // text (artifactsutil.inlineCode): no backtick shows raw
  const codeText = s => (typeof artifactsutil !== 'undefined' ? artifactsutil.inlineCode(s, esc) : esc(s));
  const optionsHTML = opts => (opts.length ? `<ul class="af-qo" title="${esc(opts.join('\n'))}">${opts.map(o => `<li>${codeText(o)}</li>`).join('')}</ul>` : '');
  // questionHTML is an ask pinned atop the feed. A decision's questions are a compact list (Z7-10):
  // each in regular weight, two lines at most with the whole in its tooltip, its options on one line;
  // the first question of the first ask, the one to answer now, is marked (.on).
  function questionHTML(q, i) {
    const parts = q.parts.map((p, j) => `<div class="af-qi${i === 0 && j === 0 ? ' on' : ''}">${p.text ? `<p class="af-qp" title="${esc(p.text)}">${codeText(p.text)}</p>` : ''}${optionsHTML(p.options)}</div>`).join('');
    return `<div class="af-q" role="button" tabindex="0" data-q="${i}" title="${esc(q.verb)}: goes to where you answer it"><span class="af-qv">${esc(q.verb)}</span>`
      + `<div class="af-qb">${q.text ? `<div class="af-qt af-md cm-md">${mdHTML(q.text)}</div>` : ''}${parts}</div></div>`;
  }
  const stepHTML = st => `<div class="af-step">${st.name ? `<b>${esc(st.name)}</b>` : ''}<span>${esc(st.detail)}</span></div>`;
  function runHTML(b, sid) {
    const k = sid + '|' + b.id, open = toggled.has(k) ? toggled.get(k) : b.open;
    const body = b.steps.map(stepHTML).join('');
    const line = P ? P.foldLine({ id: b.id, st: b.live ? 'run' : '', label: b.label, meta: b.last, open, body })
      : `<details${open ? ' open' : ''} data-fold="${esc(b.id)}"><summary><b>${esc(b.label)}</b> ${esc(b.last)}</summary><div class="pa-rfb">${body}</div></details>`;
    return line.replace('class="tp-fold', `class="af-run${b.live ? ' live' : ''} tp-fold`).replace('<details', `<details title="${esc(b.summary)}"`);
  }
  const LINE = { text: '', you: 'You', note: '', asked: 'Asked', exit: '' };
  function blockHTML(b, sid) {
    if (b.kind === 'run') return runHTML(b, sid);
    if (b.kind === 'text') return b.text ? `<div class="af-line" data-k="text"><div class="af-text af-md cm-md">${mdHTML(b.text)}</div></div>` : '';
    return `<div class="af-line" data-k="${b.kind}">${LINE[b.kind] ? `<span class="af-who">${LINE[b.kind]}</span>` : ''}<span class="af-text">${esc(b.text)}</span></div>`;
  }
  const emptyHTML = () => (P ? P.empty({ title: 'Nothing yet', rows: [{ icon: 'bot', text: 'What the agent does shows here in plain words as it works' }, { icon: 'comment', text: 'A question for you is pinned on top, whole' }],
    foot: 'Open terminal shows the raw session.' }) : '<div class="pa-empty">Nothing yet.</div>');
  // feedParts is the feed as its pinned band, its body and its lines keyed (a run by its id, any
  // other line by its words and how many times they came before), the keys telling a line already
  // shown from a new one
  function feedParts(m, sid, loading) {
    const pin = m.questions.length ? `<div class="af-asks">${m.questions.map(questionHTML).join('')}</div>` : '';
    const seen = new Map(), lines = [];
    for (const b of m.blocks) {
      const html = blockHTML(b, sid);
      if (!html) continue;
      const word = b.kind === 'run' ? 'run:' + b.id : b.kind + ':' + b.text, n = seen.get(word) || 0;
      seen.set(word, n + 1);
      lines.push({ key: word + '#' + n, html });
    }
    const body = lines.length ? lines.map(l => l.html).join('') : loading && P ? P.skeleton(3) : m.questions.length ? '' : emptyHTML();
    return { pin, body, lines };
  }

  // patchHead draws the head again in place (its first draw and any other shape only change): the
  // state word cross-fades as its box eases to its width, and the tabs and Stop are the same buttons
  // with their state set on them. A click never lands on a swapped button.
  function patchHead(html, was) {
    const M = CB.motion && was && !CB.motion.reduced() ? CB.motion : null;
    const t = document.createElement('template');
    t.innerHTML = html;
    const now = [...t.content.children], had = [...headEl.children].filter(c => !c.classList.contains('mo-ghost'));
    const same = M && now.length === had.length && now.every((n, i) => n.className === had[i].className);
    if (!same) { headEl.innerHTML = html; fitHead(); return; }
    const [title, tabs, tools] = now, [title0, tabs0, tools0] = had;
    const w = title.querySelector('.af-state'), w0 = title0.querySelector('.af-state');
    if (w && w0) { w0.dataset.st = w.dataset.st; M.text(w0, w.textContent); }
    else if (title.innerHTML !== title0.innerHTML) M.resize(title0, () => { title0.innerHTML = title.innerHTML; });
    const patch = (row, row0) => {
      const bs = [...row.children], bs0 = [...row0.children];
      if (bs.length !== bs0.length || !bs.every((b, i) => b.dataset.af === bs0[i].dataset.af)) { row0.innerHTML = row.innerHTML; return; }
      bs.forEach((b, i) => {
        const b0 = bs0[i];
        for (const k of ['aria-selected', 'title', 'data-af-tip']) if (b.hasAttribute(k)) b0.setAttribute(k, b.getAttribute(k)); else b0.removeAttribute(k);
        b0.disabled = b.disabled;
        const l0 = b0.querySelector('.af-tab-l');
        if (!l0 || l0.dataset.whole !== b.querySelector('.af-tab-l').dataset.whole) b0.innerHTML = b.innerHTML;
      });
    };
    patch(tabs, tabs0);
    patch(tools, tools0);
    fitHead();
  }

  // fitHead keeps the head's title, tabs and Stop inside it at every width the pane gets (the bottom
  // pane beside the left slot in a narrow window: 228px at 380), none scrolled under a hidden
  // scrollbar (w126a: "Open terminal" was 11px past a 177px switch). As the head narrows its gaps and
  // padding close (10 → 4 and 6px), the title gives its state word and then "Session" (its icon
  // left), "Open terminal" is cut at a word ("Open…"), and then each control down to its icon, Open
  // terminal, Stop, Chats and Feed in turn, a control cut keeping its whole name as its accessible
  // name and its tooltip (as the composer's pickers do, agent.js fitPicks); then the title's icon goes
  // (all of that fits 118px, Stop drawn in every state since w127c: "Stop" or "Not running").
  // Narrower, a pane no one reads in (68px: the sidebar kept
  // beside the Agent at 380), the controls not shown go in the same order rather than be cut, the
  // tab shown staying, each then an item of the slot head's ⋯ (droppedItems); under that one the
  // switch is clipped, never scrolled (crew.css .tight).
  function cutLabel(b, text) {
    const l = b.querySelector('.af-tab-l');
    if (!l) return;
    const whole = l.dataset.whole, tip = b.dataset.afTip || '', cut = text != null && text !== whole;
    if (l.textContent !== (cut ? text : whole)) l.textContent = cut ? text : whole;
    b.classList.toggle('bare', cut && !text);
    if (cut) { b.setAttribute('aria-label', whole); b.title = tip ? `${whole}: ${tip}` : whole; }
    else { b.removeAttribute('aria-label'); if (tip) b.title = tip; else b.removeAttribute('title'); }
  }
  const wordCuts = whole => { const w = whole.split(' '); return [...w.slice(1).map((_, i) => `${w.slice(0, w.length - 1 - i).join(' ')}…`), '']; };
  function fitHead() {
    if (!headEl || !headEl.isConnected || typeof wbutil === 'undefined') return;
    const ctl = id => headEl.querySelector(id === 'stop' ? '.af-stop:not(.mo-ghost)' : `.af-tab[data-af="${id}"]`);
    const order = ['terminal', 'stop', 'chats', 'feed'].map(ctl).filter(Boolean);
    headEl.classList.remove('snug', 'no-state', 'no-word', 'no-icon', 'tight');
    for (const b of order) { cutLabel(b, null); b.classList.remove('gone'); }
    const sw = headEl.querySelector('.af-switch');
    if (sw) sw.scrollLeft = 0;
    const steps = [
      ...['snug', 'no-state', 'no-word'].map(c => () => headEl.classList.add(c)),
      ...order.flatMap(b => wordCuts(b.querySelector('.af-tab-l').dataset.whole).map(t => () => cutLabel(b, t))),
      () => headEl.classList.add('no-icon'),
      ...order.filter(b => b.getAttribute('aria-selected') !== 'true').map(b => () => b.classList.add('gone')),
      () => headEl.classList.add('tight'),
    ];
    for (const step of steps) {
      if (!wbutil.overflows(headEl)) return;
      step();
    }
  }

  // droppedItems are the head's controls fitHead hid for room, in the head's order, as items of its
  // slot head's ⋯ menu (CB.dock.headMenu, above the head's folded controls and the layout's): each
  // named whole with its icon, disabled with its reason as the control is, a click on it the
  // control's own; so a control drawn at 88px stays a click away at 68 (w126b).
  const droppedItems = () => (headEl && headEl.isConnected && !headEl.classList.contains('hidden') ? [...headEl.querySelectorAll('.af-tab.gone, .af-stop.gone')] : []).map(b => {
    const whole = b.querySelector('.af-tab-l').dataset.whole, tip = b.dataset.afTip || '';
    return { label: whole, icon: TAB_ICON[b.dataset.af] || b.dataset.af, disabled: b.disabled, desc: b.disabled ? tip : '', title: tip ? `${whole}: ${tip}` : whole, action: () => b.click() };
  });
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('agent', (at, layout) => {
    const own = droppedItems();
    if (!own.length) return false;
    showMenu(at, [...own, 'sep', ...layout]);
    return true;
  });

  function render() {
    if (!ensure()) return;
    const it = current(), s = sessionOf(it);
    const showFeed = mode === 'feed' && !!s;
    host.classList.toggle('af-mode-feed', showFeed);
    const html = headHTML(it, s);
    if (html !== lastHTML) { const was = lastHTML; lastHTML = html; patchHead(html, was); }
    headEl.classList.toggle('hidden', !it); // no workspace (beside the board, a tab): no session to have
    feedEl.classList.toggle('hidden', !showFeed);
    if (showFeed) paintFeed(it, s);
    markStrip(it);
  }

  function paintFeed(it, s) {
    const sid = idOf(s), t = transcripts.get(sid);
    const a = Object.assign({}, CB.crew ? CB.crew.activity(it.path) : null, { working: it.state === 'work' });
    if (s && s.tmux && s.tmux.dead) { a.dead = true; if (a.exitCode == null) a.exitCode = s.tmux.deadStatus; }
    const m = C.feedModel(t ? t.messages : [], a, { item: it });
    const parts = feedParts(m, sid, !t && !asked.has(sid));
    const key = sid + '|' + parts.pin + parts.body;
    if (key === lastKey) return;
    const was = feedEl.querySelector('.af-scroll');
    const atEnd = !was || was.scrollTop + was.clientHeight >= was.scrollHeight - 8, top = was ? was.scrollTop : 0;
    const M = CB.motion && was && sid === lastSid && !CB.motion.reduced() ? CB.motion : null;
    if (M) repaint(parts, was, M); else { feedEl.innerHTML = parts.pin + `<div class="af-scroll tp pa">${parts.body}</div>`; shown(parts.lines, feedEl.querySelector('.af-scroll')); }
    lastKey = key;
    lastSid = sid;
    shownQuestions = m.questions;
    const now = feedEl.querySelector('.af-scroll');
    now.scrollTop = atEnd ? now.scrollHeight : top;
  }

  // repaint draws the feed again in place (MO-flows-1): lines already shown stay as they are, new
  // ones come in at the foot (a fade, so a scroll to the end is not held up), a line that changed
  // (a run going on) is swapped quietly; the pinned question band comes in and goes by its height.
  const shown = (lines, scroll) => { shownLines = lines; if (scroll.children.length === lines.length) lines.forEach((l, i) => { l.el = scroll.children[i]; }); };
  const nodeOf = html => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstElementChild; };
  function repaint(parts, scroll, M) {
    const pin = feedEl.querySelector(':scope > .af-asks:not(.mo-ghost)');
    if (!parts.pin && pin) M.leave(pin);
    else if (parts.pin && !pin) { const el = nodeOf(parts.pin); feedEl.insertBefore(el, scroll); M.enter(el); }
    else if (parts.pin && pin && pin.outerHTML !== parts.pin) M.resize(pin, () => { pin.innerHTML = nodeOf(parts.pin).innerHTML; });
    if (!parts.lines.length || !shownLines.length) { scroll.innerHTML = parts.body; shown(parts.lines, scroll); return; }
    const had = new Map(shownLines.map(l => [l.key, l])), fresh = [];
    const nodes = parts.lines.map(l => {
      const old = had.get(l.key);
      if (old && old.el && old.el.parentNode === scroll && old.html === l.html) { l.el = old.el; return l.el; }
      l.el = nodeOf(l.html);
      if (!old) fresh.push(l.el);
      return l.el;
    });
    scroll.replaceChildren(...nodes);
    shownLines = parts.lines;
    for (const el of fresh) M.enter(el, { grow: false, dy: 4 });
  }

  // a run opened or folded by hand stays so across the feed's redraws
  function onToggle(e) {
    const d = e.target;
    if (!d.matches || !d.matches('.af-run')) return;
    const s = sessionOf(current());
    toggled.set(idOf(s) + '|' + d.dataset.fold, d.open);
    d.classList.toggle('af-opened', d.open);
    lastKey = '';
  }
  function onQuestion(e) {
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    const ref = e.target.closest('.af-ref');
    if (ref) { e.preventDefault(); e.stopPropagation(); openRef(ref.dataset.ref); return; }
    const el = e.target.closest('.af-q'), it = current(), q = el && shownQuestions[+el.dataset.q];
    if (!q || !it) return;
    e.preventDefault();
    if (q.ask && CB.direct) CB.direct.toAsk({ ...q.ask, workspace: it.path });
    else if (CB.crew) CB.crew.openTerminal(it.path);
  }

  function markStrip(it) {
    const working = !!(it && it.state === 'work' && sessionOf(it));
    for (const b of document.querySelectorAll('[data-bpane="agent"], [data-rtool="agent"], [data-pane="agent"], [data-strip="agent"]')) {
      let dot = b.querySelector('.vs-dot.af-dot');
      if (working && !dot) { dot = document.createElement('span'); dot.className = 'vs-dot af-dot'; dot.dataset.st = 'work'; b.append(dot); }
      if (!working && dot) dot.remove();
    }
  }

  async function poll() {
    clearTimeout(timer);
    const it = current(), s = sessionOf(it), id = idOf(s);
    const shown = host && !host.classList.contains('hidden') && mode === 'feed';
    if (id && shown && !document.hidden) {
      const t = transcripts.get(id);
      const q = new URLSearchParams({ id, limit: '60' });
      if (t) { q.set('size', t.size); q.set('modified', t.modified); }
      try {
        const r = await fetch('/api/sessions/transcript?' + q);
        if (r.ok) {
          const j = await r.json();
          if (!j.unchanged) transcripts.set(id, { size: j.size, modified: j.modified, messages: j.messages || [] });
        }
      } catch { /* the next poll tries again */ }
      asked.add(id);
      render();
    }
    timer = setTimeout(poll, POLL);
  }

  function setMode(m) {
    mode = m;
    if (typeof store !== 'undefined') store.set(MODE, m);
    lastHTML = '';
    render();
    poll();
  }

  function onClick(e) {
    const b = e.target.closest('[data-af]');
    if (!b || b.disabled) return;
    const it = current();
    const what = b.dataset.af;
    if (what === 'feed' || what === 'chats') setMode(what);
    else if (what === 'terminal') { if (it && CB.crew) CB.crew.openTerminal(it.path); }
    else if (what === 'stop') { if (it && CB.crew) CB.crew.stop(it.path, true); }
  }

  CB.agentFeed = { render, mode: () => mode, setMode, lines: () => (feedEl ? [...feedEl.querySelectorAll('.af-q, .af-line, .af-run > summary')].map(l => l.textContent) : []) };
  // events mark the feed, drawn once a frame (CB.draws, perf r33)
  const view = CB.draws ? CB.draws.surface('agentfeed', () => render()) : { mark: () => render() };
  for (const ev of ['inventory', 'workspace', 'tab', 'crew-activity', 'pane', 'rpanel']) CB.on(ev, view.mark);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  render();
  poll();
})();
