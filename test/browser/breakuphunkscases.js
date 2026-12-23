'use strict';
// breakuphunkscases.js: the browser test of Break Up Changes splitting a file across groups, run in
// breakuphunks.html (run.mjs). Only files that can be split have an arrow; opening one reads its code
// once and shows each change this group holds; a proposal naming changes draws split rows, "2 of 3
// changes" with where the rest is, a link to it; a change moves by Move to, a drag and New group, a
// file whose changes are all back in one group is a plain row; the file's box selects its changes and
// shows a dash; the keyboard does it all from one tab stop; a dry run's warning marks the changes and
// the closed file, the footer counts them, its fixes clear it and Create stays on; a dry run refused
// for a branch there already says why until a rename lets one through; a Create refused
// for a file changed under it keeps the plan; and Create sends the files whole and the changes by id.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const dlg = () => document.querySelector('.modal.bk-dialog');
  const q = s => dlg() && dlg().querySelector(s);
  const qa = s => (dlg() ? [...dlg().querySelectorAll(s)] : []);
  const H = { s1: 'h1a2b3c4d5e', s2: 'h2b3c4d5e6f', s3: 'h3c4d5e6f70' };
  const unit = id => `api/store.go#${id}`;
  // buckets reads each group's rows: a file whole by its path, a file in part as path (k of n), an
  // open file's changes after it as #n
  const buckets = () => qa('.bk-bucket').map(b => [b.dataset.to, [...b.querySelectorAll('.bk-file, .bk-hunk')].map(r => (r.classList.contains('bk-hunk') ? `#${r.querySelector('.bk-hn').textContent}`
    : r.dataset.path + (r.classList.contains('bk-part') ? ` (${r.querySelector('.bk-count-of').textContent.split(' · ')[0]})` : '')))]);
  const row = (to, path = 'api/store.go') => q(`.bk-bucket[data-to="${to}"] .bk-file[data-path="${path}"]`);
  const change = (to, id) => q(`.bk-bucket[data-to="${to}"] .bk-hunk[data-unit="${unit(id)}"]`);
  const countOf = (to, path) => { const r = row(to, path); return r && r.querySelector('.bk-count-of') ? r.querySelector('.bk-count-of').textContent : null; };
  const stripOf = (to, path) => [...row(to, path).querySelectorAll('.bk-strip i')].map(i => (i.classList.contains('on') ? 1 : 0));
  const totalOf = to => q(`.bk-bucket[data-to="${to}"] :is(.bk-head, .bk-meta) > .bk-n`).textContent;
  const words = () => q('.bk-selwords').textContent;
  const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
  const drag = (from, to) => {
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const b = q(`.bk-bucket[data-to="${to}"]`);
    b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  };
  const posts = () => BREAKUP.calls.filter(c => c[0] === '/api/stacks/breakup');
  const dries = () => posts().filter(c => c[1].dry);
  const menuKeys = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => [(m.querySelector('.cb-mlabel') || m).textContent, (m.querySelector('.cb-mkbd') || {}).textContent || '']);
  const focused = () => { const a = document.activeElement; return a && (a.dataset.u || a.dataset.unit || (a.dataset.path ? `${a.dataset.path}@${a.dataset.to}` : a.className)); };
  // the code lines an open change shows: number, sign and text
  // shot holds the page at a state for qa's screenshots (breakuphunks.html#shots), the element shown
  // in view; a test run goes straight on
  const shot = (name, el) => {
    if (location.hash !== '#shots') return null;
    if (el) el.scrollIntoView({ block: 'center' });
    for (const t of document.querySelectorAll('#toast > .nb')) t.remove();
    return new Promise(r => { window.SHOT = { name, go: r }; });
  };
  const codeOf = el => [...el.querySelectorAll('.bk-ln')].map(l => `${l.querySelector('.bk-lno').textContent}${l.querySelector('.bk-sg').textContent}|${l.querySelector('.bk-lt').textContent}`);
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12' && wbprofile.isLoaded() && (wbprofile.get().dirs || {}).spaces === '/home/me/ws');
      CB.breakup.open();
      await until(() => q('.bk-buckets .bk-file'));

      check('only files that can be split have an arrow, and an expanded state', [qa('.bk-file .bk-tw:not(.bk-tw-none)').map(t => t.closest('.bk-file').dataset.path), qa('.bk-file[aria-expanded]').map(r => r.dataset.path)],
        [['api/cache.go', 'api/store.go', 'web/ui.js'], ['api/cache.go', 'api/store.go', 'web/ui.js']]);
      check('a file that moves whole says why on its tooltip', [q('.bk-file[data-path="api/cache_test.go"]').title, q('.bk-file[data-path="web/old.js"]').title], ['api/cache_test.go: added · moves whole: new file', 'web/old.js: deleted · moves whole: deleted']);
      check('a file not split: no strip, no count, its whole lines', [countOf(-1), !!row(-1).querySelector('.bk-strip'), row(-1).querySelector('.bk-n').textContent], [null, false, '+12 −4']);
      check('the list is one tab stop', qa('.bk-file[tabindex="0"], .bk-hunk[tabindex="0"]').length, 1);
      check('nothing read yet', BREAKUP.patches, {});
      await shot('1-rows-whole');

      // a proposal naming changes of store.go draws it split
      const done = BREAKUP.steps.find(s => s.type === 'done');
      done.data = { note: '', pieces: [
        { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'], hunks: { 'api/store.go': [H.s2] }, why: '' },
        { title: 'Use the cache in the UI', files: ['web/ui.js', 'web/old.js'], hunks: { 'api/store.go': [H.s1] }, why: '' },
      ] };
      q('.bk-propose').click();
      await until(() => qa('.bk-bucket').length === 3);
      check('a proposal with changes draws split rows', buckets(), [['-1', ['api/store.go (1 of 3 changes)']], ['0', ['api/cache.go', 'api/cache_test.go', 'api/store.go (1 of 3 changes)']], ['1', ['api/store.go (1 of 3 changes)', 'web/ui.js', 'web/old.js']]]);
      check('each says where the rest is', [countOf(0), countOf(1), countOf(-1)], ['1 of 3 changes · rest in G12, Not in a group', '1 of 3 changes · rest in G11, Not in a group', '1 of 3 changes · rest in G11, G12']);
      check('the strip fills the changes held, the lines are this group\'s share', [stripOf(0), stripOf(1), row(0).querySelector('.bk-n').textContent, row(1).querySelector('.bk-n').textContent], [[0, 1, 0], [1, 0, 0], '+6 −3', '+2 −0']);
      await shot('2-split-rows', row(0));
      check('a group\'s totals add up shares', [totalOf(0), totalOf(1)], ['3 files · +71 −3', '3 files · +10 −32']);
      check('a split row tells assistive tech its share', row(0).getAttribute('aria-label'), 'store.go in api, 1 of 3 changes');
      row(0).querySelector('.bk-rest[data-at="1"]').click();
      check('"rest in G12" goes to that row and flashes it', [focused(), row(1).classList.contains('bk-flash'), row(1).tabIndex], ['api/store.go@1', true, 0]);

      // opening reads the code once; every group's row of the file opens
      row(0).querySelector('[data-act="twist"]').click();
      await until(() => change(0, H.s2) && change(0, H.s2).querySelector('.bk-ln'));
      check('opening reads the file\'s code once, and it opens in every group', [BREAKUP.patches, [0, 1, -1].map(i => row(i).getAttribute('aria-expanded')), buckets()],
        [{ 'api/store.go': 1 }, ['true', 'true', 'true'], [['-1', ['api/store.go (1 of 3 changes)', '#3']], ['0', ['api/cache.go', 'api/cache_test.go', 'api/store.go (1 of 3 changes)', '#2']], ['1', ['api/store.go (1 of 3 changes)', '#1', 'web/ui.js', 'web/old.js']]]]);
      const c2 = change(0, H.s2);
      check('a change: its number, function, lines and counts', [...c2.querySelectorAll('.bk-hn, .bk-hfn, .bk-hat, .bk-n')].map(x => x.textContent), ['2', 'func (s *Store) Get(key string) (Token, bool)', 'lines 23–28', '+6 −3']);
      check('its code, ten lines, numbered as the workspace has them, then how many more', [codeOf(c2), c2.querySelector('.bk-more').textContent],
        [['22|func (s *Store) Get(key string) (Token, bool) {', '−|\tt, ok := s.items[key]', '−|\treturn t, ok', '−|}', '23+|\ts.mu.Lock()', '24+|\tdefer s.mu.Unlock()', '25+|\tt, ok := s.items[key]',
          '26+|\tif !ok || t.Expired(s.now()) {', '27+|\t\treturn Token{}, false', '28+|\t}'], '3 more lines']);
      await shot('3-open-with-code', change(0, H.s2));
      c2.querySelector('.bk-more').click();
      check('"3 more lines" opens the rest', codeOf(change(0, H.s2)).slice(10), ['29|\treturn t, true', '30|}', '31|']);
      check('a change with nothing more has no button', !!change(-1, H.s3).querySelector('.bk-more'), false);
      row(0).querySelector('[data-act="twist"]').click();
      check('closed, its changes go from every group', qa('.bk-hunk').length, 0);
      row(0).querySelector('[data-act="twist"]').click();
      await sleep(50);
      check('reopened, nothing is read again', [BREAKUP.patches, qa('.bk-hunk').length], [{ 'api/store.go': 1 }, 3]);

      // a click selects a change; Move to, with each group's number key, sends it
      change(0, H.s2).querySelector('.bk-hhead').click();
      check('a click on a change selects it; the words count changes', [words(), change(0, H.s2).getAttribute('aria-selected'), change(0, H.s2).querySelector('input').checked], ['1 change selected', 'true', true]);
      check('a change\'s name for assistive tech', change(0, H.s2).getAttribute('aria-label'), 'Change 2 of 3 in store.go, lines 23 to 28, in G11');
      q('.bk-moveto').click();
      await shot('4-move-to-menu');
      check('Move to shows each group\'s number key, 0 for none', menuKeys(), [['G11 · Add the token cache', '1'], ['G12 · Use the cache in the UI', '2'], ['Not in a group', '0']]);
      [...document.querySelectorAll('#menu .mi')][1].click();
      check('moved: the change leaves G11 and lands open in G12, outlined', [buckets(), change(1, H.s2).classList.contains('bk-landed')],
        [[['-1', ['api/store.go (1 of 3 changes)', '#3']], ['0', ['api/cache.go', 'api/cache_test.go']], ['1', ['api/store.go (2 of 3 changes)', '#1', '#2', 'web/ui.js', 'web/old.js']]], true]);
      await shot('5-moved-landed', change(1, H.s2));
      check('the strips, counts and totals tick over', [stripOf(1), countOf(1), countOf(-1), totalOf(0), totalOf(1)], [[1, 1, 0], '2 of 3 changes · rest in Not in a group', '1 of 3 changes · rest in G12', '2 files · +65 −0', '3 files · +16 −35']);
      await until(() => !q('.bk-landed'), 5000, 'the outline fades');

      // a drag: the file's part in G12 back to Not in a group makes it whole; a change dragged alone
      drag(row(1), -1);
      check('all its changes back in one group: a plain whole row', [buckets(), countOf(-1), row(-1).querySelector('.bk-n').textContent],
        [[['-1', ['api/store.go', '#1', '#2', '#3']], ['0', ['api/cache.go', 'api/cache_test.go']], ['1', ['web/ui.js', 'web/old.js']]], null, '+12 −4']);
      drag(change(-1, H.s2), 0);
      check('a change dragged to a group goes alone', buckets(), [['-1', ['api/store.go (2 of 3 changes)', '#1', '#3']], ['0', ['api/cache.go', 'api/cache_test.go', 'api/store.go (1 of 3 changes)', '#2']], ['1', ['web/ui.js', 'web/old.js']]]);

      // the file's box: a dash for some of its changes, all of them on a click
      change(-1, H.s1).querySelector('.bk-hhead').click();
      await shot('6-file-box-dash', row(-1));
      check('some of its changes selected: the file\'s box shows a dash', [row(-1).querySelector('input').indeterminate, row(-1).getAttribute('aria-selected'), row(-1).getAttribute('aria-label')], [true, 'false', 'store.go in api, 2 of 3 changes, some of its changes selected']);
      row(-1).click();
      check('a click on the file selects all its changes here', [row(-1).querySelector('input').indeterminate, row(-1).querySelector('input').checked, row(-1).getAttribute('aria-selected'), words()], [false, true, 'true', '2 changes selected']);
      row(-1).click();
      check('again, none', [row(-1).getAttribute('aria-selected'), words()], ['false', 'Select files or changes to move them']);
      q('.bk-file[data-path="api/cache.go"]').click();
      change(-1, H.s1).querySelector('.bk-hhead').click();
      check('the words say files and changes', words(), '1 file and 1 change selected');
      q('[data-act="clearsel"]').click();
      change(-1, H.s1).querySelector('.bk-hhead').click();
      change(-1, H.s3).querySelector('.bk-hhead').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      check('Shift selects across changes', [change(-1, H.s1).getAttribute('aria-selected'), change(-1, H.s3).getAttribute('aria-selected'), words()], ['true', 'true', '2 changes selected']);
      q('[data-act="clearsel"]').click();

      // New group from a selected change
      change(-1, H.s3).querySelector('.bk-hhead').click();
      q('[data-act="newpiece"]').click();
      check('New group from a selected change: it is the new group\'s, the title has the keyboard', [buckets()[3], document.activeElement === q('.bk-bucket[data-to="2"] .bk-title')], [['2', ['api/store.go (1 of 3 changes)', '#3']], true]);
      const t3 = q('.bk-bucket[data-to="2"] .bk-title');
      t3.value = 'Drop expired tokens';
      t3.dispatchEvent(new Event('input', { bubbles: true }));
      // code that arrives while a title is typed in redraws the list around it, not under it
      let release;
      BREAKUP.patchHold = new Promise(r => { release = r; });
      q('.bk-file[data-path="web/ui.js"] [data-act="twist"]').click();
      const typing = q('.bk-bucket[data-to="2"] .bk-title');
      typing.focus();
      typing.setSelectionRange(4, 4);
      release();
      BREAKUP.patchHold = null;
      await until(() => q('.bk-hunk[data-unit^="web/ui.js#"] .bk-ln'));
      check('code arriving while a title is typed in leaves the keyboard and its caret there', [document.activeElement === q('.bk-bucket[data-to="2"] .bk-title'), document.activeElement.selectionStart], [true, 4]);
      await shot('ui-open', q('.bk-file[data-path="web/ui.js"]'));
      q('.bk-file[data-path="web/ui.js"] [data-act="twist"]').click();

      // no mouse: ↓ → ↓ Space 2, from G11's second file
      row(0).querySelector('[data-act="twist"]').click();
      const start = q('.bk-bucket[data-to="0"] .bk-file[data-path="api/cache_test.go"]');
      start.focus();
      key(start, 'ArrowDown');
      check('↓ goes to the next row', focused(), 'api/store.go@0');
      key(document.activeElement, 'ArrowRight');
      check('→ opens the file, the keyboard stays on it', [row(0).getAttribute('aria-expanded'), focused()], ['true', 'api/store.go@0']);
      key(document.activeElement, 'ArrowDown');
      check('↓ goes into its changes, each read out', [focused(), document.activeElement.getAttribute('aria-label')], [unit(H.s2), 'Change 2 of 3 in store.go, lines 23 to 28, in G11']);
      key(document.activeElement, ' ');
      check('Space selects it', words(), '1 change selected');
      await shot('7-keyboard-on-a-change', document.activeElement);
      key(document.activeElement, '2');
      check('2 sends it to G12; the keyboard goes to the next row of the group it left', [buckets()[2], buckets()[1], focused(), qa('[tabindex="0"].bk-file, [tabindex="0"].bk-hunk').length],
        [['1', ['api/store.go (1 of 3 changes)', '#2', 'web/ui.js', 'web/old.js']], ['0', ['api/cache.go', 'api/cache_test.go']], 'api/cache_test.go@0', 1]);
      key(document.activeElement, 'ArrowLeft');
      key(document.activeElement, 'Home');
      check('Home goes to the first row', focused(), 'api/store.go@-1');
      key(document.activeElement, 'ArrowLeft');
      check('← closes an open file', row(-1).getAttribute('aria-expanded'), 'false');
      key(document.activeElement, 'ArrowRight');
      key(document.activeElement, 'ArrowDown');
      key(document.activeElement, 'ArrowLeft');
      check('← from a change goes to its file first, open', [focused(), row(-1).getAttribute('aria-expanded')], ['api/store.go@-1', 'true']);
      key(document.activeElement, 'ArrowDown');
      key(document.activeElement, 'ArrowDown', { shiftKey: true });
      check('Shift+↓ extends the selection', [words(), focused()], ['1 file and 1 change selected', 'api/cache.go@0']);
      key(document.activeElement, 'm');
      check('M opens Move to', menuKeys().map(r => r[1]), ['1', '2', '3', '0']);
      hideMenu();
      document.activeElement.blur();
      q('.bk-file[data-path="api/cache.go"][data-to="0"]').focus();
      key(document.activeElement, 'Escape');
      check('Esc clears the selection first, the dialog stays', [words(), !!dlg()], ['Select files or changes to move them', true]);
      change(1, H.s2).focus();
      key(document.activeElement, ' ');
      key(document.activeElement, 'n');
      check('N makes a new group of the selection, its title takes the keyboard', [buckets()[4], document.activeElement === q('.bk-bucket[data-to="3"] .bk-title')], [['3', ['api/store.go (1 of 3 changes)', '#2']], true]);
      change(3, H.s2).focus();
      key(document.activeElement, ' ');
      key(document.activeElement, '0');
      check('0 sends it to Not in a group', [buckets()[0], buckets()[4]], [['-1', ['api/store.go (2 of 3 changes)', '#1', '#2']], ['3', []]]);
      q('.bk-bucket[data-to="3"] [data-act="remove"]').click();
      change(-1, H.s1).focus();
      key(document.activeElement, ' ');
      key(document.activeElement, '1');
      change(-1, H.s2).focus();
      key(document.activeElement, ' ');
      key(document.activeElement, '2');
      check('the plan to warn about', buckets(), [['-1', []], ['0', ['api/cache.go', 'api/cache_test.go', 'api/store.go (1 of 3 changes)', '#1']], ['1', ['api/store.go (1 of 3 changes)', '#2', 'web/ui.js', 'web/old.js']], ['2', ['api/store.go (1 of 3 changes)', '#3']]]);

      // the dry run asks about a plan that splits a file; its warning, in orange, with its fixes
      const TEXT = 'G12 adds lines at this same spot. As separate PRs, whichever merges second will conflict.';
      BREAKUP.warn = b => {
        const g = i => ((b.pieces[i] || {}).hunks || {})['api/store.go'] || [];
        return b.mode === 'separate' && g(0).includes(H.s1) && g(1).includes(H.s2) ? [{ kind: 'conflict', path: 'api/store.go', groups: ['G11', 'G12'], hunks: [H.s1, H.s2], text: TEXT }] : [];
      };
      await until(() => dries().length && JSON.stringify(dries().at(-1)[1].pieces.map(p => p.hunks)) === JSON.stringify([{ 'api/store.go': [H.s1] }, { 'api/store.go': [H.s2] }, { 'api/store.go': [H.s3] }]), 20000, 'a dry run of the plan');
      check('the dry run sends the plan as Create would, dry', dries().at(-1)[1], { ws: STACK.SPACE, mode: 'stacked', dry: true, pieces: [
        { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'], hunks: { 'api/store.go': [H.s1] } },
        { title: 'Use the cache in the UI', files: ['web/ui.js', 'web/old.js'], hunks: { 'api/store.go': [H.s2] } },
        { title: 'Drop expired tokens', files: [], hunks: { 'api/store.go': [H.s3] } }] });
      check('stacked, no warning', qa('.bk-warn').length, 0);
      q('.dn-mode [data-mode="separate"]').click();
      await until(() => qa('.bk-hunk.bk-warn').length === 2, 20000, 'the warning lands');
      const box = change(0, H.s1).querySelector('.bk-warnbox');
      check('the warning on each change it is about, with its one-click fixes', [qa('.bk-hunk.bk-warn').map(x => x.dataset.unit), box.querySelector('.bk-warntext').textContent, [...box.querySelectorAll('.bk-fix')].map(b => b.textContent)],
        [[unit(H.s1), unit(H.s2)], TEXT, ['Move both to G11', 'Use Stacked']]);
      await shot('8-warning-open', change(0, H.s1));
      const fixBtn = box.querySelector('.bk-fix');
      fixBtn.focus();
      key(fixBtn, ' ');
      check('its fixes are in the tab order, and a key on one is the button\'s, not the row\'s', [[...box.querySelectorAll('.bk-fix')].map(x => x.tabIndex), words(), document.activeElement === fixBtn], [[0, 0], 'Select files or changes to move them', true]);
      const you = getComputedStyle(document.documentElement).getPropertyValue('--you').trim(), border = getComputedStyle(change(0, H.s1)).borderTopColor;
      check('it is orange, the attention colour', [you, border], ['#FF9800', 'rgb(255, 152, 0)']);
      check('the footer counts it, and Create stays on', [q('.bk-plan').textContent.endsWith('2 changes will conflict when the second PR merges.'), q('.ok').disabled], [true, false]);
      row(0).querySelector('[data-act="twist"]').click();
      check('closed, each row says how many of its changes will conflict', [row(0).querySelector('.bk-warned').textContent, row(1).querySelector('.bk-warned').textContent, row(2).querySelector('.bk-warned')], ['1 will conflict', '1 will conflict', null]);
      await shot('9-warning-closed', row(0));
      row(0).querySelector('[data-act="twist"]').click();
      change(0, H.s1).querySelector('[data-fix="stacked"]').click();
      await until(() => !qa('.bk-warn').length, 20000, 'Use Stacked clears it');
      check('Use Stacked switches the mode and the warning goes', [q('.dn-mode [aria-checked="true"]').dataset.mode, q('.bk-plan').textContent.includes('conflict')], ['stacked', false]);
      q('.dn-mode [data-mode="separate"]').click();
      await until(() => qa('.bk-hunk.bk-warn').length === 2, 20000, 'the warning again');
      change(1, H.s2).querySelector('[data-fix="gather"]').click();
      await until(() => !qa('.bk-warn').length, 20000, 'Move both clears it');
      check('Move both to G11 puts them together and the warning goes', [buckets()[1], q('.bk-plan').textContent.includes('conflict'), q('.ok').disabled],
        [['0', ['api/cache.go', 'api/cache_test.go', 'api/store.go (2 of 3 changes)', '#1', '#2']], false, false]);

      // a dry run refused for a branch there already says why, until a rename lets one through
      const THERE = 'a branch the pieces would make is there already: api: me/ACME-12-add-the-token-cache';
      BREAKUP.refuse = b => (b.pieces.some(p => p.title === 'Add the token cache') ? { error: THERE, collisions: ['api: me/ACME-12-add-the-token-cache'] } : null);
      const retitle = s => { const t = q('.bk-title[data-i="0"]'); t.value = s; t.dispatchEvent(new Event('input', { bubbles: true })); };
      q('.dn-mode [data-mode="stacked"]').click();
      await until(() => q('.err').textContent, 20000, 'the refusal shown');
      check('a dry run refused for a branch there already says why on the error line; Create stays on', [dries().at(-1)[1].mode, q('.err').textContent, q('.ok').disabled], ['stacked', THERE, false]);
      const asked = dries().length;
      retitle('Add the token cache again');
      await until(() => dries().length > asked && !q('.err').textContent, 20000, 'the rename asks again');
      check('renaming the group asks again, and the refusal goes', [dries().at(-1)[1].pieces[0].title, q('.err').textContent], ['Add the token cache again', '']);
      BREAKUP.refuse = () => null;
      retitle('Add the token cache');
      q('.dn-mode [data-mode="separate"]').click();
      await until(() => dries().at(-1)[1].mode === 'separate' && dries().at(-1)[1].pieces[0].title === 'Add the token cache', 20000, 'back to the plan');

      // a file changed while the dialog was open: Create is refused, the plan is kept over it read again
      const store = BREAKUP.changes.files.find(f => f.path === 'api/store.go');
      const NEW1 = 'h1ffffffff0', NEW4 = 'h6a7b8c9d0e';
      store.hunks = [{ ...store.hunks[0], id: NEW1, add: 3 }, store.hunks[1], store.hunks[2], { id: NEW4, n: 4, old: [80, 0], new: [84, 2], add: 2, del: 0, head: 'func (s *Store) Len() int', cut: true }];
      store.add = 15;
      BREAKUP.code['api/store.go'] = [{ ...BREAKUP.code['api/store.go'][0], id: NEW1, add: ['\t"sync"', '\t"time"', '\t"errors"'] }, BREAKUP.code['api/store.go'][1], BREAKUP.code['api/store.go'][2],
        { id: NEW4, n: 4, before: ['}'], del: [], add: ['func (s *Store) Len() int { return len(s.items) }', ''], after: [], more: 0 }];
      const made = posts().length;
      q('.ok').click();
      await until(() => q('.bk-stale'), 20000, 'the stale line');
      check('refused: the dialog and its groups stay; the new changes are in Not in a group', [!!dlg(), buckets()],
        [true, [['-1', ['api/store.go (2 of 4 changes)', '#1', '#4']], ['0', ['api/cache.go', 'api/cache_test.go', 'api/store.go (1 of 4 changes)', '#2']], ['1', ['web/ui.js', 'web/old.js']], ['2', ['api/store.go (1 of 4 changes)', '#3']]]]);
      check('a line says what changed and where its new changes went, in orange', [q('.bk-stale').textContent, getComputedStyle(q('.bk-stale')).borderTopColor !== getComputedStyle(q('.bk-bucket')).borderTopColor],
        ['api/store.go changed while this was open. Its 2 new changes are in Not in a group; everything else is where you put it.', true]);
      await shot('10-stale', q('.bk-stale'));
      check('the changed file\'s code is read again, the titles kept', [BREAKUP.patches['api/store.go'], qa('.bk-title').map(t => t.value)], [2, ['Add the token cache', 'Use the cache in the UI', 'Drop expired tokens']]);
      check('the refusal was the only Create sent', posts().slice(made).filter(c => !c[1].dry).length, 1);

      // Create sends each file whole under files and each file in part under hunks, by id
      q('.ok').click();
      // Create is a job the dialog shows to its end (bg-work round 2); Done closes it
      await until(() => dlg() && dlg().dataset.state === 'done');
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());
      const sent = posts().filter(c => !c[1].dry).at(-1)[1];
      check('Create sends the files whole and the changes by id', sent, { ws: STACK.SPACE, mode: 'separate', pieces: [
        { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'], hunks: { 'api/store.go': [H.s2] } },
        { title: 'Use the cache in the UI', files: ['web/ui.js', 'web/old.js'] },
        { title: 'Drop expired tokens', files: [], hunks: { 'api/store.go': [H.s3] } }] });

      // ---- a block cut by its lines: the new file api/cache.go is one added block of 40 lines
      const C = 'h9c0ffee123', cu = k => `api/cache.go#${C}:${k}`;
      const parts = to => qa(`.bk-bucket[data-to="${to}"] .bk-hunk[data-path="api/cache.go"]`).map(x => [...x.querySelectorAll('.bk-hn, .bk-hfn, .bk-hat, .bk-n')].map(y => y.textContent));
      const lno = (to, k) => q(`.bk-bucket[data-to="${to}"] .bk-ln[data-u="${cu(k)}"] .bk-lno`);
      const part = (to, ref) => q(`.bk-bucket[data-to="${to}"] .bk-hunk[data-unit="api/cache.go#${ref}"]`);
      const crow = to => row(to, 'api/cache.go');
      BREAKUP.warn = b => (b.mode === 'separate' && b.pieces.filter(p => (p.hunks || {})['api/cache.go']).length > 1
        ? [{ kind: 'conflict', path: 'api/cache.go', groups: ['G11', 'G12'], hunks: b.pieces.flatMap(p => (p.hunks || {})['api/cache.go'] || []), text: 'Both groups add lines at the same spot in cache.go.' }] : []);
      done.data = { note: '', pieces: [
        { title: 'Add the token cache', files: ['api/cache_test.go'], hunks: { 'api/cache.go': [`${C}:1-27`] }, why: '' },
        { title: 'Store', files: ['api/store.go', 'web/ui.js', 'web/old.js'], hunks: { 'api/cache.go': [`${C}:28-40`] }, why: '' },
      ] };
      CB.breakup.open();
      await until(() => q('.bk-buckets .bk-file'));
      q('.bk-propose').click();
      await until(() => qa('.bk-bucket').length === 3);
      check('a proposal with a cut draws its parts', [buckets()[1], buckets()[2], countOf(0, 'api/cache.go'), stripOf(0, 'api/cache.go')],
        [['0', ['api/cache.go (1 of 2 changes)', 'api/cache_test.go']], ['1', ['api/cache.go (1 of 2 changes)', 'api/store.go', 'web/ui.js', 'web/old.js']], '1 of 2 changes · rest in G12', [1, 0]]);
      crow(0).querySelector('[data-act="twist"]').click();
      await until(() => lno(0, 1) && lno(1, 28));
      check('each part a row: its letter, its own first line, its lines', [parts(0), parts(1)],
        [[['1a', 'package api', 'lines 1–27', '+27 −0']], [['1b', 'func (c *Cache) Drop(key string) {', 'lines 28–40', '+13 −0']]]);
      q('.dn-mode [data-mode="separate"]').click();
      await until(() => qa('.bk-hunk.bk-warn').length === 2, 20000, 'the cut block warns in Separate');
      check('in Separate the cut block carries the warning, on both parts', qa('.bk-hunk.bk-warn').map(x => x.dataset.ref), [`${C}:1-27`, `${C}:28-40`]);
      await shot('13-cut-block-warning', part(1, `${C}:28-40`));
      part(0, `${C}:1-27`).querySelector('[data-fix="gather"]').click();
      await until(() => !qa('.bk-warn').length, 20000, 'Move both clears it');
      check('Move both puts the block back together: one change, whole', [buckets()[1], parts(0)], [['0', ['api/cache.go', '#1', 'api/cache_test.go']], [['1', 'package api', 'lines 1–40 · can be cut', '+40 −0']]]);
      q('.dn-mode [data-mode="stacked"]').click();

      // line numbers respond only on a change that can be cut
      row(1, 'api/store.go').querySelector('[data-act="twist"]').click();
      await until(() => change(1, H.s2) && change(1, H.s2).querySelector('.bk-ln'));
      check('a change that replaces lines says it moves whole; its numbers select nothing of their own', [change(1, H.s2).querySelector('.bk-code').title, change(1, H.s2).querySelectorAll('.bk-lno-cut').length],
        ['This change replaces lines, so it moves whole', 0]);
      change(1, H.s2).querySelector('.bk-lno').click();
      check('a click there selects the change, as anywhere on it', words(), '1 change selected');
      q('[data-act="clearsel"]').click();
      row(1, 'api/store.go').querySelector('[data-act="twist"]').click();

      // click, Shift+click
      check('ten lines shown, the rest behind "30 more lines"', [qa('.bk-bucket[data-to="0"] .bk-hunk[data-path="api/cache.go"] .bk-ln').length, part(0, C).querySelector('.bk-more').textContent], [10, '30 more lines']);
      lno(0, 9).click();
      check('a click on a line number selects the line, and the change opens past ten lines', [words(), qa('.bk-bucket[data-to="0"] .bk-hunk[data-path="api/cache.go"] .bk-ln').length, part(0, C).getAttribute('aria-selected')],
        ['Line 9 of change 1 selected', 40, 'false']);
      lno(0, 9).click();
      lno(0, 28).click();
      lno(0, 32).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      check('Shift+click selects the run; the bar names the lines', [words(), [28, 29, 32, 33].map(k => lno(0, k).parentElement.classList.contains('on'))], ['Lines 28–32 of change 1 selected', [true, true, true, false]]);
      check('a change with some lines selected shows a dash', [part(0, C).querySelector('.bk-hhead input').indeterminate, part(0, C).getAttribute('aria-label')], [true, 'Change 1 of 1 in cache.go, lines 1 to 40, in G11, some of its lines selected']);
      await shot('11-lines-selected', lno(0, 28));
      part(0, C).focus();
      key(part(0, C), '2');
      check('2 cuts them out to G12: parts 1a and 1c stay, 1b goes', [parts(0), parts(1)],
        [[['1a', 'package api', 'lines 1–27', '+27 −0'], ['1c', 'func (c *Cache) Len() int {', 'lines 33–40', '+8 −0']], [['1b', 'func (c *Cache) Drop(key string) {', 'lines 28–32', '+5 −0']]]);
      check('the rows count the parts, the strip gains a cell', [countOf(0, 'api/cache.go'), countOf(1, 'api/cache.go'), stripOf(0, 'api/cache.go'), stripOf(1, 'api/cache.go'), part(1, `${C}:28-32`).getAttribute('aria-label')],
        ['2 of 3 changes · rest in G12', '1 of 3 changes · rest in G11', [1, 0, 1], [0, 1, 0], 'Change 1b of 3 in cache.go, lines 28 to 32, in G12']);
      await until(() => dries().length && JSON.stringify(dries().at(-1)[1].pieces.map(p => p.hunks)) === JSON.stringify([{ 'api/cache.go': [`${C}:1-27`, `${C}:33-40`] }, { 'api/cache.go': [`${C}:28-32`] }]), 20000, 'the dry run names the parts');
      await shot('12-cut-parts', part(1, `${C}:28-32`));

      // a double-click takes the block; a drag down the numbers takes the lines it passes
      lno(0, 35).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      check('a double-click on a line number takes its block, up to the blank lines', words(), 'Lines 34–38 of change 1 selected');
      q('[data-act="clearsel"]').click();
      lno(0, 22).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }));
      lno(0, 23).dispatchEvent(new MouseEvent('mouseover', { bubbles: true, buttons: 1 }));
      lno(0, 24).dispatchEvent(new MouseEvent('mouseover', { bubbles: true, buttons: 1 }));
      lno(0, 24).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      q('.bk-bucket[data-to="0"] .bk-hunk[data-path="api/cache.go"] .bk-code').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      check('a drag down the numbers selects the lines it passes; the click it ends in does nothing more', words(), 'Lines 22–24 of change 1 selected');
      q('[data-act="clearsel"]').click();

      // the same by keyboard: Enter, Shift+↓, ⌥Shift+↓, 2
      part(0, `${C}:33-40`).focus();
      key(document.activeElement, 'Enter');
      check('Enter goes into the change\'s lines, each read out', [focused(), document.activeElement.getAttribute('aria-label')], [cu(33), 'Line 33 of change 1 in cache.go, in G11']);
      key(document.activeElement, 'ArrowDown', { shiftKey: true });
      key(document.activeElement, 'ArrowDown', { shiftKey: true, altKey: true });
      await shot('14-lines-by-keyboard', document.activeElement);
      check('Shift+↓ selects a run, ⌥Shift+↓ takes it to the end of the block', [words(), focused()], ['Lines 33–38 of change 1 selected', cu(38)]);
      key(document.activeElement, '2');
      check('2 sends the lines; touching parts in one group are one part', [parts(0), parts(1), focused()],
        [[['1a', 'package api', 'lines 1–27', '+27 −0'], ['1c', '// Cache is safe for use by several goroutines.', 'lines 39–40', '+2 −0']], [['1b', 'func (c *Cache) Drop(key string) {', 'lines 28–38', '+11 −0']], 'api/cache_test.go@0']);
      part(1, `${C}:28-38`).focus();
      key(document.activeElement, 'Enter');
      key(document.activeElement, 'ArrowLeft');
      check('← goes back to the change', focused(), `api/cache.go#${C}:28-38`);
      key(document.activeElement, ' ');
      key(document.activeElement, '1');
      check('moved back, the block is change 1 again, the file whole', [buckets()[1], buckets()[2], parts(0)],
        [['0', ['api/cache.go', '#1', 'api/cache_test.go']], ['1', ['api/store.go', 'web/ui.js', 'web/old.js']], [['1', 'package api', 'lines 1–40 · can be cut', '+40 −0']]]);
      q('.ok').click();
      // Create is a job the dialog shows to its end (bg-work round 2); Done closes it
      await until(() => dlg() && dlg().dataset.state === 'done');
      q('.row-btns [data-act="done"]').click();
      await until(() => !dlg());
      check('Create names no part', posts().filter(c => !c[1].dry).at(-1)[1], { ws: STACK.SPACE, mode: 'stacked', pieces: [
        { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'] }, { title: 'Store', files: ['api/store.go', 'web/ui.js', 'web/old.js'] }] });
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
