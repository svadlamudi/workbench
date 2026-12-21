'use strict';
// paletteidecases.js: the browser tests of the ⌘K palette's IDE and its places, run in
// paletteide.html (run.mjs): from an editor, an action of the editor found by its name with its ⌘K
// chord shown, run on that editor once the palette closed; the / scope's recent files, then the
// files GET /api/find answers in its order once typing paused, a late answer never moving the row
// Enter runs, but a file named whole arriving takes over from Find in files: “…”; words that match
// nothing list Find in files: “…”, whose Enter opens Find in Files on them; a path:line typed in the
// All scope, its file the top hit, opened at the line; the :
// scope's line; the @ scope's symbols of the file; the ~ scope's workspaces and terminals, ~ alone leading with the workspaces that need you, then the tab strip's, Tab into
// a workspace's actions and Close Tab, a terminal's Clear History a write that is the active row only
// once typed for; the recents: the workspace shown leading the next empty state, but not in that
// workspace; F1 in an editor, the palette on its commands, the editor's actions first, every one, its
// own Command Palette left out, Backspace in the empty box going back to everything; the keys that
// search setting their scope in the palette; / alone's Recent Files and :line; @ alone's outline,
// indented; the % scope's lines of the files. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const pal = CB.palette;
  const MOD = pal.mac ? { metaKey: true } : { ctrlKey: true };
  const codeOf = k => ({ Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp' }[k] || (k.length === 1 ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k));
  function key(k, opts = {}, target = document.activeElement) {
    const e = new KeyboardEvent(opts.type || 'keydown', { key: k, code: opts.code || codeOf(k), bubbles: true, cancelable: true, metaKey: !!opts.metaKey, ctrlKey: !!opts.ctrlKey, shiftKey: !!opts.shiftKey, altKey: !!opts.altKey });
    target.dispatchEvent(e);
    return e;
  }
  // enter is a whole Enter: its keydown, and its keyup, which the palette swallows after a run
  const enter = (opts = {}) => { const t = document.activeElement; key('Enter', opts, t); key('Enter', { ...opts, type: 'keyup' }, document.activeElement); };
  const cmdK = target => key('k', { code: 'KeyK', ...MOD }, target);
  const q = () => document.querySelector('.pal-q');
  function type(text) { const i = q(); i.value = text; i.setSelectionRange(text.length, text.length); i.dispatchEvent(new Event('input', { bubbles: true })); }
  const state = () => pal.state();
  const rowEl = id => [...document.querySelectorAll('.pal-row')].find(e => e.dataset.id === id);
  const named = name => CALLS.filter(c => c[0] === name);
  const reset = () => { CALLS.length = 0; };
  const moveTo = id => { for (let i = 0; i < 40 && state().active !== id; i++) key('ArrowDown'); return state().active === id; };
  const HOME = '/home/you/code';

  async function main() {
    // from an editor: an action of the editor, its ⌘K chord shown, run on that editor
    const ed = document.getElementById('ed');
    ed.focus();
    cmdK(ed);
    type('add line comm');
    const row = rowEl('ed:editor.action.addCommentLine');
    check('from an editor its actions are rows, Monaco\'s ⌘K chord shown beside Add Line Comment', { active: state().active, keys: row && row.querySelector('.pal-k').textContent },
      { active: 'ed:editor.action.addCommentLine', keys: pal.mac ? '⌘K ⌘C' : 'Ctrl+K Ctrl+C' });
    check('the actions a command stands for are that command\'s rows', { save: state().rows.includes('ed:cb.save') }, { save: false });
    reset();
    enter();
    check('Enter closes the palette, then runs the action on that editor, which has the keyboard', { shown: state().shown, ran: named('ed.run') }, { shown: false, ran: [['ed.run', 'editor.action.addCommentLine', true]] });
    cmdK(ed);
    type('send to claude');
    check('Send to Claude Code says it writes the terminal', { mark: rowEl('ed:cb.sendToClaude').querySelector('.pal-mark').textContent }, { mark: 'terminal' });
    key('Escape');

    // the / scope: the recent files at once, then the server's files, in its order, a late answer
    // never moving the row Enter runs
    document.getElementById('tree').focus();
    cmdK(document.getElementById('tree'));
    type('/');
    check('/ alone lists the recent files, but the one in front', state().rows, ['file:' + HOME + '/api/main.go']);
    reset();
    SERVER.hold = true;
    type('hand');
    check('typed, the files asked for: no loading row for LOADING_AFTER (W65)', state().rows, []);
    await sleep(120);
    check('one ask, once typing paused', named('api'), [['api', 'find', 'hand']]);
    await sleep(200);
    check('a loading row once the files are asked for longer than LOADING_AFTER', state().rows, ['loading:files']);
    SERVER.release();
    await sleep(30);
    check('the files as the server ordered them', state().rows, ['file:' + HOME + '/api/upload/handler.go', 'file:' + HOME + '/api/worker/handler_test.go', 'file:' + HOME + '/api/cmd/handlers.go']);
    key('ArrowDown');
    reset();
    enter();
    check('Enter opens the one moved to, the editor first out from under the Dashboard', CALLS.filter(c => c[0] === 'openFile' || c[0] === 'revealEditor'), [['revealEditor'], ['openFile', HOME + '/api/worker/handler_test.go', { focus: true }]]);
    cmdK(document.getElementById('tree'));
    type('retry');
    const before = state().active;
    await sleep(120);
    SERVER.release();
    await sleep(30);
    check('in the All scope the files answering late come below, the row Enter runs unchanged', { place: before.startsWith('ws:'), same: state().active === before, files: state().rows.some(id => id.startsWith('file:')) },
      { place: true, same: true, files: true });
    key('Escape');

    // a file's name typed whole: Find in files is the active row while the files are asked for, and
    // the file named takes over once it arrives
    cmdK(document.getElementById('tree'));
    type('handlers.go');
    check('a file name nothing local matches: Find in files: “…” is the active row while the files are asked for', state().active, 'find:text');
    await sleep(120);
    SERVER.release();
    await sleep(30);
    check('the file it names, once it arrives, is the active row', state().active, 'file:' + HOME + '/api/cmd/handlers.go');
    reset();
    enter();
    check('and Enter opens it', named('openFile'), [['openFile', HOME + '/api/cmd/handlers.go', { focus: true }]]);
    SERVER.hold = false;

    // words that match nothing, no file's name either: Find in files: “…”, Enter opening Find in
    // Files on them
    const files = SERVER.find;
    SERVER.find = [];
    cmdK(document.getElementById('tree'));
    type('zzqx retry');
    await sleep(120);
    SERVER.find = files;
    check('nothing found beside a workspace: Find in files: “…” is listed and active', { msg: !!document.querySelector('.pal-message'), active: state().active, keys: rowEl('find:text') && rowEl('find:text').querySelector('.pal-k').textContent }, { msg: true, active: 'find:text', keys: pal.keyText('Mod+Shift+F') });
    reset();
    enter();
    check('Enter opens Find in Files on the words', named('find.open'), [['find.open', { query: 'zzqx retry' }]]);

    // path:line in the All scope: its file the top hit, opened at the line
    cmdK(document.getElementById('tree'));
    type('main.go:42');
    check('a path:line typed of a file the page knows makes it the top hit at once', { top: document.querySelector('.pal-sec') && document.querySelector('.pal-sec').textContent, active: state().active }, { top: 'Top hit', active: 'file:' + HOME + '/api/main.go' });
    await sleep(150);
    check('the server\'s answer leaves it so', state().active, 'file:' + HOME + '/api/main.go');
    reset();
    enter();
    check('Enter opens it at the line', named('openFile'), [['openFile', HOME + '/api/main.go', { line: 41, col: 0, center: true, focus: true }]]);

    // the : scope and the @ scope
    cmdK(document.getElementById('tree'));
    type(':12');
    check(': goes to a line of the file in front', { rows: state().rows, title: rowEl('line:go').querySelector('.pal-t').textContent }, { rows: ['line:go'], title: 'Go to Line 12' });
    reset();
    enter();
    check('Enter goes there', named('openFile'), [['openFile', HOME + '/api/worker/retry.go', { line: 11, col: 0, center: true, focus: true }]]);
    cmdK(document.getElementById('tree'));
    type('@ret');
    check('@ lists the symbols of the file at once', state().rows[0], `sym:${HOME}/api/worker/retry.go:40:5`);
    await sleep(250);
    check('then the workspace\'s, once asked', state().rows.includes(`sym:${HOME}/api/policy/retry.go:9:5`), true);
    key('Escape');

    // ~ alone: the workspaces first, the one that needs you leading, then the tab strip's order
    {
      const was = CB.inventory, needy = TABS[2].path;
      CB.inventory = { get: path => ({ path, you: path === needy }), bucket: it => (it.you ? 'you' : 'idle') };
      cmdK(document.getElementById('tree'));
      type('~');
      await sleep(60);
      const ws = state().rows.filter(id => id.startsWith('ws:'));
      check('~ alone: the workspace that needs you first, then the tabs in strip order, then the other places', [state().rows[0], ws.slice(0, 3), state().rows.indexOf(ws[ws.length - 1]) < state().rows.findIndex(id => !id.startsWith('ws:'))],
        ['ws:' + needy, ['ws:' + needy, 'ws:' + TABS[0].path, 'ws:' + TABS[1].path], true]);
      key('Escape');
      CB.inventory = was;
    }

    // the ~ scope: a workspace's actions, Close Tab
    cmdK(document.getElementById('tree'));
    type('~proj-123');
    check('~ finds a ticket\'s workspace by its key', state().active, 'ws:' + HOME + '/spaces/PROJ-123');
    key('Tab');
    check('Tab lists its actions, the crumb its key', { crumb: document.querySelector('.pal-chip').textContent, rows: state().rows.length >= 10, close: state().rows.includes('wa:close') }, { crumb: 'PROJ-123 ›', rows: true, close: true });
    type('close');
    reset();
    enter();
    check('Close Tab closes the workspace\'s tab', named('ws.close'), [['ws.close', HOME + '/spaces/PROJ-123']]);

    // a terminal: its Clear History waits until typed for
    cmdK(document.getElementById('tree'));
    type('~api-sh');
    await sleep(50);
    check('~ finds a terminal by its session\'s name', state().active, 'term:api-sh');
    key('Tab');
    check('its actions start on Show, the first that is no write', state().active, 'ta:show');
    type('cl');
    check('"cl" lists Clear History but never makes it the row Enter runs', { listed: state().rows.includes('ta:clear'), active: state().active !== 'ta:clear' }, { listed: true, active: true });
    type('clear');
    check('"clear" does', state().active, 'ta:clear');
    reset();
    enter();
    check('Enter clears that session\'s history', named('term.clear'), [['term.clear', 'api-sh']]);

    // the recents: a workspace shown leads the next empty state, but not in that workspace
    cmdK(document.getElementById('tree'));
    type('~web');
    reset();
    enter();
    check('Enter shows the workspace', named('ws.open'), [['ws.open', HOME + '/web']]);
    document.getElementById('tree').focus();
    cmdK(document.getElementById('tree'));
    check('opened in that workspace, it is left out of Recent', state().rows.includes('ws:' + HOME + '/web'), false);
    key('Escape');
    CB.ws.open(HOME + '/api');
    cmdK(document.getElementById('tree'));
    check('elsewhere it leads Recent, the active row', { first: state().rows[0], active: state().active }, { first: 'ws:' + HOME + '/web', active: 'ws:' + HOME + '/web' });
    key('Escape');

    // F1 in an editor: the palette on its commands, Workbench's first; the editor's actions only for
    // what is typed, after them, Monaco's own Command Palette left out
    const secs = () => [...document.querySelectorAll('.pal .pal-sec')].map(h => h.textContent);
    const tree = document.getElementById('tree');
    ed.focus();
    reset();
    const f1 = key('F1', { code: 'F1' }, ed);
    check('F1 in an editor opens the palette on its commands, the key taken before the editor', { shown: state().shown, scope: state().scope, chip: document.querySelector('.pal-chip').textContent, origin: pal.context().origin, taken: f1.defaultPrevented },
      { shown: true, scope: '>', chip: 'Commands', origin: 'editor', taken: true });
    check('with nothing typed, Workbench\'s commands and no editor action', { first: secs()[0], eds: state().rows.filter(id => id.startsWith('ed:')).length, active: state().active.startsWith('cmd:') },
      { first: 'Commands', eds: 0, active: true });
    type('o');
    check('typed words find the editor\'s actions too, in their own section after Workbench\'s; its own Command Palette left out', { last: secs().includes('Editor') && secs().indexOf('Editor') > secs().indexOf('Commands'), fold: state().rows.includes('ed:editor.foldAll'), format: state().rows.includes('ed:editor.action.formatDocument'), palette: state().rows.some(id => /quickCommand/.test(id)) },
      { last: true, fold: true, format: true, palette: false });
    type('');
    key('Backspace');
    check('Backspace in the empty box goes back to everything', { shown: state().shown, scope: state().scope, chip: document.querySelector('.pal-chip').classList.contains('hidden') }, { shown: true, scope: '', chip: true });
    key('Escape');
    key('F1', { code: 'F1' }, ed);
    type('fold');
    reset();
    enter();
    check('Enter runs the action on that editor, which has the keyboard', named('ed.run'), [['ed.run', 'editor.foldAll', true]]);
    tree.focus();
    key('F1', { code: 'F1' }, tree);
    check('F1 outside an editor is not the palette\'s', state().shown, false);

    // the keys that search set their scope in the palette, keeping what was typed
    cmdK(tree);
    type('retry');
    key('p', { code: 'KeyP', ...MOD });
    check('Go to File\'s key sets the files\' scope, keeping what was typed', { scope: state().scope, query: state().query, chip: document.querySelector('.pal-chip').textContent }, { scope: '/', query: 'retry', chip: 'Files' });
    key('N', { code: 'KeyN', shiftKey: true, ...MOD });
    check('Go to Symbol\'s the symbols\'', state().scope, '@');
    key('e', { code: 'KeyE', ...MOD });
    check('Recent Files\' the files\'', state().scope, '/');
    key('Escape');

    // / alone: Recent Files; :line a line of the file in front
    window.fileIcon = name => `<i data-fi="${name.endsWith('.go') ? 'go' : 'file'}"></i>`;
    cmdK(tree);
    type('/');
    check('/ alone lists the recent files under Recent Files', secs(), ['Recent Files']);
    // a3-04: a file's row wears the tree's icon of its type (app.js's fileIcon, a stand-in here), and
    // no chevron (a chevron folds or drills)
    {
      const files = [...document.querySelectorAll('.pal-row')].filter(e => /^file:/.test(e.dataset.id || ''));
      check('Go to File rows wear the tree\'s typed icon and end in no chevron',
        { some: files.length > 0, icons: files.map(e => (e.querySelector('.pal-ic [data-fi]') || { dataset: {} }).dataset.fi === (e.dataset.id.endsWith('.go') ? 'go' : 'file')).every(Boolean), chevrons: files.filter(e => /›/.test((e.querySelector('.pal-more') || {}).textContent || '')).length },
        { some: true, icons: true, chevrons: 0 });
      delete window.fileIcon;
    }
    type(':12');
    check(':line in the files\' scope goes to a line of the file in front', state().rows, ['line:go']);
    key('Escape');

    // @ alone: the file's outline in its order under Structure, indented by depth
    cmdK(tree);
    type('@');
    const backoff = rowEl(`sym:${HOME}/api/worker/retry.go:12:6`);
    check('@ alone lists the file\'s outline in its order, under Structure, indented by its depth', { secs: secs(), rows: state().rows, indent: backoff && getComputedStyle(backoff.querySelector('.pal-ic')).marginLeft },
      { secs: ['Structure'], rows: [`sym:${HOME}/api/worker/retry.go:40:5`, `sym:${HOME}/api/worker/retry.go:12:6`], indent: '12px' });
    key('Escape');

    // % : the lines of the files that hold the words, opened at the match; then Find in Files
    cmdK(tree);
    reset();
    type('%retry');
    check('% shows its scope, and no loading row while the files are searched for less than LOADING_AFTER (W65)', { chip: document.querySelector('.pal-chip').textContent, rows: state().rows }, { chip: 'Text', rows: [] });
    await sleep(260);
    const line = `text:${HOME}/api/worker/retry.go:41:6`;
    check('then each line that holds them, its text bold where it does and where it is, and Find in Files on them last', { asked: named('api'), rows: state().rows, t: rowEl(line).querySelector('.pal-t').innerHTML, s: rowEl(line).querySelector('.pal-s').textContent },
      { asked: [['api', 'findinfiles', 'retry']], rows: [line, 'text:all'], t: 'for <b>retry</b> := 0; retry &lt; max; retry++ {', s: 'worker/retry.go:42' });
    reset();
    enter();
    check('Enter opens the file at the match', named('openFile'), [['openFile', HOME + '/api/worker/retry.go', { line: 41, col: 6, center: true, focus: true }]]);
    cmdK(tree);
    type('%retry');
    await sleep(260);
    key('ArrowUp');
    reset();
    enter();
    check('Find in Files: “…” opens the Find tab on the words, with every match', named('find.open'), [['find.open', { query: 'retry' }]]);
    check('the page threw no error', ERRORS, []);
  }

  addEventListener('DOMContentLoaded', async () => {
    try { await main(); } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
