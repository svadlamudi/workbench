'use strict';
// changesfootcases.js: the browser test of the Changes pane's foot in ACME-12's own workspace under
// review (r28), on changesfoot.html (changes.html's stand-in server). The foot's words for each state
// (drafts saved, nothing to send, PRs open), off with its reason beside it while it cannot go (the
// agent on its round, a round queued), the header's Approve off with the same reason; Send round
// opening in place with its verdict picked, the panes and the editor where they were; after it goes
// the dialog closing to a toast, nothing moving, and the foot taking the next state. Then the guard:
// every way inside the workspace to approve or send a round (the foot, the header chip, ⌘K, the
// workspace's ⋯ and its Ticket rows, the docked details' button) stays in the workspace and opens
// Send round, never the Board or its Commit & open draft PRs. Last (r29): the chip, its primary, the
// foot and Send round's button say one number; a round stranded with no session, which the foot and
// the dialog start a session on, closing to a toast with Show agent. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 10000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(30); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const iso = t => new Date(t).toISOString(), now = Date.now();

  // the ticket's status and PRs the dashboard answers, and POST /api/reviews/submit's answers
  const DASH = { status: 'awaiting-review', repos: [] }, SUBMITS = [], DELIVERS = [];
  let SESSION = '';
  // SUBMIT_ANSWER, when set, is the next POST /api/reviews/submit's answer (r29)
  let SUBMIT_ANSWER = null;
  // DELIVER_ANSWER, when set, is the next POST /api/reviews/deliver's answer; UNQUEUES the rounds taken back
  let DELIVER_ANSWER = null;
  const UNQUEUES = [];
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
    if (method === 'GET' && u.pathname === '/api/dashboard') {
      const r = await inner(url, opts), data = await r.json();
      for (const t of data.tickets) Object.assign(t, DASH);
      if (SESSION) data.sessions = [...(data.sessions || []), { id: 'sid-12', agent: 'claude', ticket: 'ACME-12', state: SESSION, lastActive: iso(Date.now()), tmux: { session: 'ACME-12', kind: 'claude', role: 'ticket', ticket: 'ACME-12', claudeSession: 'sid-12' } }];
      return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && u.pathname === '/api/reviews/submit') {
      const body = JSON.parse(opts.body || '{}');
      SUBMITS.push(body.verdict);
      const a = SUBMIT_ANSWER || { ok: true, round: REVIEW.round, delivered: 'typed', session: 'ACME-12-claude' };
      SUBMIT_ANSWER = null;
      // a round queued is on the queue with its summary until it goes (Z7-02, Z7-04); behind an agent not
      // registered yet it keeps that reason, as reviews.go records it (Z7-09)
      const starting = a.queued && a.conflict && / has not registered yet$/.test(a.conflict.detail || '') ? `${a.conflict.error}: ${a.conflict.detail}` : '';
      if (a.queued && !REVIEW.rounds.some(r => r.n === a.round)) REVIEW.rounds.push(round(a.round, { summary: body.summary || '', delivered: '', deliveredAt: '', queuedAt: iso(Date.now()), lastError: starting }));
      return new Response(JSON.stringify(a), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && u.pathname === '/api/reviews/rounds/unqueue') {
      const body = JSON.parse(opts.body || '{}');
      UNQUEUES.push(+body.round || 0);
      REVIEW.rounds = REVIEW.rounds.filter(r => r.n !== +body.round);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && u.pathname === '/api/reviews/deliver' && DELIVER_ANSWER) {
      const body = JSON.parse(opts.body || '{}'), a = DELIVER_ANSWER;
      DELIVERS.push(+body.round || 0);
      DELIVER_ANSWER = null;
      return new Response(JSON.stringify({ round: +body.round || 2, ...a }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (method === 'POST' && u.pathname === '/api/reviews/deliver') {
      const body = JSON.parse(opts.body || '{}');
      DELIVERS.push(+body.round || 0);
      // the stranded round goes out on a session started for it, and leaves the queue
      for (const r of REVIEW.rounds) if (r.queuedAt) Object.assign(r, { queuedAt: '', lastError: '', delivered: 'started', deliveredAt: iso(Date.now()) });
      return new Response(JSON.stringify({ ok: true, round: +body.round || 2, delivered: 'started', session: 'ACME-12-claude' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return inner(url, opts);
  };

  const line = (id, extra) => ({ id, file: 'api/store.go', side: 'new', start: 12, end: 14, anchor: 'x', body: `comment ${id}`, status: 'submitted', round: 1, created: iso(now - 3600e3), updated: iso(now - 3600e3), ...extra });
  const DONE = { did: 'Retried on 503', evidence: [] };
  const round = (n, extra) => ({ n, verdict: 'changes', submitted: iso(now - 7200e3), summary: '', comments: [], feedback: '', delivered: 'typed', deliveredAt: iso(now - 7200e3), ...extra });
  // STATES are the review and the ticket for each state of the foot
  const STATES = {
    drafts: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1', { status: 'resolved', resolution: DONE }), line('c4', { status: 'draft', round: 0, start: 7, end: 7 })] },
    approve: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1', { status: 'resolved', resolution: DONE })] },
    prs: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1', { status: 'resolved', resolution: DONE })], repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/7', number: 7, state: 'OPEN' } }] },
    // implementing round 1: the ticket's agent is at work on it
    working: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1')], status: 'implementing', session: 'working' },
    // the agent rests on round 1 with c1 not answered: the round is answered, as the chip says (r32)
    answered: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1')] },
    queued: { rounds: [round(1, { comments: ['c1'] }), round(2, { comments: ['c2'], delivered: '', deliveredAt: '', queuedAt: iso(now - 600e3) })], comments: [line('c1', { status: 'resolved', resolution: DONE }), line('c2', { round: 2 })] },
    // one draft and an open comment of round 1 that rides along again: the round carries 2 (r29)
    again: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1'), line('c4', { status: 'draft', round: 0, start: 7, end: 7 })] },
    // as again, with a third draft left out of the round: the round carries 2 still (A2-17)
    leftout: { rounds: [round(1, { comments: ['c1'] })], comments: [line('c1'), line('c4', { status: 'draft', round: 0, start: 7, end: 7 }), line('c5', { status: 'draft', round: 0, start: 9, end: 9, out: true })] },
    // round 2 queued and stuck: no session runs ACME-12 and none can be resumed (r29)
    stranded: { rounds: [round(1, { comments: ['c1'] }), round(2, { comments: ['c2'], delivered: '', deliveredAt: '', queuedAt: iso(now - 600e3), attempts: 1, lastError: 'no-session: no conversation of ACME-12 to resume' })],
      comments: [line('c1', { status: 'resolved', resolution: DONE }), line('c2', { round: 2 })] },
  };
  async function to(name) {
    const st = STATES[name];
    Object.assign(REVIEW, { rounds: JSON.parse(JSON.stringify(st.rounds)), comments: JSON.parse(JSON.stringify(st.comments)), round: st.rounds.length + 1 });
    DASH.repos = st.repos || [];
    // the ticket's status, review summary and agent session, as the dashboard gives them: what the chip
    // reads (r32). Rounds put in place by hand are no send: the board's reads after them clear the mark
    // a newly delivered round leaves (inventory.js's sending)
    DASH.status = st.status || 'awaiting-review';
    DASH.review = { round: st.rounds.length + 1, submitted: iso(now - 7200e3), queued: st.rounds.filter(r => r.queuedAt).map(r => r.n) };
    SESSION = st.session || '';
    await CB.dash.refresh();
    await CB.reviews.load(ROUNDS.SPACE, { maxAge: 0 });
    for (let i = 0; i < 5; i++) await CB.dash.refresh();
    await sleep(60);
  }
  const foot = () => { const b = q('#cvPane .cvp-foot .cm-submit-btn'); return b ? [words(b), b.disabled, words(q('#cvPane .cvp-foot .cm-submit-why'))] : null; };
  const dlg = () => q('.modal.rv-submit');
  const verdictNow = () => ((qa('.modal.rv-submit input[name="rs-verdict"]').find(r => r.checked) || {}).value || '');
  const shut = async () => { for (const b of qa('.modal .cancel')) b.click(); await until(() => !q('.modal')); };
  const rect = s => { const el = q(s); if (!el || !el.offsetParent) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
  const layout = () => ['#center', '#sidebar', '#rpanel', '#wshead', '#cvPane'].map(rect);
  // where records where the page is: the top view over the workspace ('' for none), the workspace,
  // the Board shown, and each tab event since the last call
  let tabsSeen = [];
  const where = () => { const w = { tab: CB.shell.tabs.current() || '', ws: CB.ws.current(), board: CB.dash.visible(), events: tabsSeen }; tabsSeen = []; return w; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE), 20000);
      CB.on('tab', d => tabsSeen.push(d && d.id));
      CB.views.show('changes');

      // ---- the foot's words, state by state
      for (const [name, want] of [
        ['drafts', ['Send round 2 · 1 comment…', false, '']],
        ['approve', ['Approve & open draft PRs…', false, '']],
        ['prs', ['Submit review…', false, '']],
        ['working', ['Approve & open draft PRs…', true, 'The agent is still on round 1 · you can approve when it answers']],
        ['answered', ['Approve & open draft PRs…', false, '']],
        ['queued', ['Approve & open draft PRs…', true, 'Round 2 has not reached the agent yet · it goes when the agent is idle']],
      ]) {
        await to(name);
        await until(() => JSON.stringify(foot()) === JSON.stringify(want), 3000);
        check(`the foot, ${name}: its words, off or on, and the reason beside it`, foot(), want);
      }
      // r32: the chip's words and the foot's reason come from one state of the round
      for (const [name, want] of [['working', ['round 1 · agent working', true]], ['answered', ['round 1 answered', false]]]) {
        await to(name);
        await until(() => steputil.reviewNote(CB.inventory.get(SPACE)) === want[0], 3000);
        check(`${name}: the chip says what the foot does`, [steputil.reviewNote(CB.inventory.get(SPACE)), !!foot() && foot()[1]], want);
      }
      // a comment being written on the ticket's documents: off until it is saved or dropped, following the focus
      {
        let writing = false;
        CB.docComments.writer(k => (writing && k === 'ACME-12' ? [{ name: 'PLAN.md', focus() {} }] : []));
        await to('approve');
        const box = document.createElement('textarea');
        document.body.appendChild(box);
        writing = true;
        box.focus();
        await until(() => !!foot() && foot()[1], 3000);
        const during = foot();
        writing = false;
        box.blur();
        box.remove();
        await until(() => !!foot() && !foot()[1], 3000);
        check('a comment being written turns the foot off with why, and saving or dropping it turns it back on', [during, foot()],
          [['Approve & open draft PRs…', true, 'Save or cancel the comment being written first'], ['Approve & open draft PRs…', false, '']]);
      }
      // w132e: the foot drawn with a reason that is gone by the next frame (a comment box opened and
      // dropped in one task): the foot's observer, told of the taller foot, must not redraw it inside
      // its own delivery, where the foot shrinking resizes the list beside it, whose observers that
      // delivery has already told ("ResizeObserver loop completed with undelivered notifications")
      {
        let writing = false;
        CB.docComments.writer(k => (writing && k === 'ACME-12' ? [{ name: 'PLAN.md', focus() {} }] : []));
        await to('approve');
        const footEl = q('#cvPane .cvp-foot'), list = q('#cvPane .cv-list');
        const frame = () => new Promise(r => requestAnimationFrame(() => r()));
        for (let i = 0; i < 3; i++) await frame();
        const was = [footEl.offsetHeight, list.offsetHeight], errsWas = ERRORS.length;
        writing = true;
        CB.emit('reviews');
        await Promise.resolve();
        const drawn = foot();
        void footEl.offsetHeight;
        writing = false;
        for (let i = 0; i < 4; i++) await frame();
        check('w132e a reason drawn and gone before the next frame: the foot shows it, then settles back without a ResizeObserver loop, the foot and the list their heights again',
          [drawn, ERRORS.slice(errsWas).filter(e => /ResizeObserver loop/.test(e)), foot(), [footEl.offsetHeight, list.offsetHeight]],
          [['Approve & open draft PRs…', true, 'Save or cancel the comment being written first'], [], ['Approve & open draft PRs…', false, ''], was]);
      }
      // the header's Approve: not offered while the agent is at work on the round (r32: the chip's
      // state); off with the foot's reason as its tooltip, not another primary, while a comment is
      // being written
      await to('working');
      // the agent at work is the step Working, which has no primary of its own: read once it is
      await until(() => { const it = CB.inventory.get(SPACE); return !!it && !!it.step && it.step.word === 'Working'; }, 3000);
      const atWork = CB.shell.primary.current(SPACE);
      {
        let writing = false;
        CB.docComments.writer(k => (writing && k === 'ACME-12' ? [{ name: 'PLAN.md', focus() {} }] : []));
        await to('approve');
        const box = document.createElement('textarea');
        document.body.appendChild(box);
        writing = true;
        box.focus();
        await until(() => { const p = CB.shell.primary.current(SPACE); return !!p && p.id === 'approve' && !!p.disabled; }, 3000);
        const segTitle = () => { const seg = q('#wshead .sc [data-wh="primary"]'); return seg ? seg.title || (seg.closest('[title]') || {}).title || '' : ''; };
        await until(() => segTitle() === 'Save or cancel the comment being written first', 3000);
        const chip = CB.shell.primary.current(SPACE);
        check('the header chip offers no Approve while the agent works on the round, and Approve off with the foot\'s reason as its tooltip while a comment is being written',
          [!atWork || atWork.id !== 'approve', chip && chip.id, chip && chip.disabled, segTitle()],
          [true, 'approve', 'Save or cancel the comment being written first', 'Save or cancel the comment being written first']);
        writing = false;
        box.blur();
        box.remove();
        await until(() => !!foot() && !foot()[1], 3000);
      }
      // the foot is the Comments pane's: a filled neutral 28px button, radius 6
      {
        const b = q('#cvPane .cvp-foot .cm-submit-btn'), cs = getComputedStyle(b);
        check('the foot\'s button is drawn as the Comments pane\'s foot (cm-submit-btn)', [cs.backgroundColor, cs.height, cs.borderTopLeftRadius], ['rgb(42, 42, 42)', '28px', '6px']);
      }

      // ---- MO-flows-5: from Approve to Send round and on to the agent at work, the button stays: its
      // label cross-fades while its width eases, the reason beside it comes in, and goes again
      {
        await to('approve');
        await until(() => !!foot() && !foot()[1]);
        CB.motion.reduced(false);
        // the foot's animations are held where they start, in the task that starts them: the run's
        // virtual clock can finish a 170 ms one inside a step's own waits, the reason's ghost gone
        // before it is read (r21; as crewcases' W58-10). The reads finish them by hand.
        const hold = new MutationObserver(() => {
          for (const el of document.querySelectorAll('#cvPane .cvp-foot .cm-submit-btn, #cvPane .cvp-foot .cm-submit-why')) for (const a of el.getAnimations()) if (a.playState === 'running') a.pause();
        });
        hold.observe(q('#cvPane .cvp-foot'), { subtree: true, childList: true, attributes: true, characterData: true });
        try {
          const b0 = q('#cvPane .cvp-foot .cm-submit-btn');
          await to('drafts');
          await until(() => /^Send round/.test(foot()[0]));
          const b1 = q('#cvPane .cvp-foot .cm-submit-btn'), anims1 = document.getAnimations().filter(a => a.effect && a.effect.target === b1).length;
          for (const a of document.getAnimations()) a.finish();
          await to('working');
          await until(() => foot()[1]);
          const why = q('#cvPane .cvp-foot .cm-submit-why'), whyAnims = why ? why.getAnimations().length : 0, now = foot();
          for (const a of document.getAnimations()) a.finish();
          await to('approve');
          await until(() => !foot()[1]);
          const gone = q('#cvPane .cvp-foot .cm-submit-why.mo-ghost'), ghostInert = !!gone && gone.inert;
          for (const a of document.getAnimations()) a.finish();
          await sleep(0);
          check('owner MO-flows-5: the foot\'s button stays as its words change: they cross-fade and its width eases where it changes; the reason comes in and leaves as a ghost; each ends in its words at once',
            [b1 === b0, anims1 >= 1, now, whyAnims >= 1, ghostInert, foot(), !!q('#cvPane .cvp-foot .cm-submit-why')],
            [true, true, ['Approve & open draft PRs…', true, 'The agent is still on round 1 · you can approve when it answers'], true, true, ['Approve & open draft PRs…', false, ''], false]);
        } finally { hold.disconnect(); CB.motion.reduced(null); }
      }

      // ---- in place: Send round opens over the workspace with Approve picked; nothing moves
      await to('approve');
      await until(() => !!foot() && !foot()[1]);
      where();
      const before = layout();
      q('#cvPane .cvp-foot .cm-submit-btn').click();
      await until(() => !!dlg() && !!q('.modal.rv-submit .ok'));
      check('the foot opens Send round in place, Approve picked, the panes and the editor where they were', [!!dlg(), verdictNow(), JSON.stringify(layout()) === JSON.stringify(before), where()],
        [true, 'approve', true, { tab: '', ws: SPACE, board: false, events: [] }]);
      { // W119e: Send round's picked files: a path too long for its row keeps its file's name and gives up its
        // middle ("…/askspace/reviewadd.go", not "internal/asks…"), whole in its tooltip, at the dialog's
        // width in a 1440px window and at a 412px phone's (396px, the dialog edge to edge); one that fits is whole
        const m = dlg(), scope = () => qa('.modal.rv-submit .rs-s input').find(i => i.checked), was = scope();
        q('.modal.rv-submit .rs-s input[value="files"]').click();
        await until(() => !!q('.modal.rv-submit .rs-files:not(.hidden) .rs-fname'), 3000);
        const el = q('.modal.rv-submit .rs-fname'), text = el.textContent, widthWas = m.style.width;
        const LONG = 'internal/askspace/reviewadd/handlers/deep/nested/package/for/the/review/board/reviewadd.go';
        const look = async (w, words) => {
          m.style.width = w;
          if (words != null) el.textContent = words;
          await until(() => wordclip.settled(m), 4000, 'the picked file fitted');
          const r = document.createRange();
          r.selectNodeContents(el);
          const shown = el.textContent;
          return [el.getBoundingClientRect().right <= m.querySelector('.form').getBoundingClientRect().right + 0.5, /^(internal\/)?…\/(.+\/)?reviewadd\.go$/.test(shown) && shown.length < LONG.length, el.title, r.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5, el.dataset.wclip || ''];
        };
        const at = { 1440: await look('', LONG) }, wide = el.textContent;
        at[412] = await look('396px', null);
        const narrow = el.textContent;
        await look('', null);
        const widened = [narrow !== wide, el.textContent === wide];
        const back = await look('', text);
        m.style.width = widthWas;
        if (was) was.click();
        check('W119e: Send round\'s picked file too long for its row stays inside the dialog, keeps its name and gives up its middle, whole in its tooltip, at 1440 and at 412, and at 1440 again as at first; put back, it is whole, no tooltip of ours',
          [at, widened, back[2], back[4], el.textContent === text], [{ 1440: [true, true, LONG, true, 'path'], 412: [true, true, LONG, true, 'path'] }, [true, true], '', '', true]);
      }
      // after it goes: the dialog closes to a toast, Show agent in it; nothing moves; the foot takes the next state
      q('.modal.rv-submit .ok').click();
      await until(() => !dlg() && /Approved/.test(words(q('#toast'))), 5000);
      const toastNow = words(q('#toast'));
      check('an approval sent closes the dialog to a toast that says what the agent does next, with Show agent; nothing moved',
        [SUBMITS.slice(-1)[0], !!dlg(), /Approved · the agent is committing and opening \d+ draft PRs?/.test(toastNow), qa('#toast button').some(b => words(b) === 'Show agent'), where()],
        ['approve', false, true, true, { tab: '', ws: SPACE, board: false, events: [] }]);
      REVIEW.rounds.push(round(2, { verdict: 'approve' }));
      REVIEW.round = 3;
      await CB.reviews.load(SPACE, { maxAge: 0 });
      await until(() => !!foot() && foot()[1], 3000);
      check('and the foot takes the next state: off, approved', foot(), ['Approve & open draft PRs…', true, 'Approved in round 2 · the agent is committing and opening the draft PRs']);
      for (const b of qa('#toast .nb-x')) b.click();

      // a round sent from the foot: the toast says so
      await to('drafts');
      await until(() => !!foot() && /^Send round/.test(foot()[0]));
      q('#cvPane .cvp-foot .cm-submit-btn').click();
      await until(() => !!q('.modal.rv-submit .ok'));
      const picked = verdictNow();
      { // W120b: Details' files are paths that keep their name too ("…/invoices/invoice_rows_writer_test_helpers.go", not
        // "api/internal/export/streaming/writers/invoices…"), whole in their tooltip, at a 380px and a 412px phone
        const m = dlg(), det = q('.modal.rv-submit .rs-details'), wasOpen = det && det.open, widthWas = m.style.width;
        if (det) det.open = true;
        const el = q('.modal.rv-submit .rs-plan li > span.wclip-path'), text = el && el.textContent;
        const DEEP = 'api/internal/export/streaming/writers/invoices/invoice_rows_writer_test_helpers.go';
        const look = async w => {
          m.style.width = w;
          await until(() => wordclip.settled(m), 4000, 'the Details file fitted');
          const r = document.createRange();
          r.selectNodeContents(el);
          const shown = el.textContent;
          return [/^(api\/)?…\/(.+\/)?invoice_rows_writer_test_(helpers(\.go)?)?…?$/.test(shown) && !/helpe…$/.test(shown) && shown.length < DEEP.length, el.title, r.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5, el.dataset.wclip || ''];
        };
        let at = 'no file row in Details';
        if (el) {
          el.textContent = DEEP;
          at = { 380: await look('364px'), 412: await look('396px') };
          el.textContent = text;
          await look(widthWas);
        }
        m.style.width = widthWas;
        if (det) det.open = wasOpen;
        const want = [true, DEEP, true, 'path'];
        check('W120b: a file in Send round\'s Details keeps its name, its folders given up, whole in its tooltip, at 380 and 412', at, { 380: want, 412: want });
      }
      q('.modal.rv-submit .ok').click();
      await until(() => !dlg() && /Round 2 sent/.test(words(q('#toast'))), 5000);
      check('Send round from the foot: Request changes picked, and once sent the dialog closes to "Round 2 sent"', [picked, SUBMITS.slice(-1)[0], !!dlg(), /Round 2 sent/.test(words(q('#toast'))), where()],
        ['changes', 'changes', false, true, { tab: '', ws: SPACE, board: false, events: [] }]);

      // ---- the guard: every way inside the workspace to approve or send a round
      await to('approve');
      await until(() => !!foot() && !foot()[1] && !!CB.shell.primary.current(SPACE), 5000);
      const flat = xs => xs.flatMap(x => (x === 'sep' ? [] : x.submenu ? flat(x.submenu) : [x]));
      const menuRow = re => flat(CB.shell.menus.items('workspace', CB.inventory.get(SPACE))).find(x => re.test(x.label || String(x.html || '').replace(/<[^>]+>/g, '')));
      const ENTRIES = [
        ['the foot', () => q('#cvPane .cvp-foot .cm-submit-btn').click(), 'rv-submit'],
        ['the header chip', () => CB.shell.primary.current(SPACE).run(), 'rv-submit'],
        ['⌘K Send round…', () => CB.palette.commands().find(c => c.id === 'review.submit').run(), 'rv-submit'],
        ['⋯ Ticket ▸ Commit & open draft PRs…', () => { const x = menuRow(/Commit &(amp;)? open draft PRs/); (x.run || x.action)(); }, 'rv-submit'],
        ['⋯ Ticket ▸ Details…', () => { const x = menuRow(/^Details…/); (x.run || x.action)(); }, ''],
        ['⋯ Ticket ▸ Review hand-off', () => { const x = menuRow(/^Review hand-off/); (x.run || x.action)(); }, ''],
        ['⋯ Ticket details', () => { const x = menuRow(/^Ticket details/); (x.run || x.action)(); }, ''],
        ['the Ticket pane\'s ⋯ Commit & open draft PRs…', async () => {
          CB.panes.show('ticket');
          await until(() => !!q('#rpTicket [data-act="tp-menu"]'), 3000);
          q('#rpTicket [data-act="tp-menu"]').click();
          const row = () => qa('.cb-menu [role="menuitem"], #menu:not(.hidden) > div').find(m => /Commit & open draft PRs/.test(words(m)));
          await until(row, 3000);
          row().click();
        }, 'rv-submit'],
      ];
      const got = [], want = [], handoffs = [], handoffWas = CB.direct.reviewHandoff;
      CB.direct.reviewHandoff = (...a) => { const p = handoffWas(...a); handoffs.push(p); return p; };
      for (const [name, run, dialog] of ENTRIES) {
        await shut();
        if (!CB.ws.current() || CB.ws.current() !== SPACE || CB.shell.tabs.current()) { CB.shell.tabs.back(); await CB.ws.open(SPACE); await sleep(200); }
        where();
        try { await run(); } catch (err) { got.push([name, 'threw: ' + err.message]); want.push([name, dialog, { tab: '', ws: SPACE, board: false, events: [] }]); continue; }
        await until(() => !dialog || !!q('.modal.' + dialog), 3000);
        await Promise.all(handoffs.splice(0).map(p => Promise.resolve(p).catch(() => {})));
        // the hand-off is done (it waits for its own frames): what it moved draws on the next frame
        // (CB.draws), drawn now, then read. No frame is waited for: under the run's virtual clock one
        // costs tens of seconds, and six of them spent the page's budget
        CB.draws.flush();
        await sleep(0);
        const open = qa('.modal').map(m => (m.classList.contains('rv-submit') ? 'rv-submit' : m.classList.contains('dash-submit') ? 'dash-submit' : m.className)).join(' ');
        got.push([name, open, where()]);
        want.push([name, dialog, { tab: '', ws: SPACE, board: false, events: [] }]);
      }
      await shut();
      CB.direct.reviewHandoff = handoffWas;
      check('every way to approve or send a round inside the workspace stays in it and opens Send round: never the Board, never Commit & open draft PRs', got, want);

      // from the Board over the open workspace, its drawer's Commit & open draft PRs… goes back to the workspace and opens Send round there
      {
        CB.shell.tabs.show('board');
        await until(() => CB.dash.visible());
        CB.dash.details('ACME-12');
        await until(() => !!q('.dd:not(.hidden) [data-act="submit"]'), 3000);
        where();
        q('.dd:not(.hidden) [data-act="submit"]').click();
        await until(() => !!dlg(), 3000);
        const w = where();
        check('the Board drawer\'s Commit & open draft PRs… for the open workspace approves in it: back to it, Send round with Approve picked',
          [!!q('.modal.dash-submit'), !!dlg(), verdictNow(), w.tab, w.ws, w.board], [false, true, 'approve', '', SPACE, false]);
        await shut();
      }

      // ---- one number (r29): the chip's words, its primary, the foot and Send round's button count the same comments
      {
        await to('again');
        await until(() => !!foot() && /^Send round/.test(foot()[0]) && !!CB.shell.primary.current(SPACE) && CB.shell.primary.current(SPACE).id === 'send-round', 3000);
        await sleep(200);
        const num = t => { const m = String(t || '').match(/(\d+)\D*$/) || []; return +m[1] || 0; };
        const cw = words(q('#wshead .sc .cw')), p = CB.shell.primary.current(SPACE);
        q('#cvPane .cvp-foot .cm-submit-btn').click();
        await until(() => !!q('.modal.rv-submit .ok'));
        await sleep(200);
        const okText = words(q('.modal.rv-submit .ok')), detail = words(q('.modal.rv-submit .rs-details summary, .modal.rv-submit details summary'));
        check('the chip, its primary, the foot and Send round\'s button say one number, the comments the round carries; only the dialog\'s Details split it',
          [cw, p.label, foot()[0], okText.replace(/\s*⌘.*$/, ''), num(cw.replace(/\D+$/, '')) === num(p.label) && num(p.label) === num(foot()[0].replace(/\D+$/, '')) && num(okText.replace(/\s*⌘.*$/, '')) === num(p.label), /1 draft/.test(words(q('.modal.rv-submit')))],
          ['2 comments', 'Send round 2 to agent · 2', 'Send round 2 · 2 comments…', 'Send round 2 · 2', true, true]);
        await shut();
      }

      // ---- no session (r29): a round stranded in the queue; the foot starts a session on it, in place
      {
        await to('stranded');
        await until(() => !!foot() && /^Start a session/.test(foot()[0]), 3000);
        const f0 = foot();
        where();
        q('#cvPane .cvp-foot .cm-submit-btn').click();
        await until(() => DELIVERS.length > 0 && /started ACME-12's agent/.test(words(q('#toast'))), 5000);
        check('a round stranded with no session: the foot starts one and sends it there, a toast naming the workspace (a3-13: not the session id) with Show agent, nothing moved',
          [f0, DELIVERS.slice(-1)[0], /Round 2 sent.* · started ACME-12's agent/.test(words(q('#toast'))) && !/ACME-12-claude/.test(words(q('#toast'))), qa('#toast button').some(b => words(b) === 'Show agent'), where()],
          [['Start a session and send round 2', false, ''], 2, true, true, { tab: '', ws: SPACE, board: false, events: [] }]);
      }
      // the dialog: an approval queued behind the stranded round offers to start a session, which sends and closes to a toast
      {
        await to('stranded');
        await until(() => !!foot());
        SUBMIT_ANSWER = { ok: false, round: 3, queued: true, ahead: [2], conflict: { error: 'queued', detail: 'round 2 goes first', name: 'ACME-12-claude' }, session: 'ACME-12-claude' };
        CB.changes.submitDialog(SPACE, { verdict: 'approve' });
        await until(() => !!q('.modal.rv-submit .ok'));
        const n = DELIVERS.length;
        where();
        q('.modal.rv-submit .ok').click();
        await until(() => !dlg() && DELIVERS.length > n, 5000);
        check('Z7-03: an approval queued behind a round with no session starts a session and sends at once, one action: the dialog closes to a toast, nothing moved',
          [!!dlg(), DELIVERS.length > n, qa('#toast button').some(b => words(b) === 'Show agent'), where()],
          [false, true, true, { tab: '', ws: SPACE, board: false, events: [] }]);
      }

      // r18 (z7): queueing closes Send round to a toast with Send now and Undo, in the waiting colour;
      // Undo takes the round back with its summary, which the dialog opens with again (Z7-02, Z7-04)
      {
        await to('drafts');
        await shut();
        SUBMIT_ANSWER = { ok: false, round: 2, queued: true, conflict: { error: 'busy', detail: 'it works', name: 'ACME-12-claude' }, session: 'ACME-12-claude' };
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.rv-submit .ok'));
        q('.modal.rv-submit textarea').value = 'Look at the retry cap.';
        q('.modal.rv-submit textarea').dispatchEvent(new Event('input', { bubbles: true }));
        q('.modal.rv-submit .ok').click();
        const queuedToast = () => qa('#toast > .nb').find(t => /^Queued/.test(words(t.querySelector('.nb-t'))));
        await until(() => !dlg() && !!queuedToast(), 5000);
        const t = queuedToast();
        check('Z7-04: a round that queues closes Send round to a toast with Send now and Undo, no Close left behind',
          [!!dlg(), !!t && /^Queued: sends when ACME-12-claude is idle/.test(words(t.querySelector('.nb-t'))), t ? [...t.querySelectorAll('button')].map(b => words(b.firstChild)).filter(w => ['Send now', 'Undo'].includes(w)) : []],
          [false, true, ['Send now', 'Undo']]);
        await CB.reviews.load(SPACE, { maxAge: 0 });
        qa('#toast button').find(b => words(b.firstChild) === 'Undo').click();
        await until(() => UNQUEUES.length === 1, 5000);
        await sleep(100);
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.rv-submit .ok'));
        check('Z7-02: Undo takes the round back, and Send round opens with the summary typed for it', [UNQUEUES, q('.modal.rv-submit textarea').value], [[2], 'Look at the retry cap.']);
        await shut();
      }
      // Z7-09: Send now refused while the agent has not registered stays queued, said plainly, not red
      {
        await to('queued');
        DELIVER_ANSWER = { ok: false, conflict: { error: 'busy', detail: 'claude in ACME-12-claude has not registered yet', name: 'ACME-12-claude' } };
        await CB.changes.sendNow(SPACE, 2);
        const t = qa('#toast > .nb').find(x => /stays queued/.test(words(x)));
        check('Z7-09: a refused Send now is a plain note, the round still queued', [!!t, t ? t.dataset.kind : ''], [true, 'say']);
        const why = reviewutil.sendNowWhy({ n: 2, lastError: 'busy: claude in ACME-12-claude has not registered yet' });
        check('Z7-09: while the agent registers, Send now says why it waits', /still starting/.test(why), true);
      }
      // Z7-09: Send round queueing behind an agent not registered yet closes to a toast that says so,
      // with no Send now while it starts (the send's own answer, before the state lists the round)
      {
        await to('drafts');
        await shut();
        SUBMIT_ANSWER = { ok: false, round: 2, queued: true, conflict: { error: 'busy', detail: 'claude in ACME-12-claude has not registered yet', name: 'ACME-12-claude' }, session: 'ACME-12-claude' };
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.rv-submit .ok'));
        q('.modal.rv-submit textarea').value = 'Look at the retry cap.';
        q('.modal.rv-submit textarea').dispatchEvent(new Event('input', { bubbles: true }));
        q('.modal.rv-submit .ok').click();
        const queuedToast = () => qa('#toast > .nb').find(t => /^Queued: the agent is still starting/.test(words(t.querySelector('.nb-t'))));
        await until(() => !dlg() && !!queuedToast(), 5000);
        const t = queuedToast(), btns = t ? [...t.querySelectorAll('button')].filter(b => !b.disabled).map(b => words(b.firstChild)) : [];
        check('Z7-09: queued behind an agent still starting, the toast says so plainly, no session id, and offers Undo but no Send now',
          [!!t && words(t.querySelector('.nb-t')), btns.includes('Send now'), btns.includes('Undo')], ['Queued: the agent is still starting, and the round goes by itself once it is up', false, true]);
      }
      // A2-17, CX-01, CX-03: a draft left out is no comment the round sends; with nothing checked the
      // primary and title still follow the verdict; Esc keeps a typed summary, asking nothing
      {
        await to('leftout');
        await shut();
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.rv-submit .ok'));
        await sleep(100);
        const okNow = () => words(q('.modal.rv-submit .ok')).replace(/\s*⌘.*$/, ''), headNow = () => words(q('.modal.rv-submit h2'));
        check('A2-17: Send round counts what goes, a draft left out apart', [okNow(), /2 comments go with it: your 1 draft and 1 sent before that is still open · 1 left out:/.test(words(dlg()))], ['Send round 2 · 2', true]);
        const det = q('.modal.rv-submit .rs-details');
        check('A2-17: Details folded says it by whole parts: "1 left out" kept, no count cut from its noun',
          [det.open, words(det.querySelector('.wm-disc-r')).replace(/ · \d+ places?$/, '')], [false, '2 comments go with it · 1 left out']);
        const radio = v => q(`.modal.rv-submit input[name="rs-verdict"][value="${v}"]`);
        radio('approve').click();
        await sleep(60);
        radio('changes').click();
        await sleep(60);
        const kinds = qa('.modal.rv-submit .rs-kinds input[type="checkbox"]');
        for (const k of kinds) if (k.checked) k.click();
        await sleep(80);
        check('CX-01: Approve, then Request changes with nothing checked: the title and the primary say Send round, no count, off with why',
          [kinds.length > 0, headNow(), okNow(), q('.modal.rv-submit .ok').disabled, q('.modal.rv-submit .ok').title], [true, 'Send round 2', 'Send round 2', true, 'Check what this round sends']);
        q('.modal.rv-submit textarea').value = 'Half a summary';
        q('.modal.rv-submit textarea').dispatchEvent(new Event('input', { bubbles: true }));
        dlg().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await until(() => !dlg(), 3000);
        await sleep(100);
        check('CX-03: Esc closes Send round with no second question', !!q('.modal'), false);
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.rv-submit textarea'));
        check('CX-03: the summary typed is kept: Send round opens with it', q('.modal.rv-submit textarea').value, 'Half a summary');
        await shut();
      }
      // Z7-18, Z7-08: the dialog keeps one height as the verdict changes, Details stays as left, and the
      // approval's note is the neutral one, said once
      {
        await to('again');
        await shut();
        CB.changes.submitDialog(SPACE);
        await until(() => !!q('.modal.rv-submit .ok'));
        const h = () => Math.round(dlg().getBoundingClientRect().height), radio = v => q(`.modal.rv-submit input[name="rs-verdict"][value="${v}"]`);
        const h0 = h();
        radio('approve').click();
        await sleep(80);
        const h1 = h(), det = q('.modal.rv-submit .rs-details');
        check('Z7-18: Send round keeps one height whichever verdict is picked, and Details stays folded', [h1 === h0 || [h0, h1, innerHeight, getComputedStyle(dlg()).height, getComputedStyle(dlg()).maxHeight], det.open], [true, false]);
        det.open = true;
        det.dispatchEvent(new Event('toggle'));
        await sleep(40);
        const warn = q('.modal.rv-submit .rs-plan .warn');
        check('Z7-08: open, Details does not repeat its first line in its summary, and the note is the neutral --warn, not the waiting yellow',
          [words(q('.modal.rv-submit .rs-details .wm-disc-r')), !!warn && getComputedStyle(warn).color === getComputedStyle(document.documentElement).getPropertyValue('--warn').trim().replace(/^#FFFFFF$/i, 'rgb(255, 255, 255)')],
          ['', true]);
        radio('changes').click();
        await sleep(80);
        check('Z7-18: Details stays as the reviewer left it, and the height holds', [det.open, h() === h0], [true, true]);
        await shut();
      }

      {
        // Z7-25: a pane too narrow for the whole label at text size 16 (here 170: the test's label is
        // short), the foot's Send round drops what it adds after its " · " rather than run into its
        // border, its whole label the tooltip
        await to('drafts');
        await until(() => !!foot() && /^Send round/.test(foot()[0]), 3000);
        const root = document.documentElement.style, was = root.getPropertyValue('--fs-sm');
        root.setProperty('--fs-sm', '15px');
        const footBox = q('#cvPane .cvp-foot');
        footBox.style.width = '170px';
        await until(() => !!foot() && foot()[0] === 'Send round 2…', 3000);
        const b = q('#cvPane .cvp-foot .cm-submit-btn'), cs = getComputedStyle(b);
        check('narrow at text size 16 the foot says Send round 2…, whole, inside its padding; its tooltip the whole label (Z7-25)',
          [foot()[0], b.scrollWidth <= b.clientWidth + 1, parseFloat(cs.paddingLeft) >= 8 && parseFloat(cs.paddingRight) >= 8, /Send round 2/.test(b.title)], ['Send round 2…', true, true, true]);
        root.setProperty('--fs-sm', was);
        footBox.style.width = '';
        await until(() => !!foot() && foot()[0] === 'Send round 2 · 1 comment…', 3000);
        check('room again, the foot says its whole label', foot()[0], 'Send round 2 · 1 comment…');
      }
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      q('#out').textContent = JSON.stringify(OUT);
    }
  });
})();
