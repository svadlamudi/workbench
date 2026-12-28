'use strict';
// setup.js (SETUP): first launch, the sample workspace and desktop notifications. At boot it asks GET
// /api/setup?probe=0 whether first launch is done (a config with projects or a ledger always is);
// if not, the wizard covers the app (Connect, How it works, Agents, Look & keys, Ready) and its
// finish writes setup_done, ticket_defaults and the ui seed (POST /api/setup/finish), then opens
// Home. "Skip the rest" finishes with the defaults. The palette's Run setup again opens it as
// Setup: on the choices saved, any step a click away, and Cancel (or Esc, or its ✕) closes it with
// nothing saved and the look put back as it was.
// CB.setup.openSample() makes the sample workspace Home's first step offers (POST
// /api/setup/sample, whose writes the server refuses).
(() => {
  const CB = window.CB;
  const SU = () => setuputil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ic = (name, size = 12) => (CB.icon ? CB.icon(name, size) : '');
  const profile = () => (typeof wbprofile !== 'undefined' && wbprofile.isLoaded() ? wbprofile.get() : {});
  const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  let wiz = null, state = null, cur = 0, picks = null, made = {}, pending = false, again = false, before = null, opener = null;

  // ---------------------------------------------------------------- the steps

  const MARK = { ok: '<span class="sw-mark" data-mark="ok">✓</span>', optional: '<span class="sw-mark" data-mark="optional">○</span>', todo: '<span class="sw-mark" data-mark="todo">●</span>' };
  const seg = (name, choices, value, disabled = []) => `<span class="set-seg sw-seg" role="radiogroup" data-pick="${name}">${choices.map(([v, label]) => {
    const on = String(v) === String(value);
    return `<button type="button" class="kd${on ? ' sel' : ''}" role="radio" aria-checked="${on}" data-v="${esc(v)}"${disabled.includes(v) ? ' disabled' : ''}>${esc(label)}</button>`;
  }).join('')}</span>`;
  const row = (name, sub, ctl) => `<div class="set-row sw-row"><div class="set-lbl"><div class="set-name">${esc(name)}</div><div class="set-sub">${esc(sub)}</div></div><div class="set-ctl">${ctl}</div></div>`;

  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');

  // foundRowHTML is a row of what is on this machine, with the one thing to do about it: the command
  // that installs (or signs in) to copy, or the dialog that connects it. Settings › Connections draws
  // the same rows.
  function foundRowHTML(r) {
    const todo = r.cmd ? `<button type="button" class="btn-ghost sw-btn sw-cmd" data-act="copy" data-cmd="${esc(r.cmd)}" title="Copy it, run it in a terminal, then Check again">${ic('copy')}<span>Copy</span><code>${esc(r.cmd)}</code></button>`
      : r.action ? `<button type="button" class="btn-ghost sw-btn" data-act="jira">${esc(r.action)}</button>`
        : r.done ? `<button type="button" class="btn-ghost sw-btn sw-done" disabled title="Nothing to do: it is ${esc(r.done.toLowerCase())}">${esc(r.done)}</button>` : '';
    return `<div class="sw-found" data-id="${esc(r.id)}" data-need="${r.need}">${MARK[r.mark]}<b>${esc(r.name)}</b><em class="sw-need">${r.need}</em><span title="${esc(r.detail)}">${esc(r.detail)}</span>${todo}</div>`;
  }

  // copy puts a command on the clipboard, saying so; where the page may not, it shows the command.
  function copy(cmd) {
    const said = () => toast(`Copied: ${cmd} · run it in a terminal, then Check again`, 6000);
    const shown = () => toast(`Run in a terminal: ${cmd}`, 9000);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(cmd).then(said, shown); else shown();
  }

  // recheck looks again for what is on this machine (GET /api/setup), the button saying it looks meanwhile.
  async function recheck(btn) {
    if (btn) { btn.disabled = true; btn.lastChild.textContent = ' Checking…'; }
    try { state = await api('setup'); picks = SU().picksOf(state, picks); } catch (err) { toast('Check again: ' + err.message, 6000); }
    paint();
    const again = wiz && wiz.querySelector('.sw-recheck');
    if (again) again.focus({ preventScroll: true });
    CB.emit('setup', { probe: true });
  }

  function connectHTML() {
    const rows = SU().connectRows(state, { mac: MAC });
    const folders = SU().folderRows(state);
    const head = SU().connectHeadline(state);
    return `<h1>${esc(head.title)}</h1><p class="sw-lead">${esc(head.lead)}</p>
      <div class="set-cap">On this machine <button type="button" class="btn-ghost sw-btn sw-recheck" data-act="recheck" title="Looks for git, gh and the agents again">${ic('refresh')} Check again</button></div>
      ${rows.map(foundRowHTML).join('')}
      <div class="set-cap">Folders</div>
      ${folders.map(f => row(f.name, f.detail, `${f.plugin ? '<span class="set-src" data-src="plugin" title="the ticket plugin owns this folder">ticket plugin</span>' : ''}<span class="sw-folder" title="${esc(f.full || f.path)}" aria-label="${esc(f.name)}: ${esc(f.full || f.path)}">${esc(SU().midPath(f.path))}</span>`)).join('')}`;
  }

  function howHTML() {
    const p = profile();
    return `<h1>How Workbench works</h1><p class="sw-lead">Each piece of work gets a workspace with its own agent. You step in at the orange steps; the rest runs on its own.</p>
      <div class="set-cap">A ticket, start to merge</div>
      <div class="sw-stages">${SU().STAGES.map(s => `<div class="sw-stage" data-actor="${s.actor}"><b>${s.n}. ${esc(s.name)}</b><span>${esc(s.text)}</span></div>`).join('')}</div>
      <div class="sw-legend"><span data-actor="you">you act</span><span data-actor="agent">the agent works</span></div>
      <div class="sw-how"><dl class="sw-gloss">${SU().glossary(p, picks.passes).map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>
      <div class="sw-reach"><b>What reaches your team, and when</b><p>${esc(SU().reachText(p))}</p><p><b>Stop any time:</b> Pause in the workspace header, Stop in the agent pane.</p></div></div>`;
  }

  function agentsHTML() {
    const codex = !!(state && state.probe && state.probe.codex && state.probe.codex.found);
    const card = (id, name, text, extra, on, off) => `<button type="button" class="set-card sw-agent${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-pick="agent" data-v="${id}"${off ? ' disabled' : ''}><span class="set-card-head"><span class="set-radio"></span><b>${esc(name)}</b>${extra}</span><span class="set-card-text">${esc(text)}</span></button>`;
    const env = SU().devEnvName(profile());
    return `<h1>Your agent</h1><p class="sw-lead">The defaults suit most tickets; any workspace can change them when you start it.</p>
      <div class="set-cap">Agent</div>
      <div class="set-cards2" role="radiogroup">${card('claude', 'Claude Code', 'Researches, plans, writes code and tests, runs QA, fixes review rounds.', '<em>default</em>', picks.agent === 'claude', false)}
      ${card('codex', 'Codex', codex ? 'The Agent pane and new terminals start Codex.' : 'Not installed. Add it later from Settings › Agents.', '', picks.agent === 'codex', !codex)}</div>
      ${row('Planning depth', 'Low: a short plan in ~2 min · High: reads more and asks the key decisions up front (~10 min)', seg('plan', SU().PLANS, picks.plan))}
      ${row('Where QA tests', env ? `Own sandbox: a private copy of the product per ticket · ${env}: the team's shared dev env, one QA at a time` : 'Own sandbox: a private copy of the product per ticket', seg('qaEnv', SU().qaChoices(profile()), picks.qaEnv))}
      ${row('Agent permissions', 'Auto: edits, builds and runs tests in the workspace without asking; asks before anything leaves your machine', seg('permission', SU().PERMISSIONS, picks.permission))}
      ${row('Automatic review passes', 'the agent reviews its own work up to this many times, then hands off to you', seg('passes', SU().PASSES.map(n => [n, String(n)]), picks.passes))}
      <div class="set-cap">When something needs you</div>
      ${row('Desktop notification', 'Only for questions, approvals and failures, never for progress.', `<button type="button" class="set-toggle" role="switch" aria-checked="${picks.notify}" data-pick="notify" data-v="${!picks.notify}" aria-label="Desktop notification"><i></i></button>`)}`;
  }

  function lookHTML() {
    const text = { 'material-darker': 'Neutral greys, easy on long days.', 'new-ui-dark': 'Cooler blue-greys, like the newer JetBrains look.' };
    return `<h1>Look and keys</h1><p class="sw-lead">Pick a theme and the keys your fingers already know. Colours keep one meaning in every theme, so there is no accent to pick.</p>
      <div class="set-cards2" role="radiogroup">${themes.LIST.map(t => `<button type="button" class="set-card${picks.theme === t.id ? ' on' : ''}" role="radio" aria-checked="${picks.theme === t.id}" data-pick="theme" data-v="${t.id}"><span class="set-preview" data-theme-preview="${t.id}"><i></i><i></i><i></i><b></b></span><span class="set-card-head"><span class="set-radio"></span><b>${esc(t.name)}</b>${t.id === themes.DEFAULT ? '<em>default</em>' : ''}</span><span class="set-card-text">${esc(text[t.id] || '')}</span></button>`).join('')}</div>
      ${row('Density', 'Comfortable fits most screens; Compact shows more rows.', seg('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], picks.density))}
      ${row('Text size', `the whole interface; ${MAC ? '⌘+ and ⌘−' : 'Ctrl++ and Ctrl+−'} change it any time, ${MAC ? '⌘0' : 'Ctrl+0'} goes back to 13`, seg('textSize', SU().TEXT_SIZES.map(n => [n, String(n)]), picks.textSize))}
      <div class="set-cap">Keyboard</div>
      <div class="set-cards2" role="radiogroup" aria-label="Keys"><button type="button" class="set-card on" role="radio" aria-checked="true" disabled><span class="set-card-head"><span class="set-radio"></span><b>JetBrains keys</b><em>default</em></span><span class="set-card-text">⌘B go to declaration, ⌥F7 usages, ⌘E recent files, F7 next change</span></button>
      <button type="button" class="set-card" role="radio" aria-checked="false" disabled title="VS Code keys come later"><span class="set-card-head"><span class="set-radio"></span><b>VS Code keys</b><em>later</em></span><span class="set-card-text">F12 go to definition, ⇧F12 references, ⌘P files, F8 next problem</span></button></div>
      <p class="sw-note">Layout starts with the defaults: the workspace rail on the left, panes in fixed places. Change it in Settings › Layout once you’ve used a workspace.</p>`;
  }

  function readyHTML() {
    const head = SU().readyHeadline(state);
    return `<h1>${esc(head.title)}</h1><p class="sw-lead">${esc(head.lead)}</p>
      ${SU().summary(picks, state, profile()).map(r => `<div class="sw-found" data-id="${r.id}">${MARK[r.mark]}<b>${esc(r.name)}</b><span>${esc(r.detail)}</span></div>`).join('')}
      <div class="set-cap">Four places to know</div>
      <div class="sw-places">${SU().PLACES.map(p => `<div class="sw-place"><b>${esc(p.name)}</b><span>${esc(p.text)}</span></div>`).join('')}</div>`;
  }

  const BODIES = [connectHTML, howHTML, agentsHTML, lookHTML, readyHTML];

  function paint() {
    if (!wiz) return;
    const last = cur === SU().STEPS.length - 1;
    wiz.querySelector('.sw-step-n').textContent = `Step ${cur + 1} of ${SU().STEPS.length}`;
    wiz.querySelector('.sw-steps').innerHTML = SU().STEPS.map((s, i) => {
      const st = SU().stepState(i, cur);
      return `<button type="button" class="sw-stepbtn" data-step="${i}" data-st="${st}"${i > cur && !again ? ' disabled' : ''}>${st === 'done' ? '<span class="sw-n sw-ok">✓</span>' : `<span class="sw-n">${i + 1}</span>`}${esc(s.name)}</button>`;
    }).join('');
    wiz.querySelector('.sw-body').innerHTML = BODIES[cur]();
    // Skip and Back keep their places at the last and first steps, off (w127b); Setup again has no Skip
    wiz.querySelector('.sw-skipbox').hidden = again;
    const skip = wiz.querySelector('.sw-skip');
    skip.disabled = last;
    skip.title = last ? 'This is the last step' : 'Saves the defaults and opens Home';
    wiz.querySelector('.sw-skipline').textContent = SU().skipLine(picks);
    const back = wiz.querySelector('.sw-back');
    back.disabled = cur === 0;
    back.title = cur === 0 ? 'This is the first step' : '';
    const next = wiz.querySelector('.sw-next');
    next.textContent = last ? (again ? 'Save' : 'Save and open Home') : 'Continue';
    next.title = last ? (again ? 'Saves these as your defaults' : 'Saves these as your defaults and opens Home') : '';
    wiz.dataset.step = SU().STEPS[cur].id;
  }

  function pick(el) {
    const host = el.closest('[data-pick]');
    const name = host.dataset.pick;
    const raw = el.dataset.v;
    const v = ['passes', 'textSize'].includes(name) ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw;
    picks = { ...picks, [name]: v };
    made = { ...made, [name]: v };
    if (name === 'theme') CB.theme.set(v);
    if (name === 'density' || name === 'textSize') CB.prefs.set(name === 'density' ? 'ui.density' : 'ui.textSize', v);
    paint();
  }

  async function finish(withPicks) {
    const body = SU().finishBody(withPicks);
    try { await api('setup/finish', {}, json(body)); } catch (err) { CB.notify.fail({ text: 'Could not save your defaults: ' + err.message }); return false; }
    toast('Your defaults are saved. Settings changes them any time.', 4000);
    for (const [k, v] of Object.entries(SU().prefsOf({ ...SU().DEFAULTS, ...withPicks }))) CB.prefs.set(k, v);
    CB.theme.set(withPicks.theme || SU().DEFAULTS.theme);
    if (withPicks.notify && typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    const reopened = again;
    close();
    if (reopened) { toast('Setup saved'); CB.emit('setup', { done: true }); return true; }
    for (const m of document.querySelectorAll('body > .modal')) if (/Add project/.test((m.querySelector('h2') || {}).textContent || '')) m.remove();
    if (!document.querySelector('body > .modal')) { const back = document.getElementById('modalBack'); if (back) { back.classList.add('hidden'); back.onclick = null; } }
    if (CB.shell && CB.shell.tabs) CB.shell.tabs.show('home', 'setup');
    CB.emit('setup', { done: true });
    return true;
  }

  function close() {
    document.removeEventListener('keydown', escAgain, true);
    if (wiz) wiz.remove();
    wiz = null;
    pending = false;
    again = false;
    before = null;
    document.documentElement.classList.remove('setup-on');
    // Setup opened again gives the keyboard back to what opened it (Settings' Run setup again)
    const back = opener;
    opener = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
  }

  // escAgain is Esc on Setup opened again, wherever the keyboard is (a page behind may take it as it
  // draws): it cancels, but in a dialog over the wizard (Connect Jira, Help), whose own Esc closes it.
  function escAgain(e) {
    if (e.key !== 'Escape' || e.isComposing || !wiz || !again) return;
    const over = e.target && e.target.closest ? e.target.closest('[role="dialog"], .modal') : null;
    if (over && over !== wiz) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }

  // cancel closes Setup opened again with nothing saved: the theme, density and text size it showed
  // as they were picked go back to what they were.
  function cancel() {
    if (!wiz || !again) return false;
    if (before) {
      if (CB.theme.current() !== before.theme) CB.theme.set(before.theme);
      for (const [k, v] of Object.entries(before.prefs)) if (CB.prefs.get(k) !== v) CB.prefs.set(k, v);
    }
    close();
    return true;
  }

  // jiraForm is Connect Jira, a dialog of the one modal system (CB.modal): site, email and API token,
  // checked with Jira before the token goes to the Keychain. It shows over the wizard too.
  function jiraForm() {
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal sj-dialog';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = `<div class="form"><h2>Connect Jira</h2>
      <p class="wm-ct">Lets Start move the issue on your board. Reading tickets still needs the Jira CLI if your team uses one.</p>
      <label for="sjSite">Site</label><input id="sjSite" class="sj-site" placeholder="example.atlassian.net" spellcheck="false" autocomplete="off">
      <label for="sjEmail">Email</label><input id="sjEmail" class="sj-email" placeholder="you@example.com" spellcheck="false" autocomplete="off">
      <label for="sjToken">API token</label><input id="sjToken" class="sj-token" type="password" placeholder="from id.atlassian.com › Security" autocomplete="off">
      <p class="wm-ct sj-note">The token is checked with your site, then kept in the Keychain (workbench-jira). config.json keeps only the site and email.</p>
      <div class="err" role="alert"></div>
      <div class="row-btns"><button type="button" class="btn cancel sj-cancel">Cancel</button><button type="button" class="btn primary sj-ok">Check and connect</button></div></div>`;
    let dressed = null;
    const done = () => {
      if (!m.isConnected) return;
      if (dressed) dressed.release();
      m.remove();
      if (back && !document.querySelector('body > .modal')) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
    };
    m.querySelector('.sj-cancel').onclick = done;
    m.querySelector('.sj-ok').onclick = async () => {
      const err = m.querySelector('.err'), ok = m.querySelector('.sj-ok');
      ok.disabled = true; err.textContent = 'Checking with Jira…';
      try {
        const r = await api('setup/jira', {}, json({ site: m.querySelector('.sj-site').value, email: m.querySelector('.sj-email').value, token: m.querySelector('.sj-token').value }));
        state = { ...state, jira: { connected: true, site: r.site } };
        toast(`Jira connected${r.name ? ' as ' + r.name : ''}`);
        done();
        paint();
        CB.emit('setup', { jira: true });
      } catch (e) { err.textContent = e.message; ok.disabled = false; }
    };
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } else e.stopPropagation(); });
    document.body.appendChild(m);
    if (back) { back.classList.remove('hidden'); back.onclick = done; }
    if (CB.modal) dressed = CB.modal.adopt(m, { size: 'm', icon: 'link', sub: 'Start from a ticket of your board', action: '.sj-ok', cancel: '.sj-cancel', close: done });
    m.querySelector('.sj-site').focus();
    return m;
  }

  async function open(known, opts = {}) {
    if (wiz) return wiz;
    pending = true;
    again = !!opts.again;
    opener = again ? document.activeElement : null;
    state = known || null;
    made = again ? SU().savedPicks(k => CB.prefs.get(k), CB.theme.current()) : { theme: CB.theme.current() };
    before = again ? { theme: CB.theme.current(), prefs: { 'ui.density': CB.prefs.get('ui.density'), 'ui.textSize': CB.prefs.get('ui.textSize') } } : null;
    picks = SU().picksOf(state, made);
    cur = 0;
    wiz = document.createElement('div');
    wiz.id = 'setupWiz';
    wiz.setAttribute('role', 'dialog');
    wiz.setAttribute('aria-modal', 'true');
    wiz.setAttribute('aria-label', again ? 'Workbench setup' : 'Workbench first launch');
    wiz.setAttribute('data-own-keys', '');
    wiz.innerHTML = `<div class="sw-top"><span class="sw-logo">${anvilutil.markHTML()}</span><b>Workbench</b><span class="sw-dim">· ${again ? 'setup' : 'first launch'}</span><span class="sw-step-n"></span>${again ? `<button type="button" class="sw-x" title="Close without saving (Esc)" aria-label="Close without saving">${ic('x', 16)}</button>` : ''}</div>
      <div class="sw-mid"><aside class="sw-aside"><nav class="sw-steps"></nav><p class="sw-aside-note">Everything here is in Settings (the gear) later. Nothing is final.</p></aside>
      <div class="sw-content"><div class="sw-body"></div>
      <div class="sw-bar">${again ? '<button type="button" class="btn-ghost sw-cancel" title="Closes Setup; nothing is saved (Esc)">Cancel</button>' : ''}<span class="sw-skipbox"><button type="button" class="btn-ghost sw-skip" title="Saves the defaults and opens Home">Skip the rest: use the defaults</button><span class="sw-skipline"></span></span>
      <button type="button" class="btn-ghost sw-back">Back</button><button type="button" class="bp sw-next">Continue</button></div></div></div>
      <div class="sw-status"><span>Workbench</span><button type="button" class="sw-help" title="Help: shortcuts, colours, where things live" aria-label="Help">${ic('help', 16)}</button></div>`;
    document.body.appendChild(wiz);
    document.documentElement.classList.add('setup-on');
    if (CB.motion) CB.motion.enter(wiz, { grow: false, dy: -6 });
    wiz.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.classList.contains('sw-next')) { if (cur === SU().STEPS.length - 1) finish(picks); else { cur++; paint(); } return; }
      if (b.classList.contains('sw-back')) { cur = Math.max(0, cur - 1); paint(); return; }
      if (b.classList.contains('sw-skip')) { finish(picks); return; }
      if (b.classList.contains('sw-cancel') || b.classList.contains('sw-x')) { cancel(); return; }
      if (b.classList.contains('sw-help')) { if (CB.helpOverlay) CB.helpOverlay.open(); return; }
      if (b.dataset.step != null) { cur = +b.dataset.step; paint(); return; }
      if (b.dataset.act === 'jira') { jiraForm(); return; }
      if (b.dataset.act === 'copy') { copy(b.dataset.cmd); return; }
      if (b.dataset.act === 'recheck') { recheck(b); return; }
      if (b.closest('[data-pick]') && b.dataset.v != null) pick(b);
    });
    wiz.addEventListener('keydown', e => e.stopPropagation());
    if (again) document.addEventListener('keydown', escAgain, true);
    paint();
    if (!state || !state.probe) {
      try { state = await api('setup'); } catch { state = state || {}; }
      picks = SU().picksOf(state, made);
      paint();
    }
    if (wiz) wiz.querySelector('.sw-next').focus();
    return wiz;
  }

  // openSample makes the sample ticket workspace and opens it (Home's first step offers it).
  async function openSample(btn) {
    if (btn) btn.disabled = true;
    try {
      const r = await api('setup/sample', {}, { method: 'POST' });
      await api('projects', {}, json({ path: r.path, name: r.key + ' sample' }));
      await loadProjects();
      const pr = S.projects.find(x => x.path === r.path);
      if (CB.ws && CB.ws.open) CB.ws.open(r.path); else if (pr) switchProject(pr.id);
    } catch (err) { toast('Sample: ' + err.message, 8000); }
    if (btn) btn.disabled = false;
  }

  // ---------------------------------------------------------------- desktop notifications

  let seenAsks = null;
  CB.on('inventory', () => {
    if (!CB.inventory) return;
    const now = CB.inventory.asks();
    const fresh = seenAsks ? SU().newAsks(seenAsks, now) : [];
    seenAsks = now.map(a => a.id);
    if (!fresh.length || !CB.prefs.get('notify.desktop', true) || typeof Notification === 'undefined' || Notification.permission !== 'granted' || !document.hidden) return;
    const a = fresh[0];
    try {
      const n = new Notification(fresh.length > 1 ? `${fresh.length} things need you` : (a.key ? a.key + ': ' : '') + (a.title || 'needs you'), { body: a.context || a.detail || '', tag: 'workbench-ask' });
      n.onclick = () => { window.focus(); if (a.workspace && CB.inventory.activate) CB.inventory.activate(a.workspace); else CB.shell.tabs.show('home'); };
    } catch { /* not allowed here */ }
  });

  // ---------------------------------------------------------------- boot

  // seedPrefs copies config.json's ui seed into a browser that keeps none of those prefs.
  function seedPrefs(ui) {
    if (!ui || typeof ui !== 'object') return;
    for (const [k, v] of Object.entries(ui)) {
      if (k === 'theme') { if (localStorage.getItem('cb.theme') == null) CB.theme.set(v); continue; }
      if (localStorage.getItem('cb.' + k) == null) CB.prefs.set(k, v);
    }
  }

  async function check() {
    let st;
    try {
      const res = await fetch('/api/setup?probe=0');
      if (!res.ok) return;
      st = await res.json();
    } catch { return; }
    seedPrefs(st.ui);
    if (!st.done) open(st);
  }
  addEventListener('DOMContentLoaded', check);

  if (CB.palette && CB.palette.register) CB.palette.register({
    id: 'setup.again', title: 'Run setup again', subtitle: 'Connections, agent defaults, look and keys: on what you saved, Esc to cancel', icon: 'settings', effect: 'dialog', keywords: ['first launch', 'wizard', 'onboarding', 'jira', 'connect'],
    run: () => open(null, { again: true }),
  });

  CB.setup = { open, close, cancel, finish, openSample, jiraForm, foundRowHTML, copy, mac: MAC, isOpen: () => !!wiz, get pending() { return pending; } };
})();
