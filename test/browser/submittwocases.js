'use strict';
// submittwocases.js: the browser test of the Submit dialog in two panes (w127a), run in submittwo.html
// on the app as it ships, in frames of 1440 x 900, 1280 x 800, 820 x 900 and 640 x 900 the page opens
// of itself. It holds the owner's mockup (design/submit-review-2pane): the left pane (348px) each PR
// with its tick, count and three verdict buttons, then the summary, always a field, the PRs' names
// picking whose words it holds; the right pane Covers, every draft by PR then file (line, kind, first
// words), scrolling by itself, one Tab stop, the outdated draft flagged on its own row with Show in
// Comments, a PR's Preview opening there; the header and the foot as they were; Tab reading the left,
// the right, then the foot; under 900px one column in that order, the body scrolling as one. And the
// owner's ask: an empty summary posts the review with no body, the comments and the verdict alone;
// clearing the reviewer's summary sticks; Request changes without a summary, and a review with
// nothing in it, keep Submit off, saying why and naming the PR. It writes {cases, error} into #out.
// With #shot=<scene>[,preview][,scroll=N] in a frame it opens that scene and stops, for a look.
(() => {
  const OUT = { cases: [] };
  const RUNS = [[1440, 900], [1280, 800], [820, 900], [640, 900]];
  const outer = !!window.OUTER;
  const W = innerWidth;
  const check = (label, got, want) => OUT.cases.push({ label: `w127a at ${W}: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } frame(); return true; }
  const q = (s, root = document) => root.querySelector(s);
  const qa = (s, root = document) => [...root.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // said is a block's words as read, its parts apart
  const said = el => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
  const box = el => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
  const dlg = () => q('.modal.pb-dialog');
  const lastPost = path => { const p = POSTS.filter(x => x[0] === path).pop(); return p ? p[1] : null; };

  // open puts the space in a scene and opens Submit review on it, its plan read
  async function open(scene) {
    if (dlg()) { CB.reviewFlow.closePublish(PUBLISH.SPACE); await until(() => !dlg(), 5000, 'the dialog closes'); }
    USE(scene);
    await CB.reviews.load(PUBLISH.SPACE);
    await CB.reviewFlow.openPublish(PUBLISH.SPACE);
    await until(() => !!dlg() && !q('.pb-notes .ld-spin', dlg()), 10000, `the ${scene} dialog is read`);
    await settled();
  }
  async function settled() {
    frame();
    await sleep(60);
    if (window.wordclip) await until(() => wordclip.settled(dlg()), 5000, 'the rows are fitted to their words');
    await sleep(30);
  }
  const rowOf = url => q(`.pb-pr[data-url="${url}"]`, dlg());
  const groupOf = url => q(`.p2-g[data-url="${url}"]`, dlg());
  const verdict = url => q(`[data-act="verdict"][data-url="${url}"][aria-checked="true"]`, dlg());
  const pick = (url, ev) => q(`[data-act="verdict"][data-url="${url}"][data-ev="${ev}"]`, dlg()).click();
  const field = () => q('.pb-body', dlg());
  const type = text => { const t = field(); t.focus(); t.value = text; t.dispatchEvent(new Event('input', { bubbles: true })); frame(); };
  const sumOf = url => q(`[data-act="sumof"][data-url="${url}"]`, dlg()).click();
  const okBtn = () => q('.row-btns .ok', dlg());
  const reason = () => words(q('.wm-fl', dlg()));
  // leftRows are the left pane's PRs as read: name, count, the verdict picked, the note under it
  const leftRows = () => qa('.pb-pr', dlg()).map(r => [words(q('.pb-ref', r)), words(q('.pb-kinds', r)), words(q('[aria-checked="true"][data-act="verdict"]', r)), words(q('.p2-note', r))]);
  // covers is Covers as read: per PR its head, then a line per file and per draft
  const covers = () => qa('.p2-g', dlg()).map(g => [said(q('.p2-gh', g)), ...qa('.p2-f, .p2-row', g).map(x => (x.matches('.p2-f') ? `${words(x)}` : `${words(q('.p2-ln', x))} ${words(q('.p2-k, .p2-flag', x))}${x.matches('.off') ? ' (held)' : ''}`))]);
  // cutOff lists the parts of the dialog drawn past its box sideways, or cut by a box that clips them
  // and does not scroll; a text cut where no word ends, the rows wordclip fits aside
  function cutOff() {
    const m = dlg(), mb = m.getBoundingClientRect(), out = [];
    for (const el of qa('.pb-page *, .wm-hd *, .wm-ft *', m)) {
      if (!el.getClientRects().length || el.closest('.wclip')) continue;
      const r = el.getBoundingClientRect();
      if (r.width && (r.left < mb.left - 0.5 || r.right > mb.right + 0.5)) out.push(`${el.className || el.tagName} past the dialog`);
      const cs = getComputedStyle(el);
      if (/hidden|clip/.test(cs.overflowX) && !/auto|scroll/.test(cs.overflowY) && el.scrollWidth > el.clientWidth + 1) out.push(`${el.className || el.tagName} cut: ${words(el).slice(0, 40)}`);
    }
    return out;
  }

  async function shot(spec) {
    const [scene, ...more] = spec.split(',');
    await until(() => window.READY, 30000, 'the app is ready');
    const was = CB.ws.askSpace;
    CB.ws.askSpace = p => (p === PUBLISH.SPACE ? MARK : was(p));
    await open(scene);
    for (const m of more) {
      if (m === 'preview') { q(`[data-act="preview"][data-url="${TWO.E}"]`, dlg()).click(); await settled(); }
      if (m.startsWith('scroll=')) q('.p2-cov', dlg()).scrollTop = +m.slice(7);
    }
  }

  // section runs a part of the cases: one that throws (a part of the dialog missing) fails as such,
  // and the next part runs all the same
  async function section(name, run) {
    try { await run(); } catch (err) { check(`${name}: runs through`, String((err && err.message) || err), 'no error'); }
  }

  async function inner() {
    await until(() => window.READY, 30000, 'the app is ready');
    const was = CB.ws.askSpace;
    CB.ws.askSpace = p => (p === PUBLISH.SPACE ? MARK : was(p));
    CB.inventory.refresh();
    const { E, M, K, API_SUM } = TWO, two = W >= 900;

    await section('blocked', async () => {
      // ---- blocked: one outdated draft still in, jobs#377 moved on GitHub (the mockup's b, d)
      await open('blocked');
      const m = dlg(), mb = box(m);
      check('the header as it was: what posts, as whom, the foot with its reason', [words(q('.wm-hd h2', m)), words(q('.wm-sub', m)), qa('.wm-ft button', m).map(b => words(b).replace(/(Esc|⌘↵)$/, '')), okBtn().disabled, reason()],
        ['Submit 4 comments to GitHub', '4 comments on 1 PR', ['Cancel', 'Submit to GitHub'], true, '1 outdated draft first: move or drop it']);
      check(two ? 'two panes at XL: 880 wide, the left 348' : 'one column at L under 900px: 640 wide (or the room), the left the width of the body',
        [mb.w, box(q('.p2-left', m)).w === (two ? 348 : box(q('.pb-page', m)).w)], [two ? 880 : Math.min(640, W - 48), true]);
      check(two ? 'Covers stands beside the left, a hair between' : 'Covers comes under the summary, in today\'s order',
        two ? box(q('.p2-right', m)).l >= box(q('.p2-left', m)).r : box(q('.p2-right', m)).t >= box(q('.p2-left', m)).b, true);
      check('each PR on the left: its name, what goes, its verdict, why it is held back', leftRows(),
        [['api#412', '4 comments · 1 blocking', 'Request changes', ''], ['jobs#377', '3 drafts held', 'Comment', 'Held back: it moved on GitHub']]);
      check('the verdict is three buttons, one picked; a moved PR\'s tick is off, saying why',
        [qa(`[data-act="verdict"][data-url="${E}"]`, m).map(b => words(b)), q('.pb-tick', rowOf(M)).disabled, /head moved/.test(q('.pb-tick', rowOf(M)).title)], [['Comment', 'Approve', 'Request changes'], true, true]);
      check('the summary is a field, the reviewer\'s words in it, the PRs\' names picking whose it holds', [said(q('.p2-sumhd', m)), field().value, field().tagName, qa('[role="tab"][aria-selected="true"]', m).map(words)],
        ['Summary api#412 ✓ jobs#377', API_SUM, 'TEXTAREA', ['api#412 ✓']]);
      check('Covers counts what goes of every draft', said(q('.p2-right .wm-lbl', m)), 'Covers 4 of 8 drafts go · 3 files');
      check('Covers: every draft by PR then file, the outdated one flagged on its own row, the moved PR held with why and Update', covers(), [
        ['api#412 Retry restore dispatch on a lost jobs 4 comments Preview', 'internal/dispatch/restore/retry.go', '128 blocking', '171 point', 'internal/dispatch/restore/retry_test.go', '64 nit',
          'internal/scheduler/queue/lease.go', '212 outdated', '240 point'],
        ['jobs#377 Report a lost restore job to api 3 drafts held Its head moved on GitHub since this space took it (a41c9e2, now 7be03d5) Update jobs#377 to latest',
          'internal/jobs/restore/report.go', '41 nit (held)', 'internal/jobs/restore/runner.go', '88 point (held)', '143 question (held)']]);
      check('a draft\'s first words, its kind\'s prefix left out; the outdated one says why, with Show in Comments',
        [words(q('[data-id="e1"] .p2-w', m)).startsWith('The retry loop never backs off'), words(q('[data-id="e4"] .p2-w', m)), words(q('[data-id="e4"] .pb-link', m))],
        [true, 'Its lines changed in a push: move or drop it first', 'Show in Comments']);
      check('nothing is drawn past the dialog or cut but where a word ends', cutOff(), []);
      if (!two) {
        check('under 900px the body scrolls as one, Covers with it', [getComputedStyle(q('.form', m)).overflowY, getComputedStyle(q('.p2-cov', m)).overflowY], ['auto', 'visible']);
      }

    });

    // the overflow the mockup's notes found in today's dialog at 640 (read from its CSS there): a PR
    // that moved squeezed its reason out of its row and cut Preview. Its reason is whole now, on its
    // row and over its drafts, on as many lines as it takes, and every button whole in the dialog.
    if (W <= 640) await section('overflow at 640', async () => {
      await open('blocked');
      const mb = dlg().getBoundingClientRect(), whole = el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= mb.right + 0.5 && el.getBoundingClientRect().left >= mb.left - 0.5;
      const why = qa('.p2-held > span, .p2-note, .pb-why', dlg()).filter(el => /moved/.test(el.textContent));
      const cut = qa('.pb-page button', dlg()).filter(b => b.getClientRects().length && !whole(b)).map(b => words(b));
      check('at 640 the moved PR says why, whole, and no button is cut', [why.length > 0, why.filter(el => !whole(el)).map(el => words(el)), cut], [true, [], []]);
    });

    // Show in Comments leaves the dialog for the draft's row in Comments, where Move, Rewrite and Drop are
    if (W === 1280) await section('show in comments', async () => {
      await open('blocked');
      q('[data-id="e4"] .pb-link', dlg()).click();
      await until(() => !dlg() && CB.commentsPane.selected() === 'e4', 5000, 'Comments shows the outdated draft');
      check('Show in Comments closes the dialog and opens the outdated draft in Comments', [!!dlg(), CB.panes.active('right') || CB.panes.active(CB.dock && CB.dock.slotOf ? CB.dock.slotOf('comments') : 'right'), CB.commentsPane.selected()], [false, 'comments', 'e4']);
    });

    await section('ready', async () => {
      // ---- ready: the outdated draft dropped, jobs#377 up to date (the mockup's br, bp)
      await open('ready');
      check('ready: Submit on, both PRs going, both summaries written', [words(q('.wm-hd h2', dlg())), okBtn().disabled, leftRows().map(r => r[1]), qa('[role="tab"]', dlg()).map(words), said(q('.p2-right .wm-lbl', dlg()))],
        ['Submit 7 comments to GitHub', false, ['4 comments · 1 blocking', '3 comments'], ['api#412 ✓', 'jobs#377 ✓'], 'Covers 7 comments in 5 files']);
      sumOf(M);
      check('a PR\'s name shows its summary in the field', [field().value, field().getAttribute('aria-label')], ['Two questions and a nit; nothing that holds it.', "The words of jobs#377's review"]);
      sumOf(E);
      // leftAt is where the left's parts stand in the dialog: the field takes what height there is
      const leftAt = () => { const d0 = dlg().getBoundingClientRect(); return qa('.p2-left > :not(.pb-body)', dlg()).filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect()).map(b => [Math.round(b.left - d0.left), Math.round(b.top - d0.top), Math.round(b.width)]); };
      const leftWas = leftAt(), dlgWas = box(dlg());
      q(`[data-act="preview"][data-url="${E}"]`, dlg()).click();
      await settled();
      check('Preview opens in Covers, in place of the PR\'s rows: exactly what posts, its summary last',
        [words(q(`[data-act="preview"][data-url="${E}"]`, dlg())), qa('.pb-pv-file', groupOf(E)).map(words), words(q('.pb-pv-body', groupOf(E))), qa('.p2-row', groupOf(E)).length],
        ['Hide preview', ['internal/dispatch/restore/retry.go:128', 'internal/dispatch/restore/retry.go:171', 'internal/dispatch/restore/retry_test.go:64', 'internal/scheduler/queue/lease.go:240'], API_SUM, 0]);
      check(two ? 'the left does not move in the dialog as a preview opens' : 'the left does not move in the dialog as a preview opens, under it', leftAt(), leftWas);
      if (two) check('the dialog keeps its place: Covers takes the preview', [box(dlg()).l, box(dlg()).w], [dlgWas.l, dlgWas.w]);
    });

    if (W === 1280) await section('tab', async () => {
      // ---- Tab: the left, the right, then the foot; a verdict and the summary's names one stop each,
      // Covers one stop, its rows none
      await open('ready');
      const stops = qa('a[href], button, textarea, input, select, [tabindex]', dlg()).filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
      const name = el => (el.matches('.wm-x') ? 'close' : el.matches('.pb-tick') ? `tick ${words(q('.pb-ref', el.closest('.pb-pr')))}` : el.matches('.pb-ref') ? `link ${words(el)}`
        : el.matches('[data-act="verdict"]') ? `verdict ${words(el)}` : el.matches('[role="tab"]') ? `summary of ${words(el)}` : el.matches('.pb-body') ? 'summary'
          : el.matches('.p2-cov') ? 'Covers' : el.matches('[data-act="preview"]') ? `${words(el)} ${words(q('.pb-ref', el.closest('.p2-g')))}` : el.matches('.pb-page') ? 'page' : words(el).replace(/(Esc|⌘↵)$/, ''));
      check('Tab reads the left, then the right, then the foot', stops.map(name),
        ['tick api#412', 'link api#412', 'verdict Request changes', 'tick jobs#377', 'link jobs#377', 'verdict Comment', 'summary of api#412 ✓', 'summary', 'Covers', 'Preview api#412', 'Preview jobs#377', 'Cancel', 'Submit to GitHub']);
      // the arrows move along a verdict's three, picking as they go
      const rc = verdict(E);
      rc.focus();
      rc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      frame();
      check('→ on a verdict picks the next (round to the first), the focus with it', [words(verdict(E)), document.activeElement === verdict(E), words(q('.wm-sub', dlg()))], ['Comment', true, '7 comments on 2 PRs']);
      verdict(E).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      frame();
      check('← picks the one before', [words(verdict(E)), document.activeElement === verdict(E)], ['Request changes', true]);
    });

    if (W === 1280) await section('empty summary', async () => {
      // ---- the owner's ask: an empty summary posts no body. Clearing the reviewer's words sticks
      // over a Cancel; Request changes without a summary keeps Submit off, naming the PR
      await open('ready');
      sumOf(E);
      type('The retry path needs');
      field().setSelectionRange(4, 4);
      type(field().value);
      check('typing keeps the field and its caret (the field is never drawn again)', [document.activeElement === field(), field().selectionStart], [true, 4]);
      type('');
      sumOf(M);
      type('   ');
      check('cleared, a PR\'s name loses its ✓', qa('[role="tab"]', dlg()).map(words), ['api#412', 'jobs#377']);
      CB.reviewFlow.closePublish(PUBLISH.SPACE);
      await until(() => !dlg(), 5000, 'Cancel closes it');
      await CB.reviewFlow.openPublish(PUBLISH.SPACE);
      await until(() => !!dlg() && !q('.pb-notes .ld-spin', dlg()), 10000, 'it opens again');
      await settled();
      check('opened again, the summaries cleared stay cleared: the reviewer\'s words do not come back', [qa('[role="tab"]', dlg()).map(words), field().value], [['api#412', 'jobs#377'], '']);
      check('Request changes without a summary keeps Submit off, naming the PR; its row says why', [okBtn().disabled, reason(), leftRows()[0][3]],
        [true, 'Request changes needs a summary on GitHub: write one for api#412', 'Request changes needs a summary on GitHub']);
      pick(E, 'comment');
      pick(M, 'approve');
      frame();
      q(`[data-act="preview"][data-url="${E}"]`, dlg()).click();
      await settled();
      check('Comment and Approve with no summary go: Submit on; the preview says no summary posts', [okBtn().disabled, reason(), words(q('.pb-pv-h', groupOf(E))), !!q('.pb-pv-body', groupOf(E))],
        [false, 'Posts to GitHub as you, not to an agent', 'Comment on api#412 · 4 inline comments · no summary', false]);
      // a review with nothing in it: nothing ticked, a bare Comment
      pick(M, 'comment');
      q('.pb-tick', rowOf(E)).click();
      q('.pb-tick', rowOf(M)).click();
      frame();
      check('nothing ticked and no summary: Submit off, saying there is nothing to post on the PRs', [okBtn().disabled, reason()],
        [true, 'Nothing to post on api#412, jobs#377: tick a draft, pick Approve or write a summary']);
      q('.pb-tick', rowOf(E)).click();
      q('.pb-tick', rowOf(M)).click();
      pick(M, 'approve');
      frame();
      dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await until(() => !!lastPost('/api/reviews/github'), 5000, 'Submit posts');
      const sent = lastPost('/api/reviews/github');
      check('the post: the drafts, and each review with an empty body, nothing filled in', sent && [sent.ids, sent.reviews],
        [['e1', 'e2', 'e3', 'e5', 'm3', 'm1', 'm2'], [{ url: E, event: 'comment', body: '' }, { url: M, event: 'approve', body: '' }]]);
      await until(() => !!dlg() && /done|failed/.test(dlg().dataset.state || ''), 10000, 'the post ends');
      CB.reviewFlow.closePublish(PUBLISH.SPACE);
      if (dlg()) dlg().querySelector('.row-btns .ok').click();
      await until(() => !dlg(), 5000, 'the post\'s view closes');
    });

    await section('refused', async () => {
      // ---- refused (w127j): with every PR held back by GitHub, Submit's why names them and GitHub's
      // words, not an empty list ("Nothing to post on : …")
      const D412 = 'the diff of acme/api#412 could not be read from GitHub: gh: Not Found (HTTP 404)';
      await open('refused');
      check('w127j: its one PR\'s diff refused by GitHub: Submit off, its why the refusal, which names the PR; its row says the same',
        [okBtn().disabled, reason(), leftRows()[0][3]], [true, `Nothing to post: ${D412}`, `Held back: ${D412}`]);
      await open('refusedbare');
      check('w127j: refused in words that do not name the PR: the why names it',
        [okBtn().disabled, reason()], [true, 'Nothing to post: api#412: not a GitHub pull request link']);
      await open('refusedtwo');
      check('w127j: two PRs, both held back: Submit off, its why naming both, each row saying why',
        [okBtn().disabled, reason(), leftRows().map(r => r[3])],
        [true, 'Nothing to post: api#412, jobs#377 are held back: each one\'s note says why', [`Held back: ${D412}`, 'Held back: acme/jobs#377 is closed: only an open pull request takes a review']]);
    });

    await section('long', async () => {
      // ---- long: 3 PRs, 20 drafts (the mockup's c): Covers alone scrolls
      await open('long');
      const L = dlg(), cov = q('.p2-cov', L);
      check('long: each PR on the left, what goes, its verdict', leftRows(),
        [['api#412', '9 comments · 1 blocking', 'Request changes', ''], ['jobs#377', '7 comments · 1 blocking', 'Comment', ''], ['store#58', '4 comments', 'Approve', '']]);
      check('long: Covers counts 20 in 11 files, a row each', [said(q('.p2-right .wm-lbl', L)), qa('.p2-row', L).length], ['Covers 20 comments in 11 files', 20]);
      if (two) {
        const maxH = Math.min(680, Math.round(innerHeight * 0.92 - 48));
        check('Covers scrolls by itself; the dialog holds its height, its body and the left do not scroll',
          [cov.scrollHeight > cov.clientHeight + 20, box(L).h <= maxH + 1, q('.pb-page', L).scrollHeight <= q('.pb-page', L).clientHeight + 1, q('.form', L).scrollHeight <= q('.form', L).clientHeight + 1],
          [true, true, true, true]);
        const leftAt = qa('.p2-left > *', L).map(box), at = box(L);
        cov.scrollTop = 260;
        await sleep(30);
        frame();
        const head = qa('.p2-gh', L).find(h => { const r = h.getBoundingClientRect(), c = cov.getBoundingClientRect(); return r.top >= c.top - 1 && r.top <= c.top + 2; });
        check('scrolled, the left and the dialog stay put, the PR scrolled into keeps its head at the top', [qa('.p2-left > *', L).map(box), box(L), !!head], [leftAt, at, true]);
        pick(M, 'approve');
        frame();
        check('a redraw keeps Covers where it was scrolled', cov.scrollTop, 260);
      } else {
        check('under 900px the body scrolls as one: the form scrolls, Covers grows with its rows', [q('.form', L).scrollHeight > q('.form', L).clientHeight, cov.scrollHeight <= cov.clientHeight + 1], [true, true]);
      }
      check('long: nothing is drawn past the dialog or cut but where a word ends', cutOff(), []);
    });
  }

  // outer runs the page again in a frame of each size of RUNS and gathers what each wrote
  async function framed() {
    for (const [w, h] of RUNS) {
      const f = document.createElement('iframe');
      f.style.cssText = `position:fixed;left:0;top:0;border:0;width:${w}px;height:${h}px;z-index:9999`;
      const got = new Promise(done => {
        const on = e => { if (e.source === f.contentWindow && e.data && e.data.stOut) { removeEventListener('message', on); done(e.data.stOut); } };
        addEventListener('message', on);
        setTimeout(() => done({ cases: [], error: `the ${w} x ${h} frame wrote nothing in 90s` }), 90000);
      });
      f.src = location.href.split('#')[0] + `#${w}x${h}`;
      document.body.appendChild(f);
      const r = await got;
      OUT.cases.push(...r.cases);
      if (r.error) OUT.error = [OUT.error, `${w} x ${h}: ${r.error}`].filter(Boolean).join('\n');
      f.remove();
    }
  }

  addEventListener('DOMContentLoaded', async () => {
    const spec = (/shot=([^&]+)/.exec(location.hash) || [])[1];
    if (spec) { await shot(decodeURIComponent(spec)); return; }
    try {
      if (outer) await framed(); else await inner();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    if (location.hash) window.parent.postMessage({ stOut: OUT }, '*');
    else document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
