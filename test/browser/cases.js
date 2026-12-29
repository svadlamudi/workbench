'use strict';
// cases.js: the browser tests of the comments on documents and of the PRs tab, run in
// harness.html (run.mjs): the passages selections map to in the Plan tab and the Report (on the
// made-up plan, the testdata QA report and hand-off) and on a document of edge cases (fences in a
// quote and a deep item, line breaks inline constructs swallow, raw HTML naming lines); no forged
// attribute left in the DOM; every text node of both views owned or derived; a comment made, its
// thread, highlight and the zebra under it; one saved outdated, in the strip; a re-render held by a
// selection and by a box, its sign saying what changed; a box across a document switch, and its
// report kept shown once it is saved; another passage commented on while a box holds typed text,
// which asks first in the confirmation dialog; the boxes being written, which Submit Review… asks for first;
// typing in a box while the document is read again, and Show giving the box the keyboard back, its
// passage gone too; the pointer taking over from the block cursor; a thread's order, a bar's extent
// and the strip as the plans listed change; the Report left for the Gallery; the capture the lightbox
// shows gone from its folder while the comment being written asks whether to discard it, the lightbox
// closing once Discard is answered; the Artifacts tool's button on the strip following the ticket as
// the board sees it move on; J and K while comments are off; the PRs tab's head at every width of the
// panel up to its default; Ready for review on a draft's entry, its confirm (the confirmation dialog),
// its busy button and how it went; and the page's docLocate on the fixture the Go tests read too. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const frame = () => new Promise(r => requestAnimationFrame(() => r()));

  // textRange is a range over text of root (its nth occurrence), from..from+len within it.
  function textRange(root, text, nth = 0, from = 0, len = text.length) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let k = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(text);
      if (i < 0 || n.parentElement.closest('[data-derived]') || k++ < nth) continue;
      const r = document.createRange();
      r.setStart(n, i + from);
      r.setEnd(n, i + from + len);
      return r;
    }
    return null;
  }
  function spanRange(root, a, b) {
    const ra = textRange(root, a), rb = textRange(root, b);
    if (!ra || !rb) return null;
    const r = document.createRange();
    r.setStart(ra.startContainer, ra.startOffset);
    r.setEnd(rb.endContainer, rb.endOffset);
    return r;
  }
  // tripleClick is a range over a block's text ending at offset 0 of the next block, as a
  // triple-click in Chrome leaves it.
  function tripleClick(root, text) {
    const r0 = textRange(root, text);
    if (!r0) return null;
    const el = r0.startContainer.parentElement.closest('[data-line]'), next = el.nextElementSibling, r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(next.firstChild || next, 0);
    return r;
  }
  const passage = (root, md, r) => { const p = r ? CB.docComments.passage(root, md, r) : undefined; return p ? [p.start, p.end] : p === null ? null : 'no range'; };
  const select = r => { const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
  const key = (target, k) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const type = async (ta, text) => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); document.execCommand('insertText', false, text); await frame(); };
  const boxOf = root => root.querySelector('.dc-box');
  const caret = ta => [ta.selectionStart, ta.selectionEnd];

  // invariant: every text node of a view's document is its text, with an owner with lines, or
  // Workbench's, under [data-derived]
  function invariant(label, root) {
    const bad = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.data.trim() || n.parentElement.closest('[data-derived]')) continue;
      if (!CB.docComments.owns(root, n)) bad.push(n.data.trim().slice(0, 50));
    }
    check(label, bad, []);
  }

  function showPane(tab) {
    ACTIVE = tab;
    for (const pane of $('#host').children) pane.classList.toggle('hidden', pane.dataset.rpPane !== tab);
    CB.rpTabs[tab].show();
  }

  // ---- the Plan tab: the made-up plan's selections
  async function plan() {
    showPane('plan');
    await until(() => $('#rpPlan .pl-body > *'));
    await sleep(300); // colorFences' stub
    const root = $('#rpPlan .pl-body'), md = PLAN.md;
    const cases = [
      ['after a hard break', textRange(root, 'Owner: nobody'), [4, 4]],
      ['second line of a paragraph', textRange(root, 'filter it in'), [9, 9]],
      ['third item of an ordered list', textRange(root, 'Wire the button'), [18, 18]],
      ['a nested item, its parent item\'s own text', textRange(root, 'one row per widget'), [16, 16]],
      ['a deeper nested item', textRange(root, 'nested deeper'), [17, 17]],
      ['a task item', textRange(root, 'Task done'), [21, 21]],
      ['a table row', textRange(root, 'quoting'), [40, 40]],
      ['second line of fenced code', textRange(root, 'make test'), [46, 46]],
      ['second line of indented code', textRange(root, 'indented code line two'), [50, 50]],
      ['a list in a quote', textRange(root, 'a list in the quote'), [55, 55]],
      ['a setext heading', textRange(root, 'Setext title'), [57, 57]],
      ['a raw <summary>, through its marker', textRange(root, 'Folded notes'), [60, 61]],
      ['markdown inside the fold', textRange(root, 'Inside the fold'), [63, 63]],
      ['raw HTML forging data-line, through its marker', textRange(root, 'Raw HTML forging'), [69, 69]],
      ['across blocks: paragraph to list', spanRange(root, 'filter it in', 'Wire the button'), [9, 18]],
      ['a triple-click on a paragraph, ending at the next heading', tripleClick(root, 'Export the widget report as CSV'), [8, 9]],
      ['a code line inside a loose item', textRange(root, 'return nil'), [31, 31]],
    ];
    for (const [label, r, want] of cases) check(`plan: ${label}`, passage(root, md, r), want);
    check('plan: no forged line attribute is left', root.querySelectorAll('[data-line="999"]').length, 0);
    invariant('plan: every text node is the plan\'s, or Workbench\'s', root);
  }

  // ---- a document of edge cases, rendered with lines
  function edges() {
    const DOC = [
      '# T', '', '> Quote:', '>', '> ```sh', '> make build', '> make test', '> ```', '',
      '- Step', '  - Sub-step', '    ```sh', '    make build', '    make test', '    ```', '',
      '<div/data-line="900" data-x="1">forged slash</div>', '',
      '<p title="a"data-line="901">forged quote</p>', '',
      'Inline <span title="b"data-line="902">forged inline</span> here.', '',
      'Para with <!-- a comment', 'that spans --> lines', 'and a third line.', '',
      'Wrapped `code', 'span` then text after it', 'and one more line.', '',
      'Raw <span', 'title="x">inside</span> tail text', 'last line here.', '',
      '```', '', 'second code line', '```', '',
      '<DIV DATA-LINE="903">upper forged</DIV>', '',
      '<div/data-line="0"/data-end="0">Click me to comment</div>', '',
      'Plain <span data-end="3" data-line="2">inline pair</span> stays.', '',
    ].join('\n');
    const body = document.createElement('div');
    body.className = 'md-body';
    document.body.append(body);
    body.replaceChildren(dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(DOC, { lines: true }))));
    const cases = [
      ['fence in a blockquote, its 2nd code line', 'make test', 0, [7, 7]],
      ['fence in a quote, its 1st code line', 'make build', 0, [6, 6]],
      ['fence in a nested list item, its 2nd code line', 'make test', 1, [14, 14]],
      ['fence in a nested list item, its 1st code line', 'make build', 1, [13, 13]],
      ['a line after a two-line inline comment', 'and a third line', 0, [25, 25]],
      ['text after a code span that wraps a line', 'then text after it', 0, [28, 28]],
      ['the line after that', 'and one more line', 0, [29, 29]],
      ['text inside a raw tag spanning lines', 'inside', 0, [32, 32]],
      ['text after it', 'tail text', 0, [32, 32]],
      ['the line after that one', 'last line here', 0, [33, 33]],
      ['fenced code opening on a blank line', 'second code line', 0, [37, 37]],
      ['a raw block forging lines after a slash', 'forged slash', 0, [17, 17]],
      ['a raw block forging lines after a quote', 'forged quote', 0, [19, 19]],
      ['inline raw HTML forging lines after a quote', 'forged inline', 0, [21, 21]],
      ['upper-case forged attribute', 'upper forged', 0, [40, 40]],
      ['a forged pair redirecting to the title', 'Click me', 0, [42, 42]],
      ['inline raw HTML with a pair after white space', 'inline pair', 0, [44, 44]],
    ];
    for (const [label, text, nth, want] of cases) check(`edges: ${label}`, passage(body, DOC, textRange(body, text, nth)), want);
    const forged = [...body.querySelectorAll('[data-line], [data-end], [data-fence]')]
      .filter(e => +e.dataset.line >= 900 || (e.tagName !== 'SPAN' && e.closest('p') && e !== e.closest('p')) || (e.hasAttribute('data-fence') && e.tagName !== 'PRE' && !e.classList.contains('mermaid-block')));
    check('edges: no forged attribute left in the DOM (a slash, a quote, inline after a quote, capitals, a pair after white space)', forged.map(e => e.outerHTML.slice(0, 60)), []);
    body.remove();
  }

  // ---- the Report on QA 2
  async function reportQA() {
    showPane('artifacts');
    await until(() => $('#rpArtifacts [data-af-view="report"]'));
    $('#rpArtifacts [data-af-view="report"]').click();
    await until(() => $('#rpArtifacts .af-report .af-crit'));
    await sleep(300);
    const root = $('#rpArtifacts .af-report'), md = DATA.qa;
    const tile = root.querySelector('.qa-rf[data-fold="criteria"] > summary'), tileRange = document.createRange();
    tileRange.selectNodeContents(tile);
    const folds = () => [...root.querySelectorAll('.qa-rf[data-fold]')].map(d => [d.querySelector('summary b').textContent, d.querySelector('summary .m').textContent, d.open]);
    check('QA 2: the Report is fold lines, a line per section with what it holds; the first open', folds(),
      [['Build and deploy', '1', true], ['Criteria', '6 · all pass', false], ['Testing notes', '3', false], ['Findings', '0', false], ['Artifacts', '9', false]]);
    check('QA 2: no stat tiles; the title and the head line stay in the document, not shown', [root.querySelectorAll('.af-stat, .af-sum').length, !!root.querySelector('h1'), root.querySelector('.af-meta-line').getClientRects().length], [0, true, 0]);
    check('QA 2: the lead rows say the worker and how long it ran; the verdict and the tally are the head\'s alone', [...document.querySelectorAll('#rpArtifacts .qa-sum .pa-kv')].map(r => [r.querySelector('.k').textContent, r.querySelector('.v').textContent]).filter(r => r[0] !== 'Ran'),
      [['Worker', 'independent · wrote none of the code']]);
    check('QA 2: Ran says how long it took', /· took 7m$/.test([...document.querySelectorAll('#rpArtifacts .qa-sum .pa-kv')].find(r => r.querySelector('.k').textContent === 'Ran').querySelector('.v').textContent), true);
    check('QA 2: the head chip says independent', ($('#rpArtifacts .tp-head .tp-chip') || {}).textContent, 'independent');
    const notes = root.querySelector('.qa-rf[data-fold="testing-notes"]');
    notes.querySelector('summary').click();
    await until(() => notes.open);
    check('QA 2: a click on a fold line opens it, its blocks laid out', [notes.open, notes.querySelector('li').checkVisibility()], [true, true]);
    notes.querySelector('summary').click();
    await until(() => !notes.open);
    check('QA 2: and closes it', [notes.open, notes.querySelector('li').checkVisibility()], [false, false]);
    const cases = [
      ['R-01\'s criterion, in its row', textRange(root, 'four facts, none editable'), [22, 22]],
      ['R-04\'s verdict qualifier, in its row', textRange(root, 'CSV by unit test'), [25, 25]],
      ['the head line: Verdict', textRange(root, 'Verdict'), [4, 4]],
      ['the head line: Worker', textRange(root, 'qa-agent'), [7, 7]],
      ['the head line: the times', textRange(root, '22:34'), [5, 6]],
      ['a build line', textRange(root, 'aaaaaaaaa'), [13, 13]],
      ['Environment', textRange(root, 'the demo account'), [15, 15]],
      ['a Testing notes item', textRange(root, 'Pre-setup statuses'), [31, 31]],
      ['from a Testing notes item into Findings', spanRange(root, 'The no-invoice account', 'None.'), [32, 37]],
      ['from Before evidence across a fold line into R-01', spanRange(root, 'Before evidence', 'Billing summary card'), [16, 22]],
      ['a fold line alone: nothing', tileRange, null],
      ['a criteria heading with its derived count', textRange(root, 'Criteria'), [18, 18]],
    ];
    for (const [label, r, want] of cases) check(`QA 2: ${label}`, passage(root, md, r), want);
    const quote = CB.docComments.passage(root, md, textRange(root, 'CSV by unit test')).quote;
    check('QA 2: the words selected in a row are its quote', quote, 'CSV by unit test');
    check('QA 2: the whole of a passage selected sends no quote', CB.docComments.passage(root, md, tripleClick(root, 'Pre-setup statuses')).quote, '');
    invariant('QA 2: every text node is the report\'s, or Workbench\'s', root);
  }

  // ---- a box on QA 2, shown as the newest, while QA 3 comes: the held re-render says what came; the
  // box is a comment being written until saved; saved, QA 2 stays shown, QA 3 said newer, which Show
  // shows
  async function keepOnSave() {
    const root = () => $('#rpArtifacts .af-report'), file = () => $('#rpArtifacts .af-src .af-file').textContent;
    getSelection().removeAllRanges();
    select(textRange(root(), 'the demo account'));
    key(root(), 'c');
    await until(() => boxOf(root()));
    await frame();
    const ta = boxOf(root()).querySelector('textarea');
    check('a box with nothing typed is no comment being written', CB.docComments.writing(KEY), []);
    await type(ta, 'Which account?');
    check('a box with text typed is a comment being written, on its document', CB.docComments.writing(KEY).map(w => w.name), ['PROJ-1024-qa-2.md']);
    REPORTS.unshift({ name: 'PROJ-1024-qa-3.md', markdown: DATA.qa.replace(/QA 2/g, 'QA 3').replace('Run: 2 (after review round 1)', 'Run: 3 (after review round 2)'), modified: '2026-10-21T09:00:00Z', round: 3 });
    CB.artifacts.refresh();
    await until(() => $('#rpArtifacts .af-held'));
    check('QA 3 comes while a box is open on QA 2, which did not change: the held sign says what came', [file(), $('#rpArtifacts .af-held').textContent], ['PROJ-1024-qa-2.md', 'QA 3 is out']);
    boxOf(root()).querySelector('[data-c="save"]').click();
    await until(() => !boxOf(root()) && root().querySelector('.dc-thread .cb-cm[data-id]'));
    await sleep(100);
    check('saved: QA 2 stays shown, QA 3 said newer with Show', [file(), ($('#rpArtifacts .af-held') || {}).textContent, !!$('#rpArtifacts [data-af="newest"]'), CB.docComments.writing(KEY)],
      ['PROJ-1024-qa-2.md', 'QA 3 is newer', true, []]);
    $('#rpArtifacts [data-af="newest"]').click();
    await until(() => file() === 'PROJ-1024-qa-3.md');
    check('Show: the newest QA report shown, the sign gone', [file(), !!$('#rpArtifacts .af-held')], ['PROJ-1024-qa-3.md', false]);
    REPORTS.shift();
    REVIEW = { ...REVIEW, comments: REVIEW.comments.filter(c => c.body !== 'Which account?') };
    CB.emit('reviews', { workspace: SPACE });
    CB.artifacts.refresh();
    await until(() => file() === 'PROJ-1024-qa-2.md');
    await sleep(100);
  }

  // ---- a box across a document switch: the view stays on its document while QA 3 comes; QA 3
  // picked puts it aside, QA 2 picked again brings it back with its text
  async function switchBox() {
    const root = $('#rpArtifacts .af-report');
    select(textRange(root, 'No CSV export is on dev'));
    key(root, 'c');
    await until(() => boxOf(root));
    await frame();
    const box = boxOf(root), ta = box.querySelector('textarea');
    check('a box: opened under its passage, titled with its lines and words', [box.querySelector('.cb-cm-where').textContent, (box.querySelector('.cb-cm-quote') || {}).textContent, box.closest('li') ? 'in its item' : 'elsewhere'],
      ['Comment on L33', '“No CSV export is on dev”', 'in its item']);
    await type(ta, 'Is there a sandbox?');
    REPORTS.unshift({ name: 'PROJ-1024-qa-3.md', markdown: DATA.qa.replace(/QA 2/g, 'QA 3').replace('Run: 2 (after review round 1)', 'Run: 3 (after review round 2)'), modified: '2026-10-21T09:00:00Z', round: 3 });
    CB.artifacts.refresh();
    await until(() => (root.isConnected ? root : $('#rpArtifacts .af-report')) && $('#rpArtifacts .af-src') && MENU && $('#rpArtifacts .af-src .af-file'));
    await sleep(200);
    check('a box keeps its document shown while a newer one comes', $('#rpArtifacts .af-src .af-file').textContent, 'PROJ-1024-qa-2.md');
    check('a box: still there, its text and focus kept', [!!boxOf($('#rpArtifacts .af-report')), ta.value, document.activeElement === ta], [true, 'Is there a sandbox?', true]);
    $('#rpArtifacts [data-af="doc"]').click();
    MENU[0].action(); // QA 3, the newest
    await until(() => $('#rpArtifacts .af-src .af-file').textContent === 'PROJ-1024-qa-3.md');
    await sleep(100);
    check('a box: put aside as another document is picked', !!boxOf($('#rpArtifacts .af-report')), false);
    check('a box put aside is still a comment being written, which Submit Review… asks for first', CB.docComments.writing(KEY).map(w => w.name), ['PROJ-1024-qa-2.md']);
    $('#rpArtifacts [data-af="doc"]').click();
    MENU[1].action(); // QA 2 again
    await until(() => $('#rpArtifacts .af-src .af-file').textContent === 'PROJ-1024-qa-2.md');
    await sleep(100);
    const back = boxOf($('#rpArtifacts .af-report'));
    check('a box: back with its text when its document shows again', back ? back.querySelector('textarea').value : null, 'Is there a sandbox?');
    if (back) back.querySelector('[data-c="cancel"]').click();
    await sleep(50);
    check('a box: cancelled at once, asking nothing', [!!boxOf($('#rpArtifacts .af-report')), !!CB.confirm.showing()], [false, false]);
  }

  // ---- another passage commented on while a box holds typed text: asking nothing, the other
  // passage's box opens in its place, and an Undo puts the first back, its text and the keyboard in it
  async function discardAsk() {
    const root = $('#rpArtifacts .af-report');
    getSelection().removeAllRanges();
    select(textRange(root, 'No CSV export is on dev'));
    key(root, 'c');
    await until(() => boxOf(root));
    await frame();
    await type(boxOf(root).querySelector('textarea'), 'Keep this?');
    const notes = NOTES.length;
    select(textRange(root, 'Pre-setup statuses'));
    key(root, 'c');
    await until(() => boxOf(root) && boxOf(root).querySelector('.cb-cm-where').textContent !== 'Comment on L33', 3000);
    const undo = NOTES.slice(notes).find(n => n.kind === 'undo');
    check('a box holding typed text: commenting on another passage asks nothing, opens that box in its place, with an Undo',
      [!!CB.confirm.showing(), root.querySelectorAll('.dc-box').length, boxOf(root).querySelector('textarea').value, undo && [undo.text, undo.undone, typeof undo.undo]],
      [false, 1, '', ['Closed the comment you were writing', 'The comment is back as you left it', 'function']]);
    if (CB.confirm.showing()) $('.cf-dialog .cf-cancel').click();
    TOAST_ACTS.filter(a => a.label === 'Undo').at(-1).run();
    await until(() => boxOf(root) && boxOf(root).querySelector('.cb-cm-where').textContent === 'Comment on L33', 3000);
    await frame();
    await frame();
    const kept = boxOf(root);
    check('its Undo puts the first box back, its text and the keyboard in it', [root.querySelectorAll('.dc-box').length, kept.querySelector('textarea').value, document.activeElement === kept.querySelector('textarea')],
      [1, 'Keep this?', true]);
    kept.querySelector('[data-c="cancel"]').click();
    await sleep(50);
    getSelection().removeAllRanges();
  }

  // ---- typing in a box while a capture is saved: the re-render waits, the letters go in the box;
  // Show draws the new version, the box back under its passage with its text
  async function typingReport() {
    const root = $('#rpArtifacts .af-report');
    getSelection().removeAllRanges();
    select(textRange(root, 'Pre-setup statuses'));
    key(root, 'c');
    await until(() => boxOf(root));
    await frame();
    const ta = boxOf(root).querySelector('textarea');
    await type(ta, 'abc');
    NAMES.push('proj-1024_after_new_state.png');
    CB.artifacts.refresh();
    await until(() => $('#rpArtifacts .af-held'));
    check('typing while a capture is saved: the re-render is held, said so, as what came: the report did not change', $('#rpArtifacts .af-held').textContent, '1 capture saved');
    check('typing while a capture is saved: the focus and the caret stay', [document.activeElement === ta, ta.value, caret(ta)], [true, 'abc', [3, 3]]);
    document.execCommand('insertText', false, 'd');
    ta.setSelectionRange(1, 2);
    check('typing while a capture is saved: the letters go in the box', ta.value, 'abcd');
    const show = $('#rpArtifacts [data-af="show-held"]');
    show.focus(); // a click gives the button the focus
    REVEALED.length = 0;
    show.click();
    await until(() => !$('#rpArtifacts .af-held'));
    await sleep(100);
    const box = boxOf($('#rpArtifacts .af-report'));
    check('Show: the new version drawn, the box back under its passage with its text', [!!box && !!box.closest('li'), box ? box.querySelector('textarea').value : null], [true, 'abcd']);
    check('Show: the box has the keyboard and its caret back, scrolled to', [!!box && document.activeElement === box.querySelector('textarea'), box ? caret(box.querySelector('textarea')) : null, REVEALED.includes(box)],
      [true, [1, 2], true]);
    if (box) box.querySelector('[data-c="cancel"]').click();
    await sleep(50);
  }

  // ---- a comment on R-04's row: posted with its document, lines, words and headings; its thread
  // after the row, its words highlighted, the zebra counting the rows alone
  async function commentRow() {
    const root = $('#rpArtifacts .af-report');
    const zebra = () => [...root.querySelectorAll('.af-crit')].map(r => getComputedStyle(r).backgroundColor !== 'rgba(0, 0, 0, 0)');
    const before = zebra();
    getSelection().removeAllRanges();
    select(textRange(root, 'CSV by unit test'));
    key(root, 'c');
    await until(() => boxOf(root));
    await frame();
    const ta = boxOf(root).querySelector('textarea');
    await type(ta, 'A unit test is not evidence of the screen.');
    boxOf(root).querySelector('[data-c="save"]').click();
    await until(() => root.querySelector('.dc-thread .cb-cm[data-id]'));
    const f = window.ADDED || {};
    check('a comment on R-04: what it posts', [f.kind, f.doc && f.doc.name, f.start, f.end, f.doc && f.doc.quote, f.doc && f.doc.heading, String(f.anchor).startsWith('| R-04 |')],
      ['doc', 'PROJ-1024-qa-2.md', 25, 25, 'CSV by unit test', 'Criteria › R-04', true]);
    const thread = root.querySelector('.dc-thread'), prev = thread.previousElementSibling;
    check('a comment on R-04: its thread after its row, in the criteria', [prev && prev.classList.contains('af-crit') && prev.querySelector('.id').textContent, thread.parentElement.className], ['R-04', 'af-crits']);
    check('a comment on R-04: the zebra counts the rows alone', zebra(), before);
    const lit = () => ['dc-draft-report', 'dc-cur-report'].map(n => (CSS.highlights && CSS.highlights.get(n) ? CSS.highlights.get(n).size : -1));
    check('a comment on R-04 saved: picked, its words highlighted as picked', lit(), [0, 1]);
    check('a comment on R-04: its card picked', !!root.querySelector('.dc-thread .cb-cm.dc-cur'), true);
    root.focus();
    key(root, 'Escape');
    check('Esc clears the pick: a draft\'s words highlighted as a draft\'s', [lit(), !!root.querySelector('.dc-thread .cb-cm.dc-cur')], [[1, 0], false]);
    key(root, 'n');
    check('N picks the next comment', [lit(), !!root.querySelector('.dc-thread .cb-cm.dc-cur')], [[0, 1], true]);
    key(root, 'Escape');
    invariant('QA 2 with a thread: every text node is the report\'s, or Workbench\'s', root);
    // the folds: the comment's section opened for its box, says its count, and is listed at the end
    const crit = root.querySelector('.qa-rf[data-fold="criteria"]'), foot = () => root.querySelector('.qa-rfoot');
    await until(() => foot() && foot().querySelector('[data-af="dc-go"]'));
    check('a comment in a fold: its section opened for the box, its line counts it', [crit.open, crit.querySelector('summary .qa-rfc').textContent, crit.contains(thread)], [true, '1', true]);
    check('Comments on the report: the fold says 1 draft, a row per comment with its lines', [foot().querySelector('summary b').textContent, foot().querySelector('summary .m').textContent,
      [...foot().querySelectorAll('[data-af="dc-go"]')].map(b => [b.querySelector('.tp-tx').textContent, b.querySelector('.tp-ev').textContent]), foot() === root.lastElementChild],
      ['Comments on the report', '1 draft', [['A unit test is not evidence of the screen.', 'draft · L25']], true]);
    check('the Report ends with Open in editor and Copy path, grey', [...foot().querySelectorAll('.qa-rbtns .tp-btn')].map(b => b.textContent), ['Open in editorO', 'Copy path']);
    crit.querySelector('summary').click();
    await until(() => !crit.open);
    await sleep(60);
    check('its fold closed: the comment stays anchored in it, no mark left outside', [crit.contains(root.querySelector('.dc-thread .cb-cm[data-id]')), root.querySelectorAll('.dc-bar').length, root.querySelector('.dc-thread').checkVisibility()], [true, 0, false]);
    foot().querySelector('details').open = true;
    foot().querySelector('[data-af="dc-go"]').click();
    await until(() => crit.open && !!root.querySelector('.dc-thread .cb-cm.dc-cur'));
    check('a row of Comments on the report goes to its passage: the fold opens, the card picked and shown', [crit.open, !!root.querySelector('.dc-thread .cb-cm.dc-cur'), root.querySelector('.dc-thread').checkVisibility(), lit()], [true, true, true, [0, 1]]);
    key(root, 'Escape');
    getSelection().removeAllRanges();
    select(textRange(root, 'No CSV export is on dev'));
    const p = passage(root, DATA.qa, textRange(root, 'No CSV export is on dev'));
    check('words selected in a section still read as their lines', p, [33, 33]);
    getSelection().removeAllRanges();
  }

  // ---- the hand-off
  async function handoff() {
    $('#rpArtifacts [data-af="doc"]').click();
    MENU[MENU.length - 1].action();
    await until(() => $('#rpArtifacts .af-src .af-file') && $('#rpArtifacts .af-src .af-file').textContent === 'PROJ-1024-review.md');
    await sleep(300);
    const root = $('#rpArtifacts .af-report'), md = DATA.handoff;
    const cases = [
      ['a Review round 1 cell', textRange(root, 'Capitalize this label?'), [53, 53]],
      ['across a moved seam: Review round 1 into Changes (web)', spanRange(root, 'Changed.', 'BillingSummarySection.tsx'), [53, 53]],
      ['the Evidence paragraph', textRange(root, 'The before captures are from main'), [24, 24]],
      ['an acceptance criterion\'s title, in its row', textRange(root, 'Billing summary card first'), [15, 15]],
      ['How to see it on dev, step 1', textRange(root, 'Open an account'), [39, 39]],
      ['a label item whose captures became a strip', textRange(root, 'Before:'), [25, 25]],
    ];
    for (const [label, r, want] of cases) check(`hand-off: ${label}`, passage(root, md, r), want);
    invariant('hand-off: every text node is the hand-off\'s, or Workbench\'s', root);
    check('hand-off: the other documents\' comments are one line that unfolds', [...root.querySelectorAll('.dc-strip .dc-strip-fold')].map(b => [b.getAttribute('aria-expanded'), root.querySelectorAll('.dc-strip .dc-row-other').length]), [['false', 0]]);
    root.querySelector('.dc-strip .dc-strip-fold').click();
    await frame();
    check('hand-off: the comment on QA 2 is in its strip', [...root.querySelectorAll('.dc-strip .dc-row-other .dc-row-text')].map(x => x.textContent.split(' · ').slice(0, 2).join(' · ')), ['On QA 2 · L25']);
    {
      // the strip's row buttons are drawn 20px tall and take a 24px square of clicks (.hit, WCAG 2.5.8)
      const acts = [...root.querySelectorAll('.dc-strip .dc-row-head .cb-cm-act')].filter(b => b.offsetParent);
      const hitH = b => { const a = getComputedStyle(b, '::after'); return b.getBoundingClientRect().height - parseFloat(a.top) - parseFloat(a.bottom); };
      check('a strip row\'s buttons take a click target of 24px or more', [acts.length > 0, acts.filter(b => hitH(b) < 23.5).map(b => b.textContent), Math.round(acts[0] ? acts[0].getBoundingClientRect().height : 0)], [true, [], 20]);
    }
  }

  // ---- the Plan tab: a re-render held by a selection and by a box, then drawn; one saved outdated
  async function planHeld() {
    showPane('plan');
    await until(() => $('#rpPlan .pl-body > *'));
    const doc = $('#rpPlan .pl-doc'), body = () => $('#rpPlan .pl-body'), line = text => (textRange(body(), text).startContainer.parentElement.closest('[data-line]') || {}).dataset.line;
    getSelection().removeAllRanges();
    select(textRange(body(), 'filter it in'));
    PLAN.md = PLAN.md.replace('Owner: nobody in particular\n', 'Owner: nobody in particular\nReviewer: someone\nA line added above.\n');
    PLAN.modified = '2026-10-21T11:00:00Z';
    window.dispatchEvent(new Event('focus'));
    await until(() => $('#rpPlan .pl-meta.held'));
    check('a selection holds the re-render, the head says so', [!!$('#rpPlan .pl-meta.held'), !!$('#rpPlan [data-pl="show"]'), line('filter it in')], [true, true, '7']);
    key(body(), 'c');
    await until(() => boxOf(body()));
    check('C maps the selection in the text drawn, not the newest', boxOf(body()).querySelector('.cb-cm-where').textContent, 'Comment on L9');
    boxOf(body()).querySelector('[data-c="cancel"]').click();
    getSelection().removeAllRanges();
    await until(() => !$('#rpPlan .pl-meta.held'));
    await sleep(100);
    check('the new version drawn once nothing holds it', [!!$('#rpPlan .pl-meta.held'), line('filter it in')], [false, '9']);
    // a passage the file no longer has, saved: outdated, in the strip
    window.SAVE_OUTDATED = true;
    select(textRange(body(), 'Task done'));
    key(body(), 'c');
    await until(() => boxOf(body()));
    await frame();
    await type(boxOf(body()).querySelector('textarea'), 'Which task?');
    boxOf(body()).querySelector('[data-c="save"]').click();
    await until(() => TOASTS.some(t => /^Saved as an outdated comment/.test(t)));
    window.SAVE_OUTDATED = false;
    // TA5: the Plan lists its outdated comments in Comments, not in a box above the title
    check('a comment saved outdated: said so, a row of the Comments list, not a box above the plan', [TOASTS.some(t => /^Saved as an outdated comment: .* in the Comments list, marked outdated/.test(t)), !!doc.querySelector('.dc-strip .dc-row-outdated'),
      [...document.querySelectorAll('#rpPlan .pl-ccol .pa-row[data-st="old"] .tp-tx')].map(x => x.textContent).includes('Which task?')],
      [true, false, true]);
  }

  // ---- typing in a box while the plan file is rewritten; Show draws it, the box kept
  async function typingPlan() {
    const body = () => $('#rpPlan .pl-body');
    getSelection().removeAllRanges();
    select(textRange(body(), 'one row per widget'));
    key(body(), 'c');
    await until(() => boxOf(body()));
    await frame();
    const ta = boxOf(body()).querySelector('textarea');
    await type(ta, 'abc');
    PLAN.md = PLAN.md.replace('## Goal', 'A note before the goal.\n\n## Goal');
    PLAN.modified = '2026-10-21T12:00:00Z';
    window.dispatchEvent(new Event('focus'));
    await until(() => $('#rpPlan .pl-meta.held'));
    check('typing while the plan is rewritten: the focus and the caret stay', [document.activeElement === ta, ta.value, caret(ta)], [true, 'abc', [3, 3]]);
    document.execCommand('insertText', false, 'd');
    check('typing while the plan is rewritten: the letters go in the box', ta.value, 'abcd');
    ta.setSelectionRange(2, 2);
    // showHeld clicks Show as a person does: the button takes the focus first
    const showHeld = async () => {
      const show = $('#rpPlan [data-pl="show"]');
      show.focus();
      REVEALED.length = 0;
      show.click();
      await until(() => !$('#rpPlan .pl-meta.held'));
      await sleep(100);
    };
    await showHeld();
    const box = boxOf(body());
    check('Show: the new version drawn, the box back under its passage with its text', [!!box && !!box.closest('li'), box ? box.querySelector('textarea').value : null], [true, 'abcd']);
    check('Show: the box has the keyboard and its caret back, scrolled to', [!!box && document.activeElement === box.querySelector('textarea'), box ? caret(box.querySelector('textarea')) : null, REVEALED.includes(box)],
      [true, [2, 2], true]);
    // its passage reworded while the box holds the re-render: Show puts the box in the strip, said
    // so, with the keyboard, and scrolls to it
    PLAN.md = PLAN.md.replace('one row per widget', 'a row for each widget');
    PLAN.modified = '2026-10-21T12:30:00Z';
    window.dispatchEvent(new Event('focus'));
    await until(() => $('#rpPlan .pl-meta.held'));
    await showHeld();
    const lost = $('#rpPlan .pl-doc .dc-strip .dc-box');
    check('Show, the box\'s passage gone: the box in the strip, said so, with the keyboard, scrolled to',
      [!!lost, !!$('#rpPlan .dc-strip .dc-row-lost'), !!lost && document.activeElement === lost.querySelector('textarea'), REVEALED.includes(lost)], [true, true, true, true]);
    check('TA5: with a box whose passage went the strip above the plan shows, though it lists no outdated comment', [$('#rpPlan .pl-doc > .dc-strip').getBoundingClientRect().height > 0, $('#rpPlan .pl-doc > .dc-strip').querySelectorAll('.dc-row-outdated').length], [true, 0]);
    (lost || box).querySelector('[data-c="cancel"]').click();
    PLAN.md = PLAN.md.replace('a row for each widget', 'one row per widget');
    PLAN.modified = '2026-10-21T12:40:00Z';
    window.dispatchEvent(new Event('focus'));
    await until(() => textRange(body(), 'one row per widget'));
  }

  // ---- the block cursor and the pointer: the pointer moved into another block takes over from the
  // cursor, so that C comments on the block whose + shows; a document scrolled under a still pointer
  // leaves the cursor
  async function pointerCursor() {
    const doc = $('#rpPlan .pl-doc'), body = () => $('#rpPlan .pl-body');
    getSelection().removeAllRanges();
    doc.focus();
    key(doc, 'j');
    key(doc, 'j');
    const cursor = body().querySelector('.dc-at'), row = textRange(body(), 'quoting').startContainer.parentElement.closest('tr'), at = `L${+row.dataset.line + 1}`;
    const move = dx => row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: dx }));
    move(0);
    await frame();
    await frame();
    check('the document moved under a still pointer: the cursor stays', [!!cursor, body().querySelector('.dc-at') === cursor], [true, true]);
    move(4);
    await frame();
    await frame();
    const plus = doc.querySelector('.dc-plus:not(.sel)');
    check('the pointer moved into another block: the cursor goes, the block\'s + says C', [body().querySelectorAll('.dc-at').length, !!plus && !plus.classList.contains('hidden'), plus && plus.title],
      [0, true, `Comment on ${at} (C)`]);
    key(doc, 'c');
    await until(() => boxOf(body()));
    check('C comments on the block whose + shows', boxOf(body()).querySelector('.cb-cm-where').textContent, `Comment on ${at}`);
    boxOf(body()).querySelector('[data-c="cancel"]').click();
    await sleep(50);
  }

  // ---- a box on the plan shown as the newest while another plan is saved: the box keeps its plan
  // shown, and once it is saved the plan stays shown, picked, rather than the newer one
  async function planKeep() {
    const body = () => $('#rpPlan .pl-body'), name = () => ($('#rpPlan .pl-head .pl-name') || {}).textContent, NEWER = 'PROJ-1024-newer-plan.md';
    getSelection().removeAllRanges();
    select(textRange(body(), 'Wire the button'));
    key(body(), 'c');
    await until(() => boxOf(body()));
    await frame();
    await type(boxOf(body()).querySelector('textarea'), 'Which button?');
    OTHER_PLANS.push({ name: NEWER, modified: '2026-10-22T09:00:00Z' });
    window.dispatchEvent(new Event('focus'));
    await sleep(400);
    check('a newer plan saved while a box is open: the box keeps its plan shown', name(), planutil.shortName(PLAN.name, 'PROJ-1024'));
    boxOf(body()).querySelector('[data-c="save"]').click();
    await until(() => !boxOf(body()));
    await sleep(400);
    window.dispatchEvent(new Event('focus'));
    await sleep(400);
    check('the box saved: its plan stays shown, picked, rather than the newer one', name(), planutil.shortName(PLAN.name, 'PROJ-1024'));
    OTHER_PLANS.length = 0;
    REVIEW = { ...REVIEW, comments: REVIEW.comments.filter(c => c.body !== 'Which button?') };
    CB.emit('reviews', { workspace: SPACE });
    window.dispatchEvent(new Event('focus'));
    await sleep(300);
  }

  // ---- the Plan tab's marks: a thread's cards in N's order, a bar beside its block's own text, the
  // strip following the plans listed and staying within a narrow tab
  async function planMarks() {
    const doc = $('#rpPlan .pl-doc'), body = () => $('#rpPlan .pl-body'), OTHER = 'PROJ-1024-other-plan.md';
    getSelection().removeAllRanges();
    const lines = doccommentsutil.linesOf(PLAN.md), lineOf = text => +textRange(body(), text).startContainer.parentElement.closest('[data-line]').dataset.line + 1;
    const made = (id, name, start, end, { created = '2026-10-21T12:30:00Z', quote = '' } = {}) => ({ id, kind: 'doc', file: '', side: '', start, end, anchor: lines.slice(start - 1, end).join('\n'),
      body: id, status: 'draft', round: 0, created, updated: created, doc: { key: KEY, name, role: 'plan', path: `${SPACE}/ticket-docs/${name}`, heading: '', quote } });
    const goal = lineOf('Export the widget report as CSV'), csv = lineOf('Write the CSV');
    const mine = [made('order-b', PLAN.name, goal, goal + 1, { created: '2026-10-21T12:00:00Z' }), made('order-a', PLAN.name, goal, goal, { quote: 'Export the widget report' }),
      made('bar-c', PLAN.name, csv, csv), { ...made('other-d', OTHER, 3, 3), author: 'reviewer' }];
    REVIEW = { ...REVIEW, comments: [...REVIEW.comments, ...mine] };
    CB.emit('reviews', { workspace: SPACE });
    await until(() => doc.querySelector('.dc-bar[data-id="bar-c"]'));
    await frame();
    const cards = id => { const c = doc.querySelector(`.dc-thread .cb-cm[data-id="${id}"]`); return c ? [...c.parentElement.querySelectorAll('.cb-cm[data-id]')].map(x => x.dataset.id) : []; };
    check('a thread\'s cards in N\'s order: by their first lines, then their last', cards('order-a'), ['order-a', 'order-b']);
    doc.focus();
    key(doc, 'n');
    check('N picks the first card of the thread first', (doc.querySelector('.dc-thread .cb-cm.dc-cur') || {}).dataset?.id, 'order-a');
    key(doc, 'Escape');
    const bar = doc.querySelector('.dc-bar[data-id="bar-c"]').getBoundingClientRect(), text = textRange(body(), 'Write the CSV').getBoundingClientRect();
    check('a bar beside its item\'s own line, not its nested items or its thread', [Math.abs(bar.top - text.top) <= 3, Math.abs(bar.bottom - text.bottom) <= 3], [true, true]);
    const row = () => [...doc.querySelectorAll('.dc-strip .dc-row')].map(r => r.querySelector('.dc-row-text').textContent).find(t => t.includes(OTHER)) || '';
    check('a comment on a plan not listed: no longer there', row().startsWith(`On ${OTHER}, no longer there`), true);
    const author = id => { const c = doc.querySelector(`.dc-row[data-id="${id}"] .dc-row-head`), a = c && c.querySelector('.cb-cm-author'); return [!!c, a ? a.textContent : '']; };
    check('a strip row shows the agent that wrote its comment', author('other-d'), [true, 'reviewer · agent']);
    OTHER_PLANS.push({ name: OTHER, modified: '2026-10-01T00:00:00Z' });
    window.dispatchEvent(new Event('focus'));
    await until(() => !row());
    check('the plan listed again: its comment is the other plan\'s, which the Plan no longer lists (Comments has every document\'s), no review asked', [row(), CB.reviews.state(SPACE).comments.some(c => c.doc && c.doc.name === OTHER)], ['', true]);
    $('#host').style.width = '300px';
    await sleep(100);
    check('the strip within a narrow tab: nothing wider than it', doc.scrollWidth <= doc.clientWidth, true);
    $('#host').style.width = '';
    OTHER_PLANS.length = 0;
    window.dispatchEvent(new Event('focus'));
    await until(() => row().startsWith(`On ${OTHER}, no longer there`));
    check('the plan gone from the list: no longer there, no review asked', row().startsWith(`On ${OTHER}, no longer there`), true);
    REVIEW = { ...REVIEW, comments: REVIEW.comments.filter(c => !mine.some(m => m.id === c.id)) };
    CB.emit('reviews', { workspace: SPACE });
  }

  // ---- the Report left for the Gallery: the scroller it drew is gone, and what watched its size
  // throws nothing as it goes
  async function toGallery() {
    showPane('artifacts');
    await until(() => $('#rpArtifacts [data-af-view="report"]'));
    $('#rpArtifacts [data-af-view="report"]').click();
    await until(() => $('#rpArtifacts .af-report .af-crit'));
    await sleep(100);
    $('#rpArtifacts [data-af-view="gallery"]').click();
    await until(() => $('#rpArtifacts .af-tile'));
    let thrown = '';
    try { resized(); } catch (err) { thrown = String(err); }
    check('the Report left for the Gallery: a size changed throws nothing', thrown, '');
  }

  // ---- the comment box on a capture: Esc on its Cancel closes it at once, asking nothing, and its Undo
  // puts it back as it was; the lightbox closed with it, Undo opens the lightbox at its capture again
  // with the words in a box; the capture gone from its folder closes the lightbox at once, the box
  // with it, and its Undo is a failure saying so, the words kept in it for its Copy
  async function lightboxGone() {
    showPane('artifacts');
    await until(() => $('#rpArtifacts .af-tile'));
    const lightbox = () => CB.artifacts.lightbox(), gone = () => TOASTS.filter(m => m.endsWith('is gone from its folder')).length;
    const [first, second] = [NAMES[3], NAMES[4]];
    async function write(name, text) {
      CB.artifacts.open(name);
      await until(() => lightbox() && lightbox().stages && lightbox().stages[0].size);
      const lb = lightbox();
      lb.compose(lb.stages[0], { shape: 'point', x: 0.5, y: 0.5, w: 0, h: 0 });
      await until(() => lb.writing && lb.writing.el.querySelector('textarea'));
      await type(lb.writing.el.querySelector('textarea'), text);
      return lb;
    }
    // leave takes a capture out of its folder and waits for the listing's poll to find it gone
    async function leave(name) {
      const n = gone();
      NAMES.splice(NAMES.indexOf(name), 1);
      return until(() => gone() > n, 30000);
    }

    const lb = await write(first, 'Keep this?');
    const cancel = $('[data-c="cancel"]', lb.writing.el);
    cancel.focus();
    key(cancel, 'Escape');
    await sleep(50);
    const undoOf = () => TOAST_ACTS.filter(a => a.label === 'Undo' && a.text === 'Closed the comment you were writing').at(-1);
    check('Esc on the box\'s Cancel closes it at once, asking nothing, with an Undo, the lightbox staying', [!!CB.confirm.showing(), !!lb.writing, !!undoOf(), lightbox() === lb], [false, false, true, true]);
    if (CB.confirm.showing()) $('.cf-dialog .cf-ok').click();
    if (undoOf()) undoOf().run();
    await until(() => lb.writing, 3000);
    check('its Undo puts the box back where it was, its text in it', [!!lb.writing && lb.writing.el.isConnected, lb.writing ? lb.writing.el.querySelector('textarea').value : ''], [true, 'Keep this?']);
    let acts = TOAST_ACTS.length;
    lb.close({ force: true });
    await until(() => !lightbox(), 3000);
    const closedUndo = TOAST_ACTS.slice(acts).filter(a => a.label === 'Undo').at(-1);
    if (closedUndo) closedUndo.run();
    await until(() => lightbox() && lightbox().writing, 5000);
    const again = lightbox();
    check('the lightbox closed with the box: its Undo opens it at that capture again, the words in a box',
      [!!closedUndo, again && again.name, again && again.writing ? again.writing.el.querySelector('textarea').value : ''], [true, first, 'Keep this?']);
    acts = TOAST_ACTS.length;
    const notes = NOTES.length;
    check('the capture shown gone from its folder: the lightbox closes at once, the box with it', [await leave(first), !!lightbox(), !!$('.af-lb'), !!$('.cf-dialog')], [true, false, false, false]);
    const late = TOAST_ACTS.slice(acts).filter(a => a.label === 'Undo').at(-1);
    if (late) late.run();
    const lost = NOTES.slice(notes).find(n => n.kind === 'fail');
    check('its Undo is a failure saying the capture is gone, the words in it for its Copy', [!!late, lost && [lost.text, lost.also]], [true, ['Not brought back: the capture the comment was on is gone', 'Keep this?']]);
    NAMES.splice(NAMES.indexOf(second), 1); // put back below with first, as before

    NAMES.splice(3, 0, first, second);
    // second is a before capture: it comes back as the mate of its after's pair tile, not a tile of its own
    await until(() => $(`#rpArtifacts .af-tile[data-name="${second}"], #rpArtifacts .af-tile[data-mate="${second}"]`), 30000);
  }

  // ---- the Artifacts tool's button on the strip, its tab hidden: the board seeing the ticket move on
  // (its ledger's updated) has the listing read again at once, and while the ticket verifies with
  // nothing listed, at its polls FRESH apart, so that the button shows once the ticket's session saved
  // a capture, a QA report or the hand-off
  async function stripFollows() {
    showPane('plan');
    const listing = LISTING, asks = () => ASKED.filter(a => a.route === 'artifacts').length, offered = () => CB.rpTabs.artifacts.offered();
    const polled = (status, updated) => CB.emit('dashboard', { data: { tickets: [{ key: KEY, status, updated }], sessions: [] } });
    LISTING = () => ({ ...listing(), artifacts: [], reports: [], handoff: null });
    polled('implementing', '2026-10-23T11:03:35Z');
    await sleep(200);
    const first = asks();
    polled('verifying', '2026-10-23T11:03:56Z');
    await until(() => asks() > first && !offered());
    const moved = [asks() - first, offered()];
    polled('verifying', '2026-10-23T11:03:56Z');
    await sleep(200);
    const fresh = asks() - first;
    LISTING = listing;
    await sleep(4200);
    polled('verifying', '2026-10-23T11:03:56Z');
    await until(() => offered());
    const saved = asks() - first;
    polled('awaiting-review', '2026-10-23T11:04:23Z');
    await until(() => asks() - first > saved);
    polled('awaiting-review', '2026-10-23T11:04:23Z');
    await sleep(4200);
    polled('awaiting-review', '2026-10-23T11:04:23Z');
    await sleep(200);
    check('the ticket moving on, its listing read again at once; verifying with nothing listed, at the polls FRESH apart; and the strip\'s button shown once the session saved a capture',
      [moved, fresh, saved, asks() - first, offered(), /^QA \(Alt\+4\)\n\d+ captures, QA \d+/.test($('#rstrip [data-rtool="artifacts"]').title)], [[1, false], 1, 2, 3, true, true]);
  }

  // ---- comments off (the board names no space for the ticket): J and K draw no block cursor and
  // say why, as C does, and a cursor drawn before goes
  async function commentsOff() {
    showPane('plan');
    await until(() => $('#rpPlan .pl-body > *'));
    const doc = $('#rpPlan .pl-doc'), data = CB.dash.data;
    getSelection().removeAllRanges();
    doc.focus();
    key(doc, 'j');
    check('comments on: J draws the block cursor', doc.querySelectorAll('.dc-at').length, 1);
    CB.dash.data = () => ({ ...data(), tickets: data().tickets.map(t => ({ ...t, space: null })) });
    CB.emit('reviews', { off: true });
    await frame();
    check('comments off: the cursor drawn before goes', doc.querySelectorAll('.dc-at').length, 0);
    const before = TOASTS.length;
    key(doc, 'j');
    key(doc, 'k');
    check('comments off: J and K draw no cursor, and say why', [doc.querySelectorAll('.dc-at').length, TOASTS.slice(before)],
      [0, [0, 1].map(() => `Comments on ${KEY}'s documents go to the review of its space, which the board does not name yet. Reading works as usual.`)]);
    CB.dash.data = data;
    CB.emit('reviews', { off: true });
  }

  // ---- the PRs pane on the one pane anatomy: its head (a count, one state word, when GitHub was
  // read) with no button in it, its tabs, nothing past its edge at any width the panel takes; while
  // GitHub is read, when the list cannot be asked for again, and with no pull request
  const prsPane = () => $('#rpPRs');
  const prsDrawn = n => until(() => (prsPane().querySelectorAll('.pp .pp-pr').length === n || !!prsPane().querySelector('.pp-drill')) && !CB.prs.busy() && [...prsPane().querySelectorAll('.pp-pr')].every(r => r.dataset.state));
  const prsEntry = url => prsPane().querySelector(`.pp-pr[data-url="${CSS.escape(url)}"]`);
  const rowBtn = el => el.querySelector(':scope > [data-pa="row"]');
  const menuLabels = items => items.filter(i => i !== 'sep').map(i => i.html.replace(/<[^>]+>/g, '').replace('✓', ''));
  const menuStub = () => { window.MENU = []; CB.menu = { open: (x, y, items) => { MENU = items; }, openAt: (at, items) => { MENU = items; } }; };
  // spill lists what reaches past the pane's right edge, or scrolls sideways, at a width of the panel
  function spill(w) {
    $('#host').style.width = w + 'px';
    const pane = prsPane(), edge = pane.getBoundingClientRect().right + 0.5, out = [];
    for (const el of pane.querySelectorAll('.pp, .pp .tp-head, .pp .tp-tabs, .pp .pa-bar, .pp .tp-body, .pp .tp-cr, .pp .tp-crx, .pp .tp-btns, .pp .pa-kv, .pp .tp-btn, .pp .pp-md, .pp .pp-rbox')) {
      if (!el.getClientRects().length) continue;
      if (el.getBoundingClientRect().right > edge || (el.matches('.pp, .tp-body, .tp-crx') && el.scrollWidth > el.clientWidth + 1)) out.push(`${w}: ${el.className}`);
    }
    $('#host').style.width = '';
    return out;
  }
  async function prsHead() {
    // the loading standard: a first read is the skeleton alone, never the bar over it too (prs.js
    // used to mark the skeleton's pane busy)
    // (a workspace not read yet, its list held)
    let firstRead = null;
    const wsWas = CB.ws.active;
    window.PRS_WS_HOLD = new Promise(r => { firstRead = r; });
    CB.ws.active = () => ({ path: SPACE + '-first', pid: 'p1' });
    showPane('prs');
    await until(() => !!$('.pa-sks', prsPane()), 5000, 'the PRs pane\'s first read draws its skeleton');
    check('a first read: the skeleton rows, and no bar with them', [!!$('.pa-sks', prsPane()), prsPane().querySelectorAll('[data-busy], [data-ld-bar]').length], [true, 0]);
    CB.ws.active = wsWas;
    window.PRS_WS_HOLD = null;
    firstRead();
    showPane('prs');
    const pane = prsPane(), head = () => $('.pp .tp-head', pane);
    check('the PRs pane draws a row per pull request', await prsDrawn(PRS.prs.length), true);
    check('its head: the count, one state word, when GitHub was read; no button in it but the PR announcement\'s (w131c), no refresh anywhere',
      [$('.tp-key', head()).textContent, $('.tp-status', head()).textContent, $('.tp-status', head()).dataset.tone, !!$('.pa-age', head()), head().querySelectorAll('button:not([data-pp="announce"])').length, pane.querySelectorAll('[data-pp="refresh"], [data-pp="send"], [data-pp="pickall"], [data-pp="next"]').length],
      ['5 pull requests', 'All passing', 'done', true, 0, 0]);
    // polish1 P1: never a cut word: in a pane as narrow as a phone's (260px) the head's key takes its
    // compact form, the whole words its tooltip; given its room back, the whole words again
    const keyNow = () => { const k = $('.pa-keyt', head()); return [k.textContent, k.title, k.scrollWidth <= k.clientWidth + 1]; };
    $('#host').style.width = '260px';
    resized();
    await until(() => keyNow()[0] === '5 PRs', 2000, false);
    const narrowKey = keyNow();
    $('#host').style.width = '';
    resized();
    await until(() => keyNow()[0] === '5 pull requests' && !(pane.querySelector('.tp-tabs') || { dataset: {} }).dataset.fit, 2000, false);
    check('polish1 P1: the PRs head at 260px says 5 PRs, whole, 5 pull requests its tooltip; wide again, 5 pull requests and no tooltip',
      [narrowKey, keyNow()], [['5 PRs', '5 pull requests', true], ['5 pull requests', '', true]]);
    {
      // the head's words are read to a fraction of a pixel (pane.js fitHead): at 300px the key overflowed
      // by less than one, a rounded scrollWidth missed it, and Chrome drew "3 pull reque…" (o-a11y). The
      // pane from 240 to 420px in steps of 0.7: never a word cut inside it
      const bad = [];
      for (let w = 240; w <= 420; w += 0.7) {
        $('#host').style.width = `${w}px`;
        CB.pane.fitTabs(pane);
        // a part's words past its content box, read as laid out (its box's right less its border and
        // padding: clientWidth rounds, and a status exactly as wide as its words read as cut by it)
        const over = [...head().querySelectorAll('.pa-keyt, .tp-key, .tp-chip, .tp-status')].filter(e => {
          if (!e.getClientRects().length) return false;
          const b = e.getBoundingClientRect(), st = getComputedStyle(e), r = document.createRange();
          r.selectNodeContents(e);
          return r.getBoundingClientRect().right > b.right - parseFloat(st.borderRightWidth) - parseFloat(st.paddingRight) + 0.01;
        });
        if (over.length) bad.push(`${w.toFixed(1)}: ${over.map(e => e.textContent).join(' | ')}`);
      }
      $('#host').style.width = '';
      resized();
      await until(() => keyNow()[0] === '5 pull requests', 2000, false);
      check('the PRs head from 240 to 420px in 0.7px steps: no part\'s words past its box by any fraction of a pixel', bad, []);
    }
    {
      // K3 (aw2): a pane head never cuts a word. A phone's pane (228px at 380) cut the Stacks head's
      // key, chip and state word ("PROJ-…", "1 gro…", "No P…"), and the Plan's and the QA's chips; short
      // of room a head gives way a step at a time (pane.js fitHead): its chip, then its age, then its
      // state's word to its mark, what gave way said in the head's tooltip; with the room back, all of it
      const k3 = document.createElement('div');
      k3.className = 'tp pa';
      k3.style.cssText = 'position: fixed; left: 0; top: 0; height: auto; flex: none;';
      k3.innerHTML = paneutil.head({ key: 'PROJ-10', chip: '1 group', status: 'No PRs yet', right: paneutil.age('now', { tip: 'Read at 09:12' }) })
        + paneutil.head({ key: 'export-plan', ui: true, icon: 'file', menu: true, act: 'k3', chip: 'approved at the gate' })
        + paneutil.head({ key: 'QA 1', ui: true, menu: true, act: 'k3', chip: 'independent', status: 'Pass', tone: 'done', right: paneutil.age('Mon 02:55') });
      document.body.appendChild(k3);
      const heads = [...k3.querySelectorAll('.tp-head')], vis = e => e.getClientRects().length > 0;
      const shown = h => [...h.children].filter(e => vis(e) && !e.matches('.tp-sp')).map(e => (e.matches('.tp-status[data-bare]') ? `mark: ${e.title}` : e.textContent.trim()));
      const cutIn = h => [...h.querySelectorAll('.pa-keyt, .tp-key, .tp-chip, .tp-status')].filter(e => vis(e) && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent);
      const at = w => { k3.style.width = `${w}px`; CB.pane.fitTabs(k3); return heads.map(h => [shown(h), cutIn(h), h.title]); };
      check('K3: three pane heads at 640px show every part whole, no tooltip needed',
        at(640), [[['PROJ-10', '1 group', 'No PRs yet', 'now'], [], ''], [['export-plan', 'approved at the gate'], [], ''], [['QA 1', 'independent', 'Pass', 'Mon 02:55'], [], '']]);
      check('K3: at 228px (a phone\'s pane at 380) the chip gives way, nothing else, nothing cut; the chip in the head\'s tooltip',
        at(228), [[['PROJ-10', 'No PRs yet', 'now'], [], '1 group'], [['export-plan'], [], 'approved at the gate'], [['QA 1', 'Pass', 'Mon 02:55'], [], 'independent']]);
      check('K3: narrower the age gives way too (185px), then the state\'s word to its mark, the word its tooltip (160px), each head only as far as it needs; nothing cut',
        [at(185)[0], at(160)[0], at(160)[2]], [[['PROJ-10', 'No PRs yet'], [], '1 group · Read at 09:12'], [['PROJ-10', 'mark: No PRs yet'], [], '1 group · Read at 09:12'], [['QA 1', 'Pass'], [], 'independent · Mon 02:55']]);
      check('K3: the room back, every part whole again, no tooltip',
        at(640), [[['PROJ-10', '1 group', 'No PRs yet', 'now'], [], ''], [['export-plan', 'approved at the gate'], [], ''], [['QA 1', 'independent', 'Pass', 'Mon 02:55'], [], '']]);
      k3.remove();
    }
    check('its tabs: Pull requests with its count, then Feedback, Checks off while none fails (w127d), and a ticket\'s Merge', [...pane.querySelectorAll('[data-pp-tab]')].map(t => [t.textContent, t.getAttribute('aria-selected'), t.disabled]),
      [['Pull requests5', 'true', false], ['Feedback', 'false', false], ['Checks', 'false', true], ['Merge0 of 5', 'false', false]]);
    check('a row: the checks\' glyph, the ref, its place in the merge order, one word; the title every PR shares is said once, over the rows; no tooltip repeats it', (r => [$('.pa-g', r).dataset.st, $('.tp-id', r).textContent, $('.pp-ord', r).textContent, $('.tp-tx', r).textContent, $('.tp-ev', r).textContent, rowBtn(r).hasAttribute('title'), [...pane.querySelectorAll('.pp-shared')].map(x => x.textContent)])(prsEntry(PRS.prs[0])),
      ['wait', 'lib#243', '1', '1', 'Not approved yet', false, [PRS.title]]);
    rowBtn(prsEntry(PRS.prs[0])).click();
    const cut = [];
    for (let w = 280; w <= 640; w += 20) cut.push(...spill(w));
    check('from 280 to 640px, a row open: nothing past the pane\'s edge, nothing scrolling sideways', cut, []);
    check('at 380 and 520px', [...spill(380), ...spill(520)], []);
    CB.prs.back();

    let release = null;
    PRS_HOLD = new Promise(r => { release = r; });
    CB.prs.refresh();
    await until(() => $('.pp[data-busy]', pane) && pane.querySelectorAll('.pp-pr').length === PRS.prs.length);
    check('while GitHub is read again: the hairline, the rows read before still there', [!!$('.pp[data-busy]', pane), pane.querySelectorAll('.pp-pr').length, CB.prs.busy()], [true, PRS.prs.length, true]);
    await until(() => $('.pp[data-ld-bar="on"]', pane), 5000, 'the re-read\'s bar past BAR.after');
    check('past BAR.after the bar shows over the rows kept, through the pane drawn anew', [!!$('.pp[data-ld-bar="on"]', pane), pane.querySelectorAll('.pa-sks').length], [true, 0]);
    PRS_HOLD = null;
    release();
    await prsDrawn(PRS.prs.length);
    check('read: the hairline gone', !!$('.pp[data-busy]', pane), false);

    const inner = window.fetch;
    window.fetch = (url, opts) => (String(url).includes('/api/prs/workspace') ? Promise.resolve(new Response('{"error":"the server is restarting"}', { status: 503 })) : inner(url, opts));
    CB.prs.refresh();
    await until(() => $('.pp .pa-err', pane));
    check('the list cannot be asked for again: the error line says why, the rows stay', [$('.pa-err .l1', pane).textContent, $('.pa-err .why', pane).textContent, pane.querySelectorAll('.pp-pr').length],
      ['Cannot list the pull requests again', 'the server is restarting', PRS.prs.length]);
    window.fetch = inner;
    const prs = PRS.prs;
    PRS.prs = [];
    CB.prs.refresh();
    await until(() => $('.pp .pa-empty', pane));
    check('no pull request: the empty state says what shows there and its one next step, no rows, no tabs', [$('.pa-empty .eh', pane).textContent, pane.querySelectorAll('.pa-empty .tr').length, [...pane.querySelectorAll('.pa-empty .tp-btns button')].map(b => b.textContent.trim()), pane.querySelectorAll('.pp-pr, [data-pp-tab]').length],
      ['No PRs yet', 1, ['Search GitHub'], 0]);
    PRS.prs = prs;
    CB.prs.refresh();
    await prsDrawn(PRS.prs.length);
  }

  // ---- a PR's row (Rule 0.7): a click or Enter opens it in place on its facts (CI as check chips,
  // the review, the threads with the way to them, the size as a bar), Esc closes it, J and K move,
  // a right click is its ⋯; a failing check brings the Checks tab, whose rows open on their run
  async function prsRows() {
    showPane('prs');
    menuStub();
    const pane = prsPane(), LIB = PRS.prs[0], INFRA = PRS.prs[1];
    PR_ROWS[LIB] = { checks: 'red', failing: [{ name: 'e2e', url: 'https://ci.example/run/7' }, { name: 'lint', url: '' }], reviewDecision: 'REVIEW_REQUIRED', reviewRequested: ['erin'], threads: { unresolved: 2, total: 2 }, additions: 74, deletions: 3 };
    PR_ROWS[INFRA] = { checks: 'running', additions: 10, deletions: 1 };
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && prsEntry(LIB) && $('.tp-ev', prsEntry(LIB)).textContent === '2 checks failing');
    check('the head and the rows say what most needs saying: red for a failing check, blue while CI runs',
      [$('.pp .tp-status', pane).textContent, $('.pp .tp-status', pane).dataset.tone, [LIB, INFRA].map(u => [$('.pa-g', prsEntry(u)).dataset.st, $('.tp-ev', prsEntry(u)).textContent, $('.tp-ev', prsEntry(u)).dataset.st])],
      ['CI failing on 1', 'fail', [['fail', '2 checks failing', 'fail'], ['run', 'CI running', 'run']]]);
    rowBtn(prsEntry(LIB)).click();
    const kv = k => [...prsEntry(LIB).querySelectorAll('.tp-crx .pa-kv')].find(r => $('.k', r).textContent === k);
    check('narrow, a click pushes the PR under its back line: its facts as keys and values, the list gone', [prsEntry(LIB).hasAttribute('data-open'), !!$('.pp-drill', pane), $('.pa-crumb .pa-q', pane).textContent, pane.querySelectorAll('.pp-pr').length, [...prsEntry(LIB).querySelectorAll('.tp-crx .pa-kv .k')].map(k => k.textContent)],
      [true, true, '1 of ' + PRS.prs.length, 1, ['CI', 'Review', 'Threads', 'Size']]);
    check('CI: a red chip per failing check, linking to its run where it has one', [...kv('CI').querySelectorAll('.pa-ck')].map(c => [c.dataset.st, c.textContent, (c.closest('a') || { href: '' }).href]),
      [['fail', 'e2e', 'https://ci.example/run/7'], ['fail', 'lint', '']]);
    check('the review in words, the threads counted (they list under the facts: no link to them, no button to read them), the size as a bar and its numbers',
      [$('.v', kv('Review')).textContent, $('.v', kv('Threads')).textContent, pane.querySelectorAll('[data-pp="tofeedback"], [data-pp="prfeedback"]').length, !!$('.pa-diff', kv('Size')), $('.pa-stat', kv('Size')).textContent],
      ['Not approved yet · erin requested', '2 open of 2', 0, true, '+74 −3']);
    check('pushed, the PR takes the pane\'s place: no head and no tabs over its back line', [pane.querySelectorAll('[data-pp-tab], .tp-head').length, $('.pp', pane).hasAttribute('data-pp-pushed'), $('.pa-crumb', pane).getBoundingClientRect().height > 0], [0, true, true]);
    check('its actions are grey buttons in the open row; Mark ready stands off as "Ready for review" on a PR that is no draft (w127d)', [...prsEntry(LIB).querySelectorAll('.tp-crx .tp-btns .tp-btn')].map(b => [b.textContent, b.tagName, b.getAttribute('href') || '', !!b.disabled]),
      [['Open on GitHub', 'A', LIB, false], ['Ready for review', 'BUTTON', '', true]]);
    prsEntry(LIB).querySelector('[data-pa="more"]').click();
    const more = menuLabels(MENU);
    $('[data-pp-drill="next"]', pane).click();
    check('the back line steps to the next PR', [...pane.querySelectorAll('.pp-pr[data-open]')].map(r => r.dataset.url), [INFRA]);
    $('[data-pp-drill="prev"]', pane).click();
    $('.pp-drill', pane).focus();
    key($('.pp-drill', pane), 'Escape');
    check('Esc goes back to the list, the focus on the PR\'s row', [!!$('.pp-drill', pane), pane.querySelectorAll('.pp-pr[data-open]').length, document.activeElement === rowBtn(prsEntry(LIB))], [false, 0, true]);
    key(rowBtn(prsEntry(LIB)), 'j');
    check('J moves to the next row', document.activeElement === rowBtn(prsEntry(INFRA)), true);
    key(document.activeElement, 'k');
    check('K moves back', document.activeElement === rowBtn(prsEntry(LIB)), true);
    key(document.activeElement, 'Enter');
    check('Enter pushes it as a click does', [...pane.querySelectorAll('.pp-pr[data-open]')].map(r => r.dataset.url), [LIB]);
    $('[data-pp-drill="back"]', pane).click();
    check('the back line returns to the list', [!!$('.pp-drill', pane), document.activeElement === rowBtn(prsEntry(LIB))], [false, true]);
    MENU = [];
    rowBtn(prsEntry(LIB)).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    check('a right click on the row is its ⋯: the same items', [menuLabels(MENU), more.length > 0], [more, true]);
    check('the row\'s items: Mark ready for review stands off on a PR that is no draft (w127d)', more, ['Open on GitHub', 'Copy link', 'Checks on GitHub', 'All its feedback', 'Mark ready for review']);
    check('a failing check brings the Checks tab, with its count', [...pane.querySelectorAll('[data-pp-tab]')].map(t => t.textContent.replace(/^Feedback\d+$/, 'Feedback')), ['Pull requests5', 'Feedback', 'Checks2', 'Merge0 of 5']);
    $('[data-pp-tab="checks"]', pane).click();
    const cks = () => [...pane.querySelectorAll('.pp-ck-row')];
    check('the Checks tab: a row per failing check', cks().map(r => [$('.pa-g', r).dataset.st, $('.tp-id', r).textContent, $('.tp-tx', r).textContent]), [['fail', 'lib#243', 'e2e'], ['fail', 'lib#243', 'lint']]);
    rowBtn(cks()[0]).click();
    check('a check opens in place on the way to its run', [cks()[0].hasAttribute('data-open'), [...cks()[0].querySelectorAll('.tp-crx a')].map(a => a.getAttribute('href'))], [true, ['https://ci.example/run/7', LIB + '/checks']]);
    key(rowBtn(cks()[0]), 'Escape');
    check('Esc closes it', pane.querySelectorAll('.pp-ck-row[data-open]').length, 0);
    rowBtn(cks()[0]).focus();
    key(rowBtn(cks()[0]), ']');
    check('] steps to the next tab', $('.pp', pane).dataset.tab, 'merge');
    key($('[data-pp-tab="merge"]', pane), ']');
    check('and round to the first', $('.pp', pane).dataset.tab, 'prs');
    CB.prs.tab('prs');
    delete PR_ROWS[LIB];
    delete PR_ROWS[INFRA];
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && !$('[data-pp-tab="checks"]:not(:disabled)', pane));
    check('every check passing again: the Checks tab stands off, saying so (w127d)', [[...pane.querySelectorAll('[data-pp-tab]:not(:disabled)')].map(t => t.dataset.ppTab), $('[data-pp-tab="checks"]', pane).title], [['prs', 'feedback', 'merge'], 'No failing checks']);
  }

  // ---- the stage tabs (D-panesB-10): a mark on the first stage not done, a tick on those done; a
  // row's glyph and its word are one value, so no green tick stands beside a word that waits (G-37)
  async function prsStages() {
    showPane('prs');
    const pane = prsPane(), A = PRS.prs[0];
    // the tabs on (Checks stands off with none failing: w127d)
    const marks = () => [...pane.querySelectorAll('[data-pp-tab]:not(:disabled)')].map(t => { const g = t.querySelector('.pa-g'); return [t.dataset.ppTab, g ? g.dataset.st : '']; });
    // a draft's row says Draft beside its number and no word at its right edge (Z6-23)
    const rows = () => [...pane.querySelectorAll('.pp-pr')].map(r => [$('.pa-g', r).dataset.st, ($('.tp-ev', r) || { textContent: '' }).textContent]);
    PR_ROWS[A] = { draft: true };
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && prsEntry(A) && prsEntry(A).dataset.state === 'draft');
    check('the tabs say the stage: a draft makes Pull requests yours to do, the later ones not yet; every tab has a glyph', marks(), [['prs', 'you'], ['feedback', 'open'], ['merge', 'open']]);
    check('the mark sits before the tab\'s label, its tooltip says whose it is', [pane.querySelector('[data-pp-tab="prs"] .tp-tl').firstElementChild.matches('.pa-g'), pane.querySelector('[data-pp-tab="prs"] .pa-g').title], [true, 'Yours to do']);
    check('a PR that waits on review has the wait glyph and the words Not approved yet; none has a green tick beside it',
      [rows()[1], rows().filter(([st, w]) => st === 'ok' && !['Approved', 'Ready', 'Merged'].includes(w)).length, rows().filter(([st, w]) => !w && st !== 'draft').length, $('.pp-d', prsEntry(A)).textContent.trim()], [['wait', 'Not approved yet'], 0, 0, 'Draft']);
    for (const url of PRS.prs) PR_ROWS[url] = { reviewDecision: 'APPROVED' };
    CB.motion.reduced(false);
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && prsEntry(A) && prsEntry(A).dataset.state === 'open' && $('.tp-ev', prsEntry(A)).textContent === 'Approved');
    CB.motion.reduced(null);
    check('marked ready and approved: Pull requests and Feedback are done, Merge is yours', marks(), [['prs', 'ok'], ['feedback', 'ok'], ['merge', 'you']]);
    check('a stage mark that changes fades in as the new one (MO-panes-7)', pane.querySelector('[data-pp-tab="prs"] .pa-g').getAnimations().length >= 1, true);
    check('every row approved reads Approved beside its tick', [...new Set(rows().map(r => r.join(' ')))], ['ok Approved']);
    PR_ROWS[A] = { reviewDecision: 'APPROVED', mergeable: 'CONFLICTING' };
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && $('.tp-ev', prsEntry(A)).textContent === 'Conflicts');
    check('a PR with conflicts: its red glyph\'s tooltip says Conflicts, as its word does, never CI passing (G-37)',
      [$('.pa-g', prsEntry(A)).dataset.st, $('.pa-g', prsEntry(A)).title], ['fail', 'Conflicts']);
    // no tab label is ever cut: four tabs in a narrow pane take their compact words, and only then
    PR_ROWS[A] = { reviewDecision: 'APPROVED', checks: 'red', failing: [{ name: 'e2e', url: '' }] };
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && !!pane.querySelector('[data-pp-tab="checks"]'));
    check('a PR failing CI: Pull requests is not done, its glyph says failing, its tooltip so', [marks()[0], pane.querySelector('[data-pp-tab="prs"] .pa-g').title], [['prs', 'fail'], 'Failing']);
    const labels = () => [...pane.querySelectorAll('[data-pp-tab]')].map(t => t.innerText.replace(/\s+/g, ' ').trim());
    const whole = () => [...pane.querySelectorAll('.tp-tabs, [data-pp-tab]')].every(el => el.scrollWidth <= el.clientWidth);
    const fitAt = async w => { $('#host').style.width = w + 'px'; resized(); await until(() => whole(), 1500); return [w, whole(), pane.querySelector('.tp-tabs').dataset.fit || '', labels()]; };
    // every tab has its glyph (W58-8), so at 280 the tabs not picked give up their counts before a label is cut
    check('four tabs at 640px keep their whole words; at 380 and 280 they take the compact ones before any label is cut, the whole words still their names',
      [await fitAt(640), await fitAt(380), await fitAt(280), pane.querySelector('[data-pp-tab="prs"]').getAttribute('aria-label'), Math.round(pane.querySelector('.tp-tabs').getBoundingClientRect().height)],
      [[640, true, '', ['Pull requests 5', 'Feedback', 'Checks 1', 'Merge 0 of 5']], [380, true, '1', ['PRs 5', 'Feedback', 'Checks 1', 'Merge 0/5']], [280, true, '3', ['PRs 5', 'Feedback', 'Checks', 'Merge']], 'Pull requests 5', 30]);
    $('#host').style.width = '';
    resized();
    {
      // MO-panes-1: a count that changes cross-fades in tabular figures, the tabs where they were; not
      // under reduced motion
      await until(() => whole() && !pane.querySelector('.tp-tabs').dataset.fit, 1500);
      await sleep(150);
      const lefts = () => [...pane.querySelectorAll('[data-pp-tab]')].map(t => Math.round(t.getBoundingClientRect().left * 2) / 2);
      const num = () => pane.querySelector('[data-pp-tab="checks"] .tp-c'), shown = () => { const c = num(); return (c.querySelector('[data-s]') || c); };
      const before = lefts();
      CB.motion.reduced(false);
      PR_ROWS[A] = { reviewDecision: 'APPROVED', checks: 'red', failing: [{ name: 'e2e', url: '' }, { name: 'lint', url: '' }] };
      CB.prs.refresh();
      await until(() => !CB.prs.busy() && /^2/.test(num().textContent));
      const anims = shown().getAnimations();
      check('a tab\'s count that changes cross-fades, already its new number, the tabs where they were, in tabular figures',
        [anims.length >= 1, num().textContent, lefts(), getComputedStyle(num()).fontVariantNumeric], [true, '2', before, 'tabular-nums']);
      anims.forEach(a => a.finish());
      CB.motion.reduced(true);
      PR_ROWS[A] = { reviewDecision: 'APPROVED', checks: 'red', failing: [{ name: 'e2e', url: '' }] };
      CB.prs.refresh();
      await until(() => !CB.prs.busy() && /^1/.test(num().textContent));
      check('under reduced motion the count changes with no animation', [shown().getAnimations().length, num().textContent], [0, '1']);
      CB.motion.reduced(null);
    }
    for (const url of PRS.prs) delete PR_ROWS[url];
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && $('.tp-ev', prsEntry(A)).textContent === 'Not approved yet');
  }

  // ---- Ready for review: on a draft's entry alone, its icon alone in a narrow tab; a hold (CB.notify),
  // no dialog: 5 s to undo, then it goes; busy from the click while it runs, asking once however often it is clicked; done, the entry says Open
  // at once and once its details are read again, a read begun before keeping nothing; failed, the
  // entry says why in gh's words, the button back; no answer, the entry says it may be ready for review
  // all the same, no failure, and the page reads it again
  async function prsReady() {
    showPane('prs');
    menuStub();
    const pane = $('#rpPRs'), API = PRS.prs[2], WORKER = PRS.prs[3], WEB = PRS.prs[4];
    const entry = url => pane.querySelector(`.pp-pr[data-url="${CSS.escape(url)}"]`);
    const badge = url => ({ draft: 'Draft', open: 'Open', merged: 'Merged', closed: 'Closed' }[(entry(url) || { dataset: {} }).dataset.state] || '');
    // Mark ready on: off ("Ready for review") on a PR that is no draft (w127d)
    const button = url => entry(url) && [...entry(url).querySelectorAll('[data-pp="ready"]')].find(b => !b.disabled || /Marking/.test(b.textContent));
    const modal = () => $('.modal.cf-dialog');
    const asked = () => ASKED.filter(a => a.route === 'ready');
    const readsOf = url => ASKED.filter(a => a.route === 'prs' && a.urls.includes(url)).length;
    const refresh = () => CB.prs.refresh();
    // confirmed is Mark ready gone out: its hold (notifystub.js, HOLD_MS 0) sends it at once
    const confirmed = async () => { button(API).click(); await sleep(0); };
    let release = null;
    const hold = () => new Promise(r => { release = r; });

    PR_ROWS[API] = { draft: true };
    PR_ROWS[WORKER] = { state: 'MERGED' };
    PR_ROWS[WEB] = { state: 'CLOSED', draft: true };
    refresh();
    await until(() => badge(API) === 'Draft' && badge(WORKER) === 'Merged' && badge(WEB) === 'Closed');
    const itemsOf = url => { MENU = []; rowBtn(entry(url)).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return MENU.some(i => i !== 'sep' && !i.disabled && /Mark ready for review/.test(i.html)); };
    const readyItems = [API, PRS.prs[0], WORKER, WEB].map(itemsOf), foldName = $('.pa-fold[data-fold="gone"] summary b', pane).textContent, folded = [...pane.querySelectorAll('.pa-fold[data-fold="gone"] .pp-pr')].map(r => r.dataset.url);
    rowBtn(entry(API)).click();
    check('Mark ready: on the draft\'s open row and in its ⋯ alone, none for the open, merged or closed ones; the merged and closed ones folded away',
      [[...pane.querySelectorAll('[data-pp="ready"]:not(:disabled)')].map(b => b.closest('.pp-pr').dataset.url), readyItems, foldName, folded], [[API], [true, false, false, false], 'Merged and closed', [WORKER, WEB]]);
    const within = () => { const b = button(API).getBoundingClientRect(), s = entry(API).getBoundingClientRect(); return b.width >= 23.5 && b.left >= s.left && b.right <= s.right + 0.5; };
    const at = w => { $('#host').style.width = w + 'px'; return [w, within()]; };
    check('Mark ready at every width of the panel: whole within its row', [at(640), at(500), at(380), at(280)], [[640, true], [500, true], [380, true], [280, true]]);
    $('#host').style.width = '';
    check('Mark ready is titled with what it does', [button(API).textContent, button(API).title], ['Mark ready', 'Mark acme/api#189 ready for review: its reviewers are notified (5 s to undo)']);

    window.HOLD_MS = 60000;
    button(API).click();
    await sleep(50);
    const held = NOTES[NOTES.length - 1];
    check('Mark ready is a hold, no dialog: its words, its one request, nothing asked of GitHub yet',
      [!!modal(), held.kind, held.text, held.commit, asked().length], [false, 'hold', 'Marking acme/api#189 ready for review', { method: 'POST', url: '/api/prs/ready', body: { ws: SPACE, repo: 'acme/api', number: 189 } }, 0]);
    check('its place is the PR\'s row, as every place is { view, ref } (CONTRACT section 2)', held.place, { view: 'prs', ref: prsutil.refOf(API) });
    TOAST_ACTS.filter(a => a.label === 'Undo').at(-1).run();
    await until(() => button(API) && !button(API).disabled);
    check('its Undo asks nothing of GitHub, and the button is back', [asked().length, button(API).textContent], [0, 'Mark ready']);
    window.HOLD_MS = 0;

    READY.json = { url: API, repo: 'acme/api', number: 189 };
    READY.hold = hold();
    const releaseReady = release;
    button(API).click();
    button(API).click();
    await until(() => button(API) && button(API).disabled);
    button(API).click();
    await sleep(50);
    check('gone out: the button busy while it runs, asking once however often it is clicked',
      [button(API).disabled, button(API).textContent, !!modal(), asked().map(a => [a.method, a.type, a.body])],
      [true, 'Marking ready…', false, [['POST', 'application/json', { ws: SPACE, repo: 'acme/api', number: 189 }]]]);
    const reads = readsOf(API);
    PRS_HOLD = hold();
    const releaseReads = release;
    READY.hold = null;
    PR_ROWS[API] = { draft: false };
    releaseReady();
    await until(() => badge(API) === 'Open');
    check('done: Open at once, while its details are read again, the button gone, the toast saying so', [badge(API), !!button(API), TOASTS[TOASTS.length - 1], readsOf(API) - reads],
      ['Open', false, 'acme/api#189 is ready for review', 1]);
    PRS_HOLD = null;
    releaseReads();
    await until(() => !CB.prs.busy());
    await sleep(50);
    check('done: still Open once its details were read again', [badge(API), !!button(API)], ['Open', false]);

    PR_ROWS[API] = { draft: true };
    refresh();
    await until(() => badge(API) === 'Draft' && !CB.prs.busy());
    PRS_HOLD = hold();
    const releaseStale = release;
    const stale = readsOf(API);
    refresh();
    await until(() => readsOf(API) > stale);
    const before = readsOf(API);
    await confirmed();
    await until(() => badge(API) === 'Open');
    PR_ROWS[API] = { draft: false };
    PRS_HOLD = null;
    releaseStale();
    await until(() => readsOf(API) > before && !CB.prs.busy());
    await sleep(100);
    check('a read begun before it was marked ready keeps nothing of it: still Open, read again', [badge(API), !!button(API), readsOf(API) - before], ['Open', false, 1]);

    PR_ROWS[API] = { draft: true };
    refresh();
    await until(() => badge(API) === 'Draft' && !CB.prs.busy());
    const gh = 'GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)';
    Object.assign(READY, { status: 502, json: { error: gh } });
    await confirmed();
    await until(() => entry(API).querySelector('.pp-ready-err'));
    await until(() => !CB.prs.busy());
    const errLine = () => { const l = entry(API).querySelector('.pp-ready-err'); return l && [l.textContent, l.classList.contains('pp-err') ? 'err' : l.classList.contains('pp-warn') ? 'warn' : '']; };
    check('failed: the entry says why in gh\'s words, still a draft, the button back', [errLine(), badge(API), !!button(API) && !button(API).disabled],
      [[`Cannot mark it ready for review: ${gh}`, 'err'], 'Draft', true]);
    refresh();
    await until(() => !entry(API).querySelector('.pp-ready-err'));
    check('the refresh clears what failed', !!entry(API).querySelector('.pp-ready-err'), false);
    await until(() => !CB.prs.busy());

    const heard = [], hear = e => heard.push(e.detail);
    document.addEventListener('cb:github-changed', hear);
    Object.assign(READY, { status: 200, json: null, fail: 'Failed to fetch' });
    PR_ROWS[API] = { draft: false };
    const notes = NOTES.length, unanswered = readsOf(API);
    await confirmed();
    await until(() => entry(API).querySelector('.pp-ready-err') && badge(API) === 'Open' && !CB.prs.busy());
    await sleep(50);
    document.removeEventListener('cb:github-changed', hear);
    check('no answer, the PR marked all the same: the entry says it may be, in the warn tone, Open once read again, the board and Today told, nothing said but its hold',
      [errLine(), badge(API), !!button(API), readsOf(API) - unanswered, heard, NOTES.slice(notes).filter(n => n.kind !== 'hold').length],
      [['Workbench did not answer (Failed to fetch): acme/api#189 may be ready for review all the same; refresh to see', 'warn'], 'Open', false, 1,
        [{ url: API, repo: 'acme/api' }], 0]);

    for (const url of Object.keys(PR_ROWS)) delete PR_ROWS[url];
    Object.assign(READY, { status: 200, json: null, hold: null, fail: '' });
    refresh();
    await until(() => !CB.prs.busy());
  }

  // ---- the PR announcement as the profile words it, in the slot head's ⋯: its label, its tip over
  // the message in merge order, the message copied with the profile's toast; the generic words
  // without them
  async function prsAnnounce() {
    showPane('prs');
    const copied = [], actions = CB.actions, profile = wbprofile.get();
    const item = () => CB.prs.menu()[1], label = () => menuLabels([item()])[0];
    CB.actions = { copyText: (text, what) => { copied.push([text, what]); return Promise.resolve(); } };
    const pr = repo => PRS.recorded.find(r => r.repo === repo).url;
    const message = [`[${KEY}]: ${PRS.title}`, '', `Lib: ${pr('lib')}`, `InfraOps: ${pr('infra')}`, `Api: ${pr('api')}`, `Worker: ${pr('worker')}`, `Web: ${pr('web')}`].join('\n');
    await prsDrawn(PRS.prs.length);
    check('the pane\'s own items of the slot head\'s ⋯; with no draft, marking the drafts stands off (w127d)', menuLabels(CB.prs.menu()), ['Refresh', 'Copy for chat', 'Open all 5 on GitHub', 'Mark the drafts ready for review', 'Show resolved threads in the editors', 'Send all open to agent…']);
    check('the PR announcement\'s item: its label, and its tip over the message in merge order', [label(), item().title, !!item().disabled],
      ['Copy for chat', `Copy the PR links for chat, in merge order:\n\n${message}`, false]);
    item().action();
    check('it copies the message, its toast in the profile\'s words', copied, [[message, `5 PR links of ${KEY} for chat`]]);
    wbprofile.set({ ...profile, prAnnounce: wbprofile.DEFAULTS.prAnnounce });
    const plain = [`${KEY}: ${PRS.title}`, '', ...['api', 'infra', 'lib', 'web', 'worker'].map(r => `${r}: ${pr(r)}`)].join('\n');
    item().action();
    check('without a PR announcement of its own: Copy PR list, every repo by name, as recorded', [label(), item().title, copied[1]],
      ['Copy PR list', `Copy the PR links:\n\n${plain}`, [plain, `5 PR links of ${KEY}`]]);
    wbprofile.set(profile);
    CB.prs.back();
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && /Copy for chat/.test(($('.pp > .tp-head', prsPane()) || {}).textContent || ''), 3000, false);

    // ---- w131c: the PR announcement is a button at the PRs head's right end again (the owner: "the pr
    // tab should have a slack pr copy button like we used to"): the ⋯ item's label, tooltip and copy;
    // off with why while the ledger records no PR; short of room its icon, then gone to the ⋯ (its
    // item stays), before any of the head's words give way
    const btn = () => $('.pp > .tp-head > [data-pp="announce"]', prsPane());
    const shown = () => !!btn() && btn().getClientRects().length > 0;
    check('w131c: the PRs head\'s announcement button: shown, its label, on, its tooltip the item\'s, its name the label',
      [shown(), btn() ? btn().textContent : null, btn() ? btn().disabled : null, btn() ? btn().title : null, btn() ? btn().getAttribute('aria-label') : null],
      [true, 'Copy for chat', false, item().title, 'Copy for chat']);
    const n = copied.length;
    if (btn()) btn().click();
    check('w131c: a click on it copies the message, its toast in the profile\'s words', copied.slice(n), [[message, `5 PR links of ${KEY} for chat`]]);
    // from 640px down to 240 in steps of 20: never wider a fold than at a wider width; its label or
    // icon shown only where none of the head's words gave way (a mark, or the key's compact form)
    const host = $('#host'), widths = [];
    for (let w = 640; w >= 240; w -= 20) widths.push(w);
    const at = widths.map(w => {
      host.style.width = `${w}px`;
      resized();
      const h = $('.pp > .tp-head', prsPane()), k = $('.pa-keyt', h);
      const gave = !!h.querySelector('[data-gone], [data-bare]') || (k.dataset.l != null && k.textContent !== k.dataset.l);
      return { w, fold: !btn() ? 'none' : shown() ? (btn().dataset.fold || 'label') : 'gone', gave };
    });
    host.style.width = '';
    resized();
    const rank = { label: 0, icon: 1, gone: 2, none: 3 }, folds = at.map(a => a.fold);
    check('w131c: 640px to 240: its label wide, its icon narrower, gone narrowest; it folds only further as the pane narrows',
      [folds[0], folds.includes('icon'), folds[folds.length - 1], folds.every((f, i) => !i || rank[f] >= rank[folds[i - 1]])], ['label', true, 'gone', true]);
    check('w131c: while its label or icon shows, none of the head\'s words gave way', at.filter(a => a.fold !== 'gone' && a.gave).map(a => a.w), []);
    check('w131c: gone from the head, it is still the ⋯\'s item', menuLabels(CB.prs.menu()).includes('Copy for chat'), true);
    const was = PRS.recorded;
    PRS.recorded = [];
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && !!btn() && btn().disabled, 3000, false);
    const off = copied.length;
    if (btn()) btn().click();
    // w132a: GitHub lists its PRs, the ledger none: the reason agrees with the PRs the pane shows, never
    // "No PRs yet" beside them
    check('w131c, w132a: with no PR in its ledger yet it stays, off, saying why in words that agree with the PRs listed, and a click copies nothing',
      [shown(), btn() ? btn().disabled : null, btn() ? btn().title : null, prsPane().querySelectorAll('.pp-pr').length, copied.length - off],
      [true, true, `Its ${PRS.prs.length} pull requests are on GitHub but not recorded on ${KEY} yet: Copy for chat copies the PRs its ledger entry records, which its session records as it opens them`, PRS.prs.length, 0]);
    PRS.recorded = was;
    CB.prs.refresh();
    await until(() => !CB.prs.busy() && !!btn() && !btn().disabled, 3000, false);
    CB.actions = actions;
  }

  // ---- a ticket's PRs beyond those its ledger records, as the search on GitHub found them: listed
  // under a line for each head branch, with the branches it merges into; their details read in
  // asks of at most 20 PRs; a search that failed says why, the PRs listed still
  async function prsGroups() {
    showPane('prs');
    CB.prs.back();
    const pane = prsPane(), mark = ASKED.length, own = 'me/' + KEY;
    const guard = ['lib/pull/300', 'api/pull/301', 'web/pull/302'].map(p => 'https://github.com/acme/' + p);
    const polish = Array.from({ length: 20 }, (_, i) => `https://github.com/acme/repo${String(i).padStart(2, '0')}/pull/${400 + i}`);
    const heads = Object.fromEntries([...PRS.prs.map(u => [u, { branch: own }]), ...guard.map((u, i) => [u, { branch: 'me/nt-guard', base: i === 2 ? 'main' : own }]),
      ...polish.map(u => [u, { branch: 'me/PROJ-2000-polish', base: own }])]);
    FOUND = { prs: [...guard, ...polish], heads, error: '' };
    CB.prs.refresh();
    const all = PRS.prs.length + guard.length + polish.length;
    check('the PRs the search found are listed and read', await prsDrawn(all), true);
    check('a line for each head branch, with the branches it merges into and its count', [...pane.querySelectorAll('.pp-bh')].map(h =>
      [$('.pp-branch', h).textContent, ($('.pp-base', h) || {}).textContent || '', $('.n', h).textContent]),
    [[own, '', '5'], ['me/nt-guard', `→ ${own}, main`, '3'], ['me/PROJ-2000-polish', `→ ${own}`, '20']]);
    const asked = ASKED.slice(mark);
    check('the tab asked for the search, and read the details in asks of at most 20', [asked.some(a => a.route === 'workspace' && a.find === '1'),
      asked.filter(a => a.route === 'prs').every(a => a.urls.length <= 20), new Set(asked.filter(a => a.route === 'prs').flatMap(a => a.urls)).size], [true, true, all]);
    FOUND.error = 'gh timed out after 30s';
    CB.prs.refresh();
    check('a failed search says why, the PRs listed still', await until(() => /Cannot search GitHub for more of its pull requests: gh timed out after 30s/.test(($('.pp .pa-note', pane) || {}).textContent || '')
      && pane.querySelectorAll('.pp-pr').length === all), true);
    FOUND = null;
    CB.prs.refresh();
    await until(() => pane.querySelectorAll('.pp-pr').length === PRS.prs.length && !$('.pp-bh', pane) && !CB.prs.busy());
    check('back to the PRs the ledger records: no lines', [pane.querySelectorAll('.pp-pr').length, !!$('.pp-bh', pane), /Cannot search/.test(pane.textContent)], [PRS.prs.length, false, false]);
    // perf-r21 item 3: with another tool shown, the board naming a new PR reads the workspace's PRs
    // again, past the server's kept answer, and searches GitHub for none
    showPane('plan');
    const hidden = ASKED.length;
    CB.emit('dashboard', { data: { tickets: [{ space: { path: SPACE }, repos: [{ pr: { url: 'https://github.com/acme/api/pull/999' } }] }] } });
    await until(() => ASKED.slice(hidden).some(a => a.route === 'workspace'), 3000);
    await sleep(200);
    check('a PRs tool not shown reads the PRs again, fresh, and searches GitHub for none', ASKED.slice(hidden).filter(a => a.route === 'workspace').map(a => `${a.find || '-'} ${a.fresh || '-'}`), ['- 1']);
    // shown while that read is still fresh, and its search due (FIND_FRESH passed), it searches
    const realNow = Date.now;
    try {
      const at = realNow();
      Date.now = () => realNow() + 61000;
      CB.emit('dashboard', { data: { tickets: [{ space: { path: SPACE }, repos: [{ pr: { url: 'https://github.com/acme/api/pull/998' } }] }] } });
      await until(() => ASKED.slice(hidden).filter(a => a.route === 'workspace').length >= 2, 3000);
      await sleep(300); // its answer landed, the tool still hidden
      const opened = ASKED.length;
      showPane('prs');
      await until(() => ASKED.slice(opened).some(a => a.route === 'workspace'), 3000);
      check('the PRs tool shown searches GitHub when its search is due, the PRs read a moment ago standing', [ASKED.slice(opened).filter(a => a.route === 'workspace').map(a => a.find || '-'), realNow() - at < 5000], [['1'], true]);
    } finally { Date.now = realNow; }
  }

  // ---- the PRs pane with GitHub off (the profile's github feature): the PRs the ledger records, their
  // links and the PR announcement, nothing read of GitHub and nothing that writes to it
  async function prsOffline() {
    showPane('prs');
    menuStub();
    const pane = prsPane(), profile = wbprofile.get(), reads = () => ASKED.filter(a => a.route === 'prs').length;
    wbprofile.set({ ...profile, features: { ...profile.features, github: false } });
    const before = reads();
    CB.prs.refresh();
    await until(() => !$('[data-pp-tab="feedback"]', pane) && pane.querySelectorAll('.pp-pr').length === PRS.prs.length);
    await sleep(50);
    CB.prs.back();
    rowBtn(prsEntry(PRS.prs[0])).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const offListed = [...pane.querySelectorAll('.pp-pr')].map(r => r.dataset.url), offWord = $('.pp .tp-status', pane).textContent, offTabs = pane.querySelectorAll('[data-pp-tab="feedback"]').length;
    rowBtn(prsEntry(PRS.prs[0])).click();
    check('GitHub off: the head says so, each PR the ledger records with its link, and the PR announcement; no Feedback tab, Ready for review or read of GitHub', [
      offWord, offListed, [...prsEntry(PRS.prs[0]).querySelectorAll('.tp-crx a.tp-btn')].map(a => a.getAttribute('href')),
      menuLabels(CB.prs.menu()), menuLabels(MENU), offTabs + pane.querySelectorAll('[data-pp="ready"], [data-pp="space"], .pp-threads-wait').length, CB.prs.menu()[0].title, reads() - before],
    ['GitHub is off', PRS.prs, [PRS.prs[0]], ['Refresh', 'Copy for chat', 'Open all 5 on GitHub'], ['Open on GitHub', 'Copy link'], 0, 'List the pull requests again', 0]);
    check('GitHub off: a PR the ledger records with its CI says so instead of an empty row', [...pane.querySelectorAll('.pp-ledger')].every(f => /from the ledger, GitHub is off/.test(f.textContent)), true);
    CB.prs.back();
    wbprofile.set(profile);
    CB.prs.refresh();
    await until(() => !!$('[data-pp-tab="feedback"]', pane) && !CB.prs.busy());
  }

  // ---- a PR's own feedback, from its row's ⋯: that PR's alone, shown in the Feedback tab kept to
  // it, read again once read, the bar saying how many PRs' feedback was read; the tab's own read
  // then reads every PR's
  async function prsFeedbackOne() {
    showPane('prs');
    menuStub();
    const pane = prsPane(), one = PRS.prs[1], mark = ASKED.length, fbOf = () => ASKED.slice(mark).filter(a => a.route === 'feedback');
    const readIt = () => { rowBtn(prsEntry(one)).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); const it = MENU.find(i => /All its feedback/.test(i.html)); it.action(); return menuLabels([it])[0]; };
    await prsDrawn(PRS.prs.length);
    const first = readIt();
    await until(() => pane.querySelectorAll('.pp-fb-row').length === 1 && !CB.prs.busy());
    check('All its feedback reads that PR alone (again: opening the PR read it already), shown in the Feedback tab kept to it',
      [first, fbOf(), $('.pp', pane).dataset.tab, $('.pp-only', pane).textContent, [...pane.querySelectorAll('.pp-bh .pp-branch')].map(b => b.textContent)],
      ['All its feedback', [{ route: 'feedback', urls: [one], fresh: '1' }], 'feedback', 'infra#234 ×', ['infra#234']]);
    check('a conversation comment is among the Reviews, the chip the tab opens on with no thread open',
      [...pane.querySelectorAll('[data-pp-fc]')].map(c => [c.textContent, c.getAttribute('aria-pressed')]), [['Open0', 'false'], ['Resolved0', 'false'], ['Reviews1', 'true']]);
    CB.prs.tab('prs');
    const again = readIt();
    await until(() => fbOf().length === 2 && !CB.prs.busy());
    check('read once, it reads it again fresh', [again, fbOf()[1]], ['All its feedback', { route: 'feedback', urls: [one], fresh: '1' }]);
    CB.prs.refresh();
    await until(() => fbOf().length === 3 && !CB.prs.busy());
    check('a refresh reads the feedback again, fresh', [fbOf()[2].route, fbOf()[2].fresh], ['feedback', '1']);
    $('[data-pp="fbclear"]', pane).click();
    await CB.prs.feedback();
    await until(() => pane.querySelectorAll('.pp-fb-row').length === PRS.prs.length && !CB.prs.busy());
    check('reading the feedback of all reads every PR\'s; the head\'s one stamp says when (Z6-24)', [fbOf()[3], !$('.pp-from', pane) && /^read /.test($('.tp-head .pa-age', pane).textContent), !!$('[data-pp-tab="feedback"] .tp-c', pane), $('.pa-bar [data-pp-fc="reviews"]', pane).textContent],
      [{ route: 'feedback', urls: [], fresh: '1' }, true, false, 'Reviews' + PRS.prs.length]);
    CB.prs.tab('prs');
  }

  // ---- the Feedback tab: the reviewers' own threads with the one comment row, under one line of
  // chips; a row opens in place on where it is, what it says and its reply box; R replies, Space
  // sends it to the agent as a draft in Comments (not at once), Esc closes; nothing past the edge
  async function prsFeedback() {
    showPane('prs');
    menuStub();
    const pane = prsPane(), LIB = PRS.prs[0], at = '2026-10-20T14:00:00Z';
    window.FB_ITEMS = url => (url !== LIB ? null : [
      { id: 'T1', kind: 'thread', url: LIB + '#discussion_r1', author: 'erin', at, body: 'Name the file after the **period** here too.', resolved: false, outdated: false, side: 'new', path: 'a.go', rel: 'lib/a.go', line: 14, startLine: 13,
        hunk: '@@ -12,2 +12,3 @@\n func A() {\n+\treturn name()', replies: [{ author: 'me', mine: true, at, body: 'Will do.' }] },
      { id: 'T2', kind: 'thread', url: LIB + '#discussion_r2', author: 'erin', at, body: 'A failed write is dropped here.', resolved: true, outdated: false, side: 'new', path: 'b.go', rel: 'lib/b.go', line: 3 },
      { id: 'R1', kind: 'review', url: LIB + '#pullrequestreview-1', author: 'erin', at, body: 'Two things before this merges.', resolved: false, outdated: false, state: 'COMMENTED' }]);
    await prsDrawn(PRS.prs.length);
    await CB.prs.feedback();
    $('[data-pp-tab="feedback"]', pane).click();
    await until(() => !CB.prs.busy() && $('.pp-fb-row[data-id="T1"]', pane));
    const row = id => $(`.pp-fb-row[data-id="${id}"]`, pane), chips = () => [...pane.querySelectorAll('[data-pp-fc]')].map(c => [c.textContent, c.getAttribute('aria-pressed')]);
    check('the chips count the threads open and resolved, and the reviews; the tab\'s count is the Open chip\'s', [chips(), $('[data-pp-tab="feedback"] .tp-c', pane).textContent],
      [[['Open1', 'true'], ['Resolved1', 'false'], ['Reviews5', 'false']], '1']);
    check('Open shows the open threads alone, under a line per PR: glyph, first words, who and when', [[...pane.querySelectorAll('.pp-fb-row')].map(r => r.dataset.id), $('.pp-bh .pp-branch', pane).textContent, $('.pa-g', row('T1')).dataset.st,
      $('.tp-tx', row('T1')).textContent, /^erin ·\s/.test($('.tp-ev', row('T1')).textContent)], [['T1'], 'lib#243', 'open', 'Name the file after the period here too.', true]);
    rowBtn(row('T1')).click();
    check('a click opens it in place: where it is, its line, what it says rendered, its replies, the reply box, its actions',
      [row('T1').hasAttribute('data-open'), $('.pp-place', row('T1')).textContent, [$('.pp-cl .ln', row('T1')).textContent, $('.pp-cl .c', row('T1')).textContent], !!$('.pp-md strong', row('T1')), $('.pp-rp-who b', row('T1')).textContent,
        $('.pp-rp .pp-md', row('T1')).textContent.trim(), $('.pp-rbox', row('T1')).textContent, [...row('T1').querySelectorAll('.tp-btns .tp-btn')].map(b => b.textContent)],
      [true, 'a.go:13–14', ['14', '\treturn name()'], true, 'me (you)', 'Will do.', 'Reply on GitHub…R', ['Include in roundSpace', 'Send to agent…S', 'ResolveX']]);
    check('its ⋯ lies over the row\'s right edge, not on a line of its own under the buttons', [getComputedStyle($(':scope > [data-pa="more"]', row('T1'))).position, row('T1').querySelectorAll('.tp-btns [data-pa="more"]').length], ['absolute', 0]);
    check('at 380 and 520px, a thread open: nothing past the pane\'s edge', [...spill(380), ...spill(520)], []);
    row('T1').querySelector('[data-pa="more"]').click();
    const more = menuLabels(MENU);
    MENU = [];
    rowBtn(row('T1')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    check('a right click on a thread is its ⋯', [menuLabels(MENU), more.slice(0, 6)], [more, ['Include in round', 'Send to agent…', 'Reply', 'Resolve', 'Show in editor', 'Open on GitHub']]);
    rowBtn(row('T1')).focus();
    key(rowBtn(row('T1')), 'r');
    check('R opens the reply box, the keyboard in it', [!!$('.pp-reply[data-id="T1"] textarea', pane), document.activeElement === $('.pp-reply[data-id="T1"] textarea', pane)], [true, true]);
    $('[data-pp="replycancel"]', pane).click();

    const add = CB.reviews.add, review = REVIEW, added = [], toasts = TOASTS.length;
    CB.reviews.add = async (ws, f) => { added.push([ws, f]); REVIEW = { ...REVIEW, comments: [...REVIEW.comments, { id: 'gh1', status: 'draft', round: 0, file: f.file, body: f.body }] }; CB.emit('reviews', { workspace: SPACE }); };
    rowBtn(row('T1')).focus();
    key(rowBtn(row('T1')), ' ');
    await until(() => $('.pp-drafted', row('T1')));
    const body = 'PR feedback on lib#243 from erin:\n\n> Name the file after the **period** here too.';
    check('Space includes it in the next round: a draft in Comments on its lines, nothing sent at once; the row says draft, the button turns to Leave out',
      [added, TOASTS.slice(toasts), row('T1').hasAttribute('data-open'), $('[data-pp="toagent"]', row('T1')).textContent, $('[data-pp="toagent"]', row('T1')).disabled, ASKED.some(a => a.route === 'pr-feedback')],
      [[[SPACE, { file: 'lib/a.go', side: 'new', start: 13, end: 14, body }]], ['Added to the next round as a draft'], true, 'Leave outSpace', false, false]);
    const remove = CB.reviews.remove, removed = [];
    CB.reviews.remove = async (ws, id) => { removed.push(id); REVIEW = review; CB.emit('reviews', { workspace: SPACE }); };
    key(rowBtn(row('T1')), ' ');
    await until(() => removed.length && !$('.pp-drafted', row('T1')));
    check('a second Space leaves it out again, as on a draft in Comments: its draft removed, none added twice', [added.length, removed, $('[data-pp="toagent"]', row('T1')).textContent], [1, ['gh1'], 'Include in roundSpace']);
    CB.reviews.add = add;
    CB.reviews.remove = remove;
    REVIEW = review;
    CB.emit('reviews', { workspace: SPACE });
    key(rowBtn(row('T1')), 'Escape');
    check('Esc closes the thread', pane.querySelectorAll('.pp-fb-row[data-open]').length, 0);

    // r18j: Resolve is one click, no question (its own inverse, Unresolve, is one click too)
    const settled = [], fetchWas = window.fetch;
    window.fetch = async (url, opts = {}) => (String(url).includes('/api/github/pr/thread/resolve') ? (settled.push(JSON.parse(opts.body)), new Response('{}', { status: 200 })) : fetchWas(url, opts));
    rowBtn(row('T1')).click();
    rowBtn(row('T1')).focus();
    key(rowBtn(row('T1')), 'x');
    await until(() => settled.length > 0);
    check('X resolves it on GitHub at once, asking nothing', [settled, !!document.querySelector('.cf-dialog:not(.mo-copy)')], [[{ ws: SPACE, url: LIB, thread: 'T1', resolved: true }], false]);
    await until(() => !CB.prs.busy());
    window.fetch = fetchWas;
    if (row('T1')) key(rowBtn(row('T1')), 'Escape');

    $('[data-pp-fc="resolved"]', pane).click();
    check('Resolved: the resolved thread, its glyph a check, Unresolve in its row', [[...pane.querySelectorAll('.pp-fb-row')].map(r => [r.dataset.id, $('.pa-g', r).dataset.st]), chips().map(c => c[1])], [[['T2', 'ok']], ['false', 'true', 'false']]);
    $('[data-pp-fc="reviews"]', pane).click();
    check('Reviews: the review summaries and the conversation comments of every PR', pane.querySelectorAll('.pp-fb-row').length, 5);
    rowBtn(row('R1')).click();
    check('a review has no line to hang a draft on: no reply box, no Show in editor; Send to agent… alone on, Include in round off saying why (w127d)', [[...row('R1').querySelectorAll('.tp-btns .tp-btn')].map(b => [b.textContent, !!b.disabled]), !!$('.pp-rbox', row('R1'))],
      [[['Include in round', true], ['Send to agent…S', false]], false]);
    // Send to agent… opens the agent's one composer (CB.wsHeader.message, Z6-13), a note of the user's
    // optional: with one the thread goes now with it, with none as a round of its own
    const realFetch = window.fetch, typed = [], composed = [], headerWas = CB.wsHeader;
    window.fetch = async (url, opts = {}) => (String(url).includes('/api/tickets/message') ? (typed.push(JSON.parse(opts.body)), new Response('{}', { status: 200 })) : realFetch(url, opts));
    CB.wsHeader = { message: (path, text, opts) => (composed.push({ path, text, opts }), true) };
    rowBtn(row('R1')).focus();
    key(rowBtn(row('R1')), 's');
    const asked = composed[0] || { opts: { words: {} } };
    check('S opens the agent\'s composer for the thread, a note optional, nothing sent yet and no box in the row',
      [composed.length, asked.path, asked.text, !!asked.opts.empty, /thread to \S+'s agent$/.test(asked.opts.words.to || ''), asked.opts.words.send, typed.length, !!$('.pp-note', pane)], [1, SPACE, '', true, true, 'Send to agent', 0, false]);
    $('[data-pp="note"]', row('R1')).click();
    check('its button opens the same composer', composed.length, 2);
    const sendWas = CB.reviews.sendPRFeedback;
    CB.reviews.sendPRFeedback = async (ws, ids) => { ASKED.push({ route: 'pr-feedback', ids }); return { status: 200, json: { ok: true, round: 3, items: 1, delivered: 'typed', session: 'acme-12' } }; };
    const went = await asked.opts.send('Keep the old name; say why in the hand-off.', { start: false });
    await until(() => typed.length === 1 && $('.pp-noted', row('R1')));
    check('its Send sends the thread through the ledger as a round of its own, then the note to the ticket\'s agent; the thread says it went with a note', [went, typed[0].key, /^PR feedback on \S+#\d+ from /.test(typed[0].text), typed[0].text.includes('\nMy note: Keep the old name; say why in the hand-off.\n'), ASKED.some(a => a.route === 'pr-feedback'), ($('.pp-noted', row('R1')) || {}).textContent], [true, KEY, true, true, true, 'sent with a note · now']);
    await asked.opts.send('', { start: true });
    typed.length = 0;
    CB.reviews.sendPRFeedback = sendWas;
    await until(() => document.querySelector('.modal.pp-send'));
    check('sent with no note it is a round of its own, which asks first as before', [typed.length, /Send PR feedback/.test(document.querySelector('.modal.pp-send h2').textContent)], [0, true]);
    CB.wsHeader = headerWas;
    document.querySelector('.modal.pp-send .cancel').click();
    window.fetch = realFetch;
    rowBtn(row('R1')).focus();
    key(rowBtn(row('R1')), 'j');
    check('J moves down the rows', document.activeElement === rowBtn(pane.querySelectorAll('.pp-fb-row')[1]), true);
    key(document.activeElement, 'Escape');
    $('[data-pp-fc="open"]', pane).click();
    CB.prs.tab('prs');
    MENU = [];
    rowBtn(prsEntry(LIB)).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    MENU.find(i => /All its feedback/.test(i.html)).action();
    await until(() => !CB.prs.busy() && $('.pp-only', pane) && pane.querySelectorAll('.pp-fb-row').length === 1);
    check('All its feedback in a PR\'s ⋯ shows the Feedback tab kept to that PR', [$('.pp', pane).dataset.tab, $('.pp-only', pane).textContent, [...pane.querySelectorAll('.pp-fb-row')].map(r => r.dataset.id)], ['feedback', 'lib#243 ×', ['T1']]);
    $('[data-pp="fbclear"]', pane).click();
    CB.prs.tab('prs');
    CB.prs.back();

    // D-24: what a thread needs is said once, as the control that changes it; one Send N above the list
    CB.prs.tab('feedback');
    await until(() => $('.pp-fb-row[data-id="T1"]', pane));
    rowBtn(row('T1')).focus();
    key(rowBtn(row('T1')), 'Enter');
    check('Enter on a thread\'s row opens it as a click does', row('T1').hasAttribute('data-open'), true);
    MENU = [];
    rowBtn(row('T1')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    check('one Send N to agent… above the list; the thread\'s mark once, as its own control, not in the ⋯ too',
      [[...pane.querySelectorAll('.pp-sendall')].map(b => /^Send \d+ to agent…$/.test(b.textContent)), row('T1').querySelectorAll('select.pp-tri').length, [...$('select.pp-tri', row('T1')).options].map(o => o.textContent), menuLabels(MENU).filter(l => /^Mark/.test(l))],
      [[true], 1, ['Decision needed', 'For the agent', 'FYI'], []]);
    const tri = $('select.pp-tri', row('T1')), was = tri.value;
    tri.value = 'fyi';
    tri.dispatchEvent(new Event('change', { bubbles: true }));
    check('changing it is the mark', [store.get('prs.triage.' + LIB + '#discussion_r1', ''), $('select.pp-tri', row('T1')).value], ['fyi', 'fyi']);
    store.set('prs.triage.' + LIB + '#discussion_r1', '');
    check('with no mark set by hand it reads the comment again', was.length > 0, true);
    key(rowBtn(row('T1')), 'Escape');

    // G-25: every row a mouse can open has a button or a summary the keyboard reaches
    const reach = () => [...pane.querySelectorAll('.pp-pr, .pp-fb-row, .pp-ck-row')].filter(r => !$('button[data-pa="row"]', r)).map(r => r.className);
    const reached = [reach()];
    for (const t of ['prs', 'checks', 'feedback']) { CB.prs.tab(t); reached.push(reach()); }
    check('G-25: the rows of every tab are buttons, none a mouse-only row', reached, [[], [], [], []]);

    // the bot reports fold into one line; open, they are rows as any
    const items = window.FB_ITEMS, bot = n => ({ id: 'B' + n, kind: 'thread', url: LIB + '#discussion_b' + n, author: 'ci-bot', bot: true, at, body: 'Coverage report ' + n, resolved: false, outdated: false, side: 'new', path: 'a.go', rel: 'lib/a.go', line: 2 });
    window.FB_ITEMS = url => (items(url) ? [...items(url), bot(1), bot(2)] : null);
    for (const n of [1, 2]) store.set('prs.triage.' + LIB + '#discussion_b' + n, 'fyi');
    await CB.prs.feedback();
    $('[data-pp-fc="open"]', pane).click();
    await until(() => !CB.prs.busy() && $('.pa-fold[data-fold^="bots:"]', pane));
    const fold = () => $('.pa-fold[data-fold^="bots:"]', pane);
    check('two bot reports that need nothing fold into one line, closed, the keyboard reaching its summary', [fold().querySelector('summary').textContent.includes('2 bot reports, no action'), fold().open, [...fold().querySelectorAll('.pp-fb-row')].map(r => r.dataset.id), fold().querySelector('summary').tabIndex >= 0],
      [true, false, ['B1', 'B2'], true]);
    fold().querySelector('summary').click();
    await until(() => fold().open);
    $('[data-pp-fc="resolved"]', pane).click();
    $('[data-pp-fc="open"]', pane).click();
    check('opened, it stays open over a redraw', fold().open, true);
    {
      // TB3: a bot's reports under Reviews fold by what they say, no override needed: three that ask
      // nothing are one line, the person who asked for changes above it
      const rev = (id, body, more = {}) => ({ id, kind: 'review', url: LIB + '#rev_' + id, author: 'ci-bot', bot: true, at, body, state: 'COMMENTED', resolved: false, outdated: false, ...more });
      window.FB_ITEMS = url => (items(url) ? [...items(url), rev('R1', 'Coverage 81%. Please add tests'), rev('R2', 'Tests: 120 passed, 0 failed'), rev('R3', '| Level | Impact |\n|---|---|\n| Database | No change |'),
        rev('R4', 'Not yet: the retry loop never ends.', { author: 'erin', bot: false, state: 'CHANGES_REQUESTED' })] : null);
      await CB.prs.feedback();
      $('[data-pp-fc="reviews"]', pane).click();
      await until(() => !CB.prs.busy() && !!$('.pa-fold[data-fold^="bots:"]', pane) && /3 bot reports/.test($('.pa-fold[data-fold^="bots:"] summary', pane).textContent), 3000);
      const f = $('.pa-fold[data-fold^="bots:"]', pane), ids = [];
      for (let el = f.previousElementSibling; el && !el.matches('.pp-bh'); el = el.previousElementSibling) ids.unshift(el.dataset.id);
      check('three bot reports that ask nothing fold under Reviews; the review asking for changes leads, the fold line last',
        [f.querySelector('summary').textContent.replace(/\s+/g, ' ').trim().includes('3 bot reports, no action'), ids[0], !f.nextElementSibling || f.nextElementSibling.matches('.pp-bh'), Math.round(f.querySelector('summary').getBoundingClientRect().height)],
        [true, 'R4', true, 28]);
      $('[data-pp-fc="open"]', pane).click();
    }
    {
      // r15fable-3: a tool's report posted from a person's account folds by its shape, even alone
      const report = { id: 'R9', kind: 'review', url: LIB + '#rev_R9', author: 'dana', bot: false, at, state: 'COMMENTED', resolved: false, outdated: false,
        body: ':white_check_mark: **Database no change**\n\n| Level | Impact |\n|---|---|\n| Database | No change |' };
      window.FB_ITEMS = url => (items(url) ? [...items(url), report] : null);
      await CB.prs.feedback();
      $('[data-pp-fc="reviews"]', pane).click();
      await until(() => !CB.prs.busy() && !!$('.pa-fold[data-fold^="bots:"]', pane), 3000);
      const f = () => $('.pa-fold[data-fold^="bots:"]', pane), sum = () => f().querySelector('summary');
      check('one generated report a person posted folds into its headline, its row inside, the whole line its tooltip',
        [sum().querySelector('b').textContent, sum().querySelector('.m').textContent, sum().title, [...f().querySelectorAll('.pp-fb-row')].map(r => r.dataset.id)],
        ['Database no change', '· bot report, no action', 'Database no change · bot report, no action', ['R9']]);
      // r17fable-1: a long headline is cut with "…" inside a docked pane (422, 547, 600), the tail whole
      report.body = ':white_check_mark: **Database no change · Cloud instance no change · Assets instance no change**\n\n| Level | Impact |\n|---|---|\n| Database | No change |';
      await CB.prs.feedback();
      await until(() => !CB.prs.busy() && /Assets/.test(sum().querySelector('b').textContent), 3000);
      const fits = [];
      for (const w of [422, 547, 600]) {
        $('#host').style.width = w + 'px';
        window.dispatchEvent(new Event('resize'));
        await sleep(150);
        const s = sum(), b = s.querySelector('b'), m = s.querySelector('.m'), right = pane.getBoundingClientRect().right + 0.5;
        fits.push([w, s.scrollWidth <= s.clientWidth + 1, s.getBoundingClientRect().right <= right, m.getBoundingClientRect().right <= s.getBoundingClientRect().right + 0.5, m.scrollWidth <= m.clientWidth + 1,
          getComputedStyle(b).textOverflow, b.scrollWidth > b.clientWidth + 1 ? 'cut' : 'whole']);
      }
      $('#host').style.width = '';
      window.dispatchEvent(new Event('resize'));
      check('r17fable-1: docked at 422/547/600 the one-report line fits: the headline cut with "…" where it must, "· bot report, no action" whole', fits.map(x => x.slice(0, 6)),
        [422, 547, 600].map(w => [w, true, true, true, true, 'ellipsis']));
      check('at 422 the headline is the part cut', fits[0][6], 'cut');
      $('[data-pp-fc="open"]', pane).click();
    }
    {
      // r16fable-1: docked at its widths (1280, 1440, 2560 give the pane 422, 547, 600), a Reviews row
      // with a long headline, a chip and a long author fits: the end gives way first, down to the
      // date alone, kept whole; the point keeps its floor; no row runs past the pane
      const long = 'Database no change, Cloud instance no change, and every migration of this pull request read again against the schema of main';
      const rev = (id, more = {}) => ({ id, kind: 'review', url: LIB + '#rev_' + id, author: 'github-actions-reporting', bot: false, at, state: 'COMMENTED', resolved: false, outdated: false, body: long, ...more });
      window.FB_ITEMS = url => (items(url) ? [...items(url), rev('L1', { state: 'CHANGES_REQUESTED' }), rev('L2', { author: 'a-reviewer-with-a-long-login' }), rev('L3', { missing: true, path: 'x.go', rel: 'x.go' })] : null);
      await CB.prs.feedback();
      $('[data-pp-fc="reviews"]', pane).click();
      await until(() => !CB.prs.busy() && !!$('.pp-fb-row[data-id="L1"]', pane), 3000);
      const fits = [];
      for (const w of [422, 547, 600]) {
        $('#host').style.width = w + 'px';
        window.dispatchEvent(new Event('resize'));
        await sleep(150);
        const rows = [...pane.querySelectorAll('.pp-fb-row > .tp-cr')].filter(r => r.offsetParent), right = pane.getBoundingClientRect().right + 0.5;
        const bad = rows.filter(cr => {
          const tx = cr.querySelector('.tp-tx'), d = cr.querySelector('.pp-evd'), r = cr.getBoundingClientRect(), inner = r.width - parseFloat(getComputedStyle(cr).paddingLeft) - parseFloat(getComputedStyle(cr).paddingRight);
          return cr.scrollWidth > cr.clientWidth + 1 || r.right > right || (d && (d.getBoundingClientRect().right > r.right + 0.5 || d.scrollWidth > d.clientWidth + 1)) || tx.getBoundingClientRect().width < inner * 0.55 - 1;
        });
        fits.push([w, rows.length >= 3, bad.map(cr => cr.parentElement.dataset.id)]);
      }
      $('#host').style.width = '';
      window.dispatchEvent(new Event('resize'));
      check('r16fable-1: docked at 422/547/600 every Reviews row fits, its date whole, its point at its floor or more', fits, [[422, true, []], [547, true, []], [600, true, []]]);
      $('[data-pp-fc="open"]', pane).click();
    }
    window.FB_ITEMS = items;
    for (const n of [1, 2]) store.set('prs.triage.' + LIB + '#discussion_b' + n, '');
    await CB.prs.feedback();
    await until(() => !CB.prs.busy() && !$('.pa-fold[data-fold^="bots:"]', pane));

    // Workbench unreachable: the last answer stays, Try again asks again
    const netFetch = window.fetch, asksBefore = () => ASKED.filter(a => a.route === 'workspace').length;
    window.fetch = async (url, opts) => { if (String(url).includes('/api/prs/workspace')) throw new TypeError('Failed to fetch'); return netFetch(url, opts); };
    CB.prs.tab('prs');
    CB.prs.refresh();
    await until(() => $('.pa-down [data-pa="retry"]', pane));
    const downRows = pane.querySelectorAll('.pp-pr').length, asked0 = asksBefore();
    window.fetch = netFetch;
    $('.pa-down [data-pa="retry"]', pane).click();
    await until(() => !$('.pa-down', pane) && !CB.prs.busy());
    check('unreachable: the rows read before stay under the notice, and Try again reads them again', [downRows > 0, asksBefore() > asked0, !!$('.pa-down', pane)], [true, true, false]);
    CB.prs.back();

    // pa-scale (D43): a case per tier, the pane's own width and height deciding
    const host = $('#host'), size = (w, h) => { host.style.width = w ? w + 'px' : ''; pane.style.height = h ? h + 'px' : ''; pane.style.flex = h ? 'none' : ''; window.dispatchEvent(new Event('resize')); };
    const past = () => { const edge = pane.getBoundingClientRect().right + 0.5; return [...pane.querySelectorAll('.pp *')].filter(el => el.getClientRects().length && el.getBoundingClientRect().right > edge).map(el => el.className); };
    const tabsAt = () => [...pane.querySelectorAll('[data-pp-tab]')].map(t => t.textContent).join(' | ');
    let tabsNarrow = '';
    for (const [tier, w, h] of [['narrow', 380, 700], ['medium', 520, 700], ['short', 480, 247]]) {
      size(w, h);
      await until(() => pane.dataset.tier === tier);
      // the words at medium: at 380 the four tabs (Checks standing off, w127d) take their short forms
      if (tier === 'medium') tabsNarrow = tabsAt();
      rowBtn(prsEntry(LIB)).click();
      const pushed = [!!$('.pp-drill', pane), !!$('.pa-scale', pane), [...pane.querySelectorAll('.pp-drill .pp-fb-row')].map(r => r.dataset.id), past()];
      $('.pp-drill', pane).focus();
      key($('.pp-drill', pane), 'Escape');
      check(`${tier} (${w}px): the PR's detail is pushed with its facts and threads, no columns, nothing past the edge; Esc goes back`,
        [CB.prs.tier(), ...pushed, !!$('.pp-drill', pane), document.activeElement === rowBtn(prsEntry(LIB))], [tier, true, false, ['T1'], [], false, true]);
    }
    for (const [tier, w, h] of [['short', 962, 247], ['wide', 1300, 800]]) {
      size(w, h);
      await until(() => pane.dataset.tier === tier && $('.pp .pa-body > .pa-scale', pane));
      check(`${tier} (${w}x${h}): columns, the first PR picked, its threads the detail and its facts the context, no row open in place, nothing pushed`,
        [CB.prs.tier(), !!$('.pa-scale > .pa-list', pane), prsEntry(LIB).classList.contains('sel'), [...pane.querySelectorAll('.pa-ctx .pa-kv .k')].map(k => k.textContent).includes('CI'), [...pane.querySelectorAll('.pa-detail .pp-fb-row')].map(r => r.dataset.id), pane.querySelectorAll('.pp-pr .tp-crx').length, !!$('.pp-drill', pane), past()],
        [tier, true, true, true, ['T1'], 0, false, []]);
      check(`${tier} (${w}x${h}): the same pane grown, not another screen: the tabs and their words as narrow, the rows visible`,
        [tabsAt(), pane.querySelectorAll('.ps-page, .ps-seg').length, pane.querySelectorAll('.pa-list .pp-pr').length, $('.pa-list .pp-pr', pane).getBoundingClientRect().height > 0 && $('.pa-list', pane).getBoundingClientRect().height > 60], [tabsNarrow, 0, PRS.prs.length, true]);
      const cols = ['.pa-list', '.pa-detail', '.pa-ctx'].map(c => Math.round($(c, pane).getBoundingClientRect().left));
      check(`${tier}: the context is a third column from 1100px, under the detail before`, [cols[1] > cols[0], w >= 1100 ? cols[2] > cols[1] : cols[2] === cols[1]], [true, true]);
    }
    rowBtn(prsEntry(PRS.prs[1])).click();
    check('wide, a click picks the PR shown beside', [prsEntry(PRS.prs[1]).classList.contains('sel'), $('.pp-c2 .pp-branch', pane).textContent], [true, 'infra#234']);
    rowBtn(prsEntry(PRS.prs[1])).focus();
    key(rowBtn(prsEntry(PRS.prs[1])), 'k');
    check('wide, K in the list makes the columns follow', [prsEntry(LIB).classList.contains('sel'), $('.pa-ctx .pp-branch', pane).textContent, document.activeElement === rowBtn(prsEntry(LIB))], [true, 'lib#243', true]);
    rowBtn($('.pa-detail .pp-fb-row', pane)).focus();
    key(document.activeElement, 'Escape');
    check('wide, Esc in the detail goes back to the picked row in the list', document.activeElement === rowBtn(prsEntry(LIB)), true);
    {
      // the strip's tooltip says the count once and what the collapsed line adds to it (Z6-31)
      const tip = $('#rstrip [data-rtool="prs"]') ? $('#rstrip [data-rtool="prs"]').title : null, line = CB.pane.summaryOf('prs');
      check('the collapsed line, said by the strip with its count once (Z6-31)', [/^\d+ PRs( · CI \d+\/\d+)?$/.test(line), tip == null || (tip === prsutil.stripTip(tip.split(' · ')[0], line) && (tip.match(/\d+ PRs?\b|PRs: \d+/g) || []).length === 1)], [true, true]);
    }
    size(0, 0);
    await until(() => !$('.pa-scale', pane));
    CB.prs.back();
    window.FB_ITEMS = null;
  }

  // ---- the page's docLocate on the shared fixture
  function anchors() {
    const bad = DATA.anchors.filter(c => { const f = doccommentsutil.docLocate(c.lines, c.start, c.anchor, c.heading); return JSON.stringify(f && [f.at, f.end]) !== JSON.stringify(c.want); }).map(c => c.label);
    check(`the page's docLocate on testdata/reviews/doc-anchors.json (${DATA.anchors.length} cases)`, bad, []);
  }

  // write puts the findings so far in #out, so that a page stopped short shows where
  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [plan, edges, reportQA, keepOnSave, switchBox, discardAsk, typingReport, commentRow, handoff, planHeld, typingPlan, pointerCursor, planKeep, planMarks, toGallery, lightboxGone, stripFollows, commentsOff, prsHead, prsRows, prsStages, prsReady, prsAnnounce, prsGroups, prsOffline, prsFeedbackOne, prsFeedback, anchors]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
