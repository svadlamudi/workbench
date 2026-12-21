'use strict';
// helputil.js (SETUP): the Help overlay's content and pure helpers: today's keyboard rows (app.js's
// own and every CB.help row), each tidied to one line in the area it works in (Editor, Review,
// Comments…), the colours and marks, where each capability lives on the shell's map, what's new, and
// the search over all of it. No DOM, so node tests load it; the browser sees it as the global helputil.

const helputil = (() => {
  const SECTIONS = [
    { id: 'keyboard', name: 'Keyboard' },
    { id: 'colours', name: 'Colours & marks' },
    { id: 'places', name: 'Where things live' },
    { id: 'new', name: 'What\'s new' },
  ];
  // GROUPS are the areas a key works in, in the order Keyboard lists them.
  const GROUPS = ['Everywhere', 'Workspaces & panes', 'Editor', 'Review', 'Changes', 'Comments', 'Plan & Report', 'QA & captures', 'Agent & terminal', 'Home & Board'];
  // A row is one line in its 520px column (G-07): its key cell at most MAX_KEYS characters, its words
  // at most MAX_TEXT.
  const MAX_TEXT = 48, MAX_KEYS = 24;

  // CONTEXTS are the words that say where a key works, taken off the row's keys or text and turned
  // into its area: [where they sit, pattern, area].
  const CONTEXTS = [
    ['text', /^Comments pane:\s*/i, 'Comments'],
    ['text', /^In the Agent tab:\s*/i, 'Agent & terminal'],
    ['text', /^In the terminal:\s*/i, 'Agent & terminal'],
    ['text', /^In the walkthrough question box:\s*/i, 'Review'],
    ['text', /^In an editor:\s*/i, 'Editor'],
    ['text', /^Outside editors and in read-only ones:\s*/i, 'Review'],
    ['text', /^Changes view:\s*/i, 'Changes'],
    ['text', /^(?=(Board|Dashboard|Today)\b)/, 'Home & Board'],
    ['text', /^(?=On a task of Today)/, 'Home & Board'],
    ['keys', /\s+in a review tab(\s*\(Shift: the file\))?$/i, 'Review'],
    ['keys', /\s+in the Changes view$/i, 'Changes'],
    ['keys', /\s+in the Plan tab and the Report$/i, 'Plan & Report'],
    ['keys', /\s+(on a capture|on a draft's pin|in the QA pane|on a row; C on a pair|in a list)$/i, 'QA & captures'],
  ];

  // GESTURES are key cells that are a gesture on a place rather than a key: the cell becomes the
  // gesture's verb and the place joins the words. [pattern on the keys, keys, words, area or ''].
  const GESTURES = [
    [/^Drag an icon, a tab or a menu row$/i, 'Drag', 'An icon, tab or menu row: reorder it (⌥↑/↓ too)', ''],
    [/^Click \/ Shift\+Click line number$/i, 'Click / Shift+Click', 'A line number: highlight a line / range', ''],
    [/^Double-click \/ drag a tab$/i, 'Double-click / drag', 'A tab: keep it open / reorder or move it', ''],
    [/^Middle-click workspace tab$/i, 'Middle-click', 'A workspace tab: close it, its sessions run on', ''],
    [/^Top right of a Markdown file$/i, 'Click', 'Top right of a Markdown file: Editor / Preview', 'Editor'],
    [/^(.+) \/ middle-click a tab$/i, '$1 / Middle-click', '', ''],
    [/^Double-click a pane header$/i, 'Double-click', 'A pane header: maximize / restore the pane', ''],
    [/^Drag a strip icon or a pane tab$/i, 'Drag', 'A strip icon or pane tab: dock the pane', ''],
  ];
  // GESTURE is any other gesture on a place: "Double-click a divider" is Double-click, its words
  // "A divider: …" when that fits on the line.
  const GESTURE = /^(Click|Double-click|Middle-click|Right-click|Drag)\s+((?:an?|the)\s+.+)$/i;
  // KEY_NAMES are key names written shorter in a cell that would not fit.
  const KEY_NAMES = [[/Backslash/g, '\\'], [/ or /g, ', ']];

  // RULES give the area of a row no context named, by its keys and words, the first that matches
  // winning; a row none matches is Everywhere's.
  const RULES = [
    ['Editor', /^(Close popup|Find in Files|Go to symbol|Quick definition|Zoom the editor|Keep a preview tab|Editor context menu|Editor, Editor and Preview)/i],
    ['Everywhere', /search and run|command palette|the palette on its commands|navigate back|double shift|alt\+tab|switch workspace|text size|jump to any workspace/i],
    ['Review', /\breview|unreviewed|old code|\bcomment|draft|walkthrough|change against|changes? in this file|^U$|^D$|Alt\+F9|hand-off|reword|waiting question/i],
    ['QA & captures', /\bQA\b|capture/i],
    ['Plan & Report', /Plan tab|\bplan\b/i],
    ['Agent & terminal', /terminal|agent tab|claude code|send the selection/i],
    ['Home & Board', /today|dashboard|board|queue|overseer/i],
    ['Workspaces & panes', /workspace|\btab\b.*(show|hide)|show \/ hide|sidebar|project view|pane|Alt\+[0-9]|stack|strip|dock|reorder|put it where/i],
    ['Editor', /declaration|implementation|symbol|\bfile|editor|split|save|undo|redo|find|replace|markdown|zoom|\bline|hover|documentation|deep link|caret|tab\b|divider|Mod\+Click|F12|Ctrl\+P|Ctrl\+E|usages|definition|context menu|reference/i],
  ];

  // SHORT are the words of rows the plain rules would cut badly: [pattern on the full words, short words].
  const SHORT = [
    [/^Switch workspace, as ⌘Tab does/, 'Switch workspace: hold Alt, Tab, let go opens'],
    [/^Every workspace: the Grid/, 'Every workspace: the map, the Tree or the tabs'],
    [/^Jump to any workspace/, 'Jump to a workspace: type, ⏎ opens, → its files'],
    [/^mark the change at the caret \/ the whole file as reviewed/i, 'Mark the change / file reviewed, go to the next'],
    [/^mark the change \/ file as reviewed, unreviewed-only/i, 'Review keys with ⌥: reviewed, filter, old code'],
    [/^leave the draft picked out of the round/i, 'Leave the draft out of the round · discard it'],
    [/^Today, on a row of Who's waiting on me/, 'On Today: act / open / move / menu / add'],
    [/^Search and run anything/, 'Search and run anything: the palette'],
    [/^Editor, Editor and Preview, or Preview/, 'Editor / Preview (Diff / Preview in a review)'],
    [/^Open the file's diff in the editor/, 'Open the file\'s diff (J / K move)'],
    [/^Mark the change at the caret as reviewed and go to the next/, 'Mark the change reviewed, go to the next'],
    [/^Edit the current version there/, 'Edit the current version (Esc: back to review)'],
    [/^Put it where you want it in its list/, 'Reorder it in its list (⌥↑/↓ too)'],
    [/^Dock the pane in the left, right or bottom slot/, 'Dock the pane left, right or at the bottom'],
    [/^Close popup \/ usages pane/, 'Close popup, clear highlights, back to editor'],
    [/^Highlight a line \/ range/, 'Highlight a line / range; the URL links to it'],
    [/^Next \/ previous unresolved comment of the PRs/, 'Next / previous unresolved PR review comment'],
    [/^Show \/ hide the Rounds pane/, 'Show / hide the Rounds pane'],
    [/^Act \/ open \/ move \/ menu \/ add to today/, 'Act / open / move / menu / add to today'],
    [/^Show \/ hide the old code of the change at the caret/, 'Show / hide the old code at the caret'],
    [/^go to the comment picked where it lives/i, 'Go to the comment where it lives, open it'],
    [/^edit the draft picked · reply to a comment sent/i, 'Edit the draft · reply to a sent one · resolve'],
  ];

  // NEW_ROWS are the keys the redesign adds, marked new: [group, key spec, what they do].
  const NEW_ROWS = [
    ['Everywhere', 'Mod+J', 'Workspace switcher: list and preview, or grid'],
    ['Agent & terminal', 'Alt+Enter', 'Answer the waiting question'],
  ];

  const str = v => (v == null ? '' : String(v));
  const cap = t => t.charAt(0).toUpperCase() + t.slice(1);

  // groupOf is the area a row [keys, text] belongs in when no context names it.
  function groupOf(keys, text) {
    for (const [group, re] of RULES) if (re.test(str(keys)) || re.test(str(text))) return group;
    return 'Everywhere';
  }

  // shorten is a row's words on one line of at most MAX_TEXT characters: the asides in brackets and
  // what follows a ; left out, a long lead kept before its colon, else cut at a word.
  function shorten(text) {
    const full = str(text).trim();
    const fixed = SHORT.find(([re]) => re.test(full));
    if (fixed) return fixed[1];
    return cut(full);
  }

  // cut is words on one line: the asides in brackets and what follows a ; left out, then a long line
  // kept to its first clause or its lead before a colon, else cut at a word.
  function cut(full) {
    let t = full.replace(/\s*\([^()]*\)/g, '').split(/;\s/)[0].trim();
    const colon = t.indexOf(': ');
    if (t.length > MAX_TEXT && colon >= 6) t = t.slice(0, colon);
    const comma = t.lastIndexOf(', ', MAX_TEXT);
    if (t.length > MAX_TEXT && comma >= 12) t = t.slice(0, comma);
    if (t.length > MAX_TEXT) { const cut = t.lastIndexOf(' ', MAX_TEXT - 1); t = t.slice(0, cut > 20 ? cut : MAX_TEXT - 1).replace(/[,:·\s]+$/, '') + '…'; }
    return cap(t);
  }

  // keyCell is a key cell of at most MAX_KEYS characters: as it is when it fits, else with shorter key
  // names, then without the spaces around its "/", then cut at the last " / " or ", " that fits, with "…".
  function keyCell(keys) {
    let k = str(keys).trim();
    if (k.length <= MAX_KEYS) return k;
    for (const [re, to] of KEY_NAMES) k = k.replace(re, to);
    if (k.length <= MAX_KEYS) return k;
    const tight = k.replace(/ \/ /g, '/');
    if (tight.length <= MAX_KEYS) return tight;
    const at = Math.max(k.lastIndexOf(' / ', MAX_KEYS - 1), k.lastIndexOf(', ', MAX_KEYS - 1));
    return (at > 0 ? k.slice(0, at) : k.slice(0, MAX_KEYS - 1)).trim() + '…';
  }

  // tidy is a legacy row [keys, text] as Keyboard lists it: its area (named by the row's own words, or
  // by RULES), its keys without the words of where (a gesture's its verb, the place joining the words)
  // and cut to one cell, its words cut to one line, and the full keys and words kept for the tooltip
  // and search.
  function tidy(keys, text) {
    let k = str(keys).trim(), t = str(text).trim(), group = '', words = '';
    for (const [where, re, area] of CONTEXTS) {
      const v = where === 'keys' ? k : t;
      if (!re.test(v)) continue;
      group = area;
      if (where === 'keys') k = k.replace(re, '').trim() || k;
      else t = t.replace(re, '');
      break;
    }
    const where = k, gesture = GESTURES.find(([re]) => re.test(k)), other = !gesture && GESTURE.exec(k);
    if (gesture) { words = gesture[2]; group = group || gesture[3]; k = k.replace(gesture[0], gesture[1]); }
    else if (other) {
      const said = shorten(t), joined = `${cap(other[2])}: ${said.charAt(0).toLowerCase()}${said.slice(1)}`;
      k = other[1];
      words = joined.length <= MAX_TEXT ? joined : said;
    }
    if (/\(in an editor\b/.test(t)) group = group || 'Editor';
    return { group: group || groupOf(where, t), keys: keyCell(k), allKeys: str(keys).trim(), text: words || shorten(t), full: str(text).trim() };
  }

  // categorize lists the legacy rows [keys, text] by area, each key once in its area (the first
  // row of a key wins), then adds the new rows (label turns a key spec into the platform's label).
  function categorize(rows, label = s => s) {
    const out = [];
    const seen = new Set();
    const add = r => { const sig = r.group + '\u0000' + (r.allKeys || r.keys); if (seen.has(sig)) return; seen.add(sig); out.push(r); };
    for (const r of rows || []) {
      if (!str(r && r[0]) && !str(r && r[1])) continue;
      const row = tidy(r[0], r[1]);
      add({ ...row, keys: label(row.keys), allKeys: label(row.allKeys), text: label(row.text), full: label(row.full), isNew: false });
    }
    for (const [group, spec, text] of NEW_ROWS) add({ group, keys: label(spec), allKeys: label(spec), text: label(text), full: label(text), isNew: true });
    return out;
  }

  // byGroup is the rows in GROUPS order, each group with its rows; first, when given, leads.
  const byGroup = (rows, first = '') => {
    const order = first && GROUPS.includes(first) ? [first, ...GROUPS.filter(g => g !== first)] : GROUPS;
    return order.map(g => ({ group: g, rows: rows.filter(r => r.group === g) })).filter(g => g.rows.length);
  };

  const words = q => str(q).toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (q, ...fields) => { const hay = fields.map(str).join(' ').toLowerCase(); return words(q).every(w => hay.includes(w)); };

  // filter is the rows whose keys, words (the full ones too), area or new match every word of q.
  const filter = (rows, q) => (words(q).length ? rows.filter(r => hit(q, r.keys, r.allKeys, r.text, r.full, r.group, r.isNew ? 'new' : '')) : rows);

  // MARKS are the workspace marks: the avatar state, its badge, and what it means.
  const MARKS = [
    { state: 'you', badge: 2, name: 'Orange badge', text: 'things waiting on you' },
    { state: 'work', badge: 0, name: 'Blue ring, pulsing', text: 'agent working' },
    { state: 'wait', badge: 0, name: 'Yellow dashed ring', text: 'blocked on someone else' },
    { state: 'waitYou', badge: 1, name: 'Blocked on you', text: 'blocked on something only you can do' },
    { state: 'idle', badge: 0, name: 'No ring, dim', text: 'idle' },
    { state: 'done', badge: 0, name: 'Green ✓', text: 'done, merged, approved' },
    { state: 'fail', badge: 1, name: 'Red ring', text: 'agent stopped or failed' },
    { state: 'idle', badge: 1, sel: true, name: 'White outline', text: 'where you are' },
  ];

  // ELSEWHERE are the marks outside the workspace avatars.
  const ELSEWHERE = [
    { kind: 'primary', sample: 'Decide R-04', text: 'the one orange button: the header\'s next action' },
    { kind: 'next', sample: 'Next: You…', text: 'your move; grey Next = someone else\'s' },
    { kind: 'groups', sample: '', text: 'group colours: only the bar and square, never state' },
    { kind: 'checks', sample: 'PASS', text: 'green passed, red failed' },
  ];

  // PLACES are where each capability lives in the shell: n numbers its region on the map Help draws
  // (REGIONS), sel is the page's element a click on the row flashes; the unnumbered are keys and rules.
  const PLACES = [
    { n: '1', region: 'rail', sel: '.rail', where: 'Rail', what: 'Home, search, your workspaces, + New, Settings' },
    { n: '2', region: 'head', sel: '#wshead', where: 'Workspace header', what: 'where it stands, who acts next, the one orange button' },
    { n: '3', region: 'lstrip', sel: '#toolstrip', where: 'Left strip', what: 'Project · Changes · Find; Agent and Terminals at its foot' },
    { n: '4', region: 'centre', sel: '#center', where: 'Editor', what: 'files, diffs and reviews in tabs and splits' },
    { n: '5', region: 'bottom', sel: '#bpanel', where: 'Bottom pane', what: 'the Agent or the Terminals, one at a time' },
    { n: '6', region: 'rstrip', sel: '#rstrip', where: 'Right strip', what: 'Comments · PRs · Ticket · Plan · QA · Rounds · Env' },
    { n: '7', region: 'status', sel: '#statusbar', where: 'Status bar', what: 'branch, Pull, the ⌘K hint and ? for this Help' },
    { n: '', where: '⌘K · ⌘J', what: 'every command · switch workspace' },
    { n: '', where: 'Top tabs', what: 'Home · Board · Environments · Stats' },
    { n: '', where: 'Leaves your machine', what: 'only on a button you press that says so: Push, Approve, Merge' },
  ];

  // REGIONS are the shell map's regions, in the grid areas help.css draws.
  const REGIONS = PLACES.filter(p => p.region).map(p => ({ id: p.region, n: p.n, name: p.where }));

  // WHATS_NEW are the redesign's changes, one line each.
  const WHATS_NEW = [
    'Top tabs: Home · Board · Environments · Stats.',
    'The rail: every workspace as an avatar whose ring tells its state; » unfolds the Tree.',
    'Home lists every question for you, what blocks an agent first; Enter goes to the exact spot.',
    'The workspace header: where it stands, who acts next, and the one orange button.',
    'Panes keep their slots; ⤢ maximizes a pane, – folds it to its strip icon.',
    '⌘J: the workspace switcher with preview.',
    'Settings is a page: every setting, searchable, with its source.',
    'Help (this): shortcuts by area, colours and marks, a map of where things live.',
  ];

  // search is what matches q in every section: keyboard rows, marks, the other marks and places.
  function search(rows, q) {
    return {
      keyboard: filter(rows, q),
      marks: words(q).length ? MARKS.filter(m => hit(q, m.name, m.text, 'colour color mark ring')) : MARKS,
      places: words(q).length ? PLACES.filter(p => hit(q, p.where, p.what)) : PLACES,
      elsewhere: words(q).length ? ELSEWHERE.filter(e => hit(q, e.sample, e.text, 'colour color')) : ELSEWHERE,
    };
  }

  // found counts what a search found, over every section.
  const found = r => r.keyboard.length + r.marks.length + r.elsewhere.length + r.places.length;

  return { SECTIONS, GROUPS, MAX_TEXT, MAX_KEYS, GESTURES, SHORT, RULES, CONTEXTS, NEW_ROWS, MARKS, ELSEWHERE, PLACES, REGIONS, WHATS_NEW, groupOf, shorten, tidy, categorize, byGroup, filter, search, found };
})();

if (typeof module !== 'undefined') module.exports = helputil;
