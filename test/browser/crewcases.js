'use strict';
// crewcases.js: the browser test of the workspace header and the agent controls (wsheader.js,
// agentfeed.js), run in crew.html on crewstub.js. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 20000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const $1 = s => document.querySelector(s);
  const text = s => ($1(s) ? $1(s).textContent.replace(/\s+/g, ' ').trim() : '');
  const shown = s => !!$1(s) && !$1(s).classList.contains('hidden') && $1(s).getClientRects().length > 0;
  const labels = items => items.filter(i => i && i !== 'sep').map(i => i.label || String(i.html || '').replace(/<[^>]+>/g, '').trim());
  const posted = path => POSTS.filter(p => p.path === path).map(p => p.body);
  // chip is the header's state chip as drawn: its state, tone, word, detail, and its segment's label and kind
  const chip = () => { const c = $1('#wshead .sc'), seg = c && c.querySelector('.cseg'); return c ? [c.dataset.chip, c.dataset.tone, text('#wshead .sc .cw'), text('#wshead .sc .cd'), seg ? seg.textContent : '', seg ? (seg.classList.contains('go') ? 'go' : 'q') : ''] : []; };
  // hoverChip is the pointer reaching the chip: its tooltip is decided then
  const hoverChip = () => { const c = $1('#wshead .sc'); c.dispatchEvent(new PointerEvent('pointerenter')); return c; };
  const cut = e => !!e && e.scrollWidth > e.clientWidth;
  // apart tells no two parts of the header's line overlap: each ends before the next begins
  const apart = () => { const r = [...$1('#wsheadLine1').children, ...$1('#wsheadLine1 .wh-right').children].filter(e => !e.classList.contains('wh-right') && e.getClientRects().length).map(e => e.getBoundingClientRect()).sort((a, b) => a.left - b.left); return r.every((x, i) => !i || r[i - 1].right <= x.left + 0.5); };
  // offCentre is how far the chip's middle is from the middle of the header's bar; between tells it
  // lies clear of the stage word on its left and the tools' hairline on its right
  const offCentre = () => { const c = $1('#wshead .wh-right > .sc').getBoundingClientRect(), b = $1('#wsheadLine1').getBoundingClientRect(); return Math.abs((c.left + c.right) / 2 - (b.left + b.right) / 2); };
  // drawn has the header fit itself to a width just set: the run's clock gives its resize observer
  // no frame to answer in
  const drawn = () => CB.wsHeader.render();
  // flush tells the chip has slid right as little as it can: it starts one gap after the stage word
  // sides are the chip's two gaps: from the left group's end, to the right group's start
  const sides = () => { const c = $1('#wshead .wh-right > .sc').getBoundingClientRect(), l = $1('#wshead .wh-right').previousElementSibling.getBoundingClientRect(), t = $1('#wshead .wh-tsep').getBoundingClientRect(); return [c.left - l.right, t.left - c.right]; };
  // inGap: the chip in the middle of the free gap (the owner's rule when the true centre does not clear 16px each side)
  const inGap = () => { const [a, b] = sides(); return Math.abs(a - b) <= 1; };
  const between = () => { const c = $1('#wshead .wh-right > .sc').getBoundingClientRect(), l = $1('#wshead .wh-lane').getBoundingClientRect(), t = $1('#wshead .wh-tsep').getBoundingClientRect(); return l.right + 9.5 <= c.left && c.right + 9.5 <= t.left; };
  const press = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const oranges = () => [...document.querySelectorAll('.bp, .cseg.go')].filter(b => b.getClientRects().length > 0).length;
  // icon is the rect of each of the header's right icons, left to right; mid is a rect's centre
  const icon = () => [...document.querySelectorAll('#wshead .wh-right > .wh-ib')].map(b => b.getBoundingClientRect());
  const mid = r => (r.left + r.right) / 2;

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = CREW;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => CB.inventory.get(P.a12) && shown('#wshead'));

      check('one line: key and title, no persona and no avatar', [text('#wsheadLine1 .wh-key'), text('#wsheadLine1 .wh-title'), document.querySelectorAll('#wshead .wh-kind, #wshead .av').length], ['ACME-12', 'Retry the export uploads', 0]);
      check('the header is 32px high, its second line gone', [$1('#wshead').offsetHeight, shown('#wsheadLine2')], [32, false]);
      check('the lane: a segment per step, the current one marked, and its word', [document.querySelectorAll('#wsheadLine1 .wh-segs .step').length, ($1('#wsheadLine1 .step[data-cur]') || { dataset: {} }).dataset.label, text('#wsheadLine1 .wh-step')], [6, 'Implement', 'Implement']);
      await until(() => /Edit api\/export\.go|export\.go/.test(text('#wshead .sc .cd')));
      check('the chip is never empty: working, blue, pulsing, no button', [chip().slice(0, 3), chip().slice(4), !!$1('#wshead .sc .cdot.pulse')], [['work', 'work', 'Working'], ['', ''], true]);
      check('the working chip says what the agent does', /export\.go/.test(text('#wshead .sc .cd')), true);
      check('the pulse stops for reduced motion (the run forces it)', [matchMedia('(prefers-reduced-motion: reduce)').matches, getComputedStyle($1('#wshead .sc .cdot.pulse')).animationName], [true, 'none']);
      check('the chip has no tooltip while nothing of it is cut: its text is its label', [hoverChip().hasAttribute('title'), cut($1('#wshead .sc .cd')), /^Working: .*export\.go/.test($1('#wshead .sc').getAttribute('aria-label'))], [false, false, true]);
      check('no orange button anywhere while the agent works', oranges(), 0);
      check('Pause and Message agent are quiet icons beside ⋯, after the chip and a hairline', [...$1('#wsheadLine1 .wh-right').children].map(e => (e.classList.contains('sc') ? 'chip' : e.classList.contains('wh-vsep') ? 'hairline' : e.dataset.wh) + (e.classList.contains('wh-ib') ? ':icon' : '')), ['chip', 'hairline', 'pause:icon', 'agent:icon', 'more:icon']);
      check('a gap and the hairline keep the icons off the chip', Math.round($1('#wshead [data-wh="pause"]').getBoundingClientRect().left - $1('#wshead .sc').getBoundingClientRect().right) >= 12, true);
      check('the icons name themselves', [$1('#wshead [data-wh="pause"]').getAttribute('aria-label'), $1('#wshead [data-wh="agent"]').getAttribute('aria-label'), text('#wshead [data-wh="agent"]')], ['Pause', 'Message agent', '']);
      check('the git tools left the header with their ids: branch, base and Pull in the status bar, the change nav in the Changes pane',
        [['tbBranch', 'tbBase', 'tbPull'].map(id => $1('#sbGit').contains(document.getElementById(id))), ['chgFilter', 'tbNav'].map(id => $1('#cvNav').contains(document.getElementById(id))), $1('#statusbar').contains($1('#sbGit')), $1('#viewChanges').contains($1('#cvNav'))],
        [[true, true, true], [true, true], true, true]);
      check('the status bar hides an empty branch slot, says Compare with, marks the base menu with the filled caret and labels Pull for its dialog',
        [$1('#tbBranch').classList.contains('hidden') === !$1('#tbBranchName').textContent, $1('#tbBranch').style.visibility, $1('#tbBase .tb-dim').textContent, !!$1('#tbBase [data-ic="caret-down"]'), !!$1('#tbBase .chev-d'), /^Pull (main…|queued)$/.test($1('#tbPull .cv-pull-label').textContent)],
        [true, '', 'Compare with', true, false, true]);
      check('the status bar\'s Compare and Pull are drawn the bar\'s 22 (the pill 20 inside a clear edge) and take 24px of clicks standing on their foot, none below the window (N-R9, r13fable-3, W65-7)',
        ['tbBase', 'tbPull'].map(id => { const b = document.getElementById(id), c = getComputedStyle(b), a = getComputedStyle(b, '::after'); return [c.height, c.borderTopWidth, c.borderBottomWidth, c.backgroundClip, c.overflow, a.content, a.position, a.height, a.bottom]; }),
        ['tbBase', 'tbPull'].map(() => ['22px', '1px', '1px', 'padding-box', 'visible', '""', 'absolute', '24px', '-1px']));
      {
        // at text size 12 the bar's rows are 20px, and Compare with and Pull main still take 24px of clicks (Z4-23)
        const sizeWas = CB.prefs.get('ui.textSize');
        CB.prefs.set('ui.textSize', 12);
        await sleep(100);
        const at12 = ['tbBase', 'tbPull'].map(id => { const b = document.getElementById(id), a = getComputedStyle(b, '::after'); return [parseFloat(getComputedStyle(b).height) < 22, a.content, a.position, a.height]; });
        CB.prefs.set('ui.textSize', sizeWas == null ? 13 : sizeWas);
        await sleep(50);
        check('at text size 12 Compare with and Pull main are drawn under 22 and still take 24px of clicks (Z4-23)', at12, ['tbBase', 'tbPull'].map(() => [true, '""', 'absolute', '24px']));
      }
      {
        // only a ticket or a pull request's review walks a pipeline: a scratch space, a folder and a
        // main space have no lane, only their chip (Z4-11)
        const stage = { cur: 'research', steps: [{ id: 'research', label: 'Research', cur: true }] };
        const kinds = [['ticket', null], ['nt', null], ['stack', null], ['review', { kind: 'pr' }], ['review', { kind: 'main' }], ['task', null], ['project', null]];
        check('the lane shows for a ticket, a no-ticket item, a stack and a PR review; not for main, a scratch space or a folder (Z4-11)',
          kinds.map(([kind, card]) => CB.wsHeader.hasLane({ kind, card, stage })), [true, true, true, true, false, false, false]);
        check('a ticket\'s ⋯ names the ticket among its actions', $1('#wshead [data-wh="more"]').title, 'Workspace actions: this ticket, git, park, close, clean up');
      }
      check('nothing of the header overflows it', $1('#wsheadLine1').scrollWidth <= $1('#wsheadLine1').clientWidth, true);
      $1('#wshead .sc').click();
      await until(() => CB.panes.active('bottom') === 'terminal');
      check('a click on the working chip opens the agent\'s terminal tab', CB.panes.active('bottom'), 'terminal');
      check('what the agent writes', [CB.crew.writing(P.a12 + '/api/export.go'), CB.crew.writing(P.a12 + '/api/other.go')], [true, false]);
      check('the editor tab mark of the file it writes', [CB.crew.agentMark(P.a12 + '/api/export.go'), CB.crew.agentMark('api/export.go'), CB.crew.agentMark('api/other.go')], ['writing', 'writing', '']);

      const agentItems = labels(CB.shell.menus.items('agent', P.a12));
      const wantAgent = ['Message agent…', 'Attach file or capture…', 'Open its terminal', 'Stop now', 'Side chat', 'Set up Codex…'];
      check('the agent menu holds every item', wantAgent.filter(l => !agentItems.includes(l)), []);
      const wsItems = labels(CB.shell.menus.items('workspace', P.a12));
      const wantWs = ['Ticket details', 'Attach terminal · Resume session', 'Park', 'Close', 'Clean up…', 'Walkthrough…', ...(CB.pullMain ? ['Pull in latest main…'] : []), ...($1('#sbRemote:not(.hidden)') ? ['Remote Control…'] : [])]; // offered only while it is there (Z4-02)
      check('the workspace menu holds every item', wantWs.filter(l => !wsItems.includes(l)), []);
      check('the workspace menu keeps the ticket items', wsItems.some(l => /Copy ticket|Open in Jira|Details/.test(l)), true);
      const pullWas = CB.pullMain, pulled = [];
      CB.pullMain = { open: path => pulled.push(path), applies: () => true };
      const pulls = CB.shell.menus.items('workspace', P.a12).filter(i => i && /Pull in latest main|Rebase · squash/.test(i.label || ''));
      for (const p of pulls) p.run();
      CB.pullMain = pullWas;
      check('Git has one Pull in latest main row, and it opens the pull dialog for that workspace (Z4-01)', [pulls.map(i => i.label), pulled], [['Pull in latest main…'], [P.a12]]);

      const stopNow = CB.shell.menus.items('agent', P.a12).find(i => i && i.label === 'Stop now');
      await stopNow.run();
      check('Stop now sends Esc Esc to the session', posted('/api/sessions/interrupt'), [{ name: 'ACME-12', twice: true }]);

      $1('#wshead [data-wh="pause"]').click();
      await until(() => posted('/api/tickets/pause').length === 1);
      check('Pause writes the hold', posted('/api/tickets/pause'), [{ key: 'ACME-12', on: true }]);
      await until(() => /pausing after this step/.test(text('#wshead .sc .cd')));
      check('the chip says it pauses after this step', [chip().slice(0, 4), shown('#wshead [data-wh="pause"]')], [['work', 'work', 'Working', 'pausing after this step'], false]);

      CREW.working = false;
      await CB.dash.refresh();
      await until(() => document.querySelectorAll('#wshead [data-wh="primary"]').length === 1);
      check('once the turn ends: a grey Paused chip with a quiet Continue', [chip(), !!$1('#wshead .sc .ci svg'), oranges()], [['pause', 'idle', 'Paused', 'at Implement', 'Continue', 'q'], true, 0]);
      $1('#wshead [data-wh="primary"]').click();
      await until(() => posted('/api/tickets/pause').length === 2);
      check('Continue removes the hold', posted('/api/tickets/pause')[1], { key: 'ACME-12', on: false });
      await CB.dash.refresh();
      await until(() => chip()[0] !== 'pause');
      check('after Continue the chip no longer reads paused: the turn over, it is the session\'s turn for you, Reply… its action',
        [/Paused/.test(text('#wshead .sc')), chip()], [false, ['turn', 'you', 'Your turn', 'Reply to the session', 'Reply…', 'go']]);

      CREW.held.add('ACME-12');
      await CB.dash.refresh();
      await until(() => text('#wshead [data-wh="primary"]') === 'Continue');
      check('a hold the server reports (after a reload) reads Paused', [chip()[2], text('#wshead [data-wh="primary"]')], ['Paused', 'Continue']);
      $1('#wshead [data-wh="primary"]').click();
      await until(() => posted('/api/tickets/pause').length === 3);
      await CB.dash.refresh();

      CB.ws.open(P.a14);
      await until(() => S.pid === 'acme-14' && chip()[0] === 'stop');
      const strip = $1('#toolstrip').getBoundingClientRect(), wsnav = $1('#wsnav').getBoundingClientRect();
      check('a dead pane: no banner under the header, which stays 32px; the strip keeps its place', [!!$1('#crewBanner'), $1('#wshead').offsetHeight, Math.round(strip.left) <= Math.round(wsnav.right) + 1], [false, 32, true]);
      await until(() => /sign-in expired/.test(hoverChip().title));
      check('the chip is red with ✕ and its action is neutral: red says what happened, orange is only ever an ask of yours', [chip(), !!$1('#wshead .sc .ci svg')], [['stop', 'fail', 'Signed out', 'during Implement · exit 1', 'Sign in & resume', 'q'], true]);
      check('its tooltip says why, which the chip does not show', /\(sign-in expired\)/.test(hoverChip().title), true);
      check('no orange on the screen of a stopped agent; the neutral segment is still a full button', [oranges(), text('#wshead [data-wh="primary"]'), $1('#wshead .cseg').offsetWidth >= 96, $1('#wshead .cseg').offsetHeight === $1('#wshead .sc').offsetHeight], [0, 'Sign in & resume', true, true]);
      check('no Pause on a stopped agent', shown('#wshead [data-wh="pause"]'), false);
      check('the inventory marks it stopped', CB.inventory.get(P.a14).state, 'fail');
      check('the feed of a stopped agent ends red with why', (CB.panes.show('agent'), await until(() => CB.agentFeed.lines().some(l => /session ended/.test(l))), CB.agentFeed.lines().slice(-1)), ['The agent\'s session ended (exit 1): sign-in expired']);

      CB.ws.open(P.a20);
      await until(() => CB.ws.current() === P.a20 && text('#wshead [data-wh="primary"]') === 'Start');
      check('a workspace not started: an idle chip whose segment is Start', chip(), ['idle', 'idle', 'Idle', 'Not started: pick repos, efforts and QA env', 'Start', 'go']);
      const sc = $1('#wshead .sc'), cd = $1('#wshead .sc .cd');
      check('the chip is as wide as its text: a long detail shows whole, with no tooltip', [cut(cd), hoverChip().hasAttribute('title')], [false, false]);
      sc.style.setProperty('--cmax', '260px');
      check('in a chip held narrow the detail is the only part that truncates, and then the tooltip keeps it whole', [sc.offsetWidth <= 260, cut(cd), cut($1('#wshead .sc .cw')), cut($1('#wshead .cseg')), /pick repos, efforts and QA env/.test(hoverChip().title)], [true, true, false, false, true]);
      sc.style.removeProperty('--cmax');
      check('the tooltip goes again once nothing is cut', hoverChip().hasAttribute('title'), false);
      check('the ask bar is 26px high in the 32px header, its segment a button of the chip\'s height and at least 96px wide', [sc.offsetHeight, $1('#wshead').offsetHeight, $1('#wshead .cseg').offsetHeight, $1('#wshead .cseg').offsetWidth >= 96, getComputedStyle($1('#wshead .cseg')).fontWeight], [26, 32, 26, true, '600']);
      $1('#wshead [data-wh="primary"]').click();
      await until(() => $1('.modal.dash-start'));
      check('Start opens the start dialog for the ticket', [!!$1('.modal.dash-start'), ($1('.modal.dash-start .tk') || {}).value], [true, 'ACME-20']);
      $1('.modal.dash-start .btn.cancel').click();

      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12' && shown('#wshead'));
      CREW.working = true;
      await CB.dash.refresh();
      CB.panes.show('agent');
      // the feed draws once a frame (CB.draws): wait for the working agent's, not the last one drawn
      await until(() => CB.agentFeed.lines()[0] === 'Retrying the uploads.');
      check('the Agent pane shows the feed in plain words: the agent\'s line, then its calls as one run, open while it works', CB.agentFeed.lines(), ['Retrying the uploads.', '2 stepsRan go test ./...']);
      check('the live run is open on its raw calls, in the code face', [$1('#rpAgent .af-run').open, [...document.querySelectorAll('#rpAgent .af-run .af-step')].map(x => x.textContent), /mono|Mono|Menlo|Courier/i.test(getComputedStyle($1('#rpAgent .af-step')).fontFamily), /mono/i.test(getComputedStyle($1('#rpAgent .af-line')).fontFamily)],
        [true, ['Writeapi/export.go', 'Bashgo test ./...'], true, false]);
      check('the feed head has its switcher', [...document.querySelectorAll('#rpAgent .af-tab')].map(b => b.textContent), ['Feed', 'Chats', 'Open terminal']);
      await until(() => shown('#rpAgent .af-stop'));
      $1('#rpAgent .af-stop').click();
      await until(() => posted('/api/sessions/interrupt').length === 2);
      check('■ Stop in the feed sends the interrupt', posted('/api/sessions/interrupt')[1], { name: 'ACME-12', twice: true });
      $1('#rpAgent .af-tab[data-af="chats"]').click();
      settleDraws();
      check('Chats shows the conversations again', [$1('#rpAgent').classList.contains('af-mode-feed'), shown('#rpAgent .af-feed')], [false, false]);
      $1('#rpAgent .af-tab[data-af="feed"]').click();

      // ---- G-39: the feed is activity, not a tool log: the question whole and pinned first with the
      // chip's verb, the calls folded into one run that opens in place, the agent's words as prose
      const QUESTION = 'The plan keeps the cursor in the session store, but the export job runs in a worker that has no session. Should the cursor move to the jobs table (one more migration, survives a restart) or ride in the job payload (no migration, lost when a job is retried from scratch)?';
      const calls = [['Bash', 'Register session, check hold'], ['Read', 'ticket-docs/ACME-12-plan.md'], ['Grep', 'cursor in api'], ['Read', 'api/export.go'], ['Edit', 'api/export.go'], ['Bash', 'go test ./...']];
      CREW.transcript[CREW.ID12] = [{ role: 'assistant', at: new Date().toISOString(), tools: calls.map(([name, detail]) => ({ name, detail })) },
        { role: 'assistant', at: new Date().toISOString(), text: 'The export pages now, and the tests pass.\n\nOne thing is yours to decide.', tools: [{ name: 'AskUserQuestion', detail: QUESTION }] }];
      await until(() => !!$1('#rpAgent .af-q'), 8000);
      const feedKids = [...$1('#rpAgent .af-feed').children].map(x => x.className.split(' ')[0]), q = $1('#rpAgent .af-q'), qt = $1('#rpAgent .af-qt');
      check('the question is pinned first, above the scrolling feed, with its verb', [feedKids, $1('#rpAgent .af-qv').textContent], [['af-asks', 'af-scroll'], 'Reply']);
      check('the question shows whole: no ellipsis, nothing clipped', [qt.textContent === QUESTION, qt.scrollWidth <= qt.clientWidth, qt.scrollHeight <= qt.clientHeight, getComputedStyle(qt).textOverflow, q.getBoundingClientRect().bottom <= $1('#rpAgent .af-asks').getBoundingClientRect().bottom + 1], [true, true, true, 'clip', true]);
      check('no second button: the chip owns the action', $1('#rpAgent .af-asks').querySelectorAll('button').length, 0);
      const run = $1('#rpAgent .af-run');
      check('six calls fold into one line: the count and the last step in plain words; the agent\'s words follow as prose, a paragraph each; the question is not said twice',
        [document.querySelectorAll('#rpAgent .af-run').length, run.open, shown('#rpAgent .af-step'), CB.agentFeed.lines().slice(1)], [1, false, false, ['6 stepsRan go test ./...', 'The export pages now, and the tests pass.\nOne thing is yours to decide.']]);
      run.querySelector('summary').click();
      await until(() => run.open);
      check('opening the run shows the six raw calls in place', [...run.querySelectorAll('.af-step')].filter(x => x.getClientRects().length).map(x => x.textContent),
        ['BashRegister session, check hold', 'Readticket-docs/ACME-12-plan.md', 'Grepcursor in api', 'Readapi/export.go', 'Editapi/export.go', 'Bashgo test ./...']);
      CREW.transcript[CREW.ID12][1].text += ' ';
      CB.agentFeed.render();
      check('a run opened by hand stays open across a redraw', $1('#rpAgent .af-run').open, true);
      const openedWas = CB.crew.openTerminal, went = [];
      CB.crew.openTerminal = p => { went.push(p); };
      $1('#rpAgent .af-q').click();
      check('a click on the question goes to the agent\'s terminal, where it is answered', went, [P.a12]);
      CB.crew.openTerminal = openedWas;
      // ---- r12c-1: the agent's words are its Markdown; your words and raw tags stay text
      const mdLine = () => $1('#rpAgent .af-line[data-k="text"]'), textOf = el => (el ? el.textContent : '');
      CREW.transcript[CREW.ID12] = [{ role: 'user', at: new Date().toISOString(), text: '**not** bold' },
        { role: 'assistant', at: new Date().toISOString(), text: "Found it.\n\n- **What's wrong:** the step that clears `cache/` runs twice\n- **Fix:** run it once" }];
      await until(() => document.querySelectorAll('#rpAgent .af-line[data-k="text"] li').length === 2, 8000);
      check('the feed renders the agent\'s Markdown: a list, bold and code, no marks left',
        [document.querySelectorAll('#rpAgent .af-line[data-k="text"] li').length, [...document.querySelectorAll('#rpAgent .af-line[data-k="text"] strong')].map(textOf), [...document.querySelectorAll('#rpAgent .af-line[data-k="text"] code')].map(textOf), /\*\*|`/.test(textOf(mdLine())),
          /mono|Mono|Menlo|Courier/i.test(getComputedStyle($1('#rpAgent .af-line[data-k="text"] code')).fontFamily), $1('#rpAgent .af-scroll').scrollWidth <= $1('#rpAgent .af-scroll').clientWidth],
        [2, ["What's wrong:", 'Fix:'], ['cache/'], false, true, true]);
      check('your own line keeps its asterisks: it is not the agent\'s Markdown', textOf($1('#rpAgent .af-line[data-k="you"] .af-text')), '**not** bold');
      // ---- Z7-11: the agent's file:line references open the file, as a chat answer's do
      {
        CREW.transcript[CREW.ID12] = [{ role: 'assistant', at: new Date().toISOString(), text: 'The handler at api/export.go:12 calls it, and `deploy/edge.yml.j2:281` sets the timeout.' }];
        await until(() => document.querySelectorAll('#rpAgent .af-ref').length === 2, 8000);
        const refs = [...document.querySelectorAll('#rpAgent .af-ref')];
        check('Z7-11: file references in the Feed are links, in code too', [refs.map(r => [r.textContent, r.dataset.ref, r.getAttribute('role'), getComputedStyle(r).cursor]), !!refs[1].closest('code')],
          [[['api/export.go:12', 'api/export.go:12', 'link', 'pointer'], ['deploy/edge.yml.j2:281', 'deploy/edge.yml.j2:281', 'link', 'pointer']], true]);
        const openWas = window.openFile, opened = [];
        window.openFile = (path, o) => { opened.push([path, o.line]); return Promise.resolve({}); };
        try {
          refs[0].click();
          await until(() => opened.length === 1, 3000);
          refs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
          await until(() => opened.length === 2, 3000);
        } finally { window.openFile = openWas; }
        check('Z7-11: a click, or Enter, opens the file in the workspace at its line', opened, [[P.a12 + '/api/export.go', 11], [P.a12 + '/deploy/edge.yml.j2', 280]]);
      }
      CREW.transcript[CREW.ID12] = [{ role: 'assistant', at: new Date().toISOString(), text: 'Plain words, no marks.' }, { role: 'assistant', at: new Date().toISOString(), text: '<img src=x onerror=alert(1)> done, and `a <b>` in code' }];
      await until(() => /done/.test(textOf($1('#rpAgent .af-scroll'))), 8000);
      const lines = [...document.querySelectorAll('#rpAgent .af-line[data-k="text"]')];
      check('a raw tag in the agent\'s words shows as text, never as an element; a plain line is one paragraph with no extra margin',
        [document.querySelectorAll('#rpAgent .af-scroll img, #rpAgent .af-scroll b').length, textOf(lines[1]).trim(), lines[0].querySelectorAll('p').length, getComputedStyle(lines[0].querySelector('p')).marginTop, getComputedStyle(lines[0].querySelector('p')).marginBottom],
        [0, '<img src=x onerror=alert(1)> done, and a <b> in code', 1, '0px', '0px']);
      CREW.transcript[CREW.ID12] = [{ role: 'assistant', text: 'Retrying the uploads.', tools: [{ name: 'Write', detail: 'api/export.go' }, { name: 'Bash', detail: 'go test ./...' }] }];
      await until(() => !$1('#rpAgent .af-q'), 8000);

      // ---- MO-flows-1 (b8deep): a new line comes in at the foot, the lines already shown stay as
      // they are, the pinned question band comes in and goes by its height. Motion on for this look;
      // what the feed does is caught the moment it is drawn, then finished.
      {
        const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
        const drawn = (test, look) => new Promise(resolve => {
          const mo = new MutationObserver(() => { if (test()) { mo.disconnect(); resolve(look()); } });
          mo.observe($1('#rpAgent .af-feed'), { childList: true, subtree: true });
          setTimeout(() => { mo.disconnect(); resolve(null); }, 8000);
        });
        const line = text => ({ role: 'assistant', at: new Date().toISOString(), text });
        CB.motion.reduced(false);
        try {
          CREW.transcript[CREW.ID12] = [line('First pass done.'), line('Running the tests.')];
          await until(() => /Running the tests/.test($1('#rpAgent .af-scroll').textContent), 8000);
          for (const an of document.getAnimations()) an.finish();
          const before = [...document.querySelectorAll('#rpAgent .af-scroll > .af-line')], sc = $1('#rpAgent .af-scroll');
          sc.scrollTop = sc.scrollHeight;
          CREW.transcript[CREW.ID12] = [line('First pass done.'), line('Running the tests.'), line('The tests pass.')];
          const got = await drawn(() => /The tests pass/.test($1('#rpAgent .af-scroll').textContent), () => {
            const now = [...document.querySelectorAll('#rpAgent .af-scroll > .af-line')];
            return [now.length, now[0] === before[0] && now[1] === before[1], durs(now[0]).length + durs(now[1]).length, durs(now[2]), sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8];
          });
          check('MO-flows-1: a new line fades in at the foot (--motion-fast, no height: the scroll to the end is not held up); the lines already shown are the same elements, not moving',
            got, [3, true, 0, [120], true]);
          for (const an of document.getAnimations()) an.finish();
          CREW.transcript[CREW.ID12] = [line('First pass done.'), { role: 'assistant', at: new Date().toISOString(), text: 'One thing is yours.', tools: [{ name: 'AskUserQuestion', detail: 'Retry 503 as well?' }] }];
          const pin = await drawn(() => !!$1('#rpAgent .af-asks'), () => durs($1('#rpAgent .af-asks')));
          check('MO-flows-1: the pinned question comes in by its height (--motion-fast fade, --motion-size height)', pin, [120, 170]);
          for (const an of document.getAnimations()) an.finish();
          CREW.transcript[CREW.ID12] = [line('First pass done.'), line('Answered.')];
          const gone = await drawn(() => !!$1('#rpAgent .af-asks.mo-ghost'), () => { const g = $1('#rpAgent .af-asks.mo-ghost'); return [g.inert, durs(g), !$1('#rpAgent .af-asks:not(.mo-ghost)')]; });
          check('MO-flows-1: an answered question\'s band closes by its height as a ghost no one can click; none is left in the feed', gone, [true, [120, 170], true]);
          for (const an of document.getAnimations()) an.finish();
          // b8deep r20: the feed head is drawn in place: the tabs stay the same buttons, the state word
          // cross-fades, Stop goes and comes by its width
          const head = $1('#rpAgent .af-head'), tabs0 = [...head.querySelectorAll('.af-tab')], word0 = head.querySelector('.af-state');
          const headDrawn = test => new Promise(resolve => {
            const mo = new MutationObserver(() => { const v = test(); if (v) { mo.disconnect(); resolve(v); } });
            mo.observe(head, { childList: true, subtree: true, characterData: true, attributes: true });
            setTimeout(() => { mo.disconnect(); resolve(null); }, 8000);
          });
          const stopped = headDrawn(() => { const g = head.querySelector('.af-stop.mo-ghost'); return g && [g.inert, durs(g), [...head.querySelectorAll('.af-tab')].every((b, i) => b === tabs0[i]), head.querySelector('.af-state') === word0, durs(word0)]; });
          CREW.working = false;
          await CB.dash.refresh();
          check('b8deep r20: the agent stopping: Stop leaves by its width as a ghost no one can click, the tabs stay the same buttons, the state word cross-fades in its place',
            await stopped, [true, [120, 170], true, true, [100, 170]]);
          for (const an of document.getAnimations()) an.finish();
          await sleep(30);
          const working = headDrawn(() => { const b = head.querySelector('.af-stop:not(.mo-ghost)'); return b && [durs(b), !head.querySelector('.af-stop.mo-ghost')]; });
          CREW.working = true;
          await CB.dash.refresh();
          check('b8deep r20: the agent working again: Stop comes in by its width (--motion-fast fade, --motion-size width)', await working, [[120, 170], true]);
          for (const an of document.getAnimations()) an.finish();
        } finally { CB.motion.reduced(null); }
        CB.motion.reduced(true);
        CREW.transcript[CREW.ID12] = [line('First pass done.'), line('Answered.'), line('Under reduced motion.')];
        await upon(() => /Under reduced motion/.test($1('#rpAgent .af-scroll').textContent), 8000);
        check('MO-flows-1: under reduced motion a new line only appears', document.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition) && x.playState === 'running').length, 0);
        CB.motion.reduced(null);
        CREW.transcript[CREW.ID12] = [{ role: 'assistant', text: 'Retrying the uploads.', tools: [{ name: 'Write', detail: 'api/export.go' }, { name: 'Bash', detail: 'go test ./...' }] }];
        await until(() => /Retrying the uploads/.test($1('#rpAgent .af-scroll').textContent), 8000);
      }

      // ---- the landing (D41): a prompt ask shows the agent's terminal and docks nothing over it;
      // only a message of your own docks the composer; a document's ask is answered in place
      const sent = [], answerWas = CB.asks.answer, showWas = CB.term.show, promptWas = CB.term.toPrompt, termCalls = [];
      CB.asks.answer = async (ask, how) => { sent.push([ask.id, how]); return { status: 'delivered' }; };
      CB.term.show = (name, o) => { termCalls.push(['show', name, o && o.workspace]); return Promise.resolve(true); };
      CB.term.toPrompt = () => { termCalls.push(['toPrompt']); return true; };
      const it12 = CB.inventory.get(P.a12);
      const choice = { id: 'q-land', kind: 'question', title: 'Retry 503 as well?', key: 'ACME-12', workspace: P.a12, state: 'open', options: [{ label: 'Yes, 503 too' }, { label: 'Only 502' }] };
      CB.panes.show('agent');
      CB.crew.message(P.a12, choice);
      await until(() => termCalls.length === 2);
      check('Answer… on a prompt ask with options shows the agent\'s terminal tab and puts the keyboard at its prompt', [termCalls, CB.panes.active('bottom')], [[['show', 'ACME-12', P.a12], ['toPrompt']], 'terminal']);
      check('nothing is docked over the terminal and the question is not repeated: no composer, no option chips, no header box',
        [!!$1('.land-compose'), CB.landing.shown(), document.querySelectorAll('.lc-o, .lc-dec, .lc-q').length, !!$1('#wshead .ask-composer'), /Retry 503 as well\?/.test($1('#rpTerm').textContent)], [false, '', 0, false, false]);
      check('nothing was answered for the user', sent, []);
      for (const kind of ['turn', 'waiting', 'poll']) {
        const how = CB.landing.open({ item: it12, ask: { ...choice, id: 'q-' + kind, kind }, session: 'ACME-12' });
        check(`a ${kind} ask lands on the terminal alone`, [how, !!$1('.land-compose')], ['terminal', false]);
      }
      const plain = CB.landing.open({ item: it12, ask: { id: 'q-plain', kind: 'question', title: 'Anything else?', key: 'ACME-12', workspace: P.a12, state: 'open' }, session: 'ACME-12' });
      check('a plain question goes to the terminal too', [plain, !!$1('.land-compose'), CB.panes.active('bottom')], ['terminal', false, 'terminal']);

      const pastesWas = posted('/api/sessions/paste').length;
      CB.crew.message(P.a12);
      await until(() => !!$1('.land-compose textarea') && document.activeElement === $1('.land-compose textarea'));
      const lc = $1('.land-compose');
      check('Write a message… docks the composer above the terminal, the keyboard in it, free text only',
        [CB.landing.shown(), lc.nextElementSibling === $1('#bTerm'), document.activeElement === $1('.land-compose textarea'), text('.land-compose .lc-to'), lc.querySelectorAll('.lc-o, .lc-dec, .lc-q').length, text('.land-compose [data-lc="send"]'), $1('.land-compose [data-lc="send"]').disabled],
        [P.a12, true, true, 'Message ACME-12\'s agent', 0, 'Send', true]);
      check('the header keeps no composer of its own', !!$1('#wshead .ask-composer'), false);
      const ta = $1('.land-compose textarea');
      ta.value = 'Also cover 504.';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      $1('.land-compose [data-lc="send"]').click();
      await until(() => posted('/api/sessions/paste').length === pastesWas + 1 && !$1('.land-compose'));
      check('Send pastes the message to the session and the composer goes', [posted('/api/sessions/paste').pop(), !!$1('.land-compose'), sent], [{ name: 'ACME-12', text: 'Also cover 504.\r' }, false, []]);
      CB.crew.message(P.a12);
      await until(() => !!$1('.land-compose textarea'));
      $1('.land-compose textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      check('Esc closes it', !!$1('.land-compose'), false);

      CB.panes.show('agent');
      termCalls.length = 0;
      for (const [label, ask] of [['a criterion\'s question', { ...choice, id: 's-r06', ref: 'R-06' }], ['a hand-off question', { ...choice, id: 'handoff:q1' }], ['a plan decision', { ...choice, id: 'd-1', kind: 'decision' }]]) {
        CB.crew.message(P.a12, ask);
        await until(() => !!$1('#wshead .ask-composer textarea'));
        check(`${label} is answered in place: the box under the header, the terminal left alone`, [!!$1('#wshead .ask-composer textarea'), !!$1('.land-compose'), termCalls, CB.panes.active('bottom')], [true, false, [], 'agent']);
        $1('#wshead .ask-composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }

      // ---- a3-29: Decide… lands where the question is: the agent's prompt while the plan holds no open
      // decision, the Plan, docked, while it holds some; nothing is maximized either way
      {
        const dec = { id: 'd-pick', kind: 'decision', title: 'Pick the retry policy', key: 'ACME-12', workspace: P.a12, state: 'open', options: [{ label: 'Exponential' }, { label: 'Fixed' }] };
        let planOpen = 0, on = true;
        CB.inventory.addSource('a3-29', () => ({ asks: on ? [dec] : [] }));
        CB.inventory.addEnricher('a3-29', it => { if (on && it.path === P.a12) it.planOpen = planOpen; });
        const odWas = CB.plan && CB.plan.openDecisions;
        if (CB.plan) CB.plan.openDecisions = path => (path === P.a12 ? planOpen : undefined);
        const maxed = () => ['left', 'right', 'bottom'].filter(slot => CB.panes.maximized(slot));
        const decideNow = () => CB.shell.primary.candidatesFor(CB.inventory.get(P.a12)).find(c => c.id === steputil.ANSWER_ASK && c.label === 'Decide…') || null;
        CB.inventory.refresh();
        await until(() => !!decideNow());
        const planWas = CB.panes.visible('plan');
        termCalls.length = 0;
        decideNow().run();
        await until(() => termCalls.length >= 2, 3000);
        check('Decide… with no open decision in the plan puts the keyboard at the agent\'s prompt; nothing is maximized, the Plan pane as it was',
          [termCalls.map(c => c[0]), maxed(), CB.panes.visible('plan')], [['show', 'toPrompt'], [], planWas]);
        planOpen = 2;
        CB.inventory.refresh();
        await until(() => CB.inventory.get(P.a12).planOpen === 2);
        termCalls.length = 0;
        decideNow().run();
        await until(() => CB.panes.visible('plan'), 3000);
        check('with 2 open decisions it opens the Plan, docked, and leaves the terminal alone', [CB.panes.visible('plan'), maxed(), termCalls], [true, [], []]);
        on = false;
        if (CB.plan) CB.plan.openDecisions = odWas;
        CB.inventory.refresh();
      }
      // ---- r32-2: a decision's questions and options show their `code` spans as code, no raw backtick
      {
        const dec = { id: 'd-code', kind: 'decision', title: 'Two questions', key: 'ACME-12', workspace: P.a12, state: 'open',
          questions: [{ text: 'Keep the `cursor` in `jobs`?', options: [{ label: 'Yes, in `jobs`' }, { label: 'No' }] }, { text: 'Retry a `5xx` once?', options: [] }] };
        let on = true;
        CB.inventory.addSource('r32-2', () => ({ asks: on ? [dec] : [] }));
        CB.inventory.refresh();
        CB.panes.show('agent');
        await until(() => document.querySelectorAll('#rpAgent .af-qp').length === 2, 8000);
        const qps = [...document.querySelectorAll('#rpAgent .af-qp')], opt = $1('#rpAgent .af-qo li');
        check('a decision\'s questions and options show their code spans as code, in the code face, no backtick left',
          [qps.map(p => [...p.querySelectorAll('code')].map(c => c.textContent)), [...opt.querySelectorAll('code')].map(c => c.textContent), /`/.test(qps.map(p => p.textContent).join('') + opt.textContent),
            !!qps[0].querySelector('code') && /mono|Mono|Menlo|Courier/i.test(getComputedStyle(qps[0].querySelector('code')).fontFamily), qps[0].textContent],
          [[['cursor', 'jobs'], ['5xx']], ['jobs'], false, true, 'Keep the cursor in jobs?']);
        on = false;
        CB.inventory.refresh();
      }
      // ---- Z7-10: a decision of five long questions is a compact list: regular weight, two lines each,
      // the one to answer now marked, the band a third of the feed at most and scrolling
      {
        const long = n => `Round ${n}, the \`reason\` on refused entries. Edge drops it on decode and a test pins that it is not forwarded; the console never sees it, and no job fails with it, so merging both would overload the constant. What should we do?`;
        const dec = { id: 'd-five', kind: 'decision', title: 'Five questions', key: 'ACME-12', workspace: P.a12, state: 'open',
          questions: [1, 2, 3, 4, 5].map(n => ({ text: long(n), options: [{ label: 'Drop the reason (Recommended)' }, { label: 'Own type' }, { label: 'Keep as is' }] })) };
        CB.inventory.addSource('z7-10', () => ({ asks: [dec] }));
        CB.inventory.refresh();
        CB.panes.show('agent');
        await until(() => document.querySelectorAll('#rpAgent .af-qp').length === 5, 8000);
        const qps = [...document.querySelectorAll('#rpAgent .af-qp')], band = $1('#rpAgent .af-asks'), feed = $1('#rpAgent .af-feed');
        const lineH = parseFloat(getComputedStyle(qps[0]).lineHeight);
        check('Z7-10: the questions read in regular weight, two lines at most, the whole in the tooltip',
          [qps.map(p => getComputedStyle(p).fontWeight), qps.every(p => p.getBoundingClientRect().height <= 2 * lineH + 1), qps[0].title === long(1).replace(/`/g, '`')],
          [['400', '400', '400', '400', '400'], true, true]);
        check('Z7-10: the one to answer now is marked, the others not', [...document.querySelectorAll('#rpAgent .af-qi')].map(x => x.classList.contains('on')), [true, false, false, false, false]);
        check('Z7-10: the options of each are one line', [...document.querySelectorAll('#rpAgent .af-qo')].map(o => Math.round(o.getBoundingClientRect().height) <= Math.ceil(parseFloat(getComputedStyle(o).lineHeight)) + 1), [true, true, true, true, true]);
        check('Z7-10: the band takes a third of the feed at most, and scrolls the rest',
          [band.getBoundingClientRect().height <= feed.getBoundingClientRect().height * 0.34 + 1, band.scrollHeight > band.clientHeight, getComputedStyle(band).overflowY], [true, true, 'auto']);
        CB.inventory.addSource('z7-10', () => ({ asks: [] }));
        CB.inventory.refresh();
      }
      CB.asks.answer = answerWas; CB.term.show = showWas; CB.term.toPrompt = promptWas;

      // ---- a3-19: an agent gone mid-work offers Resume (the same conversation) first, a fresh start second
      CREW.held.clear(); CREW.gone = true;
      CB.ws.open(P.a12);
      await CB.dash.refresh();
      await until(() => S.pid === 'acme-12' && text('#wshead [data-wh="primary"]') === 'Resume');
      check('an agent gone mid-work: a red chip whose one segment is Resume (grey while its terminal, open below, offers the orange one)', [chip().slice(0, 5), /claude --resume/.test($1('#wshead .cseg').title)], [['stop', 'fail', 'Agent stopped', 'during Implement', 'Resume'], true]);
      const resumes = () => posted('/api/tickets/resume').length;
      const before = resumes();
      $1('#wshead [data-wh="primary"]').click();
      await until(() => resumes() === before + 1);
      check('Resume resumes the ticket\'s own conversation in one click, no dialog', [posted('/api/tickets/resume')[before].key, !!$1('.modal.dash-start')], ['ACME-12', false]);
      CREW.noConversation = true;
      // the first Resume's write settles first (its button is busy until then; netsched.js adds a few ticks)
      await until(() => text('#wshead [data-wh="primary"]') === 'Resume' && !$1('#wshead [data-wh="primary"][aria-busy]'));
      $1('#wshead [data-wh="primary"]').click();
      await until(() => $1('.modal.dash-start'));
      check('with no conversation kept, the fresh start is second: the start dialog, on the ticket', [($1('.modal.dash-start .tk') || {}).value, /^Continue ACME-12/.test(text('.modal.dash-start h2'))], ['ACME-12', true]);
      $1('.modal.dash-start .btn.cancel').click();
      CREW.gone = false; CREW.noConversation = false;
      await CB.dash.refresh();

      // ---- the ask bar with two asks: room, the stepper both ways, and what moves
      CREW.working = false;
      const TWO = [1, 2].map(n => ({ id: 'two-' + n, kind: 'decision', title: `Answer session ${n}'s gate questions`, key: 'ACME-12', workspace: P.a12, state: 'open' }));
      let two = true, nt = false;
      CB.inventory.addSource('crewcases', () => ({ asks: two ? TWO : [] }));
      CB.inventory.addEnricher('crewcases', it => { if (nt && it.path === P.a12) it.key = 'nt-retry-the-export-uploads'; });
      await CB.dash.refresh();
      await until(() => text('#wshead .sc .cn') === '1 of 3');
      const nav = dir => $1(`#wshead .cnb[data-chip-step="${dir}"]`);
      const ask = () => [text('#wshead .sc .cw'), text('#wshead .sc .cd'), text('#wshead .sc .cn'), $1('#wshead .sc').dataset.slide || ''];
      // the one ask order (steputil.askOrder): the two decisions first, the session's turn that merely ended last
      check('several asks (the session\'s prompt and two decisions): the word names the kind, the stepper counts them, back and next are real buttons', [ask(), [nav(-1), nav(1)].map(b => [b.tagName, b.getAttribute('aria-label'), b.offsetWidth >= 20 && b.offsetHeight >= 20])],
        [['Decision', 'Answer session 1\'s gate questions', '1 of 3', ''], [['BUTTON', 'Previous ask', true], ['BUTTON', 'Next ask', true]]]);
      { const tall = e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [r.height < 24, ...[-11, 11].map(dy => { const at = document.elementFromPoint(x, y + dy); return !!at && (at === e || e.contains(at)); })]; };
        check('the ask\'s back and next are 24px wide, drawn 22 tall, and take 24px of clicks up and down (N-R9)',
          [[nav(-1), nav(1)].map(tall).every(t => t[0] && t[1] && t[2]), [nav(-1), nav(1)].map(b => b.offsetWidth)], [true, [24, 24]]); }
      const paneWas = [CB.panes.visible('plan'), CB.panes.active('bottom')];
      nav(1).click();
      settleDraws();
      check('next shows the second ask, sliding in from the right', ask(), ['Decision', 'Answer session 2\'s gate questions', '2 of 3', 'next']);
      check('the slide is off for reduced motion (the run forces it)', getComputedStyle($1('#wshead .sc .cd')).animationName, 'none');
      nav(1).click();
      check('next again shows the third', ask().slice(1), ['Reply to the session', '3 of 3', 'next']);
      nav(1).click();
      check('next at the end goes round to the first', ask().slice(1), ['Answer session 1\'s gate questions', '1 of 3', 'next']);
      nav(-1).click();
      check('back at the start goes round to the last, sliding in from the left', ask().slice(1), ['Reply to the session', '3 of 3', 'back']);
      nav(-1).click();
      check('back again shows the one before', ask().slice(1), ['Answer session 2\'s gate questions', '2 of 3', 'back']);
      settleDraws();
      check('a click on the stepper never runs the chip\'s action', [CB.panes.visible('plan'), CB.panes.active('bottom')], paneWas);
      $1('#wshead .sc').focus();
      press($1('#wshead .sc'), 'ArrowRight');
      check('→ on the focused chip is next, and the chip keeps the keyboard', [ask().slice(2), document.activeElement === $1('#wshead .sc')], [['3 of 3', 'next'], true]);
      press($1('#wshead .sc'), 'ArrowLeft');
      check('← is back', ask().slice(2), ['2 of 3', 'back']);
      const drawnWas = $1('#wshead .sc');
      CB.wsHeader.render();
      check('a redraw with nothing changed draws and moves nothing', $1('#wshead .sc') === drawnWas, true);
      CB.inventory.refresh();
      await sleep(300);
      check('the header at rest: the ask it was stepped to stays, nothing overlaps', [ask().slice(0, 3), apart()], [['Decision', 'Answer session 2\'s gate questions', '2 of 3'], true]);

      const headEl = $1('#wshead'), line = $1('#wsheadLine1');
      for (const w of [1280, 1440, 2560]) {
        headEl.style.width = w + 'px';
        await sleep(60);
        drawn();
        const c = $1('#wshead .sc'), seg = $1('#wshead .cseg');
        check(`the header ${w}px wide: the ask shows whole, nothing overlaps or overflows, the action is a full button`,
          [cut($1('#wshead .sc .cd')), cut($1('#wshead .sc .cw')), apart(), line.scrollWidth <= line.clientWidth, seg.offsetWidth >= 96, seg.offsetHeight === c.offsetHeight, headEl.offsetHeight], [false, false, true, true, true, true, 32]);
        check(`the header ${w}px wide: the chip is as wide as its short text and sits at the centre of the whole bar, or where that does not clear the sides by 16px, in the middle of the free gap`,
          [offCentre() <= 2 || (w < 2560 && inGap() && sides().every(g => g >= 16)), between(), c.offsetWidth < 720], [true, true, true]);
        // the bar is set to w here, wider than the window's strip, so the last icon is held to the
        // line's end: 6px of padding and half its 24px, the strip column's 18.5px within 1px
        const icons = icon(), gaps = icons.slice(1).map((r, i) => r.left - icons[i].right), end = line.getBoundingClientRect().right - mid(icons[icons.length - 1]);
        check(`the header ${w}px wide: the right icons are 24px targets, 0.6% of the bar apart (4 to 12px), the last 18 to 19px from the line's end`,
          [icons.length >= 2, icons.every(r => r.width === 24 && r.height === 24), gaps.map(g => Math.round(g * 10) / 10), end >= 18 && end <= 19],
          [true, true, gaps.map(() => ({ 1280: 7.7, 1440: 8.6, 2560: 12 })[w]), true]);
      }
      headEl.style.width = '820px';
      await sleep(60);
      drawn();
      check('a full line gives the title up first, then the chip\'s detail; the word, the stepper and the action stay', [shown('#wshead .wh-title'), shown('#wshead .sc .cd'), text('#wshead .sc .cw'), text('#wshead .sc .cn'), $1('#wshead .cseg').offsetWidth >= 96, apart(), line.scrollWidth <= line.clientWidth], [false, false, 'Decision', '2 of 3', true, true, true]);
      headEl.style.width = '';
      drawn();
      // ---- the owner's chip gap: the true centre where it clears both groups by 16px, else the middle
      // of the free gap; a title change moves it with an ease, never a jump
      {
        // titled answers the chip's animations as the title lands, and after the header's redraw
        const chipMoves = () => { const sc = $1('#wshead .wh-right > .sc'); return sc ? sc.getAnimations().length : 0; };
        const titled = async t => { window.__chipTitle = t; CB.inventory.refresh(); await upon(() => text('#wshead .wh-title') === (t || text('#wshead .wh-title'))); const landed = chipMoves(); await sleep(120); drawn(); return [landed, chipMoves()]; };
        CB.inventory.addEnricher('chip-gap-title', it => { if (window.__chipTitle && it && it.path === CB.ws.current()) it.title = window.__chipTitle; });
        const LONG_TITLE = 'Export every invoice of the quarter as one CSV file, with the tax per line and the totals checked against the ledger';
        headEl.style.width = '1440px';
        await titled('Tax');
        check('a short title: the chip at the line\'s true centre, within 1px', offCentre() <= 1, true);
        CB.motion.reduced(false);
        // every ease of the chip's place the title change starts (a later redraw may take one over)
        const resizeWas = CB.motion.resize, eases = [];
        CB.motion.resize = (...args) => { const out = resizeWas(...args); for (const an of out || []) if ('marginLeft' in an.effect.getKeyframes()[0]) eases.push(Math.round(an.effect.getTiming().duration)); return out; };
        await titled(LONG_TITLE);
        CB.motion.resize = resizeWas;
        const eased = eases.length > 0 && eases.every(d => d === 170);
        document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
        await sleep(0);
        CB.motion.reduced(null);
        drawn();
        const [l, r] = sides();
        check('a long title that the centre would touch: the chip in the middle of the free gap, its sides equal within 1px and 16px or more, moved there with an ease over --motion-size',
          [offCentre() > 1, Math.abs(l - r) <= 1, l >= 16 && r >= 16, eased], [true, true, true, true]);
        headEl.style.width = '820px';
        await titled(LONG_TITLE + ', and the README that says how');
        check('a title too long for the chip\'s room: the title gives up first, the chip is cut with "…" to its cap, and still in the middle of its gap',
          [$1('#wshead .wh-title').scrollWidth > $1('#wshead .wh-title').clientWidth || !shown('#wshead .wh-title'), cut($1('#wshead .sc .cd')) || !shown('#wshead .sc .cd'), inGap(), apart()], [true, true, true, true]);
        check('under reduced motion it moves with no animation, as the title lands or after', await titled('Tax'), [0, 0]);
        window.__chipTitle = null;
        CB.inventory.refresh();
        await sleep(200);
        headEl.style.width = '';
        drawn();
      }
      // ---- r13 (W65-6, W63-7): where the line is full (a long title, the chip in the gap) Next ask eases
      // the chip's box as at 2560, the title giving way frame by frame; its room is the same whatever
      // widths came before, and a narrower window eases it from the box it had, not a squeezed one
      {
        const LONG_TITLE = 'Export every invoice of the quarter as one CSV file, with the tax per line and the totals checked against the ledger';
        CB.inventory.addEnricher('chip-r13-title', it => { if (window.__chipTitle13 && it && it.path === CB.ws.current()) it.title = window.__chipTitle13; });
        const titlesWas = TWO.map(t => t.title);
        TWO[0].title = 'Tax?';
        TWO[1].title = 'Split the CSV by month, or one file for the quarter with a month column and a total row?';
        window.__chipTitle13 = LONG_TITLE;
        CB.inventory.refresh();
        await until(() => text('#wshead .wh-title') === LONG_TITLE);
        const scBox = () => { const r = $1('#wshead .wh-right > .sc').getBoundingClientRect(); return { l: r.left, w: r.width }; };
        const settle = async () => { await sleep(0); for (const a of document.getAnimations()) if (a.effect && a.effect.getTiming().iterations !== Infinity) a.finish(); await sleep(0); };
        const within = (m, a, b) => Math.abs(a - b) < 0.5 || (m > Math.min(a, b) + 0.5 && m < Math.max(a, b) - 0.5);
        const rows = [];
        for (const w of [1280, 1440, 2560]) {
          headEl.style.width = w + 'px';
          await sleep(80);
          drawn();
          await settle();
          for (let i = 0; i < 4 && text('#wshead .sc .cd') !== 'Tax?'; i++) { $1('#wshead [data-chip-step="1"]').click(); await settle(); }
          const from = scBox(), gap = w < 2560 ? inGap() && offCentre() > 2 : offCentre() <= 2;
          CB.motion.reduced(false);
          $1('#wshead [data-chip-step="1"]').click();
          const sc = $1('#wshead .wh-right > .sc'), runs = document.getAnimations().filter(a => a.effect && a.effect.target && (a.effect.target === sc || a.effect.target === sc.parentElement) && a.effect.getTiming().iterations !== Infinity);
          for (const a of runs) { a.pause(); a.currentTime = a.effect.getTiming().duration / 2; }
          const mid = scBox();
          for (const a of runs) a.finish();
          const last = scBox();
          await sleep(0);
          CB.motion.reduced(null);
          drawn();
          await settle();
          const rest = scBox();
          rows.push([w, gap, Math.abs(from.w - rest.w) >= 1, runs.length > 0, within(mid.w, from.w, rest.w) && within(mid.l, from.l, rest.l) && (Math.abs(mid.w - from.w) >= 0.5 || Math.abs(mid.l - from.l) >= 0.5), Math.abs(last.w - rest.w) < 0.5 && Math.abs(last.l - rest.l) < 0.5]);
        }
        check('Next ask where the chip\'s box changes, at 1280 and 1440 in the gap and at 2560 at the centre: it eases, halfway between its old box and its new one, and its last frame is its box at rest',
          rows, [1280, 1440, 2560].map(w => [w, true, true, true, true, true]));

        headEl.style.width = '1280px';
        await sleep(80);
        drawn();
        await settle();
        const fresh = scBox().w;
        headEl.style.width = '2560px';
        CB.wsHeader.fit();
        await settle();
        const wide = scBox().w;
        // the runner's Chrome delivers no ResizeObserver callbacks: fit() is what the header's runs
        CB.motion.reduced(false);
        headEl.style.width = '1280px';
        CB.wsHeader.fit();
        const narrowing = $1('#wshead .wh-right > .sc').getAnimations().map(a => parseFloat(a.effect.getKeyframes()[0].width)).filter(Number.isFinite);
        CB.motion.reduced(null);
        await settle();
        const back = scBox().w;
        check('the chip\'s room at 1280 is the same fresh and after 2560, and narrowing the line eases it from the width it had there, not a squeezed one',
          [Math.abs(fresh - back) < 0.5, narrowing.length > 0 && Math.abs(narrowing[0] - wide) < 0.5], [true, true]);

        // W65-2: where the line is full the detail never shows as a lone "…": it shows its first word
        // whole (a count with its noun) or is dropped, its words then in the chip's tooltip
        const askWas = text('#wshead .sc .cd');
        for (let i = 0; i < 4 && text('#wshead .sc .cd') !== 'Tax?'; i++) { $1('#wshead [data-chip-step="1"]').click(); await settle(); }
        const firstShows = cd => {
          const t = cd.firstChild, m = t && /^\s*(\d[\d,.]*\s+)?\S+/.exec(t.data);
          if (!m) return true;
          const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, m[0].length);
          return cd.scrollWidth <= cd.clientWidth + 1 || r.getBoundingClientRect().right + 0.5 <= cd.getBoundingClientRect().right - parseFloat(getComputedStyle(cd).fontSize);
        };
        // the left side holds its room (a long stepper, say), so the right group gives way and the
        // chip's detail, the first to shrink, with it
        const titleEl = $1('#wshead .wh-title'), minWas = titleEl.style.minWidth;
        titleEl.style.minWidth = '520px';
        const lone = [], dropped = [], tipped = [];
        for (let w = 1280; w >= 904; w -= 8) {
          headEl.style.width = w + 'px';
          CB.wsHeader.fit();
          await settle();
          const cd = $1('#wshead .wh-right > .sc .cd'), sc = $1('#wshead .wh-right > .sc');
          if (!cd || getComputedStyle(cd).display === 'none') { if (cd && cd.classList.contains('cd-gone')) { dropped.push(w); tipped.push((sc.title || '').includes('Tax?')); } continue; }
          if (!firstShows(cd)) lone.push(w);
        }
        titleEl.style.minWidth = minWas;
        headEl.style.width = '1280px';
        CB.wsHeader.fit();
        await settle();
        const shownAgain = !!$1('#wshead .wh-right > .sc .cd:not(.cd-gone)');
        for (let i = 0; i < 4 && text('#wshead .sc .cd') !== askWas; i++) { $1('#wshead [data-chip-step="1"]').click(); await settle(); }
        check('narrowing the line from 1280 to 904 with a short ask ("Tax?"), the detail shows its first word whole or is dropped, never a lone "…"; dropped, its words are in the chip\'s tooltip, and with the room back it shows again',
          [lone, dropped.length > 0, tipped.every(Boolean), shownAgain], [[], true, true, true]);

        TWO.forEach((t, i) => { t.title = titlesWas[i]; });
        window.__chipTitle13 = null;
        CB.inventory.refresh();
        await sleep(200);
        headEl.style.width = '';
        drawn();
        await settle();
      }
      { const strip = [...document.querySelectorAll('#rstrip .vs-btn')].find(b => !b.classList.contains('hidden') && b.getClientRects().length), icons = icon();
        check('at the page\'s own width the last header icon sits over the right strip\'s icon column, within 1px',
          [!!strip, !!strip && Math.abs(mid(icons[icons.length - 1]) - mid(strip.getBoundingClientRect())) <= 1], [true, true]); }

      // ---- an ask a paragraph long (N-C1): one line, its end cut; the key, the segments and the stage word whole
      const LONG = `2 decisions: ACME-12 pass 5 found two ways. ${'The exporter writes each invoice twice when a retry fires during a slow upload, and the totals are computed too early. '.repeat(5)}Which of the two do you want?`;
      // the header rests on the second ask (2 of 3), the second decision
      const titleWas = TWO[1].title;
      TWO[1].title = LONG;
      CB.inventory.refresh();
      await until(() => ($1('#wshead .sc').title || '').length > 500);
      headEl.style.width = '1280px';
      await sleep(80);
      drawn();
      const whole = sel => { const e = $1(sel); return !!e && e.offsetWidth > 0 && e.scrollWidth <= e.clientWidth + 1; };
      const bar = $1('#wshead .wh-right').getBoundingClientRect(), segs = $1('#wshead .wh-segs').getBoundingClientRect();
      check('a 600-character ask at 1280: the key, the segments and the stage word stay whole, the chip is cut between them and overlaps nothing',
        [LONG.length >= 600, whole('#wshead .wh-key'), whole('#wshead .wh-step'), $1('#wshead .wh-title').offsetWidth > 40, segs.width > 0 && segs.right <= bar.left, between(), apart(), line.scrollWidth <= line.clientWidth, headEl.offsetHeight],
        [true, true, true, true, true, true, true, true, 32]);
      check('it says what is asked on one line, not the count again or the key; the whole of it is the tooltip, there before any hover',
        [text('#wshead .sc .cd'), /^Decision: Pass 5 found two ways\. /.test($1('#wshead .sc').title), /Which of the two do you want\?$/.test($1('#wshead .sc').title)], ['Which of the two do you want?', true, true]);
      { TWO[1].title = `ACME-12 pass 5 found two ways. ${'Which of the two ways of writing each invoice once do you want, '.repeat(4)}the first or the second?`;
        CB.inventory.refresh();
        await until(() => /the first or the second\?$/.test(text('#wshead .sc .cd')));
        const gapsAt = [];
        for (const w of [1280, 1440, 2560]) {
          headEl.style.width = w + 'px';
          await sleep(80);
          drawn();
          gapsAt.push([w, w < 2560 ? offCentre() <= 2 || inGap() : offCentre() <= 2, between(), apart(), whole('#wshead .wh-key'), whole('#wshead .wh-title'), whole('#wshead .wh-step'), line.scrollWidth <= line.clientWidth, cut($1('#wshead .sc .cd')), $1('#wshead .sc .cl').offsetWidth <= 720, /the first or the second\?$/.test($1('#wshead .sc').title)]);
        }
        check('a long ask at 1280, 1440 and 2560: the chip grows to its cap and no further, its end cut and the whole line in its tooltip; centred on the bar at 2560, and at the narrower widths cut between the sides, which stay whole',
          gapsAt, [1280, 1440, 2560].map(w => [w, true, true, true, true, true, true, true, true, true, true])); }
      TWO[1].title = 'ACME-12 pass 5 found two ways. Which of the two do you want?';
      CB.inventory.refresh();
      headEl.style.width = '2560px';
      await until(() => text('#wshead .sc .cd') === 'Pass 5 found two ways. Which of the two do you want?');
      check('with room to spare the ask shows whole, not only its last sentence, and needs no tooltip', [text('#wshead .sc .cd'), $1('#wshead .sc').hasAttribute('title')], ['Pass 5 found two ways. Which of the two do you want?', false]);
      { const LEAD = 'Your update session reports that the plugins have new versions. Before I next use any of them I need to know where the change belongs.';
        const ASKS = 'Should I make the skill and code changes in the worktree checkout?';
        const was = { ...TWO[1] };
        Object.assign(TWO[1], { kind: 'turn', title: 'Reply to the session', detail: LEAD.slice(0, 99) + '…', message: `${LEAD}\n\n- the skill\n- the code\n\n${ASKS}` });
        CB.inventory.refresh();
        await until(() => text('#wshead .sc .cd') === ASKS);
        const cd = $1('#wshead .sc .cd');
        check('at 2560 a session\'s turn shows the question it asks, whole, though it comes after its first 100 characters; no cut excerpt reaches the header, and the tooltip holds the whole message (N-T11)',
          [LEAD.length > 100, text('#wshead .sc .cd'), cd.scrollWidth <= cd.clientWidth + 1, /\.\.\.|…/.test(cd.textContent), ($1('#wshead .sc').title || $1('#wshead .sc').getAttribute('aria-label') || '').includes('where the change belongs')],
          [true, ASKS, true, false, true]);
        for (const k of Object.keys(TWO[1])) delete TWO[1][k];
        Object.assign(TWO[1], was); }
      headEl.style.width = '';
      drawn();
      TWO[1].title = titleWas;
      CB.inventory.refresh();
      await until(() => text('#wshead .sc .cd') === titleWas);

      // ---- new words ease the chip from its old width and place to the new ones. The run forces
      // reduced motion, so the one assertion turns it off; the redraw is read as it lands, before any
      // later redraw could cancel the ease
      { headEl.style.width = '1440px';
        drawn();
        const px = v => Math.round(parseFloat(v) || 0);
        // W58-10: with the shell's way back in the line, as whenever you came from Home or the Board
        line.insertAdjacentHTML('afterbegin', '<button type="button" class="tab-back" data-back>Back</button>');
        const backNode = line.querySelector(':scope > [data-back]');
        // the old place is the chip's once the way back is in and the header has drawn (a frame comes
        // before the inventory's answer does): the way back moves the chip itself
        await sleep(0);
        settleDraws();
        const sc0 = $1('#wshead .wh-right > .sc'), from = [px(sc0.getBoundingClientRect().width), px(getComputedStyle(sc0).marginLeft)];
        const mm = window.matchMedia;
        window.matchMedia = q => /prefers-reduced-motion/.test(q) ? { matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm.call(window, q);
        // the ease is held where it starts, in the same task as the redraw, so the check below reads it
        // whatever time passes before it (a busy run's frames finished it first, W58-10's flake); a
        // redraw that cancelled or restarted it is still seen
        let held = [];
        const eased = new Promise(done => { const mo = new MutationObserver(() => { mo.disconnect(); const sc = $1('#wshead .wh-right > .sc'); held = sc ? sc.getAnimations().filter(a => 'width' in a.effect.getKeyframes()[0]) : []; for (const a of held) a.pause(); done(sc ? sc.getAnimations().map(a => a.effect.getKeyframes()).filter(k => k.length && 'width' in k[0]).map(k => k.map(f => [px(f.width), px(f.marginLeft)])) : []); }); mo.observe(line, { childList: true }); });
        TWO[1].title = 'ACME-12 pass 5 found two ways of writing each invoice once. Which of the two ways do you want, the first or the second?';
        CB.inventory.refresh();
        const frames = await eased;
        await sleep(0); // the line's observers (the shell's, the header's) have run
        const live = $1('#wshead .wh-right > .sc').getAnimations().filter(a => 'width' in a.effect.getKeyframes()[0]);
        check('the ease outlives the redraw: the way back stays the same node, first in the line, and the width animation the redraw started is still the one on the chip, on --motion-size, neither cancelled nor restarted (W58-10)',
          [line.firstElementChild === backNode, held.length, live.map(a => [held.includes(a), a.playState, Math.round(a.effect.getTiming().duration)])], [true, 1, [[true, 'paused', 170]]]);
        for (const a of live) a.finish();
        window.matchMedia = mm;
        await sleep(300);
        const sc1 = $1('#wshead .wh-right > .sc'), to = [px(sc1.getBoundingClientRect().width), px(getComputedStyle(sc1).marginLeft)];
        check('new words ease the chip: one animation from its old width and place to the new ones (motion on for this one check)',
          [frames, from[0] !== to[0]], [[[from, to]], true]);
        backNode.remove();
        headEl.style.width = '';
        drawn();
        TWO[1].title = titleWas;
        CB.inventory.refresh();
        await until(() => text('#wshead .sc .cd') === titleWas); }

      // ---- a no-ticket workspace: the title alone, the key in its tooltip
      nt = true;
      CB.inventory.refresh();
      await until(() => !!$1('#wshead .wh-name'));
      check('a no-ticket workspace shows its title alone, the key in the tooltip', [!!$1('#wshead .wh-key'), text('#wshead .wh-name'), $1('#wshead .wh-name').title], [false, 'Retry the export uploads', 'Retry the export uploads (nt-retry-the-export-uploads)']);
      nt = false; two = false;
      CB.inventory.refresh();
      await until(() => !!$1('#wshead .wh-key') && !$1('#wshead .sc .cn'));

      // ---- the stage segments: a reached stage opens its page in its slot, one to come is inert
      let steps = [...document.querySelectorAll('#wsheadLine1 .wh-segs .step')];
      check('reached stages with a page are buttons; stages to come only name themselves',
        steps.map(s => [s.dataset.label, s.getAttribute('role') || '', s.title, getComputedStyle(s).cursor]),
        [['Research', '', 'Research', 'default'], ['Plan', 'button', 'Plan: open its page', 'pointer'], ['Implement', 'button', 'Implement: open its page', 'pointer'],
          ['QA', '', 'QA: not reached yet', 'default'], ['Review', '', 'Review: not reached yet', 'default'], ['Ship', '', 'Ship: not reached yet', 'default']]);
      check('every stage segment takes clicks over a 24px square, its bar drawn thinner (L-15)', [(els => els.map(e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [[0, -11], [0, 11], [-11, 0], [11, 0]].every(([dx, dy]) => { const at = document.elementFromPoint(x + dx, y + dy); return !!at && (at === e || e.contains(at)); }); }))(steps).every(Boolean), steps.length > 3, Math.round(steps[1].getBoundingClientRect().left - steps[0].getBoundingClientRect().left)], [true, true, 24]);
      const stops = () => steps.filter(x => x.tabIndex === 0).map(x => x.dataset.label);
      const stopsWas = stops();
      steps[2].focus();
      steps[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      const ring = getComputedStyle(document.activeElement);
      check('the segments are one tab stop, the current stage\'s; ←/→ walk the reached ones, the focused one ringed (N-C5)',
        [stopsWas, document.activeElement === steps[1], stops(), ring.outlineStyle, parseFloat(ring.outlineWidth) >= 1],
        [['Implement'], true, ['Plan'], document.activeElement.matches(':focus-visible') ? 'solid' : ring.outlineStyle, document.activeElement.matches(':focus-visible') ? true : parseFloat(ring.outlineWidth) >= 1]);
      steps[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      check('→ goes back, and stops at the last reached stage', [document.activeElement === steps[2], (steps[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })), document.activeElement === steps[2])], [true, true]);
      document.activeElement.blur();
      const maxed = () => ['left', 'right', 'bottom'].filter(sl => CB.panes.maximized(sl));
      CB.panes.hide('plan');
      steps[3].click();
      check('a click on a stage not reached does nothing', [CB.panes.visible('artifacts'), maxed()], [false, []]);
      steps[1].click();
      await until(() => CB.panes.visible('plan'));
      check('a click on a reached stage opens its pane in its slot, never maximized', [CB.panes.visible('plan'), maxed()], [true, []]);
      CB.panes.hide('plan');
      steps = null;
      press($1('#wsheadLine1 .step[data-step="plan"]'), 'Enter');
      check('Enter on a focused stage is the same', [CB.panes.visible('plan'), maxed()], [true, []]);
      check('the step word is the one word for where the ticket is', [text('#wsheadLine1 .wh-step'), steputil.stageWord(CB.inventory.get(P.a12))], ['Implement', 'Implement']);

      // ---- the keyboard reaches the rail and the header: the rail is one stop, before everything else
      const vis = el => el.getClientRects().length > 0 && !el.closest('.hidden');
      const tabStops = () => [...document.querySelectorAll('button, [href], input, select, textarea, [tabindex]')].filter(el => el.tabIndex >= 0 && !el.disabled && vis(el));
      const tap = k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
      CB.rail.refresh();
      const t0 = tabStops(), firstStop = t0[0];
      check('Tab from a fresh page lands on the rail, which is one stop', [!!firstStop.closest('.rail'), t0.filter(el => el.closest('.rail')).length], [true, 1]);
      firstStop.focus();
      tap('ArrowDown');
      const secondStop = document.activeElement;
      tap('ArrowDown');
      tap('ArrowUp');
      const t1 = tabStops(), railStops = t1.filter(el => el.closest('.rail'));
      check('Down and Up move along the rail, and Tab comes back to where the keyboard was', [secondStop !== firstStop && !!secondStop.closest('.rail'), document.activeElement === secondStop, railStops.length, railStops[0] === secondStop], [true, true, 1, true]);
      const headStops = t1.slice(t1.indexOf(secondStop) + 1).filter(el => el.closest('#wshead')), at = sel => headStops.findIndex(el => el.matches(sel));
      check('Tab goes on to the header: the chip, then the agent, then the workspace menu', [!!t1[t1.indexOf(secondStop) + 1].closest('#wshead, #homebar'), at('.sc') >= 0, at('.sc') < at('[data-wh="agent"]'), at('[data-wh="agent"]') < at('[data-wh="more"]')], [true, true, true, true]);
      const box = document.createElement('textarea');
      document.body.appendChild(box);
      box.focus();
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
      check('Ctrl+Alt+Up takes the keyboard from wherever it is to the rail', [document.activeElement === secondStop, ['agent', 'terminal'].every(id => document.querySelector(`#bpTabs [data-bp="${id}"]`).title.includes(wbutil.keyLabel('Ctrl+Alt+Up', /Mac|iPhone|iPad/.test(navigator.platform || ''))))], [true, true]);
      box.remove();

      // W58-10: a switch of workspace fades the new name in where the last one was, and the chip eases
      // from the box it had (motion on for this one check)
      {
        const pathWas = CB.ws.current(), other = pathWas === P.a14 ? P.a12 : P.a14, pid = other === P.a14 ? 'acme-14' : 'acme-12';
        const sc0 = $1('#wshead .wh-right > .sc'), w0 = sc0 ? Math.round(sc0.getBoundingClientRect().width) : 0;
        CB.motion.reduced(false);
        let seen = null;
        const mo = new MutationObserver(() => {
          const key = $1('#wshead .wh-key'), sc = $1('#wshead .wh-right > .sc');
          if (!key || seen) return;
          seen = [key.getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].opacity]), sc ? sc.getAnimations().filter(an => 'width' in an.effect.getKeyframes()[0]).map(an => Math.round(parseFloat(an.effect.getKeyframes()[0].width))) : []];
        });
        mo.observe($1('#wsheadLine1'), { childList: true });
        let centre = null;
        const offCentre = CB.on('project', () => { if (!centre) centre = $1('#center').getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].opacity]); });
        CB.ws.open(other);
        await until(() => S.pid === pid && !!seen, 5000);
        mo.disconnect();
        offCentre();
        CB.motion.reduced(null);
        for (const an of document.getAnimations()) an.finish();
        const w1 = Math.round($1('#wshead .wh-right > .sc').getBoundingClientRect().width);
        // the words are readable at the switch's first paint (perf-r19 fix 7): no fade on the name or the editor
        check('a workspace switch: its name is there at once, unfaded, and the chip eases from the width it had when that changed',
          [seen && seen[0], seen && (w1 === w0 ? seen[1].length === 0 : seen[1][0] === w0)], [[], true]);
        check('and its editor is there at once, unfaded', centre, []);
        CB.ws.open(pathWas);
        await until(() => CB.ws.current() === pathWas, 5000);
      }

      // r33: views draw on marks, once a frame (CB.draws): marks in one task draw once; a view hidden is
      // not drawn and stays marked until it shows; a first surface (the inventory) draws ahead of the
      // views, and a view marked again while drawn draws again in the next flush, not in this one
      {
        const order = [], box = document.createElement('div');
        box.hidden = true;
        document.body.appendChild(box);
        const late = CB.draws.surface('t-late', () => order.push('late'));
        const hid = CB.draws.surface('t-hidden', () => order.push('hidden'), { shown: () => !box.hidden, el: box });
        const first = CB.draws.surface('t-first', () => order.push('first'), { first: true });
        const again = CB.draws.surface('t-again', () => { order.push('again'); if (order.filter(x => x === 'again').length === 1) again.mark(); });
        late.mark(); late.mark(); late.mark(); hid.mark(); first.mark(); again.mark();
        const sync = order.slice();
        await until(() => order.filter(x => x === 'again').length === 2, 2000);
        const one = order.slice(), waits = CB.draws.pending().includes('t-hidden');
        box.hidden = false;
        CB.draws.flush();
        const now = CB.draws.surface('t-now', () => order.push('now'));
        now.mark(); now.now();
        const atOnce = order.at(-1);
        await sleep(120);
        box.remove();
        check('CB.draws: nothing drawn in the marking task; three marks draw once; the first surface ahead; a view hidden waits, marked, and draws once shown; a mark while drawn draws in the next flush; now() draws at once, once',
          [sync, one, waits, order.filter(x => x === 'hidden').length, atOnce, order.filter(x => x === 'now').length],
          [[], ['first', 'late', 'again', 'again'], true, 1, 'now', 1]);
      }

      // r33: a switch draws each view at most twice, however many events it raises; the Board, hidden
      // behind the workspace, not at all; and the inventory tells of a change at most twice
      {
        await sleep(300);
        const pathWas = CB.ws.current(), other = pathWas === P.a14 ? P.a12 : P.a14, pid = other === P.a14 ? 'acme-14' : 'acme-12';
        let told = 0;
        const off = CB.on('inventory', () => told++);
        const d0 = CB.draws.drawn();
        CB.ws.open(other);
        // the switch's own drawings: its reads land within this; a dashboard poll later is not the switch's
        await until(() => S.pid === pid, 5000);
        await sleep(400);
        off();
        const d1 = CB.draws.drawn(), delta = id => (d1[id] || 0) - (d0[id] || 0);
        const views = ['rail', 'wsheader', 'workspaces', 'wstree', 'agentfeed', 'changes', 'pane-counts'];
        check('a switch draws each view at most twice (the header at least once), the hidden Board not at all, and the inventory tells of a change at most twice',
          [views.filter(id => delta(id) > 2).map(id => `${id} ${delta(id)}`), delta('wsheader') >= 1, delta('board'), told <= 2 ? 'ok' : told],
          [[], true, 0, 'ok']);
        CB.ws.open(pathWas);
        await until(() => CB.ws.current() === pathWas, 5000);
      }
      check('no errors', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
