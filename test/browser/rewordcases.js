'use strict';
// rewordcases.js: the browser tests of Reword… (web/review.js), run in reword.html (run.mjs): a
// draft's card in a review tab offers it, a sent one's and a card outside a tab do not; its popover
// (the presets, a box to say how, the keyboard on the first preset, Esc giving it back to the
// button); a preset sent as its instruction, a job of the activity store (bg-work round 8), the card
// showing it running from its record with Cancel, which takes the keyboard, and the words proposed
// opening in the edit box, the record forgotten; Cancel stopping the job; a failure on the card, "Not
// reworded" and why, with Try again (the job's Retry) and Dismiss, no toast; a refusal a failure's
// pill; a rewording started in another tab, or before a reload, drawn on its card from its record;
// words proposed while the card did not show kept on it with Accept, Edit and Discard, Accept saving
// them, and a draft edited meanwhile not taking them; the words typed sent with Enter; and Reword
// Reviewer Drafts…: the agents' drafts listed and ticked, In my voice picked, each a job kept on its
// card, Accept all one request held on the bar (Undo keeps the proposals), Discard all stopping those
// running.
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
  // an action off reads "label (off)": what the state rules out keeps its place (w127e)
  const said = b => `${words(b)}${b.disabled ? ' (off)' : ''}`;
  const acts = id => $$('.cb-cm-head .cb-cm-act', card(id)).map(said);
  const press = (id, c) => $(`[data-c="${c}"]`, card(id)).click();
  const pop = () => $('.cb-rw-pop');
  const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const rewordCalls = () => CALLS.filter(c => c.path === 'reviews/comments/reword');
  const lastJob = () => JOBSRV.rec(REWORD_IDS.at(-1));
  const R = reviewutil;

  async function card_() {
    await CB.reviews.load(WS);
    drawThread();
    check('a draft\'s card in a review tab has Reword… beside Edit; it is discarded by the word the Comments pane uses (Z6-22); Resolve off', acts('r1'), ['Edit', 'Reword…', 'Discard', 'Resolve (off)']);
    check('the user\'s own draft too', acts('u1'), ['Edit', 'Reword…', 'Discard', 'Resolve (off)']);
    const sent = CB.reviews.cardOf(REVIEW.comments.find(c => c.id === 's1'), WS), outside = CB.reviews.cardOf(REVIEW.comments.find(c => c.id === 'r1'));
    check('a sent comment\'s card has Reword… and Discard off, saying why; a card outside a review tab has no Reword…', [$$('.cb-cm-act', sent).map(said), $$('.cb-cm-act', sent).filter(b => b.disabled).map(b => b.title), $$('.cb-cm-act', outside).map(said)],
      [['Edit', 'Reword… (off)', 'Discard (off)', 'Resolve'], ['Sent with round 1: only a draft not yet sent can be reworded', 'Sent with round 1: Resolve it instead'], ['Edit', 'Discard', 'Resolve (off)']]);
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
    check('a preset goes at a click as a job: the workspace, the draft, its instruction and its label', sent, { workspace: WS, id: 'r1', instruction: R.REWORD_PRESETS[0].instruction, label: 'Shorter', job: true });
    await until(() => !!$('.cb-rw-running', card('r1')));
    check('the card shows it running from its record, with Cancel', [!pop(), words($('.cb-rw-running', card('r1'))), CB.activity.of({ name: 'review.reword' }).map(r => [r.state, r.place.ref])],
      [true, 'Rewording · Shorter… Cancel', [['running', WS + '#r1']]]);
    await until(() => document.activeElement && document.activeElement.dataset.c === 'reword-cancel');
    check('Cancel takes the keyboard', document.activeElement.dataset.c, 'reword-cancel');
    RELEASE('This retries forever: cap it.');
    await until(() => EDITED.length === 1);
    check('the words proposed open in the card\'s edit box, labelled', EDITED[0], { id: 'r1', proposed: { text: 'This retries forever: cap it.', label: 'Shorter' } });
    await until(() => !lastJob());
    check('and nothing is kept or saved: its record is forgotten', [!!$('.cb-rw', card('r1')), CALLS.some(c => c.path === 'reviews/comments/update'), !!lastJob()], [false, false, false]);
  }

  async function cancelAndFail() {
    REWORDS.push('wait');
    press('r2', 'reword');
    await until(() => !!pop());
    $('.cb-rw-preset[data-p="softer"]', pop()).click();
    await until(() => !!$('.cb-rw-running', card('r2')));
    const job = REWORD_IDS.at(-1);
    press('r2', 'reword-cancel');
    await until(() => !$('.cb-rw', card('r2')));
    await until(() => !JOBSRV.rec(job));
    check('Cancel stops the job, forgets its record and leaves the card as it was', [STOPS, !!$('.cb-rw', card('r2')), EDITED.length], [[job], false, 1]);
    WAITING.length = 0;

    REWORDS.push({ fail: 'claude failed: API Error: 529 overloaded' });
    press('r2', 'reword');
    await until(() => !!pop());
    const popBox = pop().getBoundingClientRect(), cardBox = card('r2').getBoundingClientRect();
    check('Z7-05: the popover opens clear of the card, so the words it rewords stay readable',
      popBox.top >= cardBox.bottom - 0.5 || popBox.bottom <= cardBox.top + 0.5, true);
    $('.cb-rw-preset[data-p="direct"]', pop()).click();
    const fails = () => NOTES.filter(n => n.kind === 'fail'); // CB.notify.fail's pills (notifystub.js)
    await until(() => !!$('.cb-rw-failed', card('r2')));
    const failed = REWORD_IDS.at(-1);
    check('a failure shows on the card from its record: Not reworded and why, in sentence case, Claude named as Claude, with Try again and Dismiss; no toast',
      [words($('.cb-rw-head', card('r2'))), words($('.cb-rw-note', card('r2'))), fails().length],
      ['Not reworded · More direct Try again Dismiss', 'Claude failed: API Error: 529 overloaded', 0]);
    await until(() => JOBSRV.rec(failed).seen, 3000, false);
    check('its end, watched on the card, is seen: no pill for it', JOBSRV.rec(failed).seen, true);
    const starts = rewordCalls().length;
    REWORDS.push({ fail: 'claude ended without an answer' });
    press('r2', 'reword-retry');
    await until(() => words($('.cb-rw-note', card('r2'))) === 'Claude ended without an answer');
    check('Try again is the job\'s Retry: the same record, no new start, its new reason on the card',
      [CALLS.filter(c => c.path === 'retry').map(c => c.body.id), rewordCalls().length - starts, words($('.cb-rw-head', card('r2')))], [[failed], 0, 'Not reworded · More direct Try again Dismiss']);
    press('r2', 'reword-discard');
    await until(() => !$('.cb-rw', card('r2')));
    await until(() => !JOBSRV.rec(failed));
    check('Dismiss leaves the card as it was and forgets the record', [!!$('.cb-rw', card('r2')), !!JOBSRV.rec(failed)], [false, false]);

    // the job ends, and the list is read, before its start is answered: the end stands
    REWORDS.push({ fail: 'claude ended without an answer', early: true });
    press('r2', 'reword');
    await until(() => !!pop());
    $('.cb-rw-preset[data-p="softer"]', pop()).click();
    await until(() => !!$('.cb-rw-failed', card('r2')));
    check('a rewording that ends before its start is answered shows how it ended, not running',
      [words($('.cb-rw-head', card('r2'))), words($('.cb-rw-note', card('r2')))], ['Not reworded · Softer Try again Dismiss', 'Claude ended without an answer']);
    press('r2', 'reword-discard');
    await until(() => !$('.cb-rw', card('r2')));

    REWORDS.push({ status: 409, error: 'the comment is no longer a draft' });
    press('r2', 'reword');
    await until(() => !!pop());
    $('.cb-rw-preset[data-p="direct"]', pop()).click();
    await until(() => fails().length === 1);
    check('a start the server refuses is a failure\'s pill, nothing on the card', [fails()[0].text, fails()[0].also, !!$('.cb-rw', card('r2'))],
      ['Not reworded: the comment is no longer a draft', 'More direct', false]);
  }

  // a rewording is its record: one started in another tab, or before a reload, shows on its card
  async function elsewhere() {
    const res = JOBSRV.start({ workspace: WS, id: 'r2', label: 'Softer' }, { name: 'review.reword', key: 'ABC-12', text: 'Rewording a draft on x.go:30', place: { view: 'comment', ref: WS + '#r2' }, join: WS + '#r2', stop: true });
    const id = (await res.json()).job.id;
    REWORD_IDS.push(id);
    JOBSRV.rec(id).also = 'Softer';
    await CB.activity.refresh();
    await until(() => !!$('.cb-rw-running', card('r2')));
    check('a rewording started elsewhere shows running on its card, from its record', words($('.cb-rw-running', card('r2'))), 'Rewording · Softer… Cancel');
    JOBSRV.end(id, { text: 'Reworded a draft on x.go:30', also: 'Softer', result: { workspace: WS, id: 'r2', label: 'Softer', from: REVIEW.comments.find(c => c.id === 'r2').body, text: 'The name could be clearer.' } });
    await CB.activity.refresh();
    await until(() => !!$('.cb-rw-ready', card('r2')));
    check('and its proposal is kept on the card, not opened: Accept, Edit, Discard', [words($('.cb-rw-ready .cb-rw-head', card('r2'))), EDITED.length], ['Reworded · Softer Accept Edit Discard', 1]);
    press('r2', 'reword-discard');
    await until(() => !$('.cb-rw', card('r2')));
  }

  // a rewording's end counts as watched only with its card in front: not under Board or Home, not
  // scrolled away. Each failure out of sight is followed by one in sight, which is seen; the first,
  // which would have been marked before it, is not (fable-loading's audit of bgw2)
  async function unwatched() {
    const fail = async id => {
      const res = JOBSRV.start({ workspace: WS, id, label: 'Softer' }, { name: 'review.reword', key: 'ABC-12', text: 'Rewording a draft', place: { view: 'comment', ref: WS + '#' + id }, join: WS + '#' + id, stop: true });
      const rid = (await res.json()).job.id;
      REWORD_IDS.push(rid);
      await CB.activity.refresh();
      await until(() => !!$('.cb-rw-running', card(id)));
      return rid;
    };
    const end = async (rid, id) => {
      JOBSRV.end(rid, { state: 'failed', text: 'Not reworded: claude failed', also: 'Softer' });
      await CB.activity.refresh();
      await until(() => !!$('.cb-rw-failed', card(id)));
    };
    const dismiss = async id => { press(id, 'reword-discard'); await until(() => !$('.cb-rw', card(id))); };

    // Board (or Home) over the editor: CB.rp.place() is 'board'
    const hidden = await fail('r2'), control = await fail('r1');
    CB.rp = { place: () => 'board' };
    await end(hidden, 'r2');
    delete CB.rp;
    await end(control, 'r1');
    await until(() => JOBSRV.rec(control).seen, 3000, false);
    check('a failure that ends under Board or Home is not seen, so its pill stays; one in front is', [JOBSRV.rec(hidden).seen, JOBSRV.rec(control).seen], [false, true]);
    await dismiss('r2');
    await dismiss('r1');

    // its card scrolled out of the thread's scroller, another in view
    const thread = $('#thread'), was = thread.getAttribute('style');
    const away = await fail('r2'), shown = await fail('u1');
    thread.style.cssText = `position: static; overflow: auto; height: ${card('u1').offsetHeight}px`;
    thread.scrollTop = card('u1').offsetTop - thread.offsetTop;
    await until(() => thread.scrollTop > 0 && card('u1').getBoundingClientRect().top >= thread.getBoundingClientRect().top - 1, 3000, false);
    await end(away, 'r2');
    await end(shown, 'u1');
    await until(() => JOBSRV.rec(shown).seen, 3000, false);
    check('a failure on a card scrolled out of view is not seen; one on the card in view is', [thread.scrollTop > 0, JOBSRV.rec(away).seen, JOBSRV.rec(shown).seen], [true, false, true]);
    thread.setAttribute('style', was);
    await dismiss('r2');
    await dismiss('u1');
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
    await until(() => WAITING.length === 1);
    SHOWN.delete('u1');
    drawThread();
    RELEASE('Why `retryAll` here?');
    await sleep(100);
    SHOWN.add('u1');
    drawThread();
    await until(() => !!$('.cb-rw-ready', card('u1')));
    check('words proposed while the card did not show wait on it: Accept, Edit, Discard', [words($('.cb-rw-ready .cb-rw-head', card('u1'))), words($('.cb-rw-ready .cb-cm-body', card('u1')))],
      ['Reworded · “name the function” Accept Edit Discard', 'Why `retryAll` here?']);
    press('u1', 'reword-accept');
    await until(() => !$('.cb-rw', card('u1')));
    const upd = CALLS.filter(c => c.path === 'reviews/comments/update').at(-1);
    await until(() => !lastJob());
    check('Accept saves them as the comment\'s words and forgets the record', [upd && upd.body, words($('.cb-cm-body', card('u1'))), !!lastJob()], [{ workspace: WS, id: 'u1', body: 'Why `retryAll` here?' }, 'Why `retryAll` here?', false]);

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
    await until(() => !!$('.cb-rw-ready', card('u1')));
    check('a draft edited since: Accept off, saying why, and a note', [acts('u1').length, $$('.cb-rw-head .cb-cm-act', card('u1')).map(said), $('.cb-rw-head [data-c="reword-accept"]', card('u1')).title, words($('.cb-rw-note', card('u1')))],
      [4, ['Accept (off)', 'Edit', 'Discard'], 'The comment changed since it was reworded: Edit to compare', 'The comment changed since it was reworded: Edit to compare, or Discard.']);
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
    { // W119f: a draft's file:line too long for its row keeps its file's name and line and gives up its folders
      // ("…/board/reviewadd.go:41", not "internal/asks…"), whole in its tooltip, at the dialog's width in a
      // 1440px window and at a 412px phone's (396px, the dialog edge to edge); its file put back, it is whole.
      // The draft's own file is changed, as the dialog draws its rows again when a reword's job moves
      const c = CB.reviews.state(WS).comments.find(x => x.id === 'r1'), file = c.file, widthWas = m.style.width, form = $('.form', m);
      const fname = () => { const i = $('.rw-row input[value="r1"]', m); return i && i.closest('.rw-row').querySelector('.rs-fname'); };
      const text = fname().textContent, line = text.slice(file.length);
      const LONG = 'internal/askspace/reviewadd/handlers/deep/nested/package/for/the/review/board/reviewadd.go';
      const look = async (w, put) => {
        m.style.width = w;
        if (put != null) { c.file = put; CB.emit('reword', { workspace: WS }); }
        await until(() => !!fname() && wordclip.settled(m), 4000, 'the draft\'s file:line fitted');
        const el = fname(), r = document.createRange();
        r.selectNodeContents(el);
        const shown = el.textContent;
        return [el.getBoundingClientRect().right <= form.getBoundingClientRect().right + 0.5, shown.length < (LONG + line).length && /^(internal\/)?…\/(.+\/)?reviewadd\.go:/.test(shown) && shown.endsWith(line),
          el.title, r.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5, el.dataset.wclip || '', WORDCUT.mid(el)];
      };
      const at = { 1440: await look('', LONG) };
      at[412] = await look('396px', null);
      const back = await look('', file);
      m.style.width = widthWas;
      check('W119f: a draft\'s file:line too long for its row keeps its file name and line, its folders given up, whole in its tooltip, inside the dialog at 1440 and at 412; its file put back, it is whole',
        [at, back[2], back[4], fname().textContent === text], [{ 1440: [true, true, LONG + line, true, 'path', []], 412: [true, true, LONG + line, true, 'path', []] }, '', '', true]);
    }
    { // W120b: a draft's file whose name alone is wider than its row (o-home's deep fixture, at a 380px and a
      // 412px phone: the dialog 364px and 396px) cuts that name where a token ends and keeps its ":line"
      // ("…/invoice_rows_writer_test_…:2-3", not "…/invoice_rows_writer_test_helpe…"); its words keep their first
      // word, or 12ch, never squeezed to a sliver ("F.")
      const c = CB.reviews.state(WS).comments.find(x => x.id === 'r1'), file = c.file, widthWas = m.style.width;
      const row = () => { const i = $('.rw-row input[value="r1"]', m); return i && i.closest('.rw-row'); };
      const line = row().querySelector('.rs-fname').textContent.slice(file.length);
      const DEEP = 'api/internal/export/streaming/writers/invoices/invoice_rows_writer_test_helpers.go', NAME = 'invoice_rows_writer_test_helpers.go';
      const heads = ['invoice_rows_writer_test_helpers', 'invoice_rows_writer_test_', 'invoice_rows_writer_', 'invoice_rows_', 'invoice_'];
      const ok = new Set([NAME + line, ...heads.map(h => `${h}…${line}`)]);
      c.file = DEEP;
      CB.emit('reword', { workspace: WS });
      const look = async w => {
        m.style.width = w;
        await until(() => !!row() && wordclip.settled(m), 4000, 'the deep file fitted');
        const el = row().querySelector('.rs-fname'), wd = row().querySelector('.rg-words'), shown = el.textContent, r = document.createRange();
        r.selectNodeContents(el);
        const t = wd.firstChild, first = /\S+/.exec(t.data), fr = document.createRange();
        fr.setStart(t, first.index); fr.setEnd(t, first.index + first[0].length);
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
        probe.textContent = '0';
        wd.append(probe);
        const ch = probe.getBoundingClientRect().width;
        probe.remove();
        const least = Math.min(12 * ch, fr.getBoundingClientRect().width);
        return [shown.startsWith('…/') && ok.has(shown.slice(shown.lastIndexOf('/') + 1)) ? 'name cut at a token end, its line kept' : shown, el.title,
          r.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5, wd.getBoundingClientRect().width >= least - 0.5];
      };
      const at = { 380: await look('364px'), 412: await look('396px') };
      c.file = file;
      CB.emit('reword', { workspace: WS });
      m.style.width = widthWas;
      await until(() => !!row() && wordclip.settled(m), 4000, 'the draft put back');
      const want = [`name cut at a token end, its line kept`, DEEP + line, true, true];
      check('W120b: a draft\'s file whose name alone is too wide cuts that name where a token ends, its ":line" kept, whole in its tooltip; its words keep their first word or 12ch, at 380 and 412',
        at, { 380: want, 412: want });
    }
    { // W121a: a draft's words too long for their row are cut where a word ends ("Flush the rows…", not "Flush the ro…"
      // nor "Name …"), whole in the row's tooltip, keeping their first word or 12ch, at a 412px and a 380px phone
      // (o-home's dlgpaths drafts: a deep file and their words)
      const DEEP = 'api/internal/export/streaming/writers/invoices/invoice_rows_writer_test_helpers.go';
      const BODY = { r1: 'Flush the rows every thousand lines rather than at the end.', r2: 'Name the rows writer after what it writes.' };
      const cs = CB.reviews.state(WS).comments, was = Object.keys(BODY).map(id => { const c = cs.find(x => x.id === id); return [c, c.file, c.body]; }), widthWas = m.style.width;
      for (const [c] of was) { c.file = DEEP; c.body = BODY[c.id]; }
      CB.emit('reword', { workspace: WS });
      const rowOf = id => { const i = $(`.rw-row input[value="${id}"]`, m); return i && i.closest('.rw-row'); };
      const look = async w => {
        m.style.width = w;
        await until(() => Object.keys(BODY).every(rowOf) && wordclip.settled(m), 4000, 'the drafts\' words fitted');
        return Object.keys(BODY).map(id => {
          const row = rowOf(id), wd = row.querySelector('.rg-words'), shown = WORDCUT.shown(wd);
          return [wd.classList.contains('wclip'), !!shown && /\w…$/.test(shown), WORDCUT.mid(row), row.title === BODY[id]];
        });
      };
      const at = { 412: await look('396px'), 380: await look('364px') };
      for (const [c, file, body] of was) { c.file = file; c.body = body; }
      CB.emit('reword', { workspace: WS });
      m.style.width = widthWas;
      await until(() => Object.keys(BODY).every(rowOf) && wordclip.settled(m), 4000, 'the drafts put back');
      const want = [[true, true, [], true], [true, true, [], true]];
      check('W121a: a draft\'s words too long for its row are cut where a word ends, never inside one or after a space, whole in the row\'s tooltip, at 412 and 380', at, { 412: want, 380: want });
    }
    REWORDS.push({ text: 'This retries with no cap.' }, { text: 'Name it `retryAll`.' });
    const before = rewordCalls().length;
    $('[data-rw="go"]', m).click();
    await until(() => $$('.rw-st[data-st="ready"]', m).length === 2);
    check('each is a job reworded with In my voice, and kept on its card', [rewordCalls().slice(before).map(c => [c.body.id, c.body.instruction === R.REWORD_PRESETS[4].instruction, c.body.job]), $$('.rw-st', m).map(words),
      words($('.cb-rw-ready .cb-cm-body', card('r1')))], [[['r1', true, true], ['r2', true, true]], ['reworded', 'reworded'], 'This retries with no cap.']);
    check('Accept all is the action now', [$('[data-rw="accept"]', m).disabled, $('[data-rw="accept"]', m).classList.contains('primary')], [false, true]);
    $('[data-rw="accept"]', m).click();
    check('Accept all is one request held on the bar: what it says, and nothing sent yet',
      [HOLDS.length, HOLDS[0].text, HOLDS[0].done, HOLDS[0].commit, CALLS.some(c => c.path === 'reviews/comments/reword/accept')],
      [1, 'Accepting 2 reworded drafts', 'Accepted 2 reworded drafts', { method: 'POST', url: '/api/reviews/comments/reword/accept', body: { workspace: WS, ids: ['r1', 'r2'] } }, false]);
    await until(() => $$('.rw-st[data-st="accepting"]', m).length === 2);
    check('while it holds, the rows and the cards say accepting, the words proposed shown', [$$('.rw-st', m).map(words), words($('.cb-rw-accepting .cb-rw-head', card('r1'))), words($('.rs-out', m))],
      [['accepting…', 'accepting…'], 'Accepting · In my voice (plain, no AI tone)…', 'Accepting 2 reworded drafts: Undo on the bar keeps their words.']);
    HOLDS[0].undo();
    await until(() => $$('.rw-st[data-st="ready"]', m).length === 2);
    check('Undo keeps the proposals on their cards and sends nothing', [words($('.rs-out', m)), !!$('.cb-rw-ready', card('r1')), CALLS.some(c => c.path === 'reviews/comments/reword/accept')],
      ['Not accepted: the rewordings wait on their cards.', true, false]);
    $('[data-rw="accept"]', m).click();
    await HOLDS[1].go();
    await until(() => !$$('.rw-st', m).length);
    check('the keyboard stays in the dialog when Accept all turns off', [m.contains(document.activeElement), !!document.activeElement.disabled], [true, false]);
    check('Accept all saves them', [REVIEW.comments.filter(c => c.author).map(c => c.body), words($('.rs-out', m))],
      [['This retries with no cap.', 'Name it `retryAll`.'], 'Saved 2 reworded drafts.']);

    // Discard all cancels those running
    for (const id of ['r1', 'r2']) { const i = $(`.rw-row input[value="${id}"]`, m); if (!i.checked) i.click(); }
    REWORDS.push('wait', 'wait');
    $('[data-rw="go"]', m).click();
    await until(() => $$('.rw-st[data-st="running"]', m).length === 2);
    const running = REWORD_IDS.slice(-2);
    $('[data-rw="discard"]', m).focus();
    $('[data-rw="discard"]', m).click();
    await until(() => !$$('.rw-st', m).length);
    check('the keyboard stays in the dialog when Discard all turns off', [$('[data-rw="discard"]', m).disabled, m.contains(document.activeElement), !!document.activeElement.disabled], [true, true, false]);
    await until(() => running.every(id => !JOBSRV.rec(id)));
    check('Discard all stops those running and forgets them', [STOPS.slice(-2).sort(), CB.reviews.rewordCount(WS)], [running.sort(), 2]);
    WAITING.length = 0;
    key('Escape');
    await until(() => !$('.modal.rv-reword'), 3000);
    check('Esc closes it', [!!$('.modal.rv-reword'), $('#modalBack').classList.contains('hidden')], [false, true]);
  }

  // a card's Discard is the Comments pane's (Z6-22, CONTRACT section 9): no question asked, gone at
  // once, an undo whose Undo writes the draft again where it was
  async function discard() {
    await CB.reviews.load(WS);
    drawThread();
    const u1 = { ...CB.reviews.state(WS).comments.find(c => c.id === 'u1') }, asked = CONFIRMS.length, notes = NOTES.length;
    press('u1', 'discard');
    await until(() => !card('u1') && NOTES.length > notes);
    const note = NOTES[NOTES.length - 1];
    check('Discard on a card asks nothing: the draft goes at once, an undo of it',
      [CONFIRMS.length - asked, !!$('.modal'), CALLS.filter(c => c.path === 'reviews/comments/delete').map(c => c.body), !!card('u1'), note.kind, note.text],
      [0, false, [{ workspace: WS, id: 'u1' }], false, 'undo', 'Draft discarded']);
    TOAST_ACTS.filter(a => a.label === 'Undo').at(-1).run();
    await until(() => CB.reviews.state(WS).comments.some(c => c.body === u1.body));
    check('its Undo writes the draft again where it was, with its words', CALLS.filter(c => c.path === 'reviews/comments').map(c => c.body),
      [{ workspace: WS, file: u1.file, side: 'new', start: u1.start, end: u1.end, anchor: 'x', body: u1.body }]);
  }

  // a sent comment edited keeps when it went and says "edited"; editing one says the agent sees the
  // edit only in a later round (Z7-24)
  async function sentEdit() {
    const s1 = REVIEW.comments.find(c => c.id === 's1'), dims = el => $$('.cb-cm-dim', el).map(words);
    const before = dims(CB.reviews.cardOf(s1, WS)), after = CB.reviews.cardOf({ ...s1, updated: new Date().toISOString(), edited: new Date().toISOString() }, WS);
    check('an edited sent comment keeps its sent time and says edited', [dims(after), $$('.cb-cm-dim', after).at(-1).title.includes('only if it goes in a later round')], [[...before, 'edited'], true]);
    const box = CB.reviews.composer({ draft: false, text: 'x', onSave: () => {}, onCancel: () => {} });
    check('the editor of a sent comment says the agent sees the edit only in a later round', words($('.cb-cm-hint', box)).endsWith('sent: the agent sees the edit only in a later round'), true);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [card_, popover, cancelAndFail, elsewhere, unwatched, staged, bulk, discard, sentEdit]) {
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
