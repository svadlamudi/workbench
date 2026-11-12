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
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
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
    const tile = root.querySelector('.af-stat .lbl'), tileRange = document.createRange();
    tileRange.selectNodeContents(tile);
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
      ['from Before evidence across the stat tiles into R-01', spanRange(root, 'Before evidence', 'Billing summary card'), [16, 22]],
      ['a stat tile alone: nothing', tileRange, null],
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
    $('#rpArtifacts [data-af="refresh"]').click();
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
    $('#rpArtifacts [data-af="refresh"]').click();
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
    $('#rpArtifacts [data-af="refresh"]').click();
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
    check('a box: cancelled, after asking', !!boxOf($('#rpArtifacts .af-report')), false);
  }

  // ---- another passage commented on while a box holds typed text: the confirmation dialog asks first;
  // Cancel keeps the box, its text and the keyboard, Discard opens the other passage's box in its place
  async function discardAsk() {
    const root = $('#rpArtifacts .af-report');
    getSelection().removeAllRanges();
    select(textRange(root, 'No CSV export is on dev'));
    key(root, 'c');
    await until(() => boxOf(root));
    await frame();
    await type(boxOf(root).querySelector('textarea'), 'Keep this?');
    select(textRange(root, 'Pre-setup statuses'));
    key(root, 'c');
    await until(() => CB.confirm.showing());
    check('a box holding typed text: commenting on another passage asks first', [CB.confirm.showing(), $('.cf-dialog .cf-ok').textContent],
      [{ title: 'Discard this comment?', text: '', ok: 'Discard', cancel: 'Cancel', danger: true }, 'Discard']);
    $('.cf-dialog .cf-cancel').click();
    await until(() => !CB.confirm.showing());
    await frame();
    await frame();
    const kept = boxOf(root);
    check('Cancel keeps the box, its text and the keyboard', [kept.querySelector('.cb-cm-where').textContent, kept.querySelector('textarea').value, document.activeElement === kept.querySelector('textarea')],
      ['Comment on L33', 'Keep this?', true]);
    select(textRange(root, 'Pre-setup statuses'));
    key(root, 'c');
    await until(() => CB.confirm.showing());
    $('.cf-dialog .cf-ok').click();
    await until(() => boxOf(root) && boxOf(root).querySelector('textarea').value === '');
    check('Discard drops it and opens the other passage\'s box', [root.querySelectorAll('.dc-box').length, boxOf(root).querySelector('.cb-cm-where').textContent !== 'Comment on L33'], [1, true]);
    boxOf(root).querySelector('[data-c="cancel"]').click();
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
    $('#rpArtifacts [data-af="refresh"]').click();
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
    check('hand-off: the comment on QA 2 is in its strip', [...root.querySelectorAll('.dc-strip .dc-row-other .dc-row-text')].map(x => x.textContent.split(' · ').slice(0, 2).join(' · ')), ['On QA 2 · L25']);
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
    await until(() => doc.querySelector('.dc-strip .dc-row-outdated'));
    window.SAVE_OUTDATED = false;
    check('a comment saved outdated: said so, at the top of the plan', [TOASTS.some(t => /^Saved as an outdated comment: .* top of the plan/.test(t)), (doc.querySelector('.dc-strip .dc-row-outdated .dc-row-text') || {}).textContent],
      [true, 'was L23 · Steps · Which task?']);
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
    check('a newer plan saved while a box is open: the box keeps its plan shown', name(), PLAN.name);
    boxOf(body()).querySelector('[data-c="save"]').click();
    await until(() => !boxOf(body()));
    await sleep(400);
    window.dispatchEvent(new Event('focus'));
    await sleep(400);
    check('the box saved: its plan stays shown, picked, rather than the newer one', name(), PLAN.name);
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
    await until(() => row().startsWith(`On ${OTHER} · L3`));
    check('the plan listed again: its comment is the other plan\'s, no review asked', row().split(' · ').slice(0, 2).join(' · '), `On ${OTHER} · L3`);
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

  // ---- the capture the lightbox shows gone from its folder while it asks whether to discard the
  // comment being written: the close the listing's poll asks for (relist) waits for the answer, and
  // Discard closes the lightbox, whether the lightbox's question (Esc on the box's Cancel) or the
  // box's own (review.js's composer asks the same, its Discard ending the box) was answered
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

    let lb = await write(first, 'Keep this?');
    const cancel = $('[data-c="cancel"]', lb.writing.el);
    cancel.focus();
    key(cancel, 'Escape');
    await until(() => CB.confirm.showing());
    check('Esc on the box\'s Cancel asks whether to discard the comment', (CB.confirm.showing() || {}).title, 'Discard this comment?');
    check('the capture shown gone from its folder meanwhile, the lightbox waits for the answer', [await leave(first), !!lightbox(), !!CB.confirm.showing()], [true, true, true]);
    $('.cf-dialog .cf-ok').click();
    await until(() => !lightbox());
    check('Discard closes it, as the listing asked', [!!lightbox(), !!$('.af-lb'), !!$('.cf-dialog')], [false, false, false]);

    lb = await write(second, 'And this?');
    CB.confirm({ title: 'Discard this comment?', ok: 'Discard', danger: true }).then(yes => { if (yes) lb.endWriting(); });
    await until(() => CB.confirm.showing());
    check('the box\'s own question showing, the capture gone too: the lightbox waits for the answer', [await leave(second), !!lightbox()], [true, true]);
    $('.cf-dialog .cf-ok').click();
    await until(() => !lightbox());
    check('its Discard ends the box, and the lightbox closes as the listing asked', [!!lightbox(), !!$('.af-lb'), !!$('.cf-dialog')], [false, false, false]);

    NAMES.splice(3, 0, first, second);
    await until(() => $(`#rpArtifacts .af-tile[data-name="${second}"]`), 30000);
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
      [moved, fresh, saved, asks() - first, offered(), /^Artifacts: \d+ captures, QA \d+/.test($('#rstrip [data-rtool="artifacts"]').title)], [[1, false], 1, 2, 3, true, true]);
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

  // ---- the PRs tab's head at every width the panel takes, from app.js's RP_MIN to its default: its
  // buttons whole and within the tab, the key leaving before the title shortens, a long key giving
  // way to the rest; the PR announcement's words and the key at the default
  async function prsHead() {
    showPane('prs');
    const pane = $('#rpPRs'), head = () => $('.pp-head', pane);
    // drawn waits for the head with the key, once the PRs' details were read
    const drawn = key => until(() => head() && $('.pp-key', head()).textContent === key && !$('[data-pp="refresh"]', head()).disabled
      && pane.querySelectorAll('.pp-facts:not(.pp-facts-none)').length === PRS.prs.length);
    // cut lists the widths at which the head reaches past the tab, squeezes the refresh button or
    // shortens the title beside the key
    function cut() {
      const out = [];
      for (let w = 280; w <= 640; w++) {
        $('#host').style.width = w + 'px';
        const h = head(), refresh = $('[data-pp="refresh"]', h).getBoundingClientRect(), title = $('.pp-title', h), key = $('.pp-key', h);
        if (h.scrollWidth > h.clientWidth || refresh.right > pane.getBoundingClientRect().right + 0.5 || refresh.width < 23.5
          || (key.getClientRects().length && title.scrollWidth > title.clientWidth)) out.push(w);
      }
      $('#host').style.width = '';
      return out;
    }
    check('the PRs tab\'s head from 280 to 640px: nothing past its edge, the refresh button whole, the title whole beside the key', await drawn(KEY) ? cut() : 'not drawn', []);
    const key = $('.pp-key', head());
    check('the PRs tab\'s head at 640px: the PR announcement with its words, the key whole', [$('.pp-announce', head()).getClientRects().length > 0, key.scrollWidth <= key.clientWidth], [true, true]);
    PRS.key = 'nt-export-the-widget-report-as-csv-and-pdf';
    $('[data-pp="refresh"]', head()).click();
    check('the PRs tab\'s head with a long no-ticket key, 280 to 640px: the key gives way, not the buttons or the title', await drawn(PRS.key) ? cut() : 'not drawn', []);
    PRS.key = KEY;
  }

  // ---- Ready for review: on a draft's entry alone, its icon alone in a narrow tab; its confirm, which
  // asks first in the confirmation dialog (CB.confirm); busy while it runs, asking once however often it is clicked; done, the entry says Open
  // at once and once its details are read again, a read begun before keeping nothing; failed, the
  // entry says why in gh's words, the button back; no answer, the entry says it may be ready for review
  // all the same, no failure, and the page reads it again
  async function prsReady() {
    showPane('prs');
    const pane = $('#rpPRs'), API = PRS.prs[2], WORKER = PRS.prs[3], WEB = PRS.prs[4];
    const entry = url => pane.querySelector(`.pp-pr[data-url="${CSS.escape(url)}"]`);
    const badge = url => ((entry(url) && entry(url).querySelector('.pr-st')) || {}).textContent || '';
    const button = url => entry(url) && entry(url).querySelector('[data-pp="ready"]');
    const modal = () => $('.modal.cf-dialog');
    const asked = () => ASKED.filter(a => a.route === 'ready');
    const readsOf = url => ASKED.filter(a => a.route === 'prs' && a.urls.includes(url)).length;
    const refresh = () => $('[data-pp="refresh"]', pane).click();
    const confirmed = async () => { button(API).click(); await until(() => modal()); $('.ok', modal()).click(); };
    let release = null;
    const hold = () => new Promise(r => { release = r; });

    PR_ROWS[API] = { draft: true };
    PR_ROWS[WORKER] = { state: 'MERGED' };
    PR_ROWS[WEB] = { state: 'CLOSED', draft: true };
    refresh();
    await until(() => badge(API) === 'Draft' && badge(WORKER) === 'Merged' && badge(WEB) === 'Closed');
    check('Ready for review: on the draft\'s entry alone, none on the open, merged or closed ones', [...pane.querySelectorAll('[data-pp="ready"]')].map(b => b.closest('.pp-pr').dataset.url), [API]);
    const words = () => button(API).querySelector('.pp-ready').getClientRects().length > 0;
    const within = () => { const b = button(API).getBoundingClientRect(), s = entry(API).getBoundingClientRect(); return b.width >= 23.5 && b.left >= s.left && b.right <= s.right + 0.5; };
    const at = w => { $('#host').style.width = w + 'px'; return [w, words(), within()]; };
    check('Ready for review at every width of the panel: its words to 501px, its icon alone at 500px and less, whole within its entry',
      [at(640), at(501), at(500), at(420), at(280)], [[640, true, true], [501, true, true], [500, false, true], [420, false, true], [280, false, true]]);
    $('#host').style.width = '';
    check('Ready for review is titled with what it does', [button(API).title, button(API).getAttribute('aria-label')],
      ['Mark acme/api#189 ready for review: its reviewers are notified (asks first)', 'Ready for review']);

    button(API).click();
    await until(() => modal());
    check('its confirm asks first, Ready for review the default button', [$('h2', modal()).textContent, $('.cf-text', modal()).textContent,
      [...modal().querySelectorAll('.row-btns button')].map(b => b.textContent), document.activeElement === $('.ok', modal()), modal().getAttribute('role')],
    ['Mark acme/api#189 ready for review?', 'Its reviewers will be notified.', ['Cancel', 'Ready for review'], true, 'alertdialog']);
    key(modal(), 'Escape');
    button(API).click();
    await until(() => modal());
    $('.cancel', modal()).click();
    check('Esc and Cancel ask nothing of GitHub', [!!modal(), asked().length, $('#modalBack').classList.contains('hidden')], [false, 0, true]);

    READY.json = { url: API, repo: 'acme/api', number: 189 };
    READY.hold = hold();
    const releaseReady = release;
    button(API).click();
    await until(() => modal());
    const ok = $('.ok', modal());
    ok.click();
    ok.click();
    await until(() => button(API) && button(API).disabled);
    button(API).click();
    await sleep(50);
    check('confirmed: the button busy while it runs, asking once however often it is clicked',
      [button(API).disabled, button(API).getAttribute('aria-busy'), !!modal(), asked().map(a => [a.method, a.type, a.body])],
      [true, 'true', false, [['POST', 'application/json', { ws: SPACE, repo: 'acme/api', number: 189 }]]]);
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
    await until(() => !$('[data-pp="refresh"]', pane).disabled);
    await sleep(50);
    check('done: still Open once its details were read again', [badge(API), !!button(API)], ['Open', false]);

    PR_ROWS[API] = { draft: true };
    refresh();
    await until(() => badge(API) === 'Draft' && !$('[data-pp="refresh"]', pane).disabled);
    PRS_HOLD = hold();
    const releaseStale = release;
    refresh();
    await until(() => $('[data-pp="refresh"]', pane).disabled);
    const before = readsOf(API);
    await confirmed();
    await until(() => badge(API) === 'Open');
    PR_ROWS[API] = { draft: false };
    PRS_HOLD = null;
    releaseStale();
    await until(() => readsOf(API) > before && !$('[data-pp="refresh"]', pane).disabled);
    await sleep(100);
    check('a read begun before it was marked ready keeps nothing of it: still Open, read again', [badge(API), !!button(API), readsOf(API) - before], ['Open', false, 1]);

    PR_ROWS[API] = { draft: true };
    refresh();
    await until(() => badge(API) === 'Draft' && !$('[data-pp="refresh"]', pane).disabled);
    const gh = 'GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)';
    Object.assign(READY, { status: 502, json: { error: gh } });
    await confirmed();
    await until(() => entry(API).querySelector('.pp-ready-err'));
    await until(() => !$('[data-pp="refresh"]', pane).disabled);
    const errLine = () => { const l = entry(API).querySelector('.pp-ready-err'); return l && [l.textContent, l.classList.contains('pp-err') ? 'err' : l.classList.contains('pp-warn') ? 'warn' : '']; };
    check('failed: the entry says why in gh\'s words, still a draft, the button back', [errLine(), badge(API), !!button(API) && !button(API).disabled],
      [[`Cannot mark it ready for review: ${gh}`, 'err'], 'Draft', true]);
    refresh();
    await until(() => !entry(API).querySelector('.pp-ready-err'));
    check('the refresh clears what failed', !!entry(API).querySelector('.pp-ready-err'), false);
    await until(() => !$('[data-pp="refresh"]', pane).disabled);

    const heard = [], hear = e => heard.push(e.detail);
    document.addEventListener('cb:github-changed', hear);
    Object.assign(READY, { status: 200, json: null, fail: 'Failed to fetch' });
    PR_ROWS[API] = { draft: false };
    const toasts = TOASTS.length, unanswered = readsOf(API);
    await confirmed();
    await until(() => entry(API).querySelector('.pp-ready-err') && badge(API) === 'Open' && !$('[data-pp="refresh"]', pane).disabled);
    await sleep(50);
    document.removeEventListener('cb:github-changed', hear);
    check('no answer, the PR marked all the same: the entry says it may be, in the warn tone, Open once read again, the board and Today told, no toast',
      [errLine(), badge(API), !!button(API), readsOf(API) - unanswered, heard, TOASTS.length - toasts],
      [['Workbench did not answer (Failed to fetch): acme/api#189 may be ready for review all the same; refresh to see', 'warn'], 'Open', false, 1,
        [{ url: API, repo: 'acme/api' }], 0]);

    for (const url of Object.keys(PR_ROWS)) delete PR_ROWS[url];
    Object.assign(READY, { status: 200, json: null, hold: null, fail: '' });
    refresh();
    await until(() => !$('[data-pp="refresh"]', pane).disabled);
  }

  // ---- the PR announcement as the profile words it: its label, its tip and the message in merge
  // order in its tooltip, the message copied with the profile's toast; the generic words without them
  async function prsAnnounce() {
    showPane('prs');
    const pane = $('#rpPRs'), button = () => $('[data-pp="announce"]', pane), copied = [], actions = CB.actions, profile = wbprofile.get();
    CB.actions = { copyText: (text, what) => { copied.push([text, what]); return Promise.resolve(); } };
    const pr = repo => PRS.recorded.find(r => r.repo === repo).url;
    const message = [`[${KEY}]: ${PRS.title}`, '', `Lib: ${pr('lib')}`, `InfraOps: ${pr('infra')}`, `Api: ${pr('api')}`, `Worker: ${pr('worker')}`, `Web: ${pr('web')}`].join('\n');
    await until(() => button());
    check('the PR announcement\'s button: its label, and its tip over the message in merge order', [button().textContent, button().getAttribute('aria-label'), button().title, button().disabled],
      ['Copy for chat', 'Copy for chat', `Copy the PR links for chat, in merge order:\n\n${message}`, false]);
    button().click();
    check('a click copies the message, its toast in the profile\'s words', copied, [[message, `5 PR links of ${KEY} for chat`]]);
    wbprofile.set({ ...profile, prAnnounce: wbprofile.DEFAULTS.prAnnounce });
    $('[data-pp="refresh"]', pane).click();
    await until(() => button() && button().textContent === 'Copy PR list');
    const plain = [`${KEY}: ${PRS.title}`, '', ...['api', 'infra', 'lib', 'web', 'worker'].map(r => `${r}: ${pr(r)}`)].join('\n');
    button().click();
    check('without a PR announcement of its own: Copy PR list, every repo by name, as recorded', [button().title, copied[1]],
      [`Copy the PR links:\n\n${plain}`, [plain, `5 PR links of ${KEY}`]]);
    wbprofile.set(profile);
    CB.actions = actions;
    $('[data-pp="refresh"]', pane).click();
    await until(() => button() && button().textContent === 'Copy for chat' && !$('[data-pp="refresh"]', pane).disabled);
  }

  // ---- a ticket's PRs beyond those its ledger records, as the search on GitHub found them: listed
  // under a heading for each head branch, with the branches it merges into; their details read in
  // asks of at most 20 PRs; a search that failed says why, the PRs listed still
  async function prsGroups() {
    showPane('prs');
    const pane = $('#rpPRs'), mark = ASKED.length, own = 'me/' + KEY;
    const guard = ['lib/pull/300', 'api/pull/301', 'web/pull/302'].map(p => 'https://github.com/acme/' + p);
    const polish = Array.from({ length: 20 }, (_, i) => `https://github.com/acme/repo${String(i).padStart(2, '0')}/pull/${400 + i}`);
    const heads = Object.fromEntries([...PRS.prs.map(u => [u, { branch: own }]), ...guard.map((u, i) => [u, { branch: 'me/nt-guard', base: i === 2 ? 'main' : own }]),
      ...polish.map(u => [u, { branch: 'me/PROJ-2000-polish', base: own }])]);
    FOUND = { prs: [...guard, ...polish], heads, error: '' };
    $('[data-pp="refresh"]', pane).click();
    const all = PRS.prs.length + guard.length + polish.length;
    const listed = () => pane.querySelectorAll('.pp-pr').length === all && pane.querySelectorAll('.pp-facts:not(.pp-facts-none)').length === all;
    check('the PRs the search found are listed and read', await until(listed), true);
    check('a heading for each head branch, with the branches it merges into and its count', [...pane.querySelectorAll('.pp-bgroup-head')].map(h =>
      [$('.pp-branch', h).textContent, ($('.pp-base', h) || {}).textContent || '', $('.pp-n', h).textContent]),
    [[own, '', '5'], ['me/nt-guard', `→ ${own}, main`, '3'], ['me/PROJ-2000-polish', `→ ${own}`, '20']]);
    const asked = ASKED.slice(mark);
    check('the tab asked for the search, and read the details in asks of at most 20', [asked.some(a => a.route === 'workspace' && a.find === '1'),
      asked.filter(a => a.route === 'prs').every(a => a.urls.length <= 20), new Set(asked.filter(a => a.route === 'prs').flatMap(a => a.urls)).size], [true, true, all]);
    FOUND.error = 'gh timed out after 30s';
    $('[data-pp="refresh"]', pane).click();
    check('a failed search says why, the PRs listed still', await until(() => /Cannot search GitHub for more of its pull requests: gh timed out after 30s/.test(($('.pp-note', pane) || {}).textContent || '')
      && pane.querySelectorAll('.pp-pr').length === all), true);
    FOUND = null;
    $('[data-pp="refresh"]', pane).click();
    await until(() => pane.querySelectorAll('.pp-pr').length === PRS.prs.length && !$('.pp-bgroup-head', pane) && !$('[data-pp="refresh"]', pane).disabled);
    check('back to the PRs the ledger records: no headings', [pane.querySelectorAll('.pp-pr').length, !!$('.pp-bgroup-head', pane), /Cannot search/.test(pane.textContent)], [PRS.prs.length, false, false]);
  }

  // ---- the PRs tab with GitHub off (the profile's github feature): the PRs the ledger records, their
  // links and the PR announcement, nothing read of GitHub and nothing that writes to it
  async function prsOffline() {
    showPane('prs');
    const pane = $('#rpPRs'), profile = wbprofile.get(), reads = () => ASKED.filter(a => a.route === 'prs').length;
    wbprofile.set({ ...profile, features: { ...profile.features, github: false } });
    const before = reads();
    $('[data-pp="refresh"]', pane).click();
    await until(() => !$('.pp-bar', pane) && pane.querySelectorAll('.pp-pr').length === PRS.prs.length);
    await sleep(50);
    check('GitHub off: each PR the ledger records with its links, and the PR announcement; no feedback, details, Ready for review or read of GitHub', [
      [...pane.querySelectorAll('.pp-ref')].map(a => a.getAttribute('href')), !!$('[data-pp="announce"]', pane), !!$('.pp-bar', pane), !!$('[data-pp="all"]', pane),
      pane.querySelectorAll('.pp-facts, [data-pp="ready"], [data-pp="space"]').length, $('[data-pp="refresh"]', pane).title, reads() - before],
    [PRS.prs, true, false, false, 0, 'List the pull requests again', 0]);
    wbprofile.set(profile);
    $('[data-pp="refresh"]', pane).click();
    await until(() => !!$('.pp-bar', pane) && !$('[data-pp="refresh"]', pane).disabled);
  }

  // ---- a PR's own Get feedback: that PR's feedback alone, read again once read, under that PR, the
  // note saying how many PRs' feedback was read; Get PR feedback then reads every PR's
  async function prsFeedbackOne() {
    showPane('prs');
    const pane = $('#rpPRs'), one = PRS.prs[1], mark = ASKED.length, fbOf = () => ASKED.slice(mark).filter(a => a.route === 'feedback');
    const button = () => $(`[data-pp="prfeedback"][data-url="${CSS.escape(one)}"]`, pane), note = () => ($('.pp-note', pane) || {}).textContent || '';
    await until(() => button() && !button().disabled);
    check('each PR has its own Get feedback', [pane.querySelectorAll('[data-pp="prfeedback"]').length, button().textContent, pane.querySelectorAll('.pp-fb').length], [PRS.prs.length, 'Get feedback', 0]);
    button().click();
    await until(() => $(`.pp-pr[data-url="${CSS.escape(one)}"] .pp-fb`, pane) && !button().disabled);
    check('it reads that PR alone, shown under it, the note saying 1 of them', [fbOf(), pane.querySelectorAll('.pp-fb').length, /Feedback of 1 of 5 PRs read/.test(note()), button().textContent],
      [[{ route: 'feedback', urls: [one], fresh: '' }], 1, true, 'Feedback again']);
    check('the walk covers that PR', $('.pp-pos', pane).textContent, '– of 1');
    button().click();
    await until(() => fbOf().length === 2 && !button().disabled);
    check('read once, it reads it again fresh', fbOf()[1], { route: 'feedback', urls: [one], fresh: '1' });
    $('[data-pp="refresh"]', pane).click();
    await until(() => fbOf().length === 3 && !$('[data-pp="refresh"]', pane).disabled);
    check('a refresh reads again the feedback of the PR read alone', fbOf()[2], { route: 'feedback', urls: [one], fresh: '1' });
    $('[data-pp="feedback"]', pane).click();
    await until(() => pane.querySelectorAll('.pp-fb').length === PRS.prs.length && !$('[data-pp="feedback"]', pane).disabled);
    check('Get PR feedback reads every PR\'s', [fbOf()[3], /^Feedback read/.test(note()), $('.pp-pos', pane).textContent], [{ route: 'feedback', urls: [], fresh: '1' }, true, `– of ${PRS.prs.length}`]);
  }

  // ---- Select all over every PR read, and over one PR's feedback: ticks the unresolved comments of
  // others, Deselect all once all are, Send to agent counting them; a tick by hand updates them
  async function prsPickAll() {
    showPane('prs');
    const pane = $('#rpPRs'), all = () => $('[data-pp="pickall"]', pane), send = () => $('[data-pp="send"]', pane);
    const first = PRS.prs[0], prPick = () => $(`[data-pp="pickpr"][data-url="${CSS.escape(first)}"]`, pane);
    const ticked = () => [...pane.querySelectorAll('[data-pp="tick"]')].filter(t => t.checked).length;
    const tickOf = url => $(`.pp-pr[data-url="${CSS.escape(url)}"] [data-pp="tick"]`, pane);
    await until(() => all() && !all().disabled);
    check('Select all in the bar and on each PR\'s feedback', [all().textContent, pane.querySelectorAll('[data-pp="pickpr"]').length, ticked(), send().textContent],
      ['Select all', PRS.prs.length, 0, 'Send to agent…']);
    all().click();
    check('Select all ticks every PR\'s comments', [ticked(), all().textContent, prPick().textContent, send().textContent],
      [PRS.prs.length, 'Deselect all', 'Deselect all', `Send ${PRS.prs.length} to agent…`]);
    prPick().click();
    check('a PR\'s Deselect all unticks its own alone', [tickOf(first).checked, ticked(), all().textContent, prPick().textContent, send().textContent],
      [false, PRS.prs.length - 1, 'Select all', 'Select all', `Send ${PRS.prs.length - 1} to agent…`]);
    prPick().click();
    check('and its Select all ticks them again', [tickOf(first).checked, all().textContent], [true, 'Deselect all']);
    tickOf(PRS.prs[2]).click();
    check('a tick by hand: the buttons follow', [ticked(), all().textContent, $(`[data-pp="pickpr"][data-url="${CSS.escape(PRS.prs[2])}"]`, pane).textContent, prPick().textContent],
      [PRS.prs.length - 1, 'Select all', 'Select all', 'Deselect all']);
    all().click();
    all().click();
    check('Select all then Deselect all leaves nothing ticked', [ticked(), all().textContent, send().textContent], [0, 'Select all', 'Send to agent…']);
  }

  // ---- the page's docLocate on the shared fixture
  function anchors() {
    const bad = DATA.anchors.filter(c => { const f = doccommentsutil.docLocate(c.lines, c.start, c.anchor, c.heading); return JSON.stringify(f && [f.at, f.end]) !== JSON.stringify(c.want); }).map(c => c.label);
    check(`the page's docLocate on testdata/reviews/doc-anchors.json (${DATA.anchors.length} cases)`, bad, []);
  }

  // write puts the findings so far in #out, so that a page stopped short shows where
  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [plan, edges, reportQA, keepOnSave, switchBox, discardAsk, typingReport, commentRow, handoff, planHeld, typingPlan, pointerCursor, planKeep, planMarks, toGallery, lightboxGone, stripFollows, commentsOff, prsHead, prsReady, prsAnnounce, prsGroups, prsOffline, prsFeedbackOne, prsPickAll, anchors]) {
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
