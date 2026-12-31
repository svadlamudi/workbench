'use strict';
// wordclipcases.js: the browser tests of wordclip.js (W117 K5), run in wordclip.html. Under a watched
// root, a row of class wclip whose words run past it is cut where a word ends, at every width, at the
// last word that fits with its "…": after a space, a hyphen or a slash, before the punctuation that
// ends a word; its words, its DOM and its own padding are kept, and wider again it is whole. A row
// whose first word alone is too wide is left to CSS, and so is a box whose width is its own. A row's new words, a new row and a narrower root
// are fitted as they come. A two-line title (a line clamp, W117b) is cut on its second line where a
// word ends, its first line as CSS has it; and 300 rows are fitted on a resize and a switch at a cost
// it writes as OUT.cost (its times are real in a page opened in Chrome as it runs; run.mjs's
// virtual time stands still while a script runs, so there they read 0). It writes {cases: [{label, ok, got, want}], cost, error} into #out.
(async () => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const rows = document.getElementById('rows');
  // fitted waits until every row is fitted to its words and width as they are now (a timeout fails, naming the wait)
  async function fitted(label) { const t0 = performance.now(); while (!wordclip.settled(rows)) { if (performance.now() - t0 > 3000) { check(`a wait timed out: ${label}`, 'timed out', 'fitted'); return; } await sleep(10); } }
  const SPACE = /\s/, AFTER = /[-/]/, TRAIL = /[,;:·.!?]/;
  const TEXTS = [
    ['Made the main branch current again', ''],
    ['Brought the main branch up to date', 'its 2 worktrees, the session'],
    ['removes 2 worktrees, the sandbox and the session; keeps branches', ''],
    ['nt-make-the-csv-export-page/stream', ''],
    ['PROJ-13: Call them customers in the invoice', ''],
  ];
  const html = ([t, small]) => `<div class="row wclip">${t}${small ? ` <small>· ${small}</small>` : ''}</div>`;
  // best is the words a row should show: the longest prefix ending a word (as wordclip.js reads a
  // word) whose "…" fits, measured on the row as it is laid out whole; null when it is not cut
  // inner is el's content box unrounded, from its computed width (clientWidth rounds to whole pixels)
  const inner = el => {
    const cs = getComputedStyle(el), f = k => parseFloat(cs[k]) || 0;
    const width = cs.boxSizing === 'border-box' ? f('width') - f('borderLeftWidth') - f('borderRightWidth') - f('paddingLeft') - f('paddingRight') : f('width');
    return { left: el.getBoundingClientRect().left + f('borderLeftWidth') + f('paddingLeft'), width };
  };
  function best(el, after = AFTER) {
    const keep = el.style.paddingRight;
    el.style.paddingRight = '';
    const cs = getComputedStyle(el), room = inner(el).width;
    const dots = (() => { const s = document.createElement('span'); s.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font}`; s.textContent = '…'; document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w; })();
    const nodes = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n);
    const text = nodes.map(n => n.data).join(''), left = inner(el).left, range = document.createRange();
    const right = i => { let k = i; for (const n of nodes) { if (k <= n.data.length) { range.setStart(n, k - 1); range.setEnd(n, k); return range.getBoundingClientRect().right - left; } k -= n.data.length; } return Infinity; };
    // it overflows by a fraction of a pixel as surely as by one (scrollWidth, rounded, misses it)
    const over = right(text.length) > room + 0.01;
    let got = null;
    for (let i = 1; i < text.length; i++) {
      const a = text[i - 1], b = text[i];
      if (SPACE.test(a) || !(SPACE.test(b) || (after.test(a) && !SPACE.test(b)))) continue;
      let e = i;
      // the punctuation ending a word or token is given up for its "…" ("e7-web.example…", W119e)
      while (e > 1 && TRAIL.test(text[e - 1]) && !SPACE.test(text[e - 2])) e--;
      if (!TRAIL.test(text[e - 1]) && right(e) + dots + 0.25 <= room) got = `${text.slice(0, e)}…`;
    }
    el.style.paddingRight = keep;
    return over ? got : null;
  }

  try {
    wordclip.watch(rows);
    rows.innerHTML = TEXTS.map(html).join('');
    const all = () => [...rows.querySelectorAll('.wclip')];
    const widths = [];
    for (let w = 40; w <= 420; w += 3) widths.push(w);
    const mid = [], missed = [], whole = [], told = [];
    for (const w of widths) {
      rows.style.width = `${w}px`;
      await fitted(`${rows.style.width}`);
      mid.push(...WORDCUT.mid(rows).map(s => `${w}px: ${s}`));
      for (const el of all()) {
        const want = best(el), shown = WORDCUT.shown(el) || null;
        if (want && shown !== want) missed.push(`${w}px: ${shown} for ${want}`);
        if (!want && el.dataset.wclip) whole.push(`${w}px: ${el.textContent} marked cut`);
        const says = wordclip.shown(el), is = el.dataset.wclip === 'cut' ? WORDCUT.shown(el) : el.scrollWidth <= el.clientWidth ? el.textContent : '';
        if (says !== is) told.push(`${w}px: says ${says} for ${is}`);
      }
    }
    check('at every width from 40px to 420px, no row is cut inside a word', mid, []);
    check('each row cut shows the most whole words that fit with "…"', missed, []);
    check('a row not cut, or whose first word alone is too wide, is left as CSS has it', whole, []);
    check('w129b2: wordclip.shown says what each row shows: its cut, its words whole, or nothing for one left to CSS', told, []);
    check('the rows keep their words and their DOM: the title, a copy and a reader have them all',
      all().map(el => el.textContent), TEXTS.map(([t, s]) => t + (s ? ` · ${s}` : '')));

    // the same words in a row without wclip, CSS's own cut, at a width where that lands inside a word
    rows.insertAdjacentHTML('afterbegin', '<div class="row" id="plain">Made the main branch current again</div>');
    const plain = document.getElementById('plain'), one = all()[0];
    let at = 0;
    for (const w of widths) { rows.style.width = `${w}px`; await fitted(`${rows.style.width}`); if (/\w\u2026$/.test(WORDCUT.shown(plain)) && WORDCUT.mid(plain).length && one.dataset.wclip === 'cut') { at = w; break; } }
    check('where CSS alone cuts inside a word ("Made the ma…"), the row cuts where a word ends ("Made the…")',
      [at > 0, /\w\u2026$/.test(WORDCUT.shown(plain)), WORDCUT.mid(rows).filter(x => x !== WORDCUT.shown(plain)), 'Made the main branch current again'.split(' ').some((_, i, ws) => `${ws.slice(0, i + 1).join(' ')}\u2026` === WORDCUT.shown(one))],
      [true, true, [], true]);
    plain.remove();
    const punct = all()[2];
    rows.style.width = '170px';
    await fitted(`${rows.style.width}`);
    check('the punctuation ending a word stays out of the cut', /[,;:]…$/.test(WORDCUT.shown(punct)), false);

    // a box whose width is its own (set on it, not its row's): the float a fit sets is a share of its
    // content box, so it is cut where a word ends too, its width kept (W117e; padding would have widened it)
    rows.insertAdjacentHTML('beforeend', '<div class="row wclip" id="own" style="width:90px">Made the main branch current again</div>');
    await fitted('own width');
    const own = document.getElementById('own');
    check('W117e: a box whose width is its own is cut where a word ends, never widened', [own.offsetWidth, own.dataset.wclip || '', WORDCUT.mid(own), WORDCUT.shown(own) === best(own)], [102, 'cut', [], true]);
    own.remove();
    await fitted('own width gone');

    rows.style.width = '600px';
    await fitted(`${rows.style.width}`);
    check('wide enough again, each row is whole: no room given up, no mark', all().map(el => [el.style.getPropertyValue('--wclip-room'), el.dataset.wclip || '']), TEXTS.map(() => ['', '']));

    rows.style.width = '150px';
    await fitted(`${rows.style.width}`);
    one.firstChild.data = 'Pushed api and web: CI runs again on both';
    await fitted(`${rows.style.width}`);
    check('new words in a row are fitted as they come', [WORDCUT.mid(rows), one.dataset.wclip, best(one) === WORDCUT.shown(one)], [[], 'cut', true]);
    // a larger text size (Settings) moves every letter in a row whose width stays: fitted again for its font
    rows.style.fontSize = '15px';
    await fitted('a larger text size');
    check('W117b: a new text size in rows of the same width is fitted again: no cut inside a word, each the most whole words',
      [WORDCUT.mid(rows), all().filter(el => best(el) !== (WORDCUT.shown(el) || null)).map(el => el.textContent)], [[], []]);
    rows.style.fontSize = '';
    await fitted('the text size back');
    rows.insertAdjacentHTML('beforeend', html(['Checked 1 group: 1 did not build', '']));
    await fitted(`${rows.style.width}`);
    const added = all().at(-1);
    check('a row added later is fitted as it comes', [WORDCUT.mid(rows), added.dataset.wclip, best(added) === WORDCUT.shown(added)], [[], 'cut', true]);
    added.remove();
    await sleep(0);

    // ---- W117b: two-line titles (a line clamp, a board card's), each beside its CSS-only twin
    const CARDS = [
      'Call them customers in the invoice header',
      'Remind customers of overdue invoices by email',
      'Retry failed payment webhooks after a timeout',
      'nt-make-the-csv-export-page/stream the rows as they come',
      'Split the reconciliation job into per-account batches',
    ];
    const cards = document.getElementById('cards'), twins = document.getElementById('twins');
    wordclip.watch(cards);
    cards.innerHTML = CARDS.map(t => `<div class="card wclip">${t}</div>`).join('');
    twins.innerHTML = CARDS.map(t => `<div class="card">${t}</div>`).join('');
    const fittedCards = async label => { const t0 = performance.now(); while (!wordclip.settled(cards)) { if (performance.now() - t0 > 3000) { check(`a wait timed out: ${label}`, 'timed out', 'fitted'); return; } await sleep(10); } };
    // lineOf lists el's lines as CSS lays them out, each its letters' text
    const linesOf = el => {
      const range = document.createRange(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), lines = [];
      let top = null;
      for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 1; i <= n.data.length; i++) {
        range.setStart(n, i - 1); range.setEnd(n, i);
        const b = range.getBoundingClientRect();
        if (top === null || Math.abs(b.top - top) >= 1) { top = b.top; lines.push({ top, text: '', rights: [] }); }
        const l = lines[lines.length - 1];
        l.text += n.data[i - 1]; l.rights.push(b.right);
      }
      return lines;
    };
    // bestCard lists what a twin (its CSS-only layout) says its card may show: its first line whole,
    // and of its second the words up to the last place it may wrap (before a space, after a hyphen)
    // whose "…" fits, at a hair (0.05px) either side of the edge; what CSS shows when no word end fits
    function bestCard(twin) {
      const css = WORDCUT.shown(twin);
      if (!css) return [css];
      const cs = getComputedStyle(twin), [one, two] = linesOf(twin);
      const right = inner(twin).left + inner(twin).width;
      const s = document.createElement('span'); s.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font}`; s.textContent = '\u2026'; document.body.append(s);
      const dots = s.getBoundingClientRect().width; s.remove();
      const at = eps => {
        let got = 0;
        for (let i = 1; i <= two.text.length; i++) {
          const a = two.text[i - 1], b = i < two.text.length ? two.text[i] : ' ';
          if (SPACE.test(a) || !(SPACE.test(b) || (a === '-' && !SPACE.test(b)))) continue;
          if (two.rights[i - 1] + dots + 0.25 <= right + eps) got = i;
        }
        return got ? `${one.text}${two.text.slice(0, got)}\u2026` : css;
      };
      return [at(-0.05), at(0.05)];
    }
    const tidy = s => s.replace(/\s+…$/, '…');
    const cmid = [], cmissed = [], first = [];
    let cut = 0;
    for (let w = 60; w <= 320; w += 2) {
      cards.style.width = twins.style.width = `${w}px`;
      await fittedCards(`cards at ${w}px`);
      cmid.push(...WORDCUT.mid(cards).map(s => `${w}px: ${s}`));
      [...cards.children].forEach((el, i) => {
        const twin = twins.children[i], want = bestCard(twin), shown = WORDCUT.shown(el);
        if (!want.map(tidy).includes(tidy(shown))) cmissed.push(`${w}px: ${shown} for ${want.join(' or ')}`);
        if (el.dataset.wclip) cut++;
        const a = linesOf(el), b = linesOf(twin);
        if (a.length && b.length && a[0].text !== b[0].text) first.push(`${w}px: ${a[0].text} for ${b[0].text}`);
      });
    }
    check('W117b: at every width from 60px to 320px, no two-line title is cut inside a word, and some are fitted', [cmid, cut > 20], [[], true]);
    check('W117b: each two-line title cut shows its first line whole and the most whole words of its second that fit with "…"', cmissed, []);
    check('W117b: the first line keeps the words CSS gives it (only the last line gives up room)', first, []);
    check('W117b: the titles keep their words and their DOM', [...cards.children].map(el => el.textContent), CARDS);
    cards.style.width = twins.style.width = '900px';
    await fittedCards('cards wide');
    check('W117b: wide enough again, each title is whole: no room given up, no mark', [...cards.children].map(el => [el.style.getPropertyValue('--wclip-room'), el.dataset.wclip || '']), CARDS.map(() => ['', '']));
    cards.replaceChildren();
    twins.replaceChildren();

    // ---- W117c: content boxes between whole pixels. clientWidth rounds to one: words that fit exactly in
    // 44.08px read as overflowing 44 (the guard said "Merg…"; on a fixed track wordclip padded the row,
    // and Chrome then cut a row that fits whole)
    const FRAC = ['All passing', 'Some failing', '2 checks running', 'Merged', 'Waiting on review', 'Ready to merge', 'No checks', 'Changes requested', 'Approved by two'];
    const fracs = document.createElement('div');
    document.body.append(fracs);
    wordclip.watch(fracs);
    const textWidth = t => { const sp = document.createElement('span'); sp.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'; sp.textContent = t; fracs.append(sp); const w = sp.getBoundingClientRect().width; sp.remove(); return w; };
    const cell = (t, clip) => `<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"${clip ? ' class="wclip"' : ''}>${t}</span>`;
    const grid = (cols, inner, width = '') => `<div style="display:grid;grid-template-columns:${cols}${width ? `;width:${width}` : ''}">${inner}</div>`;
    const fracsFitted = async label => { const t0 = performance.now(); while (!wordclip.settled(fracs)) { if (performance.now() - t0 > 3000) { check(`a wait timed out: ${label}`, 'timed out', 'fitted'); return; } await sleep(10); } };
    const fracWidths = FRAC.map(textWidth);
    // a box sized to its words (a grid auto column), as the PRs head's status is
    fracs.innerHTML = FRAC.map(t => grid('62.8px auto 1fr', `<span>x</span>${cell(t)}<span></span>`, '245px') + grid('62.8px auto 1fr', `<span>x</span>${cell(t, true)}<span></span>`, '245px')).join('');
    await fracsFitted('content-sized');
    const plainOf = () => [...fracs.querySelectorAll('span[style]:not(.wclip)')], clipOf = () => [...fracs.querySelectorAll('.wclip')];
    check('W117c: a box sized to its words, between whole pixels, reads whole: the guard sees no cut, wordclip marks none',
      [plainOf().map(e => WORDCUT.shown(e)).filter(Boolean), clipOf().filter(e => e.dataset.wclip).map(e => e.textContent)], [[], []]);
    // a fixed track a hair wider than the words (0.1px, 0.4px): whole, some of them where clientWidth rounds below the words
    const fits = FRAC.flatMap((t, i) => [0.1, 0.4].map(d => ({ t, w: fracWidths[i] + d, below: Math.round(fracWidths[i] + d) < fracWidths[i] })));
    fracs.innerHTML = fits.map(({ t, w }) => grid(`${w}px 1fr`, `${cell(t)}<span></span>`) + grid(`${w}px 1fr`, `${cell(t, true)}<span></span>`)).join('');
    await fracsFitted('a hair wider');
    check('W117c: on a fixed track up to half a pixel wider than its words, a row stays whole and unmarked, where clientWidth rounds below them too',
      [fits.filter(f => f.below).length > 2, plainOf().map(e => WORDCUT.shown(e)).filter(Boolean), clipOf().filter(e => e.dataset.wclip).map(e => e.textContent)], [true, [], []]);
    // and a fixed track 0.3px narrower than its words: CSS cuts it, and wordclip still fits it where a word ends
    const cuts = FRAC.map((t, i) => ({ t, w: fracWidths[i] - 0.3 })).filter(c => c.t.includes(' '));
    fracs.innerHTML = cuts.map(({ t, w }) => grid(`${w}px 1fr`, `${cell(t)}<span></span>`) + grid(`${w}px 1fr`, `${cell(t, true)}<span></span>`)).join('');
    await fracsFitted('a hair narrower');
    check('W117c: on a fixed track 0.3px narrower than its words, the row is still cut: the guard sees CSS\'s cut, wordclip marks it and cuts where a word ends',
      [plainOf().filter(e => !WORDCUT.shown(e)).map(e => e.textContent), clipOf().filter(e => e.dataset.wclip !== 'cut').map(e => e.textContent), clipOf().flatMap(e => WORDCUT.mid(e))],
      [[], [], []]);
    fracs.remove();

    // ---- W117d: a fit read under a transform's scale (a card's landing, a badge's entrance) holds once the
    // scale is gone, as a twin's never scaled does; and what it keeps of a row's letters is in layout
    // pixels, so a resize after, which reads them from what it kept, cuts where a word ends too
    const pair = () => { const a = document.createElement('div'); a.style.cssText = 'transform-origin: 0 0; width: 210px'; document.body.append(a); wordclip.watch(a); return a; };
    const scaled = pair(), plainTwin = pair();
    const pairFitted = async label => { const t0 = performance.now(); while (!(wordclip.settled(scaled) && wordclip.settled(plainTwin))) { if (performance.now() - t0 > 3000) { check(`a wait timed out: ${label}`, 'timed out', 'fitted'); return; } await sleep(10); } };
    const shownOf = box => [...box.querySelectorAll('.wclip')].map(el => WORDCUT.shown(el));
    const SCALE_HTML = TEXTS.map(html).join('') + CARDS.map(t => `<div class="card wclip">${t}</div>`).join('');
    for (const scale of ['0.8', '1.25']) {
      scaled.style.width = plainTwin.style.width = '210px';
      scaled.style.scale = scale;
      scaled.innerHTML = plainTwin.innerHTML = SCALE_HTML;
      await pairFitted(`fitted at scale ${scale}`);
      scaled.style.scale = '';
      await sleep(30);
      check(`W117d: rows and two-line titles fitted at scale ${scale} cut, once it is gone, where a word ends, as rows never scaled do`,
        [WORDCUT.mid(scaled), shownOf(scaled).filter((v, i) => v !== shownOf(plainTwin)[i])], [[], []]);
      scaled.style.width = plainTwin.style.width = '170px';
      await pairFitted(`resized after scale ${scale}`);
      check(`W117d: after a fit at scale ${scale}, a resize, from the letters it kept, cuts where a word ends, as rows never scaled do`,
        [WORDCUT.mid(scaled), shownOf(scaled).filter((v, i) => v !== shownOf(plainTwin)[i])], [[], []]);
    }
    scaled.remove();
    plainTwin.remove();

    // ---- W117d: a row whose width is its content's (a flex item, as Home's sentence beside its verb) fitted
    // while its parent held it narrower: once the parent has room it takes its words' width, none of
    // what it gave up for the cut added to it, so its fit then changes no size the ResizeObserver
    // reported ("ResizeObserver loop completed with undelivered notifications" else). A one-line row
    // too (W117e): its room was padding, which a flex item's own width counts
    for (const [kind, mark, what] of [['card', 'clamp', 'W117d: a two-line title'], ['row', 'cut', 'W117e: a one-line row']]) {
      const loops = [], seen = e => { if (/ResizeObserver/.test(e.message || '')) loops.push(e.message); };
      const LONG = 'Remind customers of overdue invoices by email before the statement closes for the month';
      const flex = document.createElement('div');
      flex.style.cssText = 'display: flex; width: 150px';
      flex.innerHTML = `<span class="${kind} wclip" style="flex: 0 1 auto; min-width: 0">${LONG}</span>`;
      const plainFlex = flex.cloneNode(true);
      plainFlex.style.width = '2000px';
      plainFlex.firstElementChild.classList.remove('wclip');
      document.body.append(flex, plainFlex);
      const row = flex.firstElementChild, plainRow = plainFlex.firstElementChild;
      const until = async (ok, label) => { const t0 = performance.now(); while (!ok()) { if (performance.now() - t0 > 3000) { check(`a wait timed out: ${label}`, 'timed out', 'done'); return; } await sleep(10); } };
      wordclip.watch(flex);
      await until(() => wordclip.settled(flex), 'the flex row fitted narrow');
      const narrow = row.dataset.wclip || '';
      addEventListener('error', seen);
      flex.style.width = '2000px';
      // laid out at once, before any fit: the size the ResizeObserver reports
      const first = row.getBoundingClientRect().width;
      await sleep(30);
      await until(() => wordclip.settled(flex), 'the flex row fitted wide');
      await sleep(30);
      removeEventListener('error', seen);
      const words = plainRow.getBoundingClientRect().width;
      check(`${what} sized by its words, fitted narrow, takes its words' width once its parent has room, never more, with no ResizeObserver loop`,
        [narrow, row.dataset.wclip || '', +(first - words).toFixed(2), Math.abs(row.getBoundingClientRect().width - words) < 0.02, loops], [mark, '', 0, true, []]);
      flex.remove();
      plainFlex.remove();
    }

    // ---- W119e: the "…" follows a word, never a space or the punctuation ending it: a one-line row
    // ("Older than the…", not "Older than the …" as CSS alone draws it), an identifier's ("e7-web.example…",
    // not "e7-web.example.…"), and a two-line title's, which ends its line at a word with none when one fits
    // (its last line's one word keeps its own)
    {
      const T = 'Older than the code · round 2 changed it. Run QA again, now!';
      const box = document.createElement('div');
      box.innerHTML = `<div class="row" id="trailCss">${T}</div><div class="row wclip">${T}</div>`
        + '<div class="row wclip wclip-id">e7-web.example.test:8080/a.b.c</div><div class="card wclip">Call them customers, in the invoice header, today and from now on, please</div>';
      document.body.append(box);
      wordclip.watch(box);
      const css = box.querySelector('#trailCss'), fit = [...box.querySelectorAll('.wclip')];
      const DANGLE = /[\s,;:·.!?]\u2026$/;
      let cssDangles = 0;
      const bad = [];
      for (let w = 40; w <= 420; w += 3) {
        box.style.width = `${w}px`;
        const t0 = performance.now();
        while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10);
        if (DANGLE.test(WORDCUT.shown(css))) cssDangles++;
        for (const el of fit) {
          const s = WORDCUT.shown(el), clamp = el.classList.contains('card');
          // a two-line title's last line whose one word ends in punctuation keeps it: a cut inside it the worse
          const alone = clamp && (l => !!l && !/\s/.test(s.slice(l.text.length, -1).trim()))(linesOf(el)[0]);
          if ((DANGLE.test(s) && !alone) || WORDCUT.mid(el).filter(x => !(alone && x === s)).length) bad.push(`${w}px: ${s}`);
        }
      }
      check('W119e: CSS alone leaves a space or a word\'s punctuation before its "…" at some width (the guard sees it)', cssDangles > 0, true);
      check('W119e: at every width a fitted row, identifier and two-line title end their "…" after a word, never a space or its punctuation', bad, []);
      box.remove();
    }

    { // ---- W119f: a row that gave way (wordclip's data-wclip="gone", W119d) draws nothing: the guard reads no cut in it
      const box = document.createElement('div');
      box.style.width = '80px';
      box.innerHTML = '<div class="row">Older than the code round two</div>';
      document.body.append(box);
      const el = box.firstChild, before = [WORDCUT.shown(el) !== '', WORDCUT.mid(box).length > 0];
      el.dataset.wclip = 'gone';
      check('W119f: a row that gave way shows no cut to the guard: none read, none inside a word', [before, WORDCUT.shown(el), WORDCUT.mid(box)], [[true, true], '', []]);
      box.remove();
    }
    { // ---- W120b: a path whose last name alone is too long cuts that name where a token ends, a "." given up, and
      // keeps what follows it (":41 (base)"): "…/invoice_rows_writer_test_…:41 (base)", at every width; with no token
      // end that fits, "…/" and its name, left to CSS
      const FULL = 'api/internal/export/streaming/writers/invoices/invoice_rows_writer_test_helpers.go:41 (base)', LAST = 'invoice_rows_writer_test_helpers.go:41 (base)';
      const ok = new Set([LAST, ...['invoice_rows_writer_test_helpers', 'invoice_rows_writer_test_', 'invoice_rows_writer_', 'invoice_rows_', 'invoice_'].map(h => `${h}…:41 (base)`)]);
      const box = document.createElement('div');
      box.innerHTML = `<div class="row wclip wclip-path">${FULL}</div>`;
      document.body.append(box);
      wordclip.watch(box);
      const el = box.firstChild, bad = [];
      let named = 0;
      for (let w = 40; w <= 700; w += 7) {
        box.style.width = `${w}px`;
        const t0 = performance.now();
        while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10);
        const shown = el.textContent, last = shown.slice(shown.lastIndexOf('/') + 1), r = document.createRange();
        r.selectNodeContents(el);
        const fits = r.getBoundingClientRect().right <= el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight) - parseFloat(getComputedStyle(el).borderRightWidth) + 0.5;
        if (/…:41 \(base\)$/.test(shown)) named++;
        const good = shown === FULL ? !el.dataset.wclip : el.title === FULL && (shown === `…/${LAST}` || (ok.has(last) && fits));
        if (!good || WORDCUT.mid(box).length) bad.push(`${w}px: ${shown}`);
      }
      check('W120b: a path\'s last name too long for its row is cut where a token ends, its ":41 (base)" kept, at every width', [named > 0, bad], [true, []]);
      box.remove();
    }
    // ---- W118a: identifiers (wclip-id) cut where a token ends, after . / - + _ : @, and paths (wclip-path)
    // keep their end and give up their middle, at every width
    {
      const IDS = ['e7-web.example.test', 'https://e7-web.example.test/invoices/export?month=2026-11', '4c1d9e2 + uncommitted', 'me/ACME-12-token-cache', 'deploy@e7:api_v2.1'];
      const PATHS = ['~/.local/state/workbench-redesign/qa/o-home/workbench', '/home/me/ws/ACME-12-stack/G10'];
      const box = document.createElement('div');
      box.innerHTML = IDS.map(t => `<div class="row wclip wclip-id">${t}</div>`).join('') + PATHS.map(t => `<div class="row wclip wclip-path">${t}</div>`).join('');
      document.body.append(box);
      wordclip.watch(box);
      const ids = [...box.querySelectorAll('.wclip-id')], paths = [...box.querySelectorAll('.wclip-path')];
      const midIds = [], idsNotMost = [], pathsBad = [];
      for (let w = 40; w <= 420; w += 7) {
        box.style.width = `${w}px`;
        const t0 = performance.now();
        while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10);
        midIds.push(...WORDCUT.mid(box).map(x => `${w}px: ${x}`));
        for (const el of ids) {
          const shown = WORDCUT.shown(el), want = el.dataset.wclip === 'cut' ? best(el, /[./\-+_:@]/) : null;
          if (want && shown !== want) idsNotMost.push(`${w}px: ${shown} for ${want}`);
        }
        for (const [i, el] of paths.entries()) {
          const full = PATHS[i], last = full.split('/').pop(), shown = el.textContent, r = document.createRange();
          r.selectNodeContents(el);
          const fits = r.getBoundingClientRect().right <= el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight) - parseFloat(getComputedStyle(el).borderRightWidth) + 0.5;
          const ok = shown === full ? !el.dataset.wclip : (shown.endsWith(`/${last}`) && /…\//.test(shown) && el.title === full && (fits || shown === `…/${last}`));
          if (!ok) pathsBad.push(`${w}px: ${shown} (${el.title})`);
        }
      }
      check('W118a: at every width an identifier is cut where a token ends, never inside one', midIds, []);
      check('W118a: an identifier cut shows the most tokens that fit with "…"', idsNotMost, []);
      check('W118a: a path too long keeps its end after "…/", fitting, whole in its title; one that fits is whole', pathsBad, []);
      box.style.width = '600px';
      const t0 = performance.now();
      while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10);
      check('W118a: wide enough again, each path is whole, its title and mark gone', paths.map(el => [el.textContent, el.hasAttribute('title'), el.dataset.wclip || '']), PATHS.map(t => [t, false, '']));
      box.remove();
    }

    // ---- W119e: a path row sized by its words (a flex item, as Send round's file names) shows at each width
    // what it showed there on the way down when the room grows back, and its resizes raise no loop error
    {
      const FULL = 'internal/askspace/reviewadd/handlers/deep/nested/reviewadd.go', loops = [];
      const onErr = e => { if (/ResizeObserver loop/.test(e.message || '')) loops.push(e.message); };
      window.addEventListener('error', onErr);
      const box = document.createElement('div');
      box.innerHTML = `<label style="display: flex; gap: 6px; font: 12px monospace"><input type="checkbox"><span class="wclip wclip-path" style="min-width: 0; overflow: hidden; white-space: nowrap">${FULL}</span><span>2 comments</span></label>`;
      document.body.append(box);
      wordclip.watch(box);
      const el = box.querySelector('.wclip-path'), WIDTHS = [600, 420, 300, 200, 140, 200, 300, 420, 600], seen = [];
      for (const w of WIDTHS) {
        box.style.width = `${w}px`;
        await sleep(40);
        const t0 = performance.now();
        while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10);
        seen.push(el.textContent);
      }
      await sleep(60);
      window.removeEventListener('error', onErr);
      check('W119e: a path row sized by its words grows back as its room does: at each width the same on the way up as on the way down, whole at 600px',
        [seen.slice(4).reverse(), seen[0] === FULL && seen[8] === FULL, seen[4] !== FULL], [seen.slice(0, 5), true, true]);
      check('W119e: and its resizes raise no ResizeObserver loop error', [...loops], []);
      // W123a: a sibling's own size changing (no DOM change, so no refit but the observer's) moves the row
      // alone, and its fit moves the row and its parent again: none of it left untold
      loops.length = 0;
      window.addEventListener('error', onErr);
      box.style.width = '420px';
      const quiet = async () => { await sleep(40); const t0 = performance.now(); while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10); await sleep(40); };
      await quiet();
      const sib = box.querySelector('label > span:last-child'), cuts = [], shown = [], start = el.textContent;
      for (const pad of [40, 80, 120, 80, 40, 0]) { sib.style.paddingLeft = `${pad}px`; await quiet(); cuts.push(el.textContent !== FULL); shown.push(el.textContent); }
      window.removeEventListener('error', onErr);
      check('W123a: a path row moved by a sibling growing and shrinking is fitted each time, its fit raising no ResizeObserver loop error', [cuts.every(Boolean), [...loops]], [true, []]);
      // W123b: the sibling shrinking gives the row its room back (its parent's width the same, no DOM change):
      // at each padding on the way down the row shows what it showed there on the way up, at 0 what it
      // showed first, and with the sibling gone to nothing the whole path; none of it a loop error
      check('W123b: a path row given its room back by a sibling shrinking shows what it showed at that room on the way up, its first fit at the sibling\'s first size, no loop error',
        [[shown[3], shown[4], shown[5]], start !== FULL, el.textContent, [...loops]], [[shown[1], shown[0], start], true, start, []]);
      // at 480px the whole path fits only beside no sibling: the sibling leaving the line (display, no DOM
      // change) gives it the whole path, coming back its cut again
      loops.length = 0;
      box.style.width = '480px';
      await quiet();
      const beside = el.textContent;
      sib.style.display = 'none';
      await quiet();
      const bare = el.textContent;
      sib.style.display = '';
      await quiet();
      window.removeEventListener('error', onErr);
      check('W123b: at 480px a path row cut beside its sibling shows the whole path once the sibling leaves the line, and its cut again once it is back, no loop error',
        [beside !== FULL, bare, el.textContent === beside, [...loops]], [true, FULL, true, []]);
      box.remove();
    }

    // ---- w135a: a snug row (wclip-snug, a branch's tag: "[me/…]") is held to its cut, what follows it
    // right after its "…": alone in a wrapper whose brackets follow it, padded, its box border-box or
    // content-box, in a flex row whose last item takes the rest. At each width it shows its words
    // whole, cut where a token ends or not at all (gone at 60); drawn, its box as wide as what it shows; widened
    // back, at each width what it showed narrowed; each resize fitting it once, none of it a
    // ResizeObserver loop error. A sibling before it growing and shrinking (no DOM change, so no refit
    // but the observer's) moves it alone: fitted each time, shrunk back it shows what it showed, no
    // loop error
    {
      const ID = 'me/ACME-12-retry-the-export-uploads', loops = [];
      const onErr = e => { if (/ResizeObserver loop/.test(e.message || '')) loops.push(e.message); };
      window.addEventListener('error', onErr);
      const box = document.createElement('div');
      const row = sizing => `<label style="display: flex; font: 12px monospace; margin: 2px 0"><b style="flex: none">name</b><span class="snugtag"><span class="wclip wclip-id wclip-gone wclip-snug" style="box-sizing: ${sizing}; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 5px; border: 1px solid #ccc">${ID}</span></span><span style="flex: 1 1 0; min-width: 0">x</span></label>`;
      box.innerHTML = '<style>.snugtag { display: inline-flex; min-width: 0; overflow: hidden; flex: 0 100000 auto; margin-left: 4px } .snugtag::before { content: "["; flex: none } .snugtag::after { content: "]"; flex: none }</style>'
        + row('border-box') + row('content-box');
      document.body.append(box);
      wordclip.watch(box);
      const els = [...box.querySelectorAll('.wclip-snug')], WIDTHS = [600, 420, 300, 240, 200, 160, 120, 60, 120, 160, 200, 240, 300, 420, 600];
      const drawn = el => (el.dataset.wclip === 'gone' ? '' : WORDCUT.shown(el) || el.textContent);
      const textW = (el, text) => { const sp = document.createElement('span'); sp.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${getComputedStyle(el).font}`; sp.textContent = text; document.body.append(sp); const w = sp.getBoundingClientRect().width; sp.remove(); return w; };
      const token = t => t === ID || t === '' || (t.endsWith('…') && ID.startsWith(t.slice(0, -1)) && /[./\-+_:@]$/.test(t.slice(0, -1)));
      const seen = [], wrong = [], fits = [];
      for (const w of WIDTHS) {
        wordclip.cost.log = [];
        box.style.width = `${w}px`;
        await sleep(40);
        const t0 = performance.now();
        while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10);
        await sleep(40);
        fits.push(wordclip.cost.log.reduce((n, l) => n + l.fitted, 0));
        wordclip.cost.log = null;
        const shown = els.map(drawn);
        seen.push(shown);
        els.forEach((el, i) => {
          if (!token(shown[i])) wrong.push(`${w} ${i}: "${shown[i]}"`);
          if (shown[i] && inner(el).width - textW(el, shown[i]) > 1) wrong.push(`${w} ${i}: a ${(inner(el).width - textW(el, shown[i])).toFixed(1)}px gap after "${shown[i]}"`);
        });
      }
      window.removeEventListener('error', onErr);
      const flat = seen.flat();
      check('w135a: a snug row at each width whole, cut where a token ends or gone, its box as wide as what it shows (border-box and content-box, padded)', wrong.slice(0, 6), []);
      check('w135a: widened back it shows at each width what it showed narrowed: whole at 600, cut at a token on the way, gone at 60',
        [seen.slice(7).reverse(), flat[0] === ID && flat[flat.length - 1] === ID, flat.some(t => t && t !== ID), seen[7]], [seen.slice(0, 8), true, true, ['', '']]);
      check('w135a: each resize fits each snug row once, none of it a ResizeObserver loop error', [fits.filter(n => n > els.length), [...loops]], [[], []]);
      loops.length = 0;
      window.addEventListener('error', onErr);
      box.style.width = '300px';
      const quiet = async () => { await sleep(40); const t0 = performance.now(); while (!wordclip.settled(box) && performance.now() - t0 < 3000) await sleep(10); await sleep(40); };
      await quiet();
      const name = box.querySelector('label > b'), start = drawn(els[0]), moved = [];
      for (const pad of [60, 140, 60, 0]) { name.style.paddingLeft = `${pad}px`; await quiet(); moved.push(drawn(els[0])); }
      window.removeEventListener('error', onErr);
      check('w135a: a sibling growing and shrinking refits a snug row each time, shrunk back it shows what it showed, no loop error',
        [moved[1] !== moved[0] && moved[0] !== start, moved[2] === moved[0], moved[3] === start, [...loops]], [true, true, true, []]);
      box.remove();
    }

    // ---- W117b: the cost of 300 observed rows (200 one-line, 100 two-line, every one cut), a frame being 16.7ms
    const bench = document.getElementById('bench');
    const benchHTML = tag => Array.from({ length: 300 }, (_, i) => (i % 3 === 2
      ? `<div class="card wclip">${tag} ${i}: ${CARDS[i % CARDS.length]} and ${CARDS[(i + 1) % CARDS.length].toLowerCase()}</div>`
      : `<div class="row wclip">${tag} ${i}: ${TEXTS[i % TEXTS.length][0]} and ${CARDS[i % CARDS.length].toLowerCase()}</div>`)).join('');
    const settledBench = async label => { const t0 = performance.now(); while (!wordclip.settled(bench)) { if (performance.now() - t0 > 5000) { check(`a wait timed out: ${label}`, 'timed out', 'fitted'); return; } await sleep(10); } };
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    bench.style.width = '900px';
    bench.innerHTML = benchHTML('Row');
    wordclip.watch(bench);
    const passes = { first: { ...wordclip.cost } };
    await settledBench('bench first');
    await frames();
    // a pass is one fit of rows (wordclip.cost.log lists them); a change's cost is its passes' together
    const passesOf = async (change, label) => {
      wordclip.cost.log = [];
      change();
      await null;
      const mo = [...wordclip.cost.log];
      await settledBench(label); await frames();
      const all = wordclip.cost.log;
      wordclip.cost.log = null;
      return { mo, all, ms: all.reduce((n, p) => n + p.ms, 0), fitted: all.reduce((n, p) => n + p.fitted, 0) };
    };
    const resize = [], swap = [], idle = [];
    for (let k = 0; k < 5; k++) {
      resize.push(await passesOf(() => { bench.style.width = k % 2 ? '900px' : '840px'; }, 'bench resize'));
      swap.push(await passesOf(() => { bench.innerHTML = benchHTML(k % 2 ? 'Row' : 'Item'); }, 'bench switch'));
      // a change elsewhere in the root (a clock, a count) reads the rows and fits none
      idle.push(await passesOf(() => bench.insertAdjacentHTML('beforeend', '<span hidden></span>'), 'bench idle'));
      bench.lastElementChild.remove();
      await settledBench('bench idle gone'); await frames();
    }
    const median = list => list.map(p => p.ms).sort((a, b) => a - b)[Math.floor(list.length / 2)];
    // the same changes with no wclip: the layout the page does for them anyway, which a fit's own time includes
    const bare = { resize: [], switch: [] };
    wordclip.cost.log = null;
    bench.replaceChildren();
    const twinBench = document.createElement('div');
    twinBench.id = 'bench';
    bench.replaceWith(twinBench);
    for (let k = 0; k < 5; k++) {
      twinBench.innerHTML = benchHTML(k % 2 ? 'Row' : 'Item').replace(/ wclip"/g, '"');
      void twinBench.offsetWidth;
      await frames();
      let t = performance.now();
      twinBench.style.width = k % 2 ? '900px' : '840px';
      void twinBench.offsetWidth;
      bare.resize.push({ ms: performance.now() - t });
      t = performance.now();
      twinBench.innerHTML = benchHTML(k % 2 ? 'Item' : 'Row').replace(/ wclip"/g, '"');
      void twinBench.offsetWidth;
      bare.switch.push({ ms: performance.now() - t });
      await frames();
    }
    twinBench.replaceWith(bench);
    const ms = list => list.map(p => +p.ms.toFixed(2));
    OUT.cost = { bare: { resize: median(bare.resize), switch: median(bare.switch) }, first: passes.first, resize: { median: median(resize), runs: ms(resize), passes: resize[0].all }, switch: { median: median(swap), runs: ms(swap), passes: swap[0].all }, idle: { median: median(idle), runs: ms(idle), passes: idle[0].all } };
    check('W117b: a resize of 300 rows fits each once, a switch fits the 300 new ones, a change that leaves them reads them and fits none',
      [resize.map(p => p.fitted), swap.map(p => [p.mo.length && p.mo[0].fitted, p.fitted]), idle.map(p => p.fitted)], [[300, 300, 300, 300, 300], Array(5).fill([300, 300]), [0, 0, 0, 0, 0]]);
    // W123b2: what a change walks of the page, as the elements every children list read in its passes holds
    const kids = Object.getOwnPropertyDescriptor(Element.prototype, 'children');
    // and how many times it lays the page out, as the reads of a box (a rect, an offset size) that follow
    // a write of text: the first such read lays the page out, the rest read what that laid out (w123b3)
    const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent'), rect = Element.prototype.getBoundingClientRect;
    const offW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'), offH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const walkedIn = async (change, label) => {
      let walked = 0, layouts = 0, dirty = false;
      const read = () => { if (dirty) { layouts++; dirty = false; } };
      Object.defineProperty(Element.prototype, 'children', { ...kids, get() { const c = kids.get.call(this); walked += c.length; return c; } });
      Object.defineProperty(Node.prototype, 'textContent', { ...text, set(v) { dirty = true; text.set.call(this, v); } });
      Element.prototype.getBoundingClientRect = function () { read(); return rect.call(this); };
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { ...offW, get() { read(); return offW.get.call(this); } });
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { ...offH, get() { read(); return offH.get.call(this); } });
      try { return { ...(await passesOf(change, label)), walked, layouts }; } finally {
        Object.defineProperty(Element.prototype, 'children', kids);
        Object.defineProperty(Node.prototype, 'textContent', text);
        Element.prototype.getBoundingClientRect = rect;
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offW);
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offH);
      }
    };
    bench.style.width = '840px';
    bench.innerHTML = benchHTML('Row');
    await settledBench('bench walk first'); await frames();
    const plainWalk = await walkedIn(() => { bench.style.width = '900px'; }, 'bench walk');
    check('W123b2: a resize of 300 rows with no path row among them fits each once and walks no row\'s siblings or children', [plainWalk.fitted, plainWalk.walked], [300, 0]);
    // the bench in path rows, each beside a checkbox and a count as the review's comment list has them: a
    // resize fits each once (its room read as the fit leaves it, the count beside it grown back), and walks
    // each row's own label a few times (its room read as told, before and after its fit, and by settled as
    // the wait polls it: 8 reads in all here), never every row's parent's 300 children (w123b: 300 a row)
    const pathHTML = tag => Array.from({ length: 300 }, (_, i) => `<label class="pbench"><input type="checkbox"><span class="wclip wclip-path">internal/${tag}/askspace/reviewadd/handlers/deep/nested/n${i}/reviewadd_handler_test.go</span><span>${i % 9} comments</span></label>`).join('');
    bench.innerHTML = pathHTML('rows');
    await settledBench('path bench first'); await frames();
    const pathWalk = [];
    for (let k = 0; k < 3; k++) pathWalk.push(await walkedIn(() => { bench.style.width = k % 2 ? '900px' : '840px'; }, 'path bench resize'));
    OUT.walked = { plain: plainWalk.walked, path: pathWalk.map(p => p.walked), layouts: pathWalk.map(p => p.layouts) };
    // W123b3: a resize fits its path rows in phases: their rooms read with their whole paths in (one
    // layout), every whole path measured (one), every cut of the rows those don't fit (one), each row
    // read with what it shows (one): 4 layouts for the 300 rows, not one a text a row
    check('W123b3: a resize of 300 path rows lays the page out 4 times, not once a measure a row', pathWalk.map(p => p.layouts), [4, 4, 4]);
    check('W123b2: a resize of 300 path rows fits each once, walking its own label (3) no more than 10 times a row',
      [pathWalk.map(p => p.fitted), pathWalk.map(p => p.walked <= 300 * 3 * 10)], [[300, 300, 300], [true, true, true]]);
    bench.replaceChildren();

    OUT.error = null;
  } catch (err) {
    OUT.error = String((err && err.stack) || err);
  }
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
