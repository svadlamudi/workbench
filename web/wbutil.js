'use strict';
// wbutil.js: pure helpers of the workspace strip and the Changes view (workspaces.js, changes.js),
// and of the terminal (terminal.js): what it remembers per workspace, its Clear History key; and
// overflows, the one test of words cut by a fraction of a pixel. No app.js state and no DOM but the
// element it is handed, so the node tests load it; the browser sees it as the global wbutil.

const wbutil = (() => {
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  // stackutil.js loads first in the page; a page without it knows no stacks
  const ST = typeof stackutil !== 'undefined' ? stackutil : typeof require === 'function' ? require('./stackutil.js') : null;
  const stackPath = p => (ST ? ST.parseStackPath(p) : null);
  const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  // A no-ticket item's key, nt-<slug>, stays lowercase (dashutil.isNoTicketKey): upper case would
  // make nt-2026 the Jira key NT-2026. Its sessions, <key>-<n> with n of up to six digits, have to be
  // tmux session names.
  const NT_KEY = /^nt-[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const isNoTicketKey = k => typeof k === 'string' && k.length <= 57 && NT_KEY.test(k);
  const isKey = k => typeof k === 'string' && (KEY.test(k) || isNoTicketKey(k));
  const base = p => p.slice(p.lastIndexOf('/') + 1);
  const dir = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
  const list = v => Array.isArray(v) ? v : [];

  // ---- workspace tabs

  // ticketKey takes the ticket key out of a no-ticket item's key, kept as it is, or out of a bare key
  // or a Jira link (…/browse/KEY or …?selectedIssue=KEY), uppercased; '' when there is none.
  function ticketKey(s) {
    const t = String(s == null ? '' : s).trim();
    if (isNoTicketKey(t)) return t;
    const m = /(?:\/browse\/|[?&]selectedIssue=)([A-Za-z][A-Za-z0-9]+-[0-9]+)(?![A-Za-z0-9-])/.exec(t) || /^([A-Za-z][A-Za-z0-9]+-[0-9]+)$/.exec(t);
    return m ? m[1].toUpperCase() : '';
  }

  // ownKey is the ticket key a directory itself is named after, a group of a stack aside.
  const ownKey = path => { const p = String(path || ''), b = base(p); return isKey(b) && !stackPath(p) ? b : ''; };

  // spaceKey is the ticket key a workspace directory is named after (<spaces_dir>/PROJ-123,
  // <spaces_dir>/nt-fix-login-copy), a group of a ticket's stack (<spaces_dir>/PROJ-123-stack/G4) its
  // ticket's, or ''.
  function spaceKey(path) {
    const st = stackPath(String(path || '').replace(/(.)\/+$/, '$1'));
    if (st) return st.group && !st.rest ? st.key : '';
    return ownKey(path);
  }

  // spacePath guesses where a ticket's workspace goes: where the dashboard says, an existing project
  // named after the ticket, else next to another ticket workspace; '' when nothing tells.
  function spacePath(key, data, projects) {
    const t = list(data && data.tickets).find(x => x && x.key === key);
    if (t && t.space && t.space.path) return t.space.path;
    const spaces = list(data && data.spaces).filter(Boolean);
    const sp = spaces.find(x => x.key === key && x.path);
    if (sp) return sp.path;
    const paths = [...spaces.map(x => x.path), ...list(projects).map(p => p.path)].filter(Boolean);
    const same = paths.find(p => base(p) === key && !stackPath(p));
    if (same) return same;
    const sibling = paths.find(p => ownKey(p));
    return sibling ? dir(sibling) + '/' + key : '';
  }

  // A stack group's folder name, as a tab keeps the group it shows (stack).
  const isGroup = g => typeof g === 'string' && g !== '' && g !== '.' && g !== '..' && !g.includes('/');

  // cleanTabs drops malformed and repeated entries from a stored tab list ([{path, key?, stack?}]).
  function cleanTabs(stored) {
    const seen = new Set(), out = [];
    for (const t of list(stored)) {
      if (!t || typeof t.path !== 'string' || !t.path.startsWith('/') || seen.has(t.path)) continue;
      seen.add(t.path);
      const c = isKey(t.key) ? { path: t.path, key: t.key } : { path: t.path };
      if (isGroup(t.stack)) c.stack = t.stack;
      out.push(c);
    }
    return out;
  }

  // stackGroups are the projects of a ticket space's stack groups (their stack.parent is parent),
  // in the groups' natural order.
  function stackGroups(projects, parent) {
    const gs = list(projects).filter(p => p && p.stack && p.stack.parent === parent && isGroup(p.stack.group));
    return ST ? gs.sort((a, b) => ST.naturalCompare(a.stack.group, b.stack.group)) : gs;
  }

  // stackHome is the tab a path belongs in when it is part of a stack: a group's project (its stack
  // field), or a path in it that is no project of its own (a repo of the group), goes in its ticket's
  // space's tab, showing that group; the stack's own folder, <spaces>/<KEY>-stack, in the space's tab
  // showing the space, while that space is a project. {parent, group}, null for any other path.
  function stackHome(path, projects) {
    const isStack = x => !!x && !!x.stack && typeof x.stack.parent === 'string' && x.stack.parent.startsWith('/') && isGroup(x.stack.group);
    const ps = list(projects).filter(Boolean), dir = String(path || '');
    const p = ps.find(x => x.path === dir) || ps.find(x => isStack(x) && dir.startsWith(x.path + '/'));
    if (isStack(p)) return { parent: p.stack.parent, group: p.stack.group };
    if (p) return null;
    const st = stackPath(dir);
    if (st && !st.group && ps.some(x => x.path === st.parent)) return { parent: st.parent, group: '' };
    return null;
  }

  // foldStacks moves the tabs of a stack (stackHome) into their ticket space's tab, which takes the
  // place of the first of them unless it is open already; the group of the last one moved is what
  // that tab shows. Group projects are never tabs of their own.
  function foldStacks(open, projects) {
    const out = [];
    for (const t of list(open)) {
      const home = stackHome(t.path, projects);
      if (!home) {
        const was = out.find(x => x.path === t.path);
        if (!was) out.push({ ...t });
        continue;
      }
      let parent = out.find(x => x.path === home.parent);
      if (!parent) {
        const later = list(open).find(x => x.path === home.parent);
        parent = later ? { ...later } : { path: home.parent };
        out.push(parent);
      }
      if (home.group) parent.stack = home.group; else delete parent.stack;
    }
    return out;
  }

  // reconcileTabs matches the open tabs ([{path, key?, stack?}], in strip order) with the project
  // list. A tab is 'open' when a project has its path, else 'pending' when it waits for a ticket
  // session to create its workspace (key set; pendingState tells on what, or that nothing will once
  // its ticket finished), else 'gone'. An open tab of a ticket's space showing a group of its stack
  // has stack (the group), spid and spath (the group's project and folder); a group no project has
  // any more leaves stack ''.
  function reconcileTabs(open, projects) {
    const byPath = new Map(list(projects).filter(Boolean).map(p => [p.path, p]));
    return open.map(t => {
      const p = byPath.get(t.path);
      if (p) {
        const g = t.stack ? stackGroups(projects, t.path).find(x => x.stack.group === t.stack) : null;
        return { path: t.path, pid: p.id, name: p.name, key: spaceKey(t.path), state: 'open', stack: g ? t.stack : '', spid: g ? g.id : null, spath: g ? g.path : '' };
      }
      const key = t.key || spaceKey(t.path);
      return { path: t.path, pid: null, name: key || base(t.path), key, state: t.key ? 'pending' : 'gone', stack: '', spid: null, spath: '' };
    });
  }

  // storedTabs is what of the reconciled tabs survives a reload: the paths, plus the ticket key of a
  // pending one (an open tab drops it, so its workspace vanishing later makes it 'gone') and the
  // stack group an open one shows.
  const storedTabs = tabs => tabs.map(t => (t.state === 'pending' ? { path: t.path, key: t.key } : t.state === 'open' && t.stack ? { path: t.path, stack: t.stack } : { path: t.path }));

  // storedShown cleans the stored highlighted tab (ws.active): the dashboard's id or a workspace
  // path, else null.
  const storedShown = (v, dash) => (v === dash || (typeof v === 'string' && v.startsWith('/')) ? v : null);

  // keyLabel is the one way a shortcut is written, whatever prints it (menus, tooltips, the palette,
  // the empty editor's list). spec is 'Mod+Alt+K' (Mod: Cmd on macOS, Ctrl elsewhere; Ctrl is the
  // Control key; ' / ' separates alternatives, a space the keys of a chord). On macOS it is key
  // glyphs in one order, ⌃ ⌥ ⇧ ⌘ then the key ("⌃⌥N", "⇧⌘P", "⌃Click"); elsewhere Ctrl+Alt+Shift+key.
  const KEY_GLYPH = { Left: '←', Right: '→', Up: '↑', Down: '↓', Backslash: '\\', Escape: 'Esc' };
  const KEY_MAC = { ...KEY_GLYPH, Enter: '↵', Tab: '⇥', Escape: 'Esc', Backspace: '⌫' };
  const MOD_NAMES = ['Ctrl', 'Control', 'Alt', 'Option', 'Shift', 'Mod', 'Cmd', 'Meta'];
  function keyLabel(spec, mac) {
    const one = chord => {
      const parts = chord.split('+'), key = parts.length > 1 && parts[parts.length - 1] === '' ? '+' : parts.pop();
      const mods = parts.filter(Boolean), has = (...names) => names.some(n => mods.includes(n));
      if (mods.some(m => !MOD_NAMES.includes(m))) return chord;
      if (mac) return (has('Ctrl', 'Control') ? '⌃' : '') + (has('Alt', 'Option') ? '⌥' : '') + (has('Shift') ? '⇧' : '') + (has('Mod', 'Cmd', 'Meta') ? '⌘' : '') + (KEY_MAC[key] || key);
      return [...(has('Ctrl', 'Control', 'Mod') ? ['Ctrl'] : []), ...(has('Alt', 'Option') ? ['Alt'] : []), ...(has('Shift') ? ['Shift'] : []), ...(has('Cmd', 'Meta') ? ['Meta'] : []), KEY_GLYPH[key] || key].join('+');
    };
    return str(spec).split(' / ').map(alt => alt.split(' ').map(k => (k ? one(k) : k)).join(' ')).join(' / ');
  }

  // ariaKeys is a shortcut as aria-keyshortcuts takes it, for a screen reader to say what keyLabel
  // shows: each alternative of spec as modifiers then the key, by KeyboardEvent names (Mod: Meta on
  // macOS, Control elsewhere), the alternatives space-separated; '' for one of several keys in turn.
  const ARIA_MODS = { Ctrl: 'Control', Control: 'Control', Alt: 'Alt', Option: 'Alt', Shift: 'Shift', Cmd: 'Meta', Meta: 'Meta' };
  const ARIA_KEYS = { Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight', Esc: 'Escape' };
  function ariaKeys(spec, mac) {
    const one = chord => {
      if (!chord || chord.includes(' ')) return '';
      const parts = chord.split('+'), key = parts.length > 1 && parts[parts.length - 1] === '' ? 'Plus' : parts.pop();
      const mods = parts.filter(Boolean).map(m => (m === 'Mod' ? (mac ? 'Meta' : 'Control') : ARIA_MODS[m]));
      return mods.includes(undefined) ? '' : [...new Set(mods), ARIA_KEYS[key] || key].join('+');
    };
    return str(spec).split(' / ').map(one).filter(Boolean).join(' ');
  }

  // keyTip rewrites the shortcuts a tooltip names in brackets, "Find (Ctrl+Shift+F)", the one way
  // keyLabel writes them. Brackets that hold anything but shortcuts stay as they are.
  const ON_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
  const CHORD = /^(?:(?:Ctrl|Alt|Shift|Mod|Cmd)\+)+\S+$/;
  function keyTip(text, mac = ON_MAC) {
    return str(text).replace(/\(([^()]+)\)/g, (all, inner) => {
      const parts = inner.replace(/⌘(?=\S)/g, 'Mod+').split(', ');
      const chords = parts.flatMap(part => part.split(' / '));
      return chords.every(c => CHORD.test(c) || /^F\d+$/.test(c)) && chords.some(c => CHORD.test(c)) ? `(${parts.map(part => keyLabel(part, mac)).join(', ')})` : all;
    });
  }

  // keyText rewrites every shortcut a sentence or a Help key cell names, wherever it stands
  // ("Alt+W / middle-click a tab", "also Ctrl+Alt+← outside editors"), the one way keyLabel writes them.
  const CHORD_IN_TEXT = /(?:(?:Ctrl|Alt|Shift|Mod|Cmd|Option)\+)+(?:F\d{1,2}|[A-Za-z]+|[0-9]|[←→↑↓[\]\\+\-=,.])/g;
  const keyText = (text, mac = ON_MAC) => str(text).replace(CHORD_IN_TEXT, chord => keyLabel(chord, mac));

  // signInPath is where the page goes when the server no longer knows its session: the sign-in page,
  // told that the session ended (it says so) and carrying the deep link, so signing in returns there.
  const signInPath = hash => '/login.html?signedout=1' + str(hash);

  // addMenuItems name the items of the strip's + menu, in order, 'sep' between groups, Settings… last: a PR's
  // workspace and a review workspace only while GitHub is on, which fetches the pull requests.
  const addMenuItems = () => ['workspace', 'main', ...(P.feature('github') ? ['pr', 'review'] : []), 'sep', 'ticket', 'terminal', 'sep', 'settings'];

  // NEW_ITEMS are the shell's New menu's rows (FS03), in order, 'sep' before the plain ones:
  // {id, label, sub (its description, on the row's second line), key, icon (CB.icon's name)}. An
  // ellipsis ends a label only where a dialog follows; a submenu's row has its chevron instead.
  const NEW_ITEMS = [
    { id: 'ticket', label: 'New ticket workspace…', sub: 'from a Jira ticket', key: 'Ctrl+Alt+N', icon: 'ticket' },
    { id: 'noticket', label: 'Without a ticket…', sub: 'describe a change; full flow to PRs', icon: 'branch' },
    { id: 'scratch', label: 'Scratch space…', sub: 'a workspace with no flow or PR', icon: 'sandbox' },
    { id: 'ask', label: 'Ask about the code', sub: 'read-only, on main or a PR', icon: 'comment' },
    { id: 'review', label: 'Review PRs…', sub: 'paste links', icon: 'pr' },
    { id: 'bring', label: 'Bring in a running session', sub: 'an agent session started outside Workbench', icon: 'bot' },
    'sep',
    { id: 'workspace', label: 'Open workspace', sub: '', icon: 'layers' },
    { id: 'terminal', label: 'New terminal', sub: '', icon: 'terminal' },
    { id: 'folder', label: 'Add project folder…', sub: '', icon: 'folder' },
  ];

  // newMenuItems are the New menu's rows with why each is off ({off}: '' when on), worded to stand
  // where the row's sub text does: Without a ticket needs the ticket tool, Bring in a running
  // session a claude running outside a workspace, Review PRs GitHub.
  function newMenuItems({ outside = 0 } = {}) {
    const off = {
      noticket: P.feature('ticketTool') ? '' : 'off: needs the ticket plugin',
      bring: outside > 0 ? '' : 'off: no claude runs outside a workspace',
      review: P.feature('github') ? '' : 'off: turn GitHub on in Settings',
    };
    return NEW_ITEMS.map(it => (it === 'sep' ? 'sep' : { ...it, off: off[it.id] || '' }));
  }

  // newTicketTitle is the + menu's New Ticket Session… tooltip: for a Jira ticket, and for work with no
  // ticket while a ticket tool keeps the no-ticket items.
  const newTicketTitle = () => `Start Claude Code on ${P.opLabel('ticket')} for a Jira ticket${P.feature('ticketTool') ? ', or for work with no ticket' : ''}`;

  // ---- the terminal shown last in each workspace (terminal.js keeps it as term.active) and beside
  // the board (term.board)

  const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/; // a tmux session name as the server takes it
  const SHOWN_MAX = 100; // workspaces remembered

  // shownTerms cleans the stored map of workspace path → session shown last: absolute paths and
  // session names only, the SHOWN_MAX remembered last.
  function shownTerms(stored) {
    const out = {};
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return out;
    const good = Object.entries(stored).filter(([p, n]) => p.startsWith('/') && typeof n === 'string' && SESSION_NAME.test(n));
    for (const [p, n] of good.slice(-SHOWN_MAX)) out[p] = n;
    return out;
  }

  // rememberShown records the session shown in a workspace as the latest entry.
  function rememberShown(shown, path, name) {
    const out = { ...shown };
    delete out[path];
    out[path] = name;
    return shownTerms(out);
  }

  // boardTerm cleans the stored workspace whose terminal showed beside the board (term.board): an
  // absolute path, else null.
  const boardTerm = v => (typeof v === 'string' && v.startsWith('/') ? v : null);

  // closedTerms cleans the stored map of workspace path → the sessions whose tab was closed and that
  // wait in the + menu's Reopen list: absolute paths and session names only, the SHOWN_MAX
  // workspaces written last.
  function closedTerms(stored) {
    const out = {};
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return out;
    const good = Object.entries(stored).filter(([p]) => p.startsWith('/'))
      .map(([p, ns]) => [p, [...new Set(Array.isArray(ns) ? ns.filter(n => typeof n === 'string' && SESSION_NAME.test(n)) : [])]]).filter(([, ns]) => ns.length);
    for (const [p, ns] of good.slice(-SHOWN_MAX)) out[p] = ns;
    return out;
  }

  // keepClosed records the sessions whose tab is closed in a workspace as its latest entry; none
  // drops it.
  function keepClosed(closed, path, names) {
    const out = { ...closed };
    delete out[path];
    if (names.length) out[path] = [...names];
    return closedTerms(out);
  }

  // insertTab adds a tab after the one at path after (at the end when there is none); a path that is
  // open already stays where it is.
  function insertTab(open, tab, after) {
    if (open.some(t => t.path === tab.path)) return open;
    const i = open.findIndex(t => t.path === after);
    const res = [...open];
    res.splice(i < 0 ? res.length : i + 1, 0, tab);
    return res;
  }

  // neighbour is the tab to show when the one at path closes: the next one, else the previous one.
  function neighbour(paths, path) {
    const i = paths.indexOf(path);
    return i < 0 ? null : paths[i + 1] || paths[i - 1] || null;
  }

  // placeTab moves the tab at path to index among the other tabs (dragging it there).
  function placeTab(open, path, index) {
    const t = open.find(x => x.path === path);
    if (!t) return open;
    const rest = open.filter(x => x !== t);
    rest.splice(Math.max(0, Math.min(rest.length, index)), 0, t);
    return rest;
  }

  // cycle steps through ids by dir (1 or -1), wrapping around; from an unknown id it starts at an end.
  function cycle(ids, current, dir) {
    if (!ids.length) return null;
    const i = ids.indexOf(current);
    if (i < 0) return ids[dir > 0 ? 0 : ids.length - 1];
    return ids[(i + dir + ids.length) % ids.length];
  }

  // overflow tells whether a horizontally scrolling strip hides content, and on which side.
  function overflow(scrollLeft, clientWidth, scrollWidth) {
    const over = scrollWidth > clientWidth + 1;
    return { over, left: over && scrollLeft > 1, right: over && scrollLeft + clientWidth < scrollWidth - 1 };
  }

  // overflowTab is the Tab groups row's last tab, standing for the tabs the strip hides (tabs: [{left,
  // right, asks}], within the strip's [left, right]): "+N", badged with the asks waiting behind it,
  // null when every tab shows whole.
  function overflowTab(tabs, left, right) {
    const hid = (tabs || []).filter(t => t.left < left - 1 || t.right > right + 1);
    if (!hid.length) return null;
    const asks = hid.reduce((n, t) => n + (+t.asks || 0), 0), s = hid.length === 1 ? '' : 's';
    return { n: hid.length, asks, label: `+${hid.length}`, badge: asks > 99 ? '99+' : asks ? String(asks) : '',
      title: `${hid.length} more workspace${s}${asks ? `, ${asks} ask${asks === 1 ? '' : 's'} waiting` : ''}. Click to jump to one` };
  }

  // ---- sessions (cb:dashboard data)

  // STATES ranks session states for a workspace's status dot, the one most worth a look first.
  // 'turn' is an idle claude session whose turn ended, which waits for a reply unlike an idle shell.
  const STATES = ['waiting', 'turn', 'working', 'starting', 'exited', 'idle'];
  const aggregate = states => STATES.find(s => states.includes(s)) || '';
  const isClaude = s => s.agent === 'claude' || (!s.agent && !!s.tmux && s.tmux.kind === 'claude');
  // dotState is the state a session gives its workspace's dot (dashutil.displayState does the same
  // for the board and the terminal's tabs).
  const dotState = s => {
    if (s.state !== 'idle' || !isClaude(s) || s.detail === 'interrupted') return s.state;
    return /^background[ :]/.test(String(s.detail || '')) ? 'working' : 'turn'; // a turn that left background work (dashutil.displayState)
  };

  // inWorkspace reports whether a dashboard session belongs to a workspace ({path, key}): by its
  // workspace tag when it has one, else by its ticket, else by its working directory. A ticket
  // session runs from another checkout, so its directory says nothing about its workspace.
  function inWorkspace(s, ws) {
    const tag = s.workspace || (s.tmux && s.tmux.workspace);
    if (tag) return tag === ws.path;
    const ticket = s.ticket || (s.tmux && s.tmux.ticket);
    if (ticket) return ticket === ws.key;
    return !!s.cwd && (s.cwd === ws.path || s.cwd.startsWith(ws.path + '/'));
  }
  const sessionsOf = (data, ws) => list(data && data.sessions).filter(s => s && inWorkspace(s, ws));
  // isAgent keeps the sessions that count for a workspace's state (D40, as sessutil.isAgent): a
  // claude's or a codex's, never a plain shell's, however busy.
  const isAgent = s => !!s && ['claude', 'codex'].includes(String(s.agent || (s.tmux && s.tmux.kind) || ''));
  // A workspace with only shells is idle: they are sessions, at rest as far as its state goes.
  const workspaceStatus = (data, ws) => { const all = sessionsOf(data, ws); return aggregate(all.filter(isAgent).map(dotState)) || (all.length ? 'idle' : ''); };

  // ticketTitle is a ticket's ledger title from the dashboard data, or ''.
  function ticketTitle(data, key) {
    const t = key ? list(data && data.tickets).find(x => x && x.key === key) : null;
    return (t && t.title) || '';
  }

  // pendingState tells what a pending ticket workspace ({path, key}) waits on, from the dashboard
  // data: 'live' (a session of it runs, so the workspace is still to come), 'exited' (its session's
  // pane is dead), 'none' (no session at all) or '' (no data yet). The ticket's own session, tagged
  // with its key and the ticket role (KEY-claude as it was named before), goes before the others.
  // 'cleaned' waits on nothing (finishedStatus): status says why, and session is one of it still
  // running, if any.
  function pendingState(data, ws) {
    if (!data) return { phase: '' };
    const own = s => !!s.tmux && s.tmux.ticket === ws.key && (s.tmux.role === 'ticket' || s.tmux.session === ws.key + '-claude');
    const ticketFirst = (a, b) => own(b) - own(a);
    const mine = sessionsOf(data, ws);
    const live = mine.filter(s => s.state !== 'exited').sort(ticketFirst);
    const status = finishedStatus(data, ws);
    if (status != null) return live.length ? { phase: 'cleaned', status, session: live[0] } : { phase: 'cleaned', status };
    if (live.length) return { phase: 'live', session: live[0] };
    const dead = mine.filter(s => s.tmux && s.tmux.session && s.tmux.dead).sort(ticketFirst);
    return dead.length ? { phase: 'exited', session: dead[0] } : { phase: 'none' };
  }

  // FINISHED are the ticket statuses past the work, whose workspace the ticket tool's clean removes.
  const FINISHED = ['merged', 'done'];

  // finishedStatus tells why nothing creates a pending ticket workspace any more, as the board has
  // it: its ticket merged or done (that status), or listed nowhere, not even in the to-do lane or as
  // Jira work the board does not track (''); null while the workspace may still come: its ticket is
  // under way or still to start, the board has no tickets yet, or it lists the workspace on disk, a
  // project still to be discovered.
  function finishedStatus(data, ws) {
    if (!Array.isArray(data.tickets) || list(data.spaces).some(x => x && x.path === ws.path)) return null;
    const t = data.tickets.find(x => x && x.key === ws.key);
    if (t) return FINISHED.includes(t.status) ? t.status : null;
    const issues = [...list(data.todo && data.todo.issues), ...list(data.untracked && data.untracked.issues)];
    return issues.some(i => i && i.key === ws.key) ? null : '';
  }

  // cleanedText words why a pending ticket workspace waits on nothing (pendingState's 'cleaned'),
  // its ticket's key (plain or HTML) with the status that says why.
  function cleanedText(key, status) {
    if (status === 'merged') return `${key} was merged and its workspace cleaned up`;
    if (status === 'done') return `${key} is done and its workspace cleaned up`;
    return `${key} is no longer on the board and its workspace is gone`;
  }

  // exitText says how a dead pane ended: "status 1", "signal 9", or just "exited".
  function exitText(s) {
    const t = (s && s.tmux) || {};
    return t.deadSignal != null ? `signal ${t.deadSignal}` : t.deadStatus != null ? `status ${t.deadStatus}` : 'exited';
  }

  // spacesSig sums up the dashboard's ticket workspaces and which of them are projects, so a change
  // (a workspace created, discovered or deleted) is noticed.
  const spacesSig = data => list(data && data.spaces).filter(Boolean).map(s => `${s.path}\n${s.projectId || ''}`).sort().join('\n');

  const sessionId = s => s.id || s.name || (s.tmux && s.tmux.session) || String(s.pid || '');

  // finishedWork compares sessions with their previous states (id → state) and tells whether one
  // that was working stopped: went idle, waits, exited or vanished. It returns the new states too.
  function finishedWork(prev, sessions) {
    const states = new Map(sessions.map(s => [sessionId(s), s.state]));
    let done = false;
    for (const [id, st] of prev) if (st === 'working' && states.get(id) !== 'working') done = true;
    return { states, done };
  }

  // ---- the Changes view

  // repoOf names the repo of a changed file: the backend's file.repo, else the deepest known repo
  // directory containing it, else the project root ('').
  function repoOf(f, dirs) {
    if (typeof f.repo === 'string') return f.repo;
    let best = '';
    for (const d of dirs) if (d && d.length > best.length && f.rel.startsWith(d + '/')) best = d;
    return best;
  }

  const byRel = (a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0;

  // groupChanges groups /api/changes by repo, like IntelliJ's Commit window: each repo's tracked
  // changes, its files deleted against the base (changes.deleted, [{repo, rel, path}]) and its
  // unversioned (untracked) files, each sorted by path, repos by path with the root first. A repo's
  // branch and base come from changes.repos, else from hints ([{path, branch, dirty}], the repo
  // roots of the file tree), which also place the files of a backend that doesn't name their repo;
  // such a backend's files all count as tracked.
  function groupChanges(changes, hints) {
    if (!changes || !Array.isArray(changes.files)) return [];
    const info = new Map();
    for (const h of list(hints)) info.set(h.path, h);
    for (const r of list(changes.repos)) info.set(r.path, { ...info.get(r.path), ...r });
    const dirs = [...info.keys()];
    const groups = new Map();
    const group = repo => {
      let g = groups.get(repo);
      if (!g) {
        const i = info.get(repo) || {};
        groups.set(repo, g = { repo, branch: i.branch || '', dirty: !!i.dirty, base: i.base || changes.base || '', tracked: [], deleted: [], untracked: [], count: 0 });
      }
      g.count++;
      return g;
    };
    for (const f of changes.files) { const g = group(repoOf(f, dirs)); (f.untracked ? g.untracked : g.tracked).push(f); }
    for (const d of list(changes.deleted)) if (d && typeof d.rel === 'string' && d.path) group(repoOf(d, dirs)).deleted.push(d);
    for (const g of groups.values()) { g.tracked.sort(byRel); g.deleted.sort(byRel); g.untracked.sort(byRel); }
    return [...groups.values()].sort((a, b) => a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0);
  }

  // sharedBranch is the branch all repos of the groups are on, '' when they differ or none says.
  function sharedBranch(groups) {
    const branches = new Set(groups.map(g => g.branch).filter(Boolean));
    return branches.size === 1 ? [...branches][0] : '';
  }

  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

  // changesSummary words the Changes view's counts: changed files, their changes (runs of changed
  // lines, what review marks check off) and the reviewed ones.
  const changesSummary = (files, changes, reviewed) => `${plural(files, 'file')} · ${plural(changes, 'change')} · ${reviewed.toLocaleString()} reviewed`;

  // inRepo is a file's path relative to its repo.
  const inRepo = (rel, repo) => repo && rel.startsWith(repo + '/') ? rel.slice(repo.length + 1) : rel;

  // reviewCounts counts every changed file's stops and the reviewed ones: path → {total, done}.
  function reviewCounts(stops, reviewed) {
    const res = new Map();
    for (const st of stops) {
      let c = res.get(st.path);
      if (!c) res.set(st.path, c = { total: 0, done: 0 });
      c.total++;
      if (reviewed.has(st.key)) c.done++;
    }
    return res;
  }

  // SECTIONS are a repo's groups of files: [section, its field in a group, the row key prefix].
  const SECTIONS = [['changes', 'tracked', 'f:'], ['deleted', 'deleted', 'd:'], ['unversioned', 'untracked', 'f:']];

  // changeRows lists the rows the Changes view shows: a header per repo, one per non-empty section
  // of it ("Changes", "Deleted Files", "Unversioned Files") and the files of the expanded ones. A
  // deleted file's row has deleted set: there is no file to open. collapsed holds the keys of
  // collapsed headers.
  function changeRows(groups, collapsed) {
    const rows = [];
    for (const g of groups) {
      const rk = 'r:' + g.repo;
      rows.push({ kind: 'repo', key: rk, depth: 0, group: g, open: !collapsed.has(rk) });
      if (collapsed.has(rk)) continue;
      for (const [section, field, prefix] of SECTIONS) {
        const files = g[field];
        if (!files.length) continue;
        const sk = 's:' + section + ':' + g.repo;
        rows.push({ kind: 'section', key: sk, depth: 1, section, count: files.length, parent: rk, open: !collapsed.has(sk) });
        if (collapsed.has(sk)) continue;
        for (const f of files) rows.push({ kind: 'file', key: prefix + f.path, depth: 2, file: f, repo: g.repo, parent: sk, deleted: field === 'deleted' });
      }
    }
    return rows;
  }

  // filesUnder lists the paths a row stands for: a file's own, or every file under a header,
  // collapsed or not.
  function filesUnder(groups, key) {
    for (const g of groups) {
      if (key === 'r:' + g.repo) return [...g.tracked, ...g.deleted, ...g.untracked].map(f => f.path);
      for (const [section, field, prefix] of SECTIONS) {
        if (key === 's:' + section + ':' + g.repo) return g[field].map(f => f.path);
        const f = g[field].find(x => prefix + x.path === key);
        if (f) return [f.path];
      }
    }
    return [];
  }

  // stepRow moves a selection by delta rows, stopping at the ends; with nothing selected it starts at
  // the first row (or the last, going up).
  function stepRow(rows, key, delta) {
    if (!rows.length) return null;
    const i = rows.findIndex(r => r.key === key);
    if (i < 0) return rows[delta > 0 ? 0 : rows.length - 1].key;
    return rows[Math.max(0, Math.min(rows.length - 1, i + delta))].key;
  }

  // sideStep is what Right (dir 1) or Left (-1) does on a row, as in a tree: Right expands a collapsed
  // header or steps into an expanded one, Left collapses an expanded header or steps out to the
  // parent. It returns {toggle: key}, {select: key} or {} for nothing.
  function sideStep(rows, key, dir) {
    const i = rows.findIndex(r => r.key === key);
    const r = rows[i];
    if (!r) return {};
    if (dir > 0) {
      if (r.kind === 'file') return {};
      if (!r.open) return { toggle: r.key };
      return rows[i + 1] && rows[i + 1].parent === r.key ? { select: rows[i + 1].key } : {};
    }
    if (r.kind !== 'file' && r.open) return { toggle: r.key };
    return r.parent ? { select: r.parent } : {};
  }

  // noChangesText is the Changes view's message when nothing changed against base.
  const noChangesText = b => b === 'HEAD' ? 'No uncommitted changes' : b ? `No changes against ${b}` : 'No changes';

  // onlyFiles keeps the files of the Changes view's groups that keep(file) holds, and the groups left
  // with any, each counting those it kept: the list the Comments chip filters to.
  function onlyFiles(groups, keep) {
    const out = [];
    for (const g of list(groups)) {
      const tracked = g.tracked.filter(keep), deleted = g.deleted.filter(keep), untracked = g.untracked.filter(keep);
      const count = tracked.length + deleted.length + untracked.length;
      if (count) out.push({ ...g, tracked, deleted, untracked, count });
    }
    return out;
  }

  // commentsChip words the Changes view's Comments chip: files, the changed files with comments (open
  // review comments, or with round the comments sent with the rounds picked; with github, unresolved
  // GitHub threads too); on, whether the list shows those files alone. {text, title, hidden}: hidden
  // while no file has any.
  function commentsChip(files, { on = false, round = false, github = false } = {}) {
    const what = round ? 'comments sent with these rounds' : `open comments (drafts, sent and outdated ones, not resolved${github ? '; unresolved GitHub threads too' : ''})`;
    const them = `${files.toLocaleString()} file${files === 1 ? '' : 's'} with ${what}`;
    return {
      text: `Comments ${files.toLocaleString()}`, hidden: !files,
      title: on ? `Showing only the ${them}: click, or Esc in the list, to show every file` : `Show only the ${them}`,
    };
  }

  // ---- Pull in latest main

  const str = v => (v == null ? '' : String(v));
  const count = v => (Number.isFinite(+v) && +v > 0 ? Math.floor(+v) : 0);
  // STRATEGIES are the strategies Pull in offers a repo, in the order a row offers them: [its words in
  // the row, what it does, for its tooltip].
  const STRATEGIES = {
    rebase: ['Rebase', "Replay the branch's commits on origin/main, each conflict fix amended into the commit being replayed"],
    squash: ['Rebase into one commit', "Rebase, then squash the branch's commits into one, keeping the first one's message"],
    merge: ['Merge', 'Merge origin/main into the branch, the conflict fixes in the merge commit'],
    update: ['Update to main', 'Move the branch to origin/main and keep the uncommitted work, its conflicts resolved; commit nothing'],
    skip: ['Skip', 'Leave the repo as it is'],
  };
  const PUSHES = ['force', 'push'];
  // REPO_WORD is a repo's name the pull's choices can carry, one word of them (pullmain.go's
  // mainRepoNameRe).
  const REPO_WORD = /^[A-Za-z0-9._-]+$/;

  // mainRepos reads GET /api/workspace/main-status's repos: [{repo, branch, ahead (its own commits,
  // its merges of origin/main left out), merges, behind, uncommitted (its files listed), more (those
  // past them), pushed, pr, prMerged (its PR is merged), granular, offers, def, note (why it is left
  // alone), fetchError}], offers the strategies offered it, [{strategy, push}], skip always among them,
  // push what Push when done does after one (force, push, or '' where it is not offered), and def the
  // one its row starts on.
  function mainRepos(j) {
    return list(j && j.repos).filter(r => r && typeof r === 'object').map(r => {
      const offers = list(r.offers).filter(o => o && Object.hasOwn(STRATEGIES, o.strategy)).map(o => ({ strategy: o.strategy, push: PUSHES.includes(o.push) ? o.push : '' }));
      if (!offers.some(o => o.strategy === 'skip')) offers.push({ strategy: 'skip', push: '' });
      return {
        repo: str(r.name), branch: str(r.branch), ahead: count(r.ahead), merges: count(r.merges), behind: count(r.behind), uncommitted: list(r.uncommitted).map(str), more: count(r.uncommittedMore),
        pushed: !!r.pushed, pr: str(r.pr), prMerged: !!r.prMerged, granular: !!r.granular, offers, def: offers.some(o => o.strategy === r.default) ? r.default : 'skip', note: str(r.note), fetchError: str(r.fetchError),
      };
    });
  }

  // prLabel names a pull request by its number: PR #42; '' for none.
  function prLabel(pr) {
    const s = str(pr), m = /\/pull\/(\d+)/.exec(s) || /^#?(\d+)$/.exec(s);
    return m ? `PR #${m[1]}` : s ? 'a PR' : '';
  }

  // mergedPR names a repo's PR once it is merged, PR #42; '' while it is not.
  const mergedPR = r => (r.prMerged ? prLabel(r.pr) || 'its PR' : '');

  const offerOf = (r, strategy) => r.offers.find(o => o.strategy === strategy) || null;
  // movable reports a repo a pull can move: behind origin/main and not left alone (pullmain.go's
  // mainRepo.movable), though its row starts on Skip where its PR is merged.
  const movable = r => !r.note && r.behind > 0;
  const uncommittedOf = r => r.uncommitted.length + r.more;
  // offersKey says what a repo is offered and starts on: a choice remembered for it goes once that
  // changes.
  const offersKey = r => `${r.offers.map(o => (o.push ? `${o.strategy}:${o.push}` : o.strategy)).join(' ')}, starting on ${r.def}`;
  // pushes reports whether a row's choice pushes: Push when done checked where it is offered.
  const pushes = (r, c) => !!(c && c.push && (offerOf(r, c.strategy) || {}).push);
  const fits = (r, c) => !!(c && offerOf(r, c.strategy) && (!c.push || pushes(r, c)));
  // acts reports whether a row's choice does anything (pullmain.go's mainRepo.acts): a squash; a
  // rebase, merge or update of a repo behind origin/main; or a push.
  const acts = (r, c) => !!(c && c.strategy !== 'skip' && offerOf(r, c.strategy) && (pushes(r, c) || c.strategy === 'squash' || r.behind > 0));

  // upToDate reports a repo the dialog folds into its up-to-date line: none of its choices would pull
  // anything in, it being level with origin/main and with no commits to squash, so it has no card and
  // stays on its default, Skip (pullmain.go's mainOffers).
  const upToDate = r => !r.note && r.behind === 0 && !offerOf(r, 'squash');

  // freshLine is the dialog's one line for the repos up to date: {text, tip}, "web and worker are up to
  // date", its tooltip each one's uncommitted files; '' text for none.
  function freshLine(repos) {
    const rs = list(repos).filter(upToDate);
    if (!rs.length) return { text: '', tip: '' };
    return { text: `${andList(rs.map(r => r.repo))} ${rs.length === 1 ? 'is' : 'are'} up to date`,
      tip: rs.map(r => `${r.repo}: ${uncommittedOf(r) ? plural(uncommittedOf(r), 'uncommitted file') : 'nothing uncommitted'}`).join('\n') };
  }

  // pullChoices are the rows' choices as the dialog opens, {[repo]: {strategy, push}}: the queued
  // pull's (queued, by repo) while it is offered, else the one remembered (rememberChoices') while
  // what is offered has not changed, else the repo's default, which a repo up to date keeps. push is
  // Push when done's box, checked where the branch was pushed before unless a choice kept it
  // unchecked; it counts only where its strategy offers it.
  function pullChoices(repos, { remembered = null, queued = null } = {}) {
    const out = {};
    for (const r of list(repos)) {
      const q = queued && queued[r.repo], m = remembered && remembered[r.repo];
      const kept = upToDate(r) ? null : fits(r, q) ? q : m && m.offers === offersKey(r) && fits(r, m) ? m : null, strategy = kept ? kept.strategy : r.def;
      out[r.repo] = { strategy, push: kept && offerOf(r, strategy).push ? !!kept.push : r.offers.some(o => o.push) };
    }
    return out;
  }

  // rememberChoices is what the dialog keeps of its rows for the next time it opens: {[repo]: {offers,
  // strategy, push}}, each row's choice and what was offered it then.
  function rememberChoices(repos, choices) {
    const out = {};
    for (const r of list(repos)) {
      const c = choices && choices[r.repo];
      if (c && offerOf(r, c.strategy)) out[r.repo] = { offers: offersKey(r), strategy: c.strategy, push: pushes(r, c) };
    }
    return out;
  }

  // pullRepos are the choices POST /api/workspace/pull-main takes, {[repo]: {strategy, push}}: every
  // row's, push where Push when done is checked and offered.
  function pullRepos(repos, choices) {
    const out = {};
    for (const r of list(repos)) {
      const c = choices && choices[r.repo];
      out[r.repo] = c && offerOf(r, c.strategy) ? { strategy: c.strategy, push: pushes(r, c) } : { strategy: 'skip', push: false };
    }
    return out;
  }

  // choiceLine says in a sentence what Pull in does with a repo on its row's choice (c, pullChoices';
  // its default without), for example "Rebases 3 commits onto origin/main (7 behind), folds conflict
  // fixes into them and force-pushes (lease) to me/PROJ-123, updating PR #42." Of a repo up to date
  // only a squash moves the branch, and a push goes when origin's branch differs; a repo left alone
  // says why, and Skip of one whose PR is merged, where its row starts, says so.
  function choiceLine(r, c) {
    if (r.note) return `Left alone: ${r.note}.`;
    const ch = c && offerOf(r, c.strategy) ? c : { strategy: r.def, push: true }, s = ch.strategy, offer = offerOf(r, s), merged = mergedPR(r);
    if (s === 'skip') return !r.behind ? 'Already up to date.' : merged ? `Leaves it as it is: ${merged} is merged, ${r.behind} behind origin/main.` : `Leaves it as it is, ${r.behind} behind origin/main.`;
    const moves = r.behind > 0 || s === 'squash', n = moves ? uncommittedOf(r) : 0;
    const push = pushes(r, ch) ? `${offer.push === 'force' ? FORCE : 'pushes'} to ${r.branch || 'its branch'}` : '';
    if (!moves) return push ? `Already up to date: ${push} if origin's differs.` : `Already up to date: nothing to ${s}.`;
    const one = r.ahead === 1, commits = one ? 'its commit' : plural(r.ahead, 'commit'), them = one ? 'it' : 'them';
    const what = {
      rebase: [`Rebases ${commits} onto origin/main (${r.behind} behind)`, `folds conflict fixes into ${them}`],
      squash: r.behind ? [`Rebases ${commits} onto origin/main (${r.behind} behind)`, "squashes them into one with the first one's message"] : [`Squashes ${commits} into one with the first one's message`],
      merge: [`Merges origin/main (${r.behind} behind) into the branch`, 'puts conflict fixes in the merge commit'],
      update: [`Moves the branch to origin/main (${r.behind} behind)`],
    }[s];
    const keep = n ? [`keeps ${plural(n, 'uncommitted file')}`] : [];
    if (s === 'update') return sentence([...what, ...keep, ...(n ? ['resolves any conflicts', 'commits nothing'] : [])]);
    const pr = prLabel(r.pr);
    if (!push) return sentence([...what, ...keep, offer.push ? 'pushes nothing' : 'pushes nothing (never pushed)']);
    return sentence([...what, ...keep, `${push}${pr ? `, updating ${pr}` : ''}`]);
  }

  // sentence joins clauses into one: a, b and c.
  const sentence = clauses => `${andList(clauses)}.`;

  // FORCE is how a row's line names a force-push, which the dialog marks.
  const FORCE = 'force-pushes (lease)';

  // pushLabel is a row's Push when done on its choice: Force-push when done after either rebase, which
  // rewrites origin's branch, Push when done after a merge or where it is off.
  const pushLabel = (r, c) => ((c && offerOf(r, c.strategy)) || {}).push === 'force' ? 'Force-push when done' : 'Push when done';

  // pushTip is the tooltip of a row's Push when done on its choice: what it does, or why it is off.
  function pushTip(r, c) {
    const offer = c && offerOf(r, c.strategy);
    if (offer && offer.push === 'force') return 'Force-push with the lease (--force-with-lease --force-if-includes) once the checks pass';
    if (offer && offer.push) return 'Push once the checks pass';
    return c && c.strategy === 'update' ? 'Update to main pushes nothing' : c && c.strategy === 'skip' ? 'Skip leaves the repo as it is' : 'The branch was never pushed: Pull in makes no branch on origin';
  }

  // pullButton is the dialog's Pull In: {label, title, can, repos, forced}, naming how many repos its
  // choices do something to (acts) and how many they force-push, its title which, off while they do
  // nothing.
  function pullButton(repos, choices) {
    const acting = list(repos).filter(r => acts(r, choices && choices[r.repo]));
    const forced = acting.filter(r => pushes(r, choices[r.repo]) && offerOf(r, choices[r.repo].strategy).push === 'force').map(r => r.repo);
    const label = !acting.length ? 'Pull in' : `Pull in ${acting.length === 1 ? '1 repo' : `${acting.length.toLocaleString()} repos`}${forced.length ? ` (${forced.length.toLocaleString()} force-pushed)` : ''}`;
    const title = forced.length ? `Force-pushes ${andList(forced)} with the lease, rewriting ${forced.length === 1 ? 'its branch' : 'their branches'} on origin` : '';
    return { label, title, can: acting.length > 0, repos: acting.length, forced: forced.length };
  }

  // andList names things in a sentence: a, b and c.
  const andList = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

  // choiceWords are the choices Pull in sends (pullRepos') as the pull's prompt names them: each
  // repo's by name, <repo>=<strategy>, ",push" after it for Push when done, a name they cannot carry
  // left out.
  function choiceWords(picked) {
    const c = picked && typeof picked === 'object' ? picked : {};
    return Object.keys(c).filter(n => REPO_WORD.test(n) && c[n]).sort().map(n => `${n}=${c[n].strategy}${c[n].push ? ',push' : ''}`).join(' ');
  }

  // pullCommand is what Pull in types (pullmain.go's pullMainPrompt): the pull operation's preview,
  // its key and the rows' choices (choiceWords) filled in.
  const pullCommand = (key, repos, choices) => P.preview('pullMain', { key, key_lower: key.toLowerCase(), choices: choiceWords(pullRepos(repos, choices)) });

  // pullText names in a line what Pull in types for key: a skill's command as it was typed (prompt,
  // else the skill on key), else the pull's prompt by its name, with the choices it sends (picked,
  // pullRepos'), so that a long prompt never fills a toast.
  function pullText(key, prompt, picked = null) {
    if (P.op('pullMain').mode === 'skill') return prompt || P.opLabel('pullMain', key);
    const words = choiceWords(picked);
    return P.opLabel('pullMain', key) + (words ? ` (${words})` : '');
  }

  // repoFacts is a repo's row in the dialog: its commits ahead of and behind origin/main, its merges of
  // origin/main, its uncommitted files, and whether its branch was pushed, with its PR, merged once it
  // is; '' for a repo left alone.
  function repoFacts(r) {
    if (r.note) return '';
    const n = uncommittedOf(r), merged = mergedPR(r);
    return [`${r.ahead} ahead`, r.merges && `${plural(r.merges, 'merge')} of main`, `${r.behind} behind`, n ? plural(n, 'uncommitted file') : 'nothing uncommitted',
      r.pushed ? 'pushed' : 'never pushed', merged ? `${merged} merged` : prLabel(r.pr)].filter(Boolean).join(' · ');
  }

  // pullNote says in plain words what Pull in does with the rows' choices (choices, pullChoices'):
  // key's agent pulls main in for the repos they do something to. pullNoteTip is its tooltip, what it
  // types (cmd, which sends picked, pullRepos') and into which session (session, its name, while one
  // runs in the terminals).
  function pullNote(key, repos, choices) {
    const names = list(repos).filter(r => acts(r, choices && choices[r.repo])).map(r => r.repo);
    return `${key}'s agent pulls in main for ${andList(names)}, resolves any conflicts by the plan and hand-off, and runs the quick checks before any push.`;
  }
  function pullNoteTip(key, session, cmd, picked = null) {
    const to = session ? `${session}, ${key}'s Claude session` : `${key}'s Claude session, resumed or started when none runs`;
    return `Types ${pullText(key, cmd, picked)} into ${to}`;
  }

  // pullView is what the dialog says of the repos: {behind, can, note}, the repos a pull can move,
  // whether one can, and why none can: a choice of a repo up to date can still squash or push.
  function pullView(repos) {
    const rs = list(repos), behind = rs.filter(movable).length;
    const note = !rs.length ? 'The ticket records no repo: nothing to pull in.' : behind ? ''
      : rs.some(r => r.note) ? 'No repo it can move is behind origin/main: nothing to pull in.' : 'Every repo is up to date with origin/main: nothing to pull in.';
    return { behind, can: behind > 0, note };
  }

  // behindBadge is the badge of Pull in latest main: {n, commits, text, tip, label}, the repos a pull
  // can move, those behind origin/main as of the last fetch, but those whose PR is merged, which start
  // on Skip, 0 for none; the commits they are behind, which the badge shows with its unit; each one's
  // lag; and what it says to a screen reader.
  function behindBadge(repos) {
    const rs = list(repos).filter(r => movable(r) && !r.prMerged), [first, ...rest] = rs;
    if (!first) return { n: 0, commits: 0, text: '', tip: '', label: '' };
    const commits = rs.reduce((sum, r) => sum + r.behind, 0);
    return {
      n: rs.length, commits, text: `${commits.toLocaleString()} behind`, label: `${plural(commits, 'commit')} behind in ${plural(rs.length, 'repo')}`,
      tip: `${first.repo} is ${plural(first.behind, 'commit')} behind origin/main${rest.map(r => `, ${r.repo} ${r.behind}`).join('')}, as of the last fetch`,
    };
  }

  // mainQueued reads the pull GET /api/workspace/main-status says waits for the ticket's claude: {at
  // (ms, 0 unknown), error (busy or waiting), detail, session, lastError (why its last try failed),
  // prompt, repos (its choices, by repo)}; null for none.
  function mainQueued(j) {
    const q = j && j.queued;
    if (!q || typeof q !== 'object') return null;
    const c = q.conflict && typeof q.conflict === 'object' ? q.conflict : {}, at = Date.parse(str(q.queuedAt)), repos = {};
    for (const [name, v] of Object.entries(q.repos && typeof q.repos === 'object' ? q.repos : {})) {
      if (v && Object.hasOwn(STRATEGIES, v.strategy)) repos[name] = { strategy: v.strategy, push: !!v.push };
    }
    return { at: Number.isNaN(at) ? 0 : at, error: str(c.error), detail: str(c.detail), session: str(c.name), lastError: str(q.lastError), prompt: str(q.prompt), repos };
  }

  // mainLast reads how the last pull to leave the queue left it, GET /api/workspace/main-status's last:
  // {prompt, delivered (typed, resumed or started), session, dropped (why it went nowhere), at (ms, 0
  // unknown)}; null for none.
  function mainLast(j) {
    const l = j && j.last;
    if (!l || typeof l !== 'object') return null;
    const at = Date.parse(str(l.at));
    return { prompt: str(l.prompt), delivered: str(l.delivered), session: str(l.session), dropped: str(l.dropped), at: Number.isNaN(at) ? 0 : at };
  }

  // queueLeft is how a pull queued before (was, mainQueued's) left the queue, once the status has it no
  // more (now): the last to leave (last, mainLast's) when it left after was was queued, else null.
  const queueLeft = (was, now, last) => (was && !now && last && last.at >= was.at ? last : null);

  // pullFor names in plain words the repos a pull's choices (picked, pullRepos') do something to: " for
  // api and web"; '' where it names none. What the pull types goes in a tooltip (pullText).
  function pullFor(picked) {
    const c = picked && typeof picked === 'object' ? picked : {};
    const names = Object.keys(c).filter(n => c[n] && (c[n].strategy !== 'skip' || c[n].push)).sort();
    return names.length ? ` for ${andList(names)}` : '';
  }

  // leftText says in plain words how a queued pull of key left the queue: typed into its Claude
  // session, its conversation resumed or a new one started on it; or dropped, and why. What it typed
  // goes in the toast's tooltip (pullText).
  function leftText(l, key) {
    const who = l.session || `${key}'s Claude session`;
    if (l.dropped) return `${key}'s queued pull of main was dropped: ${l.dropped}`;
    if (l.delivered === 'resumed') return `${key}'s queued pull of main went to ${who}, its conversation resumed`;
    if (l.delivered === 'started') return `${key}'s queued pull of main started ${who}`;
    return `${key}'s queued pull of main went to ${who}`;
  }

  // queuedText says in plain words a pull (mainQueued's) waits for key's Claude session: it goes once
  // the session is idle; Send Now types it now into one at work, never into one waiting for an answer.
  // With cmd, the rows' command (sending picked, pullRepos') when it is not the one queued, Pull In
  // sends that in its place; '' says rows that do nothing, which offer neither. The repos it names
  // are the choices' (pullFor), the command only in a tooltip (pullText).
  function queuedText(q, key, cmd = null, picked = null) {
    const queued = `the pull of main${pullFor(q.repos)}`, who = q.session || `${key}'s Claude session`, why = q.detail ? ` (${q.detail})` : '';
    const then = cmd != null && cmd !== (q.prompt || pullText(key, q.prompt, q.repos)) ? (cmd ? ` Pull in sends the pull of main${pullFor(picked)} in its place.` : '')
      : q.error === 'waiting' ? '' : ' Send Now types it now, and Claude Code runs it after this turn.';
    // a pull held for the session's helpers (bg-hold-approve) names them: "2 helpers still running: a, b"
    const held = q.error === 'helpers' && /^(\d+) helpers? still running: (.+)$/.exec(q.detail);
    const text = q.error === 'waiting' ? `Queued: ${queued} goes to ${who} once it is idle. It is waiting for you${why}: answer it first.${then}`
      : held ? `Queued: ${queued} goes to ${who} once its ${+held[1] === 1 ? 'helper finishes' : `${held[1]} helpers finish`} (${held[2]}).${then}`
      : `Queued: ${queued} goes to ${who} once it is idle${why}.${then}`;
    return text + (q.lastError ? ` Its last try failed: ${q.lastError}.` : '');
  }

  // pullOutcome reads POST /api/workspace/pull-main's answer, or a refusal's body with its status:
  // {ok, text, session, prompt, retry, copy, warn, queued, sendNow, look, refused}, where the command
  // went (typed into the ticket's idle claude, or with Send Now into one at work, which runs it after
  // its turn; its conversation resumed, or a new one started; typed but its Enter failed, warn),
  // queued until the session can take it (sendNow while Send Now can type it), else why it went
  // nowhere (a 409's reason: a choice refused, the repos having changed since the dialog read them,
  // with why by repo in refused; nothing behind; the session outside Workbench; something of the
  // ticket being sent), retry, copy (prompt, the command to paste) and look (Look again, reading the
  // repos anew) being what to offer. The words are plain, naming the repos the pull sent picked
  // (pullRepos') does something to (pullFor); what it typed is the caller's tooltip (pullText).
  function pullOutcome(j, status = 200, { key = '', error = '', picked = null } = {}) {
    const r = j || {}, prompt = str(r.prompt), cmd = pullText(key, prompt, picked), what = `main${pullFor(picked)}`;
    const out = (ok, text, more = {}) => ({ ok, text, session: '', prompt: prompt || cmd, retry: false, copy: false, warn: false, queued: false, sendNow: false, look: false, refused: {}, ...more });
    if (!status && error) return out(false, `Cannot reach Workbench: ${error}`, { retry: true });
    if (r.queued) {
      const c = r.conflict || {}, q = { error: str(c.error), detail: str(c.detail), session: str(r.session || c.name), lastError: '', prompt, repos: picked };
      return out(true, queuedText(q, str(r.key) || key), { session: q.session, queued: true, sendNow: q.error !== 'waiting' });
    }
    const c = r.conflict || (status === 409 && r.error ? r : null);
    if (c) {
      const who = c.name || (key ? `${key}'s Claude session` : 'The Claude session'), why = c.detail ? ` (${c.detail})` : '', session = str(c.name);
      switch (c.error) {
        case 'refused': {
          const refused = {};
          for (const [name, v] of Object.entries(c.repos && typeof c.repos === 'object' ? c.repos : {})) refused[name] = str(v);
          return out(false, `Not sent: the repos changed since this dialog read them (${c.detail || 'a choice no longer fits its repo'}). Look again to see what each repo offers now.`, { look: true, refused });
        }
        case 'up-to-date': return out(false, `Nothing to pull in: ${c.detail || 'no repo is behind origin/main'}`, { look: true });
        case 'all-skipped': return out(false, `Nothing to pull in: ${c.detail || 'every repo is skipped'}`);
        case 'waiting': return out(false, `${who} is waiting for you${why}: answer it, then Pull in again`, { session, retry: true, copy: true });
        case 'external': return out(false, `${who} runs outside Workbench${why}: copy the pull's prompt and paste it there yourself`, { session, copy: true });
        case 'busy': return out(false, `${who} is busy${why}: Pull in again in a moment`, { session, retry: true });
        case 'submitting': return out(false, `${c.detail || `Something of ${key || 'the ticket'} is being sent`}: Pull in again once it went`, { retry: true });
      }
      return out(false, `${who} did not take it: ${c.detail || c.error}`, { session, retry: true, copy: true });
    }
    if (status >= 400) return out(false, str(r.error) || error || 'Pull in failed', { retry: status >= 500 });
    const s = str(r.session), said = {
      typed: () => (r.working ? `Sent to ${s} while it works: it pulls in ${what} after this turn` : `Sent to ${s}: it pulls in ${what}`),
      resumed: () => `Resumed ${key ? `${key}'s` : 'the'} conversation in ${s}: it pulls in ${what}`,
      started: () => `Started ${s}: it pulls in ${what}`,
    }[r.delivered];
    if (!said || !s) return out(false, "The pull reached no Claude session: copy its prompt and paste it into the ticket's session yourself", { copy: true });
    if (r.ok === false) return out(true, `${said()}, but ${str(r.output) || 'something failed after'}: press Enter in its terminal`, { session: s, warn: true });
    return out(true, said(), { session: s });
  }

  // ---- words cut

  // overflows tells whether el's contents pass its content box by any part of a pixel, as drawn: the
  // extent of its words and of the boxes in it past the end edge of its box less its borders and
  // padding (the right in a left-to-right line, the left in a right-to-left one), by over 0.01px. A
  // line too long for its box overflows at its end edge whatever its alignment; past the start edge is
  // a box set there on purpose (a negative margin: the status bar's branch), not a cut. scrollWidth and clientWidth are whole pixels, so they round
  // away a fraction the browser still draws its ellipsis or clips a letter for ("Deci…", w119b; the PRs
  // head's "3 pull reque…", pk5). Words are read as laid out (a Range of each text); a box in it that
  // clips its own (overflow other than visible: a crumb's ellipsis, an icon) counts as its box, as it
  // is drawn, its hidden words not; a box out of the flow (absolute, fixed) is not its contents. An
  // element not drawn, or with nothing drawn in it, passes nothing.
  function overflows(el) {
    if (!el || !el.getClientRects().length) return false;
    const doc = el.ownerDocument, view = doc.defaultView, ext = { left: Infinity, right: -Infinity };
    const add = b => { if (b.width || b.height) { ext.left = Math.min(ext.left, b.left); ext.right = Math.max(ext.right, b.right); } };
    (function walk(n) {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) { const words = doc.createRange(); words.selectNodeContents(c); add(words.getBoundingClientRect()); continue; }
        if (c.nodeType !== 1) continue;
        const cs = view.getComputedStyle(c);
        if (cs.display === 'contents') { walk(c); continue; }
        if (cs.position === 'absolute' || cs.position === 'fixed' || !c.getClientRects().length) continue;
        add(c.getBoundingClientRect());
        if (cs.overflowX === 'visible') walk(c);
      }
    })(el);
    if (ext.right < ext.left) return false;
    const box = el.getBoundingClientRect(), st = view.getComputedStyle(el), px = v => parseFloat(v) || 0;
    if (st.direction === 'rtl') return ext.left < box.left + px(st.borderLeftWidth) + px(st.paddingLeft) - 0.01;
    return ext.right > box.right - px(st.borderRightWidth) - px(st.paddingRight) + 0.01;
  }

  // clearKey reports whether a key event is the terminal's Clear History, Ctrl+L: the Control key
  // alone with the key xterm.js sends the program as Ctrl+L, which it tells by the key code (76: the
  // L of a Latin layout, wherever it lies, as Dvorak's; the key in QWERTY's L place on a layout of
  // other letters), never while an IME composes.
  const clearKey = e => !!e && e.keyCode === 76 && !!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing;

  return {
    keyTip, keyText, signInPath, overflowTab, clearKey, isNoTicketKey, ticketKey, spaceKey, spacePath, cleanTabs, stackGroups, stackHome, foldStacks, reconcileTabs, storedTabs, storedShown, keyLabel, ariaKeys, addMenuItems, NEW_ITEMS, newMenuItems, newTicketTitle, shownTerms, rememberShown, boardTerm, closedTerms, keepClosed, insertTab, neighbour, placeTab, cycle, overflow,
    aggregate, isAgent, inWorkspace, sessionsOf, workspaceStatus, ticketTitle, pendingState, cleanedText, exitText, spacesSig, finishedWork,
    repoOf, groupChanges, sharedBranch, changesSummary, inRepo, reviewCounts, changeRows, filesUnder, stepRow, sideStep, noChangesText,
    onlyFiles, commentsChip, overflows,
    STRATEGIES, FORCE, mainRepos, prLabel, pullChoices, rememberChoices, pullRepos, choiceLine, pushLabel, pushTip, pullButton, pullCommand, repoFacts, pullNote, pullNoteTip, upToDate, freshLine, pullView, behindBadge,
    mainQueued, mainLast, queueLeft, leftText, queuedText, pullOutcome, pullText,
  };
})();

if (typeof module !== 'undefined') module.exports = wbutil;
