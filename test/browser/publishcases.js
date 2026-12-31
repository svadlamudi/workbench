'use strict';
// publishcases.js: the browser test of Publish (FR04), outdated drafts (FX02) and Re-review (FR05),
// run in publish.html (run.mjs). An outdated draft makes the header's primary Move 1 draft, which moves
// it to the suggested line; then Submit review, at the foot of the drafts pane (and the header's
// primary), opens the Submit dialog in place: a row per PR with its verdict and kinds, the summary, a
// preview of exactly what posts; Submit to GitHub (⌘↵) posts what it shows as a job, the dialog its
// view (round 4): its line, then how it went, Try again for a PR refused. Once published, the Rounds pane shows each thread with
// what the author did; Verify checks one, and the primary approves the PRs whose threads are done. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const { SPACE, API, WEB } = PUBLISH;
  const primary = () => CB.shell.primary.current(SPACE);
  const lastPost = path => { const p = POSTS.filter(x => x[0] === path).pop(); return p ? p[1] : null; };
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY);
      const was = CB.ws.askSpace;
      CB.ws.askSpace = p => (p === SPACE ? MARK : was(p));
      await CB.reviews.load(SPACE);
      CB.inventory.refresh();
      await until(() => !!CB.inventory.get(SPACE) && !!primary());

      CB.panes.show('comments');
      await until(() => qa('.cm-move .btn').length === 3);
      check('an outdated draft offers Move to new line k, Rewrite and Drop', [words(q('.cm-move-note')), qa('.cm-move .btn').map(words)],
        ['your draft was on the old line 42', ['Move to new line 5', 'Rewrite', 'Drop']]);
      {
        // Drop (CONTRACT section 9): an undo with no question; its Undo writes the draft again where it was
        const undoWas = notifyutil.LIFE.undo, o1 = { ...REVIEW.comments.find(c => c.id === 'o1') };
        notifyutil.LIFE.undo = 60000;
        const dropPill = () => qa('#toast > .nb:not(.mo-ghost)').find(t => t.textContent.includes('Draft dropped'));
        qa('.cm-move .btn').find(b => words(b) === 'Drop').click();
        await until(() => !!dropPill() && !!dropPill().querySelector('.nb-undo') && !qa('.cm-move .btn').length, 3000);
        check('Drop asks nothing: the draft goes at once, with Undo', [!!q('.modal'), lastPost('/api/reviews/comments/delete'), REVIEW.comments.some(c => c.id === 'o1')], [false, { workspace: SPACE, id: 'o1' }, false]);
        dropPill().querySelector('.nb-undo').click();
        await until(() => qa('.cm-move .btn').length === 3, 5000);
        check('its Undo writes the draft again where it was, with its words', lastPost('/api/reviews/comments'),
          { workspace: SPACE, file: o1.file, side: 'new', start: 42, end: 42, anchor: 'x', body: o1.body });
        notifyutil.LIFE.undo = undoWas;
      }
      let pr = primary();
      check('an outdated draft still in makes the primary Move 1 draft', pr && [pr.id, pr.label, pr.consequence],
        ['move-drafts', 'Move 1 draft', 'Moves 1 outdated draft to the suggested lines on the new code; nothing posts']);
      await until(() => !!q('.cm-pane .cm-submit-btn'));
      check('while an outdated draft is in, Submit review is off, its reason its tooltip and a line beside it',
        [q('.cm-pane .cm-submit-btn').disabled, q('.cm-pane .cm-submit-btn').title, words(q('.cm-pane .cm-submit-why'))],
        [true, '1 outdated draft first: move or drop it', '1 outdated draft first: move or drop it']);
      check('off, it is the same box at half strength', [getComputedStyle(q('.cm-pane .cm-submit-btn')).opacity, getComputedStyle(q('.cm-pane .cm-submit-btn')).backgroundColor], ['0.5', 'rgb(42, 42, 42)']);
      {
        // r21: docked at 640 (the pane at 2560) the button is the foot's width, as the Changes pane's foot
        // draws its own; maximized it keeps its own width at the left
        const fit = async (w, max) => {
          CB.panes.maximize('right', max);
          // the pane itself at w (the window here is 1280): its foot reads the pane's own width
          Object.assign(q('.cm-pane').style, w ? { width: w + 'px', maxWidth: 'none', flex: 'none' } : { width: '', maxWidth: '', flex: '' });
          await until(() => { dispatchEvent(new Event('resize')); const r = q('.cm-pane').getBoundingClientRect(); return max ? q('.cm-pane').dataset.tier === 'wide' : Math.abs(r.width - w) <= 2; }, 3000);
          const f = q('.cm-pane .cm-submit'), b = q('.cm-pane .cm-submit-btn'), cs = getComputedStyle(f), inner = f.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          return [Math.abs(b.getBoundingClientRect().width - inner) <= 1, Math.round(b.getBoundingClientRect().left - f.getBoundingClientRect().left - parseFloat(cs.paddingLeft))];
        };
        const docked = await fit(640, false), maxed = await fit(0, true);
        check('r21: docked at 640 the foot\'s button is the foot\'s width; maximized it keeps its width, at the left', [docked, maxed], [[true, 0], [false, 0]]);
        CB.panes.maximize('right', false);
        dispatchEvent(new Event('resize'));
      }
      await pr.run();
      check('Move anchors it on the suggested line', lastPost('/api/reviews/comments/move'), { workspace: SPACE, id: 'o1', line: 5 });
      await until(() => primary() && primary().id === 'publish');
      pr = primary();
      check('then the primary is Submit to GitHub, by the name the pane\'s foot and the dialog use (r20fable-7)', pr && [pr.id, pr.label], ['publish', 'Submit 4 to GitHub…']);

      // r16: Submit review is a dialog over where you are, from a primary at the foot of the drafts pane
      const dlg = () => q('.modal.pb-dialog');
      const foot = () => q('.cm-pane .cm-submit-btn');
      await until(() => !!foot() && !foot().disabled);
      check('the drafts pane ends in Submit review, naming what goes', [words(foot()).replace(/⌘↵$/, ''), foot().disabled], ['Submit 4 to GitHub…', false]);
      {
        const cs = getComputedStyle(foot()), b = foot().getBoundingClientRect(), f = q('.cm-pane .cm-submit').getBoundingClientRect();
        check('it reads as a button: a filled neutral box, not orange, at the foot\'s left (or its width in a narrow pane)',
          [cs.backgroundColor, cs.borderTopColor, cs.borderTopWidth, cs.color, Math.round(b.height), cs.borderTopLeftRadius, Math.round(b.left - f.left) <= 11],
          ['rgb(42, 42, 42)', 'rgb(58, 58, 58)', '1px', 'rgb(240, 240, 240)', 28, '6px', true]);
      }
      const paneWas = [CB.panes.active('right'), CB.panes.maximized('right')];
      foot().click();
      await until(() => !!dlg() && !q('.pb-notes .ld-spin'));
      check('it opens the Submit dialog in place: the panes stay as they were', [!!dlg(), CB.panes.active('right'), CB.panes.maximized('right')], [true, ...paneWas]);
      check('the dialog names what posts and as whom, by the same name as the button that opened it', [words(dlg().querySelector('.wm-hd h2')), words(dlg().querySelector('.wm-sub'))], ['Submit 4 comments to GitHub', '4 comments on 2 PRs']);
      // w127a: a blocking draft starts api#308 at Request changes, which GitHub takes only with a
      // summary: Submit is off, its foot saying so, until one is written
      check('its footer: Cancel with esc, Submit to GitHub with ⌘↵, off while Request changes has no summary, saying so',
        [[...dlg().querySelectorAll('.wm-ft button')].map(b => [words(b), b.dataset.key || '']), words(dlg().querySelector('.wm-fl'))],
        [[['Cancel', 'Esc'], ['Submit to GitHub', '⌘↵']], 'Request changes needs a summary on GitHub: write one for api#308']);
      const verdictOf = url => q(`.pb-pr[data-url="${url}"] [data-act="verdict"][aria-checked="true"]`);
      check('a row per PR with its verdict and its comments (w127a: counted, kinds in its title)', qa('.pb-pr').map(r => [words(r.querySelector('.pb-ref')), verdictOf(r.dataset.url).dataset.ev, words(r.querySelector('.pb-kinds')), r.querySelector('.pb-kinds').title]),
        [['api#308', 'request_changes', '3 comments · 1 blocking', '1 blocking · 2 points'], ['web#44', 'comment', '1 comment', '1 question']]);
      check("the reviewer's suggested summary is where it starts", [words(dlg().querySelector('[role="tab"][aria-selected="true"]')), q('.pb-body').value], ['web#44 ✓', 'Copy reads well.']);
      q(`.pb-pr[data-url="${WEB}"] .pb-tick`).click();
      check('the title counts what goes: a PR held back leaves its comments out', words(dlg().querySelector('.wm-hd h2')), 'Submit 3 comments to GitHub');
      q(`.pb-pr[data-url="${WEB}"] .pb-tick`).click();
      check('and back in', words(dlg().querySelector('.wm-hd h2')), 'Submit 4 comments to GitHub');
      check('there is no publish page, and no second primary in the header to post', [qa('.pb-head, .pb-back, .pb-foot').length, (primary() || {}).id], [0, 'publish']);

      const pickVerdict = (url, ev) => q(`.pb-pr[data-url="${url}"] [data-act="verdict"][data-ev="${ev}"]`).click();
      const tall = () => dlg().getBoundingClientRect().height, shortH = tall();
      CB.motion.reduced(false);
      pickVerdict(API, 'comment');
      check('a verdict changed eases to its tint (reduced motion off)', verdictOf(API).getAnimations().length > 0, true);
      CB.motion.reduced(null);
      pickVerdict(API, 'request_changes');
      q(`[data-act="preview"][data-url="${API}"]`).click();
      await sleep(400);
      check('the dialog grows as a preview opens', tall() > shortH + 20, true);
      q(`[data-act="sumof"][data-url="${API}"]`).click();
      const t = q('.pb-body');
      t.value = 'One blocker.';
      t.dispatchEvent(new Event('input', { bubbles: true }));
      check('the verdict shows its colour', verdictOf(API).className, 'pb-verdict bad');
      check('the summary shows what you wrote, and Submit is on', [words(dlg().querySelector('[role="tab"][aria-selected="true"]')), q('.pb-body').value, dlg().querySelector('.wm-ft .ok').disabled, words(dlg().querySelector('.wm-fl'))],
        ['api#308 ✓', 'One blocker.', false, 'Posts to GitHub as you, not to an agent']);
      check('the preview is exactly what posts', [words(q('.pb-pv-h')), qa('.pb-pv-file').map(words)],
        ['Request changes on api#308 · 2 inline comments · 1 folded into the body', ['pkg/x.go:5', 'pkg/x.go:12']]);
      const pvb = q('.pb-pv-body');
      check('its body is rendered as GitHub shows it, as comment words are: bold, code and a quote, no Markdown marks',
        [words(pvb.querySelector('p')), words(pvb.querySelector('strong')), words(pvb.querySelector('li code')), words(pvb.querySelector('blockquote')), /\*\*|`|^>/m.test(pvb.textContent), !!pvb.querySelector('.cm-words.cm-md')],
        ['One blocker.', "On lines outside this pull request's diff:", 'README.md:1', 'Say what full means.', false, true]);
      // W69-3: an inline comment's words are rendered too, and a long one is held to about six lines
      const pvLine = id => q(`.pb-pv-line[data-id="${id}"]`), pvc = id => pvLine(id).querySelector('.pb-pv-c'), more = id => pvLine(id).querySelector('.pb-pv-more');
      const lh = parseFloat(getComputedStyle(pvc('o1')).lineHeight);
      check('each inline comment is rendered as GitHub shows it: code and headings, no Markdown marks',
        [words(pvc('o1').querySelector('p code')), pvc('o1').querySelectorAll('h4').length, /`|####/.test(pvc('o1').textContent), !!pvc('o1').querySelector('.cm-words.cm-md'), words(pvc('d1'))],
        ['reason', 4, false, true, 'Disagreeing reasons merge to unknown']);
      check('the file names its comment above the words, so every comment starts at one edge',
        [new Set(qa('.pb-pv-c').map(c => Math.round(c.getBoundingClientRect().left))).size, pvLine('o1').querySelector('.pb-pv-file').getBoundingClientRect().bottom <= pvc('o1').getBoundingClientRect().top + 1], [1, true]);
      check('a long one is held to about six lines with Show all; a short one shows whole with none',
        [Math.round(pvc('o1').clientHeight / lh), pvc('o1').scrollHeight > pvc('o1').clientHeight, more('o1').hidden, words(more('o1')), more('d1').hidden], [6, true, false, 'Show all', true]);
      more('o1').click();
      check('Show all opens it whole, and Show less holds it again', [pvc('o1').scrollHeight <= pvc('o1').clientHeight + 1, words(more('o1'))], [true, 'Show less']);
      more('o1').click();
      check('held again', [Math.round(pvc('o1').clientHeight / lh), words(more('o1'))], [6, 'Show all']);

      dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !dlg());
      check('Esc closes it, asking nothing and posting nothing', [!!q('.modal'), POSTS.some(x => x[0] === '/api/reviews/github')], [false, false]);
      await primary().run();
      await until(() => !!dlg() && !q('.pb-notes .ld-spin'));
      check('the header\'s primary opens the same dialog, the summary typed kept', [!!dlg(), words(dlg().querySelector('[role="tab"][aria-selected="true"]')), q('.pb-body').value], [true, 'api#308 ✓', 'One blocker.']);
      check('each PR\'s name picks its own summary', qa('[data-act="sumof"]').map(words), ['api#308 ✓', 'web#44 ✓']);

      // round 4: the post is a job and the dialog its view, the line while it posts; a PR GitHub
      // refuses ends it failed, what went and what did not, with Try again
      GH_FAIL.add(WEB);
      let release;
      GH_HOLD = new Promise(r => { release = r; });
      dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await until(() => !!dlg() && !!dlg().querySelector('.jb-line'));
      const first = lastPost('/api/reviews/github');
      check('⌘↵ submits the drafts and a review per PR, as a job', first && [first.job, first.ids, first.reviews],
        [true, ['d2', 'o1', 'd1', 'd3'], [{ url: API, event: 'request_changes', body: 'One blocker.' }, { url: WEB, event: 'comment', body: 'Copy reads well.' }]]);
      const btns = () => qa('.pb-dialog .row-btns button').map(words);
      check('while it posts the dialog is its job: the line, that it keeps going, Run in background alone and focused',
        [/Posting reviews to GitHub/.test(words(dlg().querySelector('.jb-line'))), words(dlg().querySelector('.jb-keep')), btns(), document.activeElement === dlg().querySelector('.row-btns .ok'), !!dlg().querySelector('.pb-prs')],
        [true, 'Usually a minute or so. It keeps going if you leave.', ['Run in background'], true, false]);
      release();
      GH_HOLD = null;
      await until(() => !!dlg() && dlg().dataset.state === 'failed');
      check('a PR refused ends it failed in the dialog: what went and what did not, each PR a part, Close and Try again',
        [words(dlg().querySelector('.jb-end .jb-t')), qa('.pb-dialog .jb-part').map(x => [x.dataset.state, words(x.querySelector('.jb-name')), words(x.querySelector('.jb-words'))]), btns()],
        ['Not all posted: 1 of 2 posted · web#44: the pull request is locked', [['done', 'api#308', 'changes requested'], ['failed', 'web#44', 'the pull request is locked']], ['Close', 'Try again']]);
      GH_FAIL.clear();
      // Try again takes no click for its first 500 ms
      await until(() => { const b = dlg() && dlg().querySelector('.row-btns [data-act="retry"]'); if (b) b.click(); return !!dlg() && dlg().dataset.state !== 'failed'; });
      await until(() => !!dlg() && dlg().dataset.state === 'done');
      check('Try again asks the server to post again what did not go; it ends done in the dialog, with Done',
        [POSTS.filter(x => /\/api\/activity\/[^/]+\/retry$/.test(x[0])).length, words(dlg().querySelector('.jb-end .jb-t')), btns(), POSTS.filter(x => x[0] === '/api/reviews/github').length],
        [1, 'Posted reviews on web#44', ['Done'], 1]);
      dlg().querySelector('.row-btns .ok').click();
      await until(() => !dlg());
      const toasts = qa('#toast > .nb:not(.mo-ghost)').filter(x => /Posted|Reviewed/.test(words(x)));
      check('Done closes it; watched to its end, it raises no toast; the pane and the editor stay put',
        [!!dlg(), toasts.length, CB.panes.active('right'), CB.panes.maximized('right')], [false, 0, ...paneWas]);
      for (const c of REVIEW.comments) if (c.status !== 'resolved') { c.status = 'resolved'; c.github = c.file.startsWith('web') ? WEB : API; }

      for (const c of REVIEW.comments) { c.status = 'resolved'; c.github = c.file.startsWith('web') ? WEB : API; }
      // published, with a draft left out of it (a nit starts left out): a quiet offer to publish it, never an ask
      const threads = RE.threads;
      RE.threads = [];
      REVIEW.comments.push({ id: 'k1', file: 'web-44/app.ts', side: 'new', start: 9, end: 9, anchor: 'x', body: 'nit: name', status: 'draft', round: 0, out: true, severity: 'nit', created: new Date().toISOString(), updated: new Date().toISOString() });
      await CB.reviews.load(SPACE);
      await CB.reviewFlow.readRereview(SPACE, { force: true });
      CB.inventory.refresh();
      const hchip = () => q('#wsheadLine1 .sc');
      await until(() => primary() && primary().id === 'publish-kept' && hchip() && !!hchip().querySelector('.cseg'));
      const kst = CB.inventory.get(SPACE).step;
      settleDraws();
      check('a published review with a draft left out waits on the author and offers to publish it', [kst.word, kst.actor, kst.count, (primary() || {}).id, (primary() || {}).label], ['Watching', 'others', 0, 'publish-kept', 'Submit 1 left out…']);
      check('the review\'s step is Submit in the header, the name the chip, the foot and the dialog use', [CB.inventory.get(SPACE).reviewStage, words(q('#wshead .wh-step'))], ['publish', 'Submit']);
      check('the header chip carries it as a quiet segment', hchip() && [hchip().dataset.chip, words(hchip().querySelector('.cseg')), hchip().querySelector('.cseg').className], ['watch', 'Submit 1 left out…', 'cseg q']);
      const ghPosts = () => POSTS.filter(x => x[0] === '/api/reviews/github').length, ghWere = ghPosts();
      hchip().querySelector('.cseg').click();
      await until(() => !!q('.modal.pb-dialog'));
      check('it puts the draft back in and opens the Submit dialog; nothing posts', [lastPost('/api/reviews/comments/update'), !!q('.modal.pb-dialog'), ghPosts() - ghWere],
        [{ workspace: SPACE, id: 'k1', out: false }, true, 0]);
      CB.reviewFlow.closePublish(SPACE);
      await until(() => primary() && primary().id === 'publish');
      const dst = CB.inventory.get(SPACE);
      check('a draft written after publishing is yours to publish, in the header chip', [dst.reviewStage, dst.step.word, dst.step.actor, primary().label, words(hchip().querySelector('.cseg')), hchip().querySelector('.cseg').className],
        ['rereview', 'Review', 'you', 'Submit 1 to GitHub…', 'Submit 1 to GitHub…', 'cseg go']);
      REVIEW.comments.pop();
      RE.threads = threads;
      await CB.reviews.load(SPACE);
      await CB.reviewFlow.readRereview(SPACE, { force: true });
      await until(() => primary() && primary().id === 'approve-gh');
      pr = primary();
      check('the approve primary names the PRs whose threads are done', pr && [pr.id, pr.label], ['approve-gh', 'Approve api on GitHub · posts an approval']);
      CB.panes.show('rounds');
      await until(() => !!q('.rd-rb'));
      q('.rd-rb').click();
      await until(() => qa('.rd-ans').length === 2);
      const reads = () => [CALLS.filter(c => c.startsWith('GET /api/reviews/rereview?')).length, CALLS.filter(c => c === 'GET /api/prs/reviews?fresh=1').length];
      const readsWere = reads();
      CB.rounds.refresh();
      await until(() => reads()[0] > readsWere[0] && reads()[1] > readsWere[1]);
      check('the re-review has one Refresh, the slot head\'s, that reads GitHub again', [reads()[0] > readsWere[0], reads()[1] > readsWere[1], qa('.pa.rd [data-act="reload"], .pa.rd .rr-refresh').length], [true, true, 0]);
      const rr = CALLS.filter(c => c.startsWith('GET /api/reviews/rereview?'));
      check('and has the server read the PRs\' heads again, past those it keeps', rr.slice(readsWere[0]).every(c => /fresh=1/.test(c)), true);
      check('the review heads with the push', words(q('.rd-rb .rd-rh .m')).split(' · ')[0], 'alex pushed');
      q('.pa-drill [data-pa-dv="changes"]').click();
      await until(() => qa('.pa-drill .rd-dsec a.tp-link').length > 0);
      check('the change since your review is in the Changes chip, each pushed PR opening on GitHub beside', qa('.pa-drill .rd-dsec .tp-h a.tp-link').map(a => [words(a), a.getAttribute('href')]),
        [['On GitHub', `${API}/files/${'a'.repeat(40)}..${'c'.repeat(40)}`]]);
      q('.pa-drill [data-pa-dv="comments"]').click();
      await until(() => qa('.rd-ans').length === 2);
      check('each comment beside what the author did', qa('.rd-ans').map(r => [words(r.querySelector('.pa-tag')), words(r.querySelector('.rd-said')), words(r.querySelector('.tp-ev'))]),
        [['api#308 · blocking', 'alex: merge keeps the account-side reason', 'resolved by author'], ['web#44', 'alex: Yes, holding', 'answered']]);
      q('.rd-ans[data-id="d3"] [data-rd="verify"]').click();
      await until(() => primary() && /web/.test(primary().label));
      check('Verify keeps your check', lastPost('/api/reviews/comments/checked'), { workspace: SPACE, id: 'd3', checked: true });
      check('then both PRs can be approved', primary().label, 'Approve api + web on GitHub · posts an approval');
      const approvals = () => POSTS.filter(x => x[0] === '/api/reviews/github').length, before = approvals();
      // r18i: approving on GitHub asks first, the PRs listed, the keyboard on Cancel; round 4: in a
      // dialog of its own, which then shows the approval as a job
      const asked = () => q('.modal.rf-post');
      const askBtns = () => qa('.modal.rf-post .row-btns button').map(words);
      let run = primary().run();
      await until(() => !!asked());
      check('Approve asks first: the PRs, that the authors are notified, the keyboard on Cancel',
        [words(asked().querySelector('h2')), asked().querySelector('.rf-post-q').textContent, words(asked().querySelector('.row-btns .ok')), document.activeElement === asked().querySelector('.row-btns .cancel'), approvals() - before],
        ['Approve 2 PRs on GitHub?', '1. api #308, Report full mailboxes\n2. web #44, Show full mailboxes\n\nPosts an approval as you; their authors are notified.', 'Approve 2', true, 0]);
      asked().querySelector('.row-btns .cancel').click();
      await until(() => !asked());
      await run;
      check('Cancel approves nothing', [approvals() - before, primary().id], [0, 'approve-gh']);
      run = primary().run();
      await until(() => !!asked());
      asked().querySelector('.row-btns .ok').click();
      await until(() => !!asked() && !!asked().querySelector('.rs-out.warn'));
      check('a PR the space has not caught up with is never approved, nor updated on its own: the question stays, saying so, with Close',
        [approvals() - before, lastPost('/api/askspaces'), askBtns(), qa('.modal.rf-post .row-btns .ok').map(b => [b.disabled, b.title])], [0, null, ['Close', 'Approve 2'], [[true, 'Nothing is left to approve']]]);
      asked().querySelector('.row-btns .cancel').click();
      await until(() => !asked());
      await run;
      MARK.prs[0].head = 'c'.repeat(40);
      const paneBefore = CB.panes.active('right');
      run = primary().run();
      await until(() => !!asked());
      asked().querySelector('.row-btns .ok').click();
      await until(() => !!asked() && asked().dataset.state === 'done', 30000);
      await run;
      const approved = lastPost('/api/reviews/github');
      check('approving posts an approval per PR and no drafts, as a job', approved && [approved.ids, approved.reviews, approved.job],
        [[], [{ url: API, event: 'approve', body: '' }, { url: WEB, event: 'approve', body: '' }], true]);
      check('the question becomes the approval: ✓ what went, Open PRs and Done; nothing moves by itself',
        [words(asked().querySelector('h2')), words(asked().querySelector('.jb-end .jb-t')), askBtns(), CB.panes.active('right')],
        ['Approve on GitHub · PROJ-12', 'Approved api#308, web#44', ['Open PRs', 'Done'], paneBefore]);
      // brought back from the bell with the keyboard on a control of the page: it takes it, on Done
      const postJob = asked().dataset.job;
      asked().querySelector('.row-btns [data-act="done"]').click();
      await until(() => !asked());
      const away = [...document.querySelectorAll('button')].find(x => !x.closest('.modal') && x.getClientRects().length && !x.disabled);
      away.focus();
      const wasAway = document.activeElement === away;
      CB.activity.open(postJob);
      await until(() => !!asked() && asked().dataset.job === postJob);
      check('the approval brought back from the bell, the keyboard elsewhere on the page: Done focused, beside Open PRs',
        [wasAway, askBtns(), document.activeElement === asked().querySelector('.row-btns .ok')], [true, ['Open PRs', 'Done'], true]);
      asked().querySelector('.row-btns [data-act="open"]').click();
      await until(() => !asked() && CB.inventory.get(SPACE).reviewStage === 'approve' && !!q('.ap-page'), 30000);
      check('Open PRs: the header and the page follow the approval just posted, not the board\'s next read', [CB.inventory.get(SPACE).reviewStage, CB.panes.active('right'), words(q('.ap-page h2')), (primary() || {}).id || ''],
        ['approve', 'prs', 'Approved · PROJ-12', 'review-cleanup']);
      // D38: your approval is the review's end state: Done, a green Approved chip, Clean up… in its quiet segment
      const chip = () => q('#wsheadLine1 .sc');
      await until(() => chip() && chip().dataset.chip === 'done');
      const st = CB.inventory.get(SPACE).step;
      check('an approved review space is Done, not an ask of you', [st.word, st.tone, st.actor, st.count, st.next], ['Done', 'done', 'none', 0, 'Approved: clean up when ready']);
      check('its chip is the green Approved with a quiet Clean up…', chip() && [chip().dataset.chip, chip().dataset.tone, words(chip().querySelector('.cw')), words(chip().querySelector('.cseg')), chip().querySelector('.cseg').className],
        ['done', 'done', 'Approved', 'Clean up…', 'cseg q']);
      check('the approved page says where Clean up is', /Clean up is in the header now/.test(words(q('.ap-page'))), true);
      chip().querySelector('.cseg').click();
      await until(() => !!q('#asCleanHead'));
      check('Clean up… opens the review space\'s clean-up dialog, removing nothing yet', [words(q('#asCleanHead')), POSTS.filter(x => x[0] === '/api/askspaces/remove').every(x => x[1].dryRun === true)], ['Clean up review-proj-12', true]);
      const cleanBox = () => q('#asCleanHead').closest('.modal, dialog, .as-clean');
      await until(() => !cleanBox().querySelector('.ok').disabled);
      check('with nothing at work it is one sentence and one button, the Force tick off (w127d)', [words(cleanBox().querySelector('.dn-hint')), cleanBox().querySelectorAll('.dn-hint').length, words(cleanBox().querySelector('.ok')), cleanBox().querySelector('.as-force').disabled],
        ['Removes this review space from your machine. Your clones under ~/code and their branches stay.', 1, 'Clean up', true]);
      check('w133c: the clean-up\'s sentence shows its tooltip in the app popover', await tipEach('.dn-hint'), [true, []]);
      cleanBox().querySelector('.cancel').click();
      await until(() => !q('#asCleanHead'));
      // a3-59: a session that only waits for you is named once and ends without a Force tick
      window.REMOVE_PLAN = { path: SPACE, sessions: ['review-proj-12-1'], atWork: 'review-proj-12-1 is waiting for you: needs input', waiting: true, trees: [], belongings: [] };
      CB.askSpace.cleanUp(SPACE);
      await until(() => !!q('#asCleanHead') && !cleanBox().querySelector('.ok').disabled);
      check('a waiting session is said once, the Force tick off, and Clean up is on', [[...cleanBox().querySelectorAll('.as-plan-line')].map(words), cleanBox().querySelector('.as-force').disabled, cleanBox().querySelector('.ok').disabled],
        [['Ends its session review-proj-12-1, which waits for you.'], true, false]);
      cleanBox().querySelector('.cancel').click();
      await until(() => !q('#asCleanHead'));
      window.REMOVE_PLAN = { path: SPACE, sessions: ['review-proj-12-1'], atWork: 'claude in review-proj-12-1 is busy', trees: [], belongings: [] };
      CB.askSpace.cleanUp(SPACE);
      await until(() => !!q('#asCleanHead') && /At work/.test(words(cleanBox().querySelector('.as-plan'))));
      check('a session at work keeps the Force tick, and Clean up waits for it', [cleanBox().querySelector('.as-force-row').classList.contains('hidden'), words(cleanBox().querySelector('.as-force-text')), cleanBox().querySelector('.ok').disabled],
        [false, 'Force: end review-proj-12-1 at work', true]);
      cleanBox().querySelector('.cancel').click();
      await until(() => !q('#asCleanHead'));
      window.REMOVE_PLAN = null;
      // M-28: a clean up that did not go offers Clean up again…, which opens the same dry run, removing nothing on the click
      WATCHED.spaces = { [SPACE]: { paused: false, blocked: 'api-308 has uncommitted changes', forceable: true, states: {} } };
      await CB.reviewFlow.read({ force: true });
      await until(() => !!q('.ap-page [data-act="clean"]'));
      const removes = () => CALLS.filter(c => c === 'POST /api/askspaces/cleanup').length + POSTS.filter(x => x[0] === '/api/askspaces/remove' && !x[1].dryRun).length, removesWere = removes();
      check('M-28: the page offers Clean up again…', words(q('.ap-page [data-act="clean"]')), 'Clean up again…');
      q('.ap-page [data-act="clean"]').click();
      await until(() => !!q('#asCleanHead'));
      check('M-28: Clean up again… opens the clean-up dialog\'s dry run and removes nothing yet', [words(q('#asCleanHead')), removes() - removesWere], ['Clean up review-proj-12', 0]);
      cleanBox().querySelector('.cancel').click();
      await until(() => !q('#asCleanHead'));
      check('M-28: Cancel removes nothing', removes() - removesWere, 0);
      {
        // w127e: Pause keeps its place on the approved page, its state as its label, off while there is nothing to pause
        const pause = () => q('.ap-page [data-act="pause"]'), posted = POSTS.length;
        WATCHED.spaces = { [SPACE]: { paused: true, states: {} } };
        await CB.reviewFlow.read({ force: true });
        await until(() => !!pause() && words(pause()) === 'Paused');
        check('w127e: paused, the page keeps Pause, off, reading Paused and saying where Resume is', [words(pause()), pause().disabled, pause().title], ['Paused', true, 'Watching is paused: Resume watching is in the header']);
        pause().click();
        await sleep(100);
        check('w127e: a click on it posts nothing', POSTS.length - posted, 0);
        WATCHED.spaces = { [SPACE]: { paused: false, states: { [API.toLowerCase()]: 'MERGED', [WEB.toLowerCase()]: 'CLOSED' } } };
        await CB.reviewFlow.read({ force: true });
        await until(() => !!pause() && words(pause()) === 'Not watching');
        check('w127e: every PR merged or closed, Pause reads Not watching, off, saying why', [words(q('.ap-page h2')).startsWith('Merged'), words(pause()), pause().disabled, pause().title],
          [true, 'Not watching', true, 'All its PRs merged or closed: nothing is watched']);
        WATCHED.spaces = {};
        await CB.reviewFlow.read({ force: true });
        await until(() => !!pause() && words(pause()) === 'Pause watching');
      }
      // a push after the approval reopens it to Re-review
      WATCHED.spaces = { [SPACE]: { paused: false, pushed: { [WEB]: 'd'.repeat(40) }, states: {}, checked: new Date(Date.now() + 60000).toISOString() } };
      await CB.reviewFlow.read({ force: true });
      await until(() => CB.inventory.get(SPACE).reviewStage === 'rereview');
      const back = CB.inventory.get(SPACE);
      check('a push after the approval reopens it to Re-review', [back.reviewStage, back.step.word, back.step.actor, !!back.review.approved], ['rereview', 'Review', 'you', false]);
      // approved, then a new draft: Publish, never Done
      WATCHED.spaces = {};
      await CB.reviewFlow.read({ force: true });
      await until(() => CB.inventory.get(SPACE).step.word === 'Done');
      REVIEW.comments.push({ id: 'n1', file: 'api-308/pkg/x.go', side: 'new', start: 3, end: 3, anchor: 'x', body: 'One more thing', status: 'draft', round: 0, created: new Date().toISOString(), updated: new Date().toISOString() });
      await CB.reviews.load(SPACE);
      CB.inventory.refresh();
      await until(() => primary() && primary().id === 'publish');
      const nd = CB.inventory.get(SPACE);
      check('approved earlier + a new draft is Publish, not Done', [nd.reviewStage, nd.step.word, nd.step.actor, nd.step.primary, !!nd.review.approved, words(chip().querySelector('.cseg'))], ['rereview', 'Review', 'you', 'publish', false, 'Submit 1 to GitHub…']);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
