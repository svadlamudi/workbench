'use strict';
// rewordcases.js: the browser tests of Reword… (web/review.js), run in reword.html (run.mjs): a
// draft's card in a review tab offers it, a sent one's and a card outside a tab do not; its popover
// (the presets, a box to say how, the keyboard on the first preset, Esc giving it back to the
// button); a preset sent as its instruction, the card showing it running with Cancel, which takes the
// keyboard, and the words proposed opening in the edit box; Cancel aborting the request; a failure
// an error toast with Try again, nothing inline; words proposed while the card did not show staged on it with Accept,
// Edit and Discard, Accept saving them, and a draft edited meanwhile not taking them; the words typed
// sent with Enter; and Reword Reviewer Drafts…: the agents' drafts listed and ticked, In my voice
// picked, each run staged on its card, Accept All saving them, Discard All cancelling those running.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 4000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const words = el => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
  const card = id => $(`#thread .cb-cm[data-id="${id}"]`);
  const acts = id => $$('.cb-cm-head .cb-cm-act', card(id)).map(words);
  const press = (id, c) => $(`[data-c="${c}"]`, card(id)).click();
  const pop = () => $('.cb-rw-pop');
  const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const rewordCalls = () => CALLS.filter(c => c.path === 'reviews/comments/reword');
  const R = reviewutil;

  async function card_() {
    await CB.reviews.load(WS);
    drawThread();
    check('a draft\'s card in a review tab has Reword… beside Edit', acts('r1'), ['Edit', 'Reword…', 'Delete']);
    check('the user\'s own draft too', acts('u1'), ['Edit', 'Reword…', 'Delete']);
    const sent = CB.reviews.cardOf(REVIEW.comments.find(c => c.id === 's1'), WS), outside = CB.reviews.cardOf(REVIEW.comments.find(c => c.id === 'r1'));
    check('a sent comment\'s card has none, nor a card outside a review tab', [$$('.cb-cm-act', sent).map(words), $$('.cb-cm-act', outside).map(words)], [['Edit', 'Resolve'], ['Edit', 'Delete']]);
  }

  async function popover() {
    // the run asks for reduced motion; Z7-26 is about the motion, so this case lets it play
    CB.motion.reduced(false);
    press('r1', 'reword');
    check('Z7-26: the popover comes in as a menu does, on the motion token', !!pop() && pop().getAnimations().length > 0, true);
    await until(() => document.activeElement && document.activeElement.classList.contains('cb-rw-preset'));
    check('Reword… opens a popover: the presets, a box to say how, Cancel and Reword', [$$('.cb-rw-preset', pop()).map(words), !!$('textarea', pop()), $$('.cb-cm-foot button', pop()).map(words)],
      [['Shorter', 'Softer', 'More direct', 'As a question', 'In my voice (plain, no AI tone)'], true, ['Cancel', 'Reword']]);
    check('the keyboard on its first preset', words(document.activeElement), 'Shorter');
    key('Escape');
    check('Esc closes it, the keyboard back on Reword…', [!!pop(), words(document.activeElement)], [false, 'Reword…']);
    check('Z7-26: and it goes as a menu does: a fading copy, no popover left to find', [...document.querySelectorAll('.mo-copy')].map(e => [e.classList.contains('cb-rw-pop'), !!e.querySelector('.cb-rw-preset')]), [[false, true]]);
    CB.motion.reduced(null);

    REWORDS.push('wait');
    press('r1', 'reword');
    await until(() => !!pop());
    $('.cb-rw-preset[data-p="shorter"]', pop()).click();
    await until(() => rewordCalls().length === 1);
    const sent = rewordCalls()[0].body;
    check('a preset goes at a click: the workspace, the draft and its instruction', sent, { workspace: WS, id: 'r1', instruction: R.REWORD_PRESETS[0].instruction });
    await until(() => !!$('.cb-rw-running', card('r1')));
    check('the card shows it running, with Cancel', [!pop(), words($('.cb-rw-running', card('r1')))], [true, 'Rewording · Shorter… Cancel']);
    await until(() => document.activeElement && document.activeElement.dataset.c === 'reword-cancel');
    check('Cancel takes the keyboard', document.activeElement.dataset.c, 'reword-cancel');
    RELEASE('This retries forever: cap it.');
    await until(() => EDITED.length === 1);
    check('the words proposed open in the card\'s edit box, labelled', EDITED[0], { id: 'r1', proposed: { text: 'This retries forever: cap it.', label: 'Shorter' } });
    check('and nothing is staged or saved', [!!$('.cb-rw', card('r1')), CALLS.some(c => c.path === 'reviews/comments/update')], [false, false]);
  }

  async function cancelAndFail() {
    REWORDS.push('wait');
    press('r2', 'reword');
    await until(() => !!pop());
    $('.cb-rw-preset[data-p="softer"]', pop()).click();
    await until(() => !!$('.cb-rw-running', card('r2')));
    const call = rewordCalls().at(-1);
    press('r2', 'reword-cancel');
    await until(() => !$('.cb-rw', card('r2')));
    check('Cancel aborts the request and leaves the card as it was', [call.signal && call.signal.aborted, !!$('.cb-rw', card('r2')), EDITED.length], [true, false, 1]);
    WAITING.length = 0;

    REWORDS.push({ status: 502, error: 'the comment could not be reworded: claude failed: API Error: 529 overloaded' });
    press('r2', 'reword');
    await until(() => !!pop());
    const popBox = pop().getBoundingClientRect(), cardBox = card('r2').getBoundingClientRect();
    check('Z7-05: the popover opens clear of the card, so the words it rewords stay readable',
      popBox.top >= cardBox.bottom - 0.5 || popBox.bottom <= cardBox.top + 0.5, true);
    $('.cb-rw-preset[data-p="direct"]', pop()).click();
    await until(() => FAILS.length === 1);
    const failed = FAILS[0];
    check('Z7-06: a failure is an error toast in sentence case with Try again, and nothing inline on the card',
      [failed.m, failed.tone, failed.actions.map(a => a.label), !!$('.cb-rw', card('r2'))],
      ['The comment could not be reworded: Claude failed: API Error: 529 overloaded', 'error', ['Try again'], false]);
    const asks = () => CALLS.filter(x => x.path === 'reviews/comments/reword').map(x => x.body.instruction), before = asks().length;
    REWORDS.push({ status: 502, error: 'claude ended without an answer' });
    failed.actions[0].run();
    await until(() => FAILS.length === 2);
    check('Try again asks again with the same preset; its failure is a toast again, Claude named as Claude',
      [asks().length - before, asks()[before] === asks()[before - 1], FAILS[1].m, !!$('.cb-rw', card('r2'))], [1, true, 'Claude ended without an answer', false]);
    FAILS[1].close();
    await sleep(0);
  }

  async function staged() {
    // the card goes (its tab closed) while it runs: the words wait on it
    REWORDS.push('wait');
    press('u1', 'reword');
    await until(() => !!pop());
    const ta = $('textarea', pop()), sentBefore = rewordCalls().length;
    ta.value = 'name the function';
    ta.focus();
    key('Enter');
    await until(() => rewordCalls().length === sentBefore + 1);
    check('Enter sends the words typed', rewordCalls().at(-1).body.instruction, 'name the function');
    SHOWN.delete('u1');
    drawThread();
    RELEASE('Why `retryAll` here?');
    await sleep(100);
    SHOWN.add('u1');
    drawThread();
    check('words proposed while the card did not show wait on it: Accept, Edit, Discard', [words($('.cb-rw-ready .cb-rw-head', card('u1'))), words($('.cb-rw-ready .cb-cm-body', card('u1')))],
      ['Reworded · “name the function” Accept Edit Discard', 'Why `retryAll` here?']);
    press('u1', 'reword-accept');
    await until(() => !$('.cb-rw', card('u1')));
    const upd = CALLS.filter(c => c.path === 'reviews/comments/update').at(-1);
    check('Accept saves them as the comment\'s words', [upd && upd.body, words($('.cb-cm-body', card('u1')))], [{ workspace: WS, id: 'u1', body: 'Why `retryAll` here?' }, 'Why `retryAll` here?']);

    // a draft edited after it was reworded keeps its words: no Accept
    REWORDS.push('wait');
    press('u1', 'reword');
    await until(() => !!pop());
    $('.cb-rw-preset[data-p="question"]', pop()).click();
    await until(() => !!$('.cb-rw-running', card('u1')));
    SHOWN.delete('u1');
    await CB.reviews.update(WS, 'u1', { body: 'Edited meanwhile.' });
    RELEASE('Could this go elsewhere?');
    await sleep(100);
    SHOWN.add('u1');
    drawThread();
    check('a draft edited since: no Accept, and a note', [acts('u1').length, $$('.cb-rw-head .cb-cm-act', card('u1')).map(words), words($('.cb-rw-note', card('u1')))],
      [3, ['Edit', 'Discard'], 'The comment changed since it was reworded: Edit to compare, or Discard.']);
    press('u1', 'reword-edit');
    check('Edit opens the words proposed in the edit box', EDITED.at(-1), { id: 'u1', proposed: { text: 'Could this go elsewhere?', label: 'As a question' } });
  }

  async function bulk() {
    check('Reword Reviewer Drafts… counts the agents\' drafts', CB.reviews.rewordCount(WS), 2);
    CB.reviews.rewordDrafts(WS);
    const m = $('.modal.rv-reword');
    check('it lists the agents\' drafts, ticked, In my voice picked', [words($('.dc-title', m)), $$('.rw-row input', m).map(i => [i.value, i.checked]), $('input[name="rwPreset"]:checked', m).value, words($('[data-rw="go"]', m))],
      ['2 drafts by reviewer', [['r1', true], ['r2', true]], 'voice', 'Reword 2']);
    check('the keyboard on the preset picked', document.activeElement && document.activeElement.value, 'voice');
    REWORDS.push({ text: 'This retries with no cap.' }, { text: 'Name it `retryAll`.' });
    const before = rewordCalls().length;
    $('[data-rw="go"]', m).click();
    await until(() => $$('.rw-st[data-st="ready"]', m).length === 2);
    check('each is reworded with In my voice, and staged on its card', [rewordCalls().slice(before).map(c => [c.body.id, c.body.instruction === R.REWORD_PRESETS[4].instruction]), $$('.rw-st', m).map(words),
      words($('.cb-rw-ready .cb-cm-body', card('r1')))], [[['r1', true], ['r2', true]], ['reworded', 'reworded'], 'This retries with no cap.']);
    check('Accept All is the action now', [$('[data-rw="accept"]', m).disabled, $('[data-rw="accept"]', m).classList.contains('primary')], [false, true]);
    $('[data-rw="accept"]', m).click();
    await until(() => !$$('.rw-st', m).length);
    check('the keyboard stays in the dialog when Accept All turns off', [m.contains(document.activeElement), !!document.activeElement.disabled], [true, false]);
    check('Accept All saves them', [REVIEW.comments.filter(c => c.author).map(c => c.body), words($('.rs-out', m))],
      [['This retries with no cap.', 'Name it `retryAll`.'], 'Saved 2 reworded drafts.']);

    // Discard All cancels those running
    for (const id of ['r1', 'r2']) { const i = $(`.rw-row input[value="${id}"]`, m); if (!i.checked) i.click(); }
    REWORDS.push('wait', 'wait');
    $('[data-rw="go"]', m).click();
    await until(() => $$('.rw-st[data-st="running"]', m).length === 2);
    const running = rewordCalls().slice(-2);
    $('[data-rw="discard"]', m).focus();
    $('[data-rw="discard"]', m).click();
    await until(() => !$$('.rw-st', m).length);
    check('the keyboard stays in the dialog when Discard All turns off', [$('[data-rw="discard"]', m).disabled, m.contains(document.activeElement), !!document.activeElement.disabled], [true, true, false]);
    check('Discard All cancels those running', [running.map(c => c.signal.aborted), CB.reviews.rewordCount(WS)], [[true, true], 2]);
    WAITING.length = 0;
    key('Escape');
    await until(() => !$('.modal.rv-reword'), 3000);
    check('Esc closes it', [!!$('.modal.rv-reword'), $('#modalBack').classList.contains('hidden')], [false, true]);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [card_, popover, cancelAndFail, staged, bulk]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
