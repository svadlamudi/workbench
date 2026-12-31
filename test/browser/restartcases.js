'use strict';
// restartcases.js: the browser test of the restart dialog (restart.js), run in restart.html on the
// app as it ships. The page runs itself again in a frame per world of restartstub.js and window size
// (1440 x 900 and 1280 x 800), and in each lets the dialog open by itself on the first payload:
//   typical (C-a): the modal's anatomy at XXL (1040 wide at both sizes, the window less 48 only under 1088; inside
//     the window, one coloured button), the head and its counts, three groups in order, the rows'
//     stages, ages and dots, the first row selected and previewed whole, the keyboard on the list,
//     the foot, "Resume 5" with ↵; then (C-d) two unticked: "Resume 3", "3 of 5 ticked", their keys
//     and stages dimmed, a group's tick dashed, the note, and the preview of the one clicked
//   long (C-b): 14 rows; the body does not scroll at 900 high, and at 800 it does with the bar and
//     the foot staying put; the third cut-off row's preview
//   cant (C-c): three rows that cannot resume: tick off, reason in the title, the alert in place of
//     the dot; the head's "; 3 can't"; their previews say why, with Start session… where one can
//     start; the foot's note
//   typical, keys (1440 x 900): the guard on the automatic open (⏎, a click and ⌘↵ on Resume at the
//     instant it opens do nothing); ↓ ↑ Home End over heads and rows, the preview following rows only;
//     Space on a row and on a head; ⏎ on a button is the button's; the tab order and its wrap; Esc is
//     Not now (posted once with the boot, the dialog leaving with its motion); then Home's "Resume
//     stopped…" and ⌘K's Resume stopped sessions; the button opens it ticked afresh with no guard: ⏎
//     at once resumes
//   typical, job (both sizes): ⏎ from the carry tick once the guard is over; the foot while the job
//     runs, stepped part by part (Hide, Resuming… off and busy, the rows' parts, the ticks off, ↓ still
//     moving); its end with one failure (1440) or two (1280): the foot's words, Done alone, the failed
//     row in red with its words leading its preview; Done closes, nothing more posted
//   typical, jobok (1280 x 800): Hide leaves the job running; Home's button and the bell's Open bring
//     the dialog back on it; every session resumed closes it by itself
//   typical, live (1440 x 900): a payload while it is open: a row resumed, one turned can't, one
//     resumable again, one's kind moved, each in place with the selection and the keyboard unmoved;
//     another restart; no restart; another dialog up (it waits); Not now not bounced back by a payload
//     before its answer lands
//   other (1440 x 900): a session of no ticket: the note never says all 5 are in Home
//   none (1440 x 900): no dialog, no "Resume stopped…", no ⌘K entry
//   shared (1440 x 900): rows that share a key read apart, in the list and the preview's head
// It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const RUNS = [['typical', 1440, 900], ['typical', 1280, 800], ['long', 1440, 900], ['long', 1280, 800], ['cant', 1440, 900], ['cant', 1280, 800],
    ['typical', 1440, 900, 'keys'], ['typical', 1440, 900, 'job'], ['typical', 1280, 800, 'job'], ['typical', 1280, 800, 'jobok'], ['typical', 1440, 900, 'live'],
    ['other', 1440, 900], ['none', 1440, 900], ['shared', 1440, 900]];
  const ARGS = new URLSearchParams(location.search), MODE = ARGS.get('mode') || '', TAB = ARGS.get('tab') || '';
  const outer = window.parent === window && !location.hash;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  // words are an element's parts read apart: a heading's key and title, a turn's who, when and what
  const words = el => (el ? [...el.children].map(text).filter(Boolean).join(' ') : null);
  const said = () => $all('.rs-say', prev()).map(el => [text($1('.h', el)), text($1('p', el))].filter(Boolean).join(' '));
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };

  const W = innerWidth, H = innerHeight, AT = `${W} x ${H}`, WORLD = (window.RS && RS.WORLD) || '';
  const THIS = /Mac|iPhone|iPad/.test(navigator.platform || '') ? 'This Mac' : 'This machine';
  const dialog = () => $1('.modal.rs:not(.mo-ghost)');
  const rowOf = key => $all('.rs-li', dialog()).find(el => text($1('.rs-key', el)) === key);
  const keys = () => $all('.rs-li .rs-key', dialog()).map(text);
  const prev = () => $1('.rs-prev', dialog());
  const meta = () => $all('.rs-meta > *', prev()).map(text);
  const note = () => text($1('.wm-fnote', dialog())) || '';
  const bar = () => text($1('.rs-n', dialog()));
  // paint is the colour a value computes to on the page
  const paint = v => { const p = document.body.appendChild(document.createElement('i')); p.style.color = v; const c = getComputedStyle(p).color; p.remove(); return c; };
  const ink = el => getComputedStyle(el).color;
  const settled = () => !!dialog() && (!window.wordclip || wordclip.settled(dialog()));
  const opened = async () => {
    if (!await until(() => dialog() && $1('.rs-prev h3', dialog()) && settled(), 20000, `${WORLD}: the dialog opens by itself`)) return null;
    await sleep(100);
    return dialog();
  };
  const groups = () => $all('.rs-g', dialog()).map(g => [text($1('.rs-gn', g)), +text($1('.rs-gh .n', g)), $1('.rs-gh', g).getAttribute('aria-checked')]);
  // key presses k on el as the keyboard would reach it (bubbling, cancelable); it answers the event
  const key = (el, k, o = {}) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }); el.dispatchEvent(e); return e; };
  const list = () => $1('.rs-list', dialog());
  const go = () => $1('.wm-ft .btn.ok', dialog());
  const cancelBtn = () => $1('.wm-ft .btn.cancel', dialog());
  const sel = () => $all('.rs-li[aria-selected="true"]', dialog()).map(el => text($1('.rs-key', el)));
  const cursor = () => { const id = list().getAttribute('aria-activedescendant'), el = id && document.getElementById(id); return !el ? '' : el.classList.contains('rs-gh') ? `head ${el.dataset.g}` : text($1('.rs-key', el)); };
  const shownKey = () => text($1('h3 .rs-key', prev()));
  const foot = () => $all('.wm-ft button', dialog()).filter(b => b.getClientRects().length).map(b => [text(b), b.disabled, getComputedStyle(b, '::before').content.replace(/^"|"$/g, '').replace(/^none$/, '')]);
  const posted = what => RS.calls.filter(c => c.key === `POST /api/restart/${what}`).map(c => c.body);
  const ages = () => $all('.rs-li', dialog()).map(el => [text($1('.rs-key', el)), text($1('.rs-ago', el))]);
  const payload = async () => { await CB.dash.refresh(); frame(); };
  // stops are the dialog's tab stops in order, as Tab walks them: shown, on and not tabindex -1
  const stops = () => $all('button, input, [tabindex], a[href]', dialog()).filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length && !el.closest('[inert]'))
    .map(el => (el.matches('.rs-list') ? 'list' : el.matches('[data-carry]') ? 'carry' : text(el)));
  // GUARD is what the dialog did with ⏎, a click and ⌘↵ on Resume at the instant it opened by itself
  // (keys): the observer acts in the same task as the dialog is put in the page, so inside the guard
  const GUARD = {};
  if (!outer && !TAB && MODE === 'keys') {
    const watch = new MutationObserver(() => {
      const m = dialog();
      if (!m) return;
      watch.disconnect();
      GUARD.flag = $1('.btn.ok', m).hasAttribute('data-guarded');
      key($1('.rs-list', m), 'Enter');
      $1('.btn.ok', m).click();
      key($1('.rs-list', m), 'Enter', { metaKey: true });
      GUARD.pressed = true;
    });
    watch.observe(document.documentElement, { childList: true, subtree: true });
  }

  async function typical() {
    const m = await opened();
    if (!m) return;
    const a = wmAnatomy(m), list = $1('.rs-list', m);
    check(`${AT}: C-a opens by itself on the first payload, at XXL: ${Math.min(1040, W - 48)} wide (1040, under the window less 48), inside the window and centred, one coloured button: Resume 5 with ↵`,
      [m.classList.contains('wm-xxl'), a.width, a.inside, a.centred, a.coloured, a.buttons, [a.tile, a.title, a.x]],
      [true, Math.min(1040, W - 48), true, true, 1, [['Not now', 'cancel', 'Esc'], ['Resume 5', 'action', '↵']], [true, true, true]]);
    check(`${AT}: C-a's head: the title, when the Mac restarted and how many sessions it ended`,
      [text($1('.wm-hd h2', m)), /^(This Mac|This machine) restarted at \d\d:\d\d, 38 minutes ago, and ended 5 agent sessions\. A ticked one continues its conversation in its own directory\.$/.test(text($1('.wm-sub', m))), text($1('.wm-sub', m)).startsWith(THIS)],
      ['Resume your agent sessions?', true, true]);
    check(`${AT}: C-a's bar: 5 of 5 ticked, All off, None on, the carry tick on for the 2 cut off`,
      [bar(), $1('[data-all="1"]', m).disabled, $1('[data-all="0"]', m).disabled, text($1('.rs-carry', m)), $1('[data-carry]', m).checked, $1('[data-carry]', m).disabled],
      ['5 of 5 ticked', true, false, 'Tell the 2 cut off mid-turn to carry on', true, false]);
    check(`${AT}: C-a: on first open every row that can resume is ticked, the idle one too, each tick and head as its option says`,
      [$all('.rs-li', m).map(el => [text($1('.rs-key', el)), el.getAttribute('aria-checked'), $1('[data-tick]', el).checked]), $all('.rs-gh [data-gtick]', m).map(b => b.checked)],
      [[['PROJ-12', 'true', true], ['PROJ-18', 'true', true], ['PROJ-15', 'true', true], ['PROJ-9', 'true', true], ['nt-tidy-fixtures', 'true', true]], [true, true, true]]);
    check(`${AT}: C-a's list: three groups in order, every head ticked; the rows in the payload's order with their stage, age and dot`,
      [groups(), keys(), $all('.rs-li', m).map(el => [text($1('.rs-stage', el)), text($1('.rs-ago', el)), $1('.st', el).dataset.st, el.getAttribute('aria-checked')])],
      [[['Cut off mid-turn', 2, 'true'], ['Were waiting on you', 2, 'true'], ['Idle', 1, 'true']], ['PROJ-12', 'PROJ-18', 'PROJ-15', 'PROJ-9', 'nt-tidy-fixtures'],
        [['Implement', '38m', 'work', 'true'], ['QA', '38m', 'work', 'true'], ['Plan', '2h', 'you', 'true'], ['Review', '5h', 'you', 'true'], ['Research', '6d', 'idle', 'true']]]);
    check(`${AT}: C-a: the list is one listbox, the keyboard on it, its first session row selected`,
      [list.getAttribute('role'), document.activeElement === list, list.getAttribute('aria-activedescendant') === rowOf('PROJ-12').id, $all('.rs-li[aria-selected="true"]', m).map(el => text($1('.rs-key', el)))],
      ['listbox', true, true, ['PROJ-12']]);
    check(`${AT}: C-a's preview: PROJ-12's stage path, state, your prompt, the turn cut off, what Resume does, where it runs`,
      [words($1('h3', prev())), text($1('.rs-ladder', prev())), text($1('.rs-p-state', prev())), said(), meta()],
      ['PROJ-12 Export invoices as CSV', 'Research ✓›Plan ✓›Implement · stopped here›QA›Review›Ship', 'Cut off mid-turn · running Bash, 14 min in',
        ['You 52m ago Run the full suite again and fix whatever the new paging test trips over, then show me the diff', 'Agent no reply written The restart cut it off 14 min into this turn, while it was running Bash.'],
        ['After Resume', 'It is told to carry on from where it stopped', 'Directory', '~/ws/PROJ-12/billing-api', 'Runs', 'claude --resume 3f2a9c1e…']]);
    check(`${AT}: C-a's foot says Not now leaves all 5 in Home; no word is cut inside`, [note(), WORDCUT.mid(m)], ['Not now leaves all 5 stopped in Home, each with its own Resume.', []]);
    check(`w133c ${AT}: C-a\'s foot shows its tooltip in the app popover`, await tipEach('.wm-fnote'), [true, []]);
    const cut = el => { const shown = WORDCUT.shown(el); return [shown.endsWith('…'), el.textContent.startsWith(shown.slice(0, -1))]; };
    const edge = prev().getBoundingClientRect().left;
    check(`${AT}: C-a: every head and row stays in the list's column, left of the preview`, $all('.rs-gh, .rs-li', m).filter(el => el.getBoundingClientRect().right > edge).map(el => text(el)), []);
    check(`${AT}: C-a: a title and a group's words too long for their room end in "…" after a whole word`,
      [cut($1('.rs-ttl', rowOf('PROJ-18'))), cut($1('#rs-gh-wait .d', m))], [[true, true], [true, true]]);

    // C-d: PROJ-9 and nt-tidy-fixtures unticked, PROJ-15 picked
    $1('[data-tick]', rowOf('PROJ-9')).click();
    $1('[data-tick]', rowOf('nt-tidy-fixtures')).click();
    $1('.rs-ttl', rowOf('PROJ-15')).click();
    await until(() => note().startsWith('2 unticked') && text($1('h3 .rs-key', prev())) === 'PROJ-15', 5000, 'C-d draws');
    const dim = paint('var(--wm-faint)');
    check(`${AT}: C-d: two unticked: Resume 3, 3 of 5 ticked, both All and None on, the waiting group dashed and Idle empty`,
      [text(dialog().querySelector('.btn.ok')), bar(), $1('[data-all="1"]', m).disabled, $1('[data-all="0"]', m).disabled, groups().map(g => g[2]), $1('#rs-gh-wait [data-gtick]', m).classList.contains('rs-part')],
      ['Resume 3', '3 of 5 ticked', false, false, ['true', 'mixed', 'false'], true]);
    check(`${AT}: C-d: the unticked rows' keys and stages dim, the ticked ones' do not`,
      ['PROJ-12', 'PROJ-9', 'nt-tidy-fixtures'].map(k => [ink($1('.rs-key', rowOf(k))) === dim, ink($1('.rs-stage', rowOf(k))) === dim, rowOf(k).getAttribute('aria-checked')]),
      [[false, false, 'true'], [true, true, 'false'], [true, true, 'false']]);
    check(`${AT}: C-d: the note counts the 2 left behind; the click selected PROJ-15 without ticking it, the keyboard still on the list`,
      [note(), rowOf('PROJ-15').getAttribute('aria-checked'), $all('.rs-li[aria-selected="true"]', m).map(el => text($1('.rs-key', el))), document.activeElement === list],
      ['2 unticked stay stopped in Home, each with its own Resume.', 'true', ['PROJ-15'], true]);
    check(`${AT}: C-d's preview: PROJ-15 was waiting on you with a question, and waits for your answer after Resume`,
      [text($1('.rs-p-state', prev())), said(), meta().slice(0, 2)],
      ['Was waiting on you · asked a question', ['You 3h ago Plan it, and keep the page size configurable', 'Agent 2h ago Which cursor should a page use: the created time, or the row id with the time as a tie-break?'],
        ['After Resume', 'It waits for your answer, as it did before']]);

    // Ticks: a head's tick takes and drops its group; All and None; the carry tick with no cut row
    $1('#rs-gh-wait [data-gtick]', m).click();
    await until(() => bar() === '4 of 5 ticked', 3000, 'the dashed head ticks its group');
    const heads = () => groups().map(g => g[2]);
    check(`${AT}: Ticks: the dashed head's tick takes its whole group`, [heads(), bar(), $1('#rs-gh-wait [data-gtick]', m).classList.contains('rs-part')], [['true', 'true', 'false'], '4 of 5 ticked', false]);
    $1('#rs-gh-cut', m).click();
    await until(() => bar() === '2 of 5 ticked', 3000, 'a click on the head drops its group');
    check(`${AT}: Ticks: a click on a ticked head drops its group; with no cut row ticked the carry tick is off and says why; After Resume of one cut off says so`,
      [heads(), text($1('.rs-carry', m)), $1('[data-carry]', m).disabled, $1('[data-carry]', m).checked],
      [['false', 'true', 'false'], 'None cut off mid-turn is ticked: nothing to carry on', true, false]);
    $1('#rs-gh-cut', m).click();
    await until(() => bar() === '4 of 5 ticked', 3000, 'the head ticks its group again');
    $1('.rs-ttl', rowOf('PROJ-12')).click();
    $1('[data-carry]', m).click();
    await until(() => meta()[1] === 'It waits for your next prompt: carry on is not ticked', 3000, 'After Resume follows the carry tick');
    check(`${AT}: Ticks: the carry tick off, After Resume of PROJ-12 says it waits; on again, it is told to carry on`, meta()[1], 'It waits for your next prompt: carry on is not ticked');
    $1('[data-carry]', m).click();
    await until(() => meta()[1] === 'It is told to carry on from where it stopped', 3000, 'the carry tick on again');
    $1('[data-all="0"]', m).click();
    await until(() => bar() === '0 of 5 ticked', 3000, 'None unticks everything');
    check(`${AT}: Ticks: every head empty with nothing ticked`, heads(), ['false', 'false', 'false']);
    check(`${AT}: Ticks: None unticks every row: None off, All on; Resume off with no key; the foot's first state`,
      [$1('[data-all="0"]', m).disabled, $1('[data-all="1"]', m).disabled, foot(), note()],
      [true, false, [['Not now', false, 'Esc'], ['Resume', true, '']], 'Nothing is ticked. Tick a session to resume it, or leave them all with Not now.']);
    $1('[data-all="1"]', m).click();
    await until(() => bar() === '5 of 5 ticked', 3000, 'All ticks everything');
    check(`${AT}: Ticks: All ticks them all again: All off, Resume 5 with ↵`, [$1('[data-all="1"]', m).disabled, foot()], [true, [['Not now', false, 'Esc'], ['Resume 5', false, '↵']]]);
    check(`${AT}: the busy guard: the dialog's buttons keep their boxes busy and at rest`, (await BUSYGUARD.check(m)).out, []);
    check(`${AT}: nothing was posted`, RS.calls, []);
  }

  async function long() {
    const m = await opened();
    if (!m) return;
    const form = $1(':scope > .form', m), scrolls = form.scrollHeight > form.clientHeight + 1;
    check(`${AT}: C-b: 14 rows in three groups, all ticked`, [keys().length, groups(), bar(), text($1('.btn.ok', m))],
      [14, [['Cut off mid-turn', 4, 'true'], ['Were waiting on you', 6, 'true'], ['Idle', 4, 'true']], '14 of 14 ticked', 'Resume 14']);
    if (H >= 900) { const r = m.getBoundingClientRect(); check(`${AT}: C-b: 14 rows fit with no scroll, inside the window`, [scrolls, r.top >= 0 && r.bottom <= H], [false, true]); }
    else {
      const top = () => [$1('.rs-bar', m).getBoundingClientRect().top, $1('.wm-ft', m).getBoundingClientRect().bottom].map(Math.round);
      const was = top();
      form.scrollTop = form.scrollHeight;
      await sleep(50);
      const hd = $1('.wm-hd', m).getBoundingClientRect(), barBox = $1('.rs-bar', m).getBoundingClientRect(), last = rowOf('nt-docs-paging').getBoundingClientRect(), ft = $1('.wm-ft', m).getBoundingClientRect();
      check(`${AT}: C-b: the body scrolls; the bar stays under the header and the foot at the bottom; the last row comes into view between them`,
        [scrolls, form.scrollTop > 0, top(), Math.abs(barBox.top - hd.bottom) < 0.5, last.top >= barBox.bottom - 0.5 && last.bottom <= ft.top + 0.5],
        [true, true, was, true, true]);
      form.scrollTop = 0;
    }
    $1('.rs-ttl', rowOf('PROJ-27')).click();
    await until(() => text($1('h3 .rs-key', prev())) === 'PROJ-27', 5000, 'PROJ-27 is previewed');
    check(`${AT}: C-b: the third row cut off, selected, shows its own preview`,
      [words($1('h3', prev())), text($1('.rs-p-state', prev())), said()[1], meta()[3]],
      ['PROJ-27 Move the report job to the worker queue', 'Cut off mid-turn · running Edit, 31 min in', 'Agent no reply written The restart cut it off 31 min into this turn, while it was running Edit.', '~/ws/PROJ-27/worker']);
    check(`${AT}: C-b: no word is cut inside; nothing was posted`, [WORDCUT.mid(m), RS.calls], [[], []]);
  }

  async function cant() {
    const m = await opened();
    if (!m) return;
    const cantRows = ['PROJ-33', 'nt-spike-cache', 'PROJ-21'].map(rowOf);
    check(`${AT}: C-c: the head says 3 can't; the bar counts the 5 that can`,
      [/; 3 can't\.$/.test(text($1('.wm-sub', m))), / and ended 8 agent sessions\./.test(text($1('.wm-sub', m))), bar(), text($1('.btn.ok', m))], [true, true, '5 of 5 ticked', 'Resume 5']);
    check(`${AT}: C-c: a fourth group, Can't resume, its tick off`,
      [groups().map(g => g[0]), groups()[3], $1('#rs-gh-cant [data-gtick]', m).disabled, $1('#rs-gh-cant', m).getAttribute('aria-disabled')],
      [['Cut off mid-turn', 'Were waiting on you', 'Idle', "Can't resume"], ["Can't resume", 3, 'false'], true, 'true']);
    check(`${AT}: C-c: each row that can't resume: its tick off with the reason in its title, the alert in place of the dot, its reason short`,
      cantRows.map(el => [$1('[data-tick]', el).disabled, el.getAttribute('aria-disabled'), el.title, !!$1('.rs-why svg', el) && !$1('.st', el), text($1('.rs-stage', el))]),
      [[true, 'true', 'Claude never wrote that conversation: it exited before the first prompt', true, 'No conversation'],
        [true, 'true', 'Claude never wrote that conversation: it exited before the first prompt', true, 'No conversation'],
        [true, 'true', "The conversation's directory, /home/me/ws/PROJ-21/gateway, is gone, and claude --resume only continues it from there", true, 'Directory gone']]);
    check(`${AT}: C-c: the yellow alert is the one colour of a row that can't resume`,
      [ink($1('.rs-why', cantRows[0])) === paint('var(--wait)'), getComputedStyle(cantRows[0]).backgroundColor === getComputedStyle(rowOf('PROJ-9')).backgroundColor], [true, true]);
    check(`${AT}: C-c's foot: the 3 stay in Home`, note(), "3 can't resume and stay in Home. Not now leaves the rest there too.");
    $1('.rs-ttl', cantRows[0]).click();
    await until(() => text($1('h3 .rs-key', prev())) === 'PROJ-33', 5000, 'PROJ-33 is previewed');
    check(`${AT}: C-c: PROJ-33 selected says why and offers Start session…; its tick stays off`,
      [text($1('.rs-p-state', prev())), said(), text($1('[data-start]', prev())), meta(), cantRows[0].getAttribute('aria-selected'), cantRows[0].getAttribute('aria-checked')],
      ["Can't resume · no conversation", ['Claude quit before its first prompt, so it wrote no conversation and claude --resume has nothing to open. A new session starts the ticket again with the same repos.'],
        'Start session…', ['Directory', '~/ws/PROJ-33/billing-api', 'Session', '4e8c1b22…'], 'true', 'false']);
    $1('.rs-ttl', cantRows[2]).click();
    await until(() => text($1('h3 .rs-key', prev())) === 'PROJ-21', 5000, 'PROJ-21 is previewed');
    check(`${AT}: C-c: PROJ-21, its directory gone, says why nothing can start`,
      [text($1('.rs-p-state', prev())), said(), !!$1('[data-start]', prev()), text($1('.rs-none', prev()))],
      ["Can't resume · directory gone", ['A conversation only continues from the directory it ran in, and that directory is gone.'], false, 'Nothing to start: its workspace is gone too']);
    check(`${AT}: C-c: no word is cut inside; nothing was posted`, [WORDCUT.mid(m), RS.calls], [[], []]);

    // Space does nothing on a row or head that cannot be ticked
    list().focus();
    key(list(), 'End');
    key(list(), ' ');
    const atEnd = [cursor(), sel(), bar()];
    for (let i = 0; i < 3; i++) key(list(), 'ArrowUp');
    key(list(), ' ');
    check(`${AT}: Keyboard: End goes to the last row; Space on it, and on the Can't resume head, ticks nothing`, [atEnd, cursor(), sel(), bar()],
      [['PROJ-21', ['PROJ-21'], '5 of 5 ticked'], 'head cant', ['PROJ-33'], '5 of 5 ticked']);
    // Start session…: a tab stop of its own between the list and Not now; it answers not-now and opens Start
    $1('.rs-ttl', cantRows[0]).click();
    await until(() => shownKey() === 'PROJ-33', 5000, 'PROJ-33 is previewed again');
    check(`${AT}: Keyboard: Start session… is a tab stop between the list and Not now`, stops(), ['None', 'carry', 'list', 'Start session…', 'Not now', 'Resume 5']);
    $1('[data-start]', prev()).click();
    await until(() => !dialog() && $1('.modal.dash-start:not(.mo-ghost)'), 5000, 'Start session… opens the Start dialog');
    check(`${AT}: Start session… answers Not now with the boot, closes, and opens the Start dialog for PROJ-33`,
      [posted('answer'), !!dialog(), !!$1('.modal.dash-start:not(.mo-ghost)'), ($1('.modal.dash-start:not(.mo-ghost)') || {}).textContent.includes('PROJ-33')],
      [[{ boot: RS.rec.boot, answer: 'not-now' }], false, true, true]);
  }

  // keys: the guard, the keyboard and the tab order, Not now, then Home's button and ⌘K
  async function keyboard() {
    const m = await opened();
    if (!m) return;
    check(`${AT}: Guard: at the instant it opened by itself, Resume was guarded and ⏎, a click and ⌘↵ resumed nothing`,
      [GUARD.flag, !!GUARD.pressed, posted('resume'), !!dialog(), text(go())], [true, true, [], true, 'Resume 5']);
    check(`${AT}: Keyboard: the keyboard starts on the list, its cursor and selection on the first session row`, [document.activeElement === list(), cursor(), sel()], [true, 'PROJ-12', ['PROJ-12']]);
    key(list(), 'ArrowDown');
    check(`${AT}: Keyboard: ↓ moves the cursor and the selection to PROJ-18, the preview with it`, [cursor(), sel(), shownKey()], ['PROJ-18', ['PROJ-18'], 'PROJ-18']);
    key(list(), 'ArrowUp');
    key(list(), 'ArrowUp');
    check(`${AT}: Keyboard: ↑ onto the Cut off head moves the cursor there; the selection and the preview stay on PROJ-12`, [cursor(), sel(), shownKey()], ['head cut', ['PROJ-12'], 'PROJ-12']);
    key(list(), 'ArrowUp');
    check(`${AT}: Keyboard: ↑ at the top stays`, cursor(), 'head cut');
    key(list(), 'End');
    check(`${AT}: Keyboard: End goes to the last row, selected`, [cursor(), sel()], ['nt-tidy-fixtures', ['nt-tidy-fixtures']]);
    key(list(), 'ArrowDown');
    check(`${AT}: Keyboard: ↓ at the end stays`, cursor(), 'nt-tidy-fixtures');
    key(list(), 'ArrowUp');
    key(list(), 'ArrowUp');
    check(`${AT}: Keyboard: ↑ over a head: from the Idle head up to PROJ-9`, [cursor(), sel()], ['PROJ-9', ['PROJ-9']]);
    key(list(), 'Home');
    key(list(), ' ');
    check(`${AT}: Keyboard: Home goes to the first head; Space on it unticks its group`, [cursor(), groups().map(g => g[2]), bar()], ['head cut', ['false', 'true', 'true'], '3 of 5 ticked']);
    key(list(), ' ');
    key(list(), 'ArrowDown');
    key(list(), ' ');
    check(`${AT}: Keyboard: Space again ticks the group; on a row it toggles the row's tick`, [cursor(), rowOf('PROJ-12').getAttribute('aria-checked'), bar(), note()],
      ['PROJ-12', 'false', '4 of 5 ticked', '1 unticked stays stopped in Home, with its own Resume.']);
    check(`${AT}: Keyboard: the tab order: All, None, the carry tick, the list (one stop), Not now, Resume`, stops(), ['All', 'None', 'carry', 'list', 'Not now', 'Resume 4']);
    go().focus();
    key(go(), 'Tab');
    const fwd = document.activeElement === $1('[data-all="1"]', dialog());
    $1('[data-all="1"]', dialog()).focus();
    key($1('[data-all="1"]', dialog()), 'Tab', { shiftKey: true });
    check(`${AT}: Keyboard: Tab from Resume goes round to All, ⇧Tab from All back to Resume (never ✕)`, [fwd, document.activeElement === go()], [true, true]);
    cancelBtn().focus();
    const onNotNow = key(cancelBtn(), 'Enter');
    check(`${AT}: Keyboard: ⏎ on Not now is left to the button: the dialog takes it not, resumes nothing`, [onNotNow.defaultPrevented, posted('resume'), !!dialog()], [false, [], true]);
    list().focus();
    const was = dialog();
    CB.motion.reduced(false);
    key(list(), 'Escape');
    const copy = !!$1('.rs.mo-copy');
    CB.motion.reduced(null);
    check(`${AT}: Not now: Esc closes it, leaving with the modal's motion (its fading copy), and answers not-now once with the boot`,
      [!!dialog(), copy, was.isConnected, posted('answer')], [false, true, false, [{ boot: RS.rec.boot, answer: 'not-now' }]]);
    CB.shell.tabs.show('home');
    await payload();
    await until(() => $1('.hm-again'), 10000, "Home shows Resume stopped…");
    const again = $1('.hm-again');
    check(`${AT}: Not now: Home's Needs you head has "Resume stopped…", saying what it opens; the dialog stays closed`,
      [!!again && !!again.closest('.hm-head'), again && text(again), again && /^Opens the list of the 5 sessions the restart at \d\d:\d\d ended$/.test(again.title), !!dialog()], [true, 'Resume stopped…', true, false]);
    const cmd = CB.palette.commands().find(c => c.id === 'restart.resume');
    check(`${AT}: ⌘K finds Resume stopped sessions, with how many and when`,
      [!!cmd && cmd.when({}), cmd && CB.palette.row('restart.resume', {}).title, cmd && /^The 5 agent sessions the restart at \d\d:\d\d ended$/.test(CB.palette.row('restart.resume', {}).subtitle)], [true, 'Resume stopped sessions', true]);
    again.click();
    await until(() => dialog() && $1('.rs-prev h3', dialog()), 5000, 'the button opens it again');
    check(`${AT}: Home's button opens it again ticked afresh, the keyboard on the list, with no guard`,
      [bar(), sel(), document.activeElement === list(), go().hasAttribute('data-guarded')], ['5 of 5 ticked', ['PROJ-12'], true, false]);
    key(list(), 'Enter');
    await until(() => posted('resume').length && text(go()) === 'Resuming…', 5000, '⏎ at once resumes');
    check(`${AT}: with no guard, ⏎ at once resumes the five in the list's order, the carry tick on`,
      posted('resume').map(b => [b.boot === RS.rec.boot, b.ids.map(id => RS.rec.sessions.find(r => r.id === id).key), b.carry, b.cols > 0 && b.rows > 0]),
      [[true, ['PROJ-12', 'PROJ-18', 'PROJ-15', 'PROJ-9', 'nt-tidy-fixtures'], true, true]]);
    key(list(), 'Escape');
    check(`${AT}: Esc while it runs is Hide: closed, nothing more answered`, [!!dialog(), posted('answer').length], [false, 1]);
    $1('.hm-again').click();
    await until(() => dialog(), 5000, 'the button brings it back');
    check(`${AT}: the button brings it back on the job's progress`, [text(go()), go().disabled, note()], ['Resuming…', true, 'Resuming 1 of 5 · PROJ-12 is starting']);
  }

  // job: the job drawn in the dialog, part by part, to an end with failures
  async function job() {
    const m = await opened();
    if (!m) return;
    const two = H < 900;
    RS.outcome = two ? { 'PROJ-15': { error: 'busy', text: "PROJ-15's agent is being resumed" }, 'PROJ-9': { error: 'no-conversation' } } : { 'PROJ-9': { error: 'no-directory' } };
    await until(() => !go().hasAttribute('data-guarded'), 3000, 'the guard ends');
    const carry = $1('[data-carry]', m);
    carry.focus();
    key(carry, 'Enter');
    await until(() => text(go()) === 'Resuming…', 5000, '⏎ from the carry tick resumes');
    check(`${AT}: Foot: ⏎ from the carry tick resumes; while it runs: Hide · Resuming… (off, busy, no key), the words of the first part`,
      [posted('resume').length, foot(), go().getAttribute('aria-busy'), note()], [1, [['Hide', false, 'Esc'], ['Resuming…', true, '']], 'true', 'Resuming 1 of 5 · PROJ-12 is starting']);
    check(`${AT}: Foot: while it runs the ticks, All, None and the carry tick are off; the list says it is read-only`,
      [$all('[data-tick], [data-gtick]', m).every(b => b.disabled), $1('[data-all="1"]', m).disabled, $1('[data-all="0"]', m).disabled, carry.disabled, list().getAttribute('aria-readonly')], [true, true, true, true, 'true']);
    RS.step();
    await until(() => (ages()[0] || [])[1] === 'Starting…', 5000, 'PROJ-12 starts');
    check(`${AT}: Foot: the running part says Starting… with the spinner; the others wait with nothing`,
      [ages(), !!$1('.rs-ago .ld-spin', rowOf('PROJ-12')), $all('.rs-ago .ld-spin', m).length], [[['PROJ-12', 'Starting…'], ['PROJ-18', ''], ['PROJ-15', ''], ['PROJ-9', ''], ['nt-tidy-fixtures', '']], true, 1]);
    RS.step();
    RS.step();
    await until(() => note() === 'Resuming 2 of 5 · PROJ-18 is starting' && (ages()[1] || [])[1] === 'Starting…', 5000, 'PROJ-18 starts');
    check(`${AT}: Foot: one resumed, the next starting`, [ages().slice(0, 2), note()], [[['PROJ-12', 'Resumed'], ['PROJ-18', 'Starting…']], 'Resuming 2 of 5 · PROJ-18 is starting']);
    await payload();
    key(list(), 'ArrowDown');
    check(`${AT}: Foot: ↓ still moves the selection while it runs; Space ticks nothing; PROJ-12 settled, the counts follow`, [sel(), (key(list(), ' '), bar())], [['PROJ-18'], '4 of 4 ticked']);
    RS.play();
    const ended = two ? '3 resumed. 2 did not; select one to see why. They stay stopped in Home.' : '4 resumed. PROJ-9 did not: its directory is gone. It stays stopped in Home.';
    await until(() => note() === ended, 5000, 'the job ends failed');
    check(`${AT}: Foot: it ended with ${two ? 'two failures' : 'a failure'}: the words, Done ↵ alone`, [note(), foot()], [ended, [['Done', false, '↵']]]);
    const failed = two ? ['PROJ-15', 'PROJ-9'] : ['PROJ-9'];
    check(`${AT}: Foot: each row says how its part went, Failed in the failure red`,
      [ages(), failed.map(k => ink($1('.rs-ago', rowOf(k))) === paint('var(--fail)')), ink($1('.rs-ago', rowOf('PROJ-12'))) === paint('var(--fail)')],
      [[['PROJ-12', 'Resumed'], ['PROJ-18', 'Resumed'], ['PROJ-15', two ? 'Failed' : 'Resumed'], ['PROJ-9', 'Failed'], ['nt-tidy-fixtures', 'Resumed']], failed.map(() => true), false]);
    $1('.rs-ttl', rowOf('PROJ-9')).click();
    await until(() => shownKey() === 'PROJ-9', 5000, 'PROJ-9 is previewed');
    check(`${AT}: Foot: the failed row's preview leads with its part's words, marked ✕`, [text($1('.rs-p-fail .rs-x', prev())), text($1('.rs-p-fail > span:last-child', prev())), prev().firstElementChild.nextElementSibling.matches('.rs-ladder') && !!$1('.rs-ladder + .rs-p-fail', prev())],
      ['✕', two ? 'No conversation to resume' : 'Its directory is gone: /home/me/ws/PROJ-9/notifier', true]);
    await payload();
    check(`${AT}: Foot: a payload with the resumed rows settled keeps the failed job's dialog open`, [!!dialog(), note()], [true, ended]);
    const rec = CB.activity.all().find(r => r.id === RS.job.id);
    check(`${AT}: the job is the store's, failed, with the server's words, and seen`, [rec && rec.state, rec && rec.text, rec && rec.seen], ['failed', two ? '3 of 5 resumed' : '4 of 5 resumed', true]);
    key(list(), 'Enter');
    await until(() => !dialog(), 5000, 'Done closes it');
    check(`${AT}: ⏎ is Done: it closes; only the one resume was posted, no answer`, [!!dialog(), posted('resume').length, posted('answer')], [false, 1, []]);
  }

  // jobok: Hide, back from Home and the bell, then every session resumed closes it by itself
  async function jobok() {
    const m = await opened();
    if (!m) return;
    await until(() => !go().hasAttribute('data-guarded'), 3000, 'the guard ends');
    go().click();
    await until(() => text(go()) === 'Resuming…', 5000, 'Resume starts the job');
    RS.step();
    await until(() => (ages()[0] || [])[1] === 'Starting…', 5000, 'PROJ-12 starts');
    cancelBtn().click();
    CB.shell.tabs.show('home');
    await payload();
    await until(() => !dialog() && $1('.hm-again'), 5000, 'Hide closes it; Home has the button');
    check(`${AT}: Hide closes it with nothing answered; the job runs on; Home keeps Resume stopped…`,
      [!!dialog(), posted('answer'), (CB.activity.all().find(r => r.id === RS.job.id) || {}).state, !!$1('.hm-again')], [false, [], 'running', true]);
    $1('.hm-again').click();
    await until(() => dialog(), 5000, 'the button brings it back');
    check(`${AT}: Home's button brings it back on the job's progress`, [note(), foot(), ages()[0]], ['Resuming 1 of 5 · PROJ-12 is starting', [['Hide', false, 'Esc'], ['Resuming…', true, '']], ['PROJ-12', 'Starting…']]);
    key(list(), 'Escape');
    CB.jobs.open(RS.job.id);
    await until(() => dialog(), 5000, "the job's Open brings it back");
    check(`${AT}: the job's Open (the bell's) brings it back on its progress`, [note(), text(go())], ['Resuming 1 of 5 · PROJ-12 is starting', 'Resuming…']);
    RS.play();
    await until(() => !dialog(), 5000, 'every session resumed closes it');
    const rec = CB.activity.all().find(r => r.id === RS.job.id);
    check(`${AT}: every session resumed: it closes by itself, the job done and seen`, [!!dialog(), rec && rec.state, rec && rec.text, rec && rec.seen], [false, 'done', 'Resumed 5 sessions', true]);
    await payload();
    await until(() => !$1('.hm-again'), 5000, "Home draws again without the button");
    check(`${AT}: then Home's button is gone, and ⌘K's entry`, [!!$1('.hm-again'), CB.palette.commands().find(c => c.id === 'restart.resume').when({})], [false, false]);
  }

  // live: payloads while it is open
  async function live() {
    const m = await opened();
    if (!m) return;
    key(list(), 'ArrowDown');
    key(list(), 'ArrowDown');
    key(list(), 'ArrowDown');
    const row12 = rowOf('PROJ-12');
    Object.assign(RS.row('PROJ-12'), { state: 'resumed', resumedAs: 'PROJ-12-2' });
    await payload();
    check(`${AT}: While open: PROJ-12 resumed elsewhere stays in place, its tick off and off limits, "Resumed"; N drops; the selection, the cursor and the keyboard stay`,
      [keys(), rowOf('PROJ-12') === row12, row12.getAttribute('aria-checked'), $1('[data-tick]', row12).disabled, row12.title, text($1('.rs-ago', row12)), bar(), text(go()), sel(), cursor(), document.activeElement === list()],
      [['PROJ-12', 'PROJ-18', 'PROJ-15', 'PROJ-9', 'nt-tidy-fixtures'], true, 'false', true, 'Resumed in PROJ-12-2', 'Resumed', '4 of 4 ticked', 'Resume 4', ['PROJ-15'], 'PROJ-15', true]);
    check(`${AT}: While open: the head says 4 are still stopped`, / and ended 5 agent sessions; 4 are still stopped\.$/.test(text($1('.wm-sub', m))), true);
    $1('.rs-ttl', row12).click();
    await until(() => shownKey() === 'PROJ-12', 3000, 'PROJ-12 previewed');
    check(`${AT}: While open: the resumed row's state line says where it runs`, text($1('.rs-p-state', prev())), 'Resumed in PROJ-12-2');
    Object.assign(RS.row('PROJ-12'), { resumedAs: 'PROJ-12-3', how: 'replaced' });
    await payload();
    check(`${AT}: While open: a row a fresh session of its ticket replaced says the ticket started fresh, not that it resumed`,
      [row12.title, text($1('.rs-ago', row12)), text($1('.rs-p-state', prev()))], ['Ticket started fresh in PROJ-12-3', 'Started fresh', 'Ticket started fresh in PROJ-12-3']);
    Object.assign(RS.row('PROJ-12'), { resumedAs: 'PROJ-12-2', how: '' });
    await payload();
    Object.assign(RS.row('PROJ-18'), { kind: 'cant', cant: 'no-directory', cantWhy: 'the conversation\'s directory, /home/me/ws/PROJ-18/gateway, is gone, and claude --resume only continues it from there' });
    await payload();
    const r18 = rowOf('PROJ-18');
    check(`${AT}: While open: PROJ-18 turned can't stays in its group, the alert for its dot, its tick off with the reason`,
      [keys()[1], groups().map(g => g[0]), !!$1('.rs-why svg', r18) && !$1('.st', r18), $1('[data-tick]', r18).disabled, r18.title, bar()],
      ['PROJ-18', ['Cut off mid-turn', 'Were waiting on you', 'Idle'], true, true, "The conversation's directory, /home/me/ws/PROJ-18/gateway, is gone, and claude --resume only continues it from there", '3 of 3 ticked']);
    Object.assign(RS.row('PROJ-18'), { kind: 'cut', cant: '', cantWhy: '' });
    await payload();
    check(`${AT}: While open: PROJ-18 resumable again: its tick on offer, left unticked`, [$1('[data-tick]', r18).disabled, r18.getAttribute('aria-checked'), !!$1('.st', r18), bar()], [false, 'false', true, '3 of 4 ticked']);
    Object.assign(RS.row('PROJ-15'), { kind: 'idle', doing: 'turn ended' });
    await payload();
    check(`${AT}: While open: PROJ-15's kind moved to idle: its dot follows, it stays in its group`, [$1('.st', rowOf('PROJ-15')).dataset.st, keys()[2], $1('#rs-gh-wait', m).parentElement.contains(rowOf('PROJ-15'))], ['idle', 'PROJ-15', true]);
    // another restart: it closes, and opens by itself for the new one, ticked afresh
    const first = dialog();
    RS.fresh(60);
    await payload();
    await until(() => dialog() && dialog() !== first, 5000, 'it opens for the new restart');
    check(`${AT}: While open: another restart closes it and opens it afresh for the new one`, [first.isConnected, bar(), sel()], [false, '5 of 5 ticked', ['PROJ-12']]);
    const second = dialog(), boot = RS.rec.boot;
    RS.rec = null;
    await payload();
    check(`${AT}: While open: no restart in the payload closes it`, [second.isConnected, !!dialog()], [false, false]);
    // another dialog up: it waits, then opens once that one has gone
    const other = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'modal' }));
    RS.fresh(120);
    await payload();
    const waited = !!dialog();
    other.remove();
    await payload();
    await until(() => dialog(), 5000, 'it opens once the other dialog has gone');
    check(`${AT}: While open: with another dialog up it waits, and opens on the next payload once that one has gone`, [waited, !!dialog(), RS.rec.boot !== boot], [false, true, true]);
    // its own Not now is never bounced back by a payload read before the answer lands
    RS.holdAnswer = true;
    key(list(), 'Escape');
    await payload();
    await payload();
    const bounced = !!dialog();
    RS.holdAnswer = false;
    RS.release();
    await payload();
    check(`${AT}: Not now: payloads read before its answer lands do not open it again`, [bounced, !!dialog(), RS.rec.answer], [false, false, 'not-now']);
  }

  // other: a session Home has no Stopped row for
  async function other() {
    const m = await opened();
    if (!m) return;
    check(`${AT}: a session of no ticket: the note says the 4 ticket sessions stay in Home and the other under Resume stopped…, never all 5 in Home`,
      [keys(), note()], [['PROJ-12', 'PROJ-18', 'PROJ-15', 'PROJ-9', 'scratch'], 'Not now leaves the 4 ticket sessions stopped in Home, each with its own Resume; the 1 other stays under Resume stopped…']);
    $1('.rs-ttl', rowOf('scratch')).click();
    await until(() => shownKey() === 'scratch', 3000, 'scratch previewed');
    check(`${AT}: a session of no ticket: no stage path; its directory`, [!!$1('.rs-ladder', prev()), meta()[3]], [false, '~/scratch/csv']);
    check(`${AT}: a session of no ticket: no word is cut inside`, WORDCUT.mid(m), []);
    // Home's button follows the payload alone: every row resumed elsewhere, the next payload takes it away
    key(list(), 'Escape');
    CB.shell.tabs.show('home');
    await payload();
    await until(() => $1('.hm-again'), 10000, 'Home shows Resume stopped…');
    const shown = !!$1('.hm-again');
    // the asks just read, their next read (at most every 5 s, on a payload) draws Home no sooner; the
    // redraw that read asked for (Home's 16 ms timer, set first) is over once a 16 ms timer set after
    // it fires (timers of one timeout run in the order set): only the payload's own change of what is
    // left can draw Home again
    await CB.asks.load();
    await new Promise(r => setTimeout(r, 16));
    for (const r of RS.rec.sessions) Object.assign(r, { state: 'resumed', resumedAs: `${r.key}-2` });
    await payload();
    await until(() => !$1('.hm-again'), 1000, 'the payload takes the button away');
    check(`${AT}: Home's Resume stopped… goes with the very payload in which nothing is left to resume`, [shown, !!$1('.hm-again'), CB.restart.left()], [true, false, 0]);
  }

  // none: no restart, nothing offered
  // w129b: rows that share a key read apart by the server's label (w129a): PROJ-25's three by their
  // conversations' titles in the title's place, review-proj-30's two by their tmux names' number after
  // the key, the review's title after it; a row alone in its key as ever. The preview heads the same.
  async function shared() {
    const m = await opened();
    if (!m) return;
    const shown = el => (el && el.getClientRects().length ? WORDCUT.shown(el) || text(el) : '');
    const rowsOf = k => $all('.rs-li', m).filter(el => text($1('.rs-key', el)) === k);
    const whole = k => rowsOf(k).map(el => [...$1('.rs-ws', el).children].filter(c => c.getClientRects().length).map(text).join(' '));
    const reads = k => rowsOf(k).map(el => [$1('.rs-key', el), $1('.rs-no', el), $1('.rs-ttl', el)].map(shown).filter(Boolean).join(' '));
    check(`${AT}: rows that share a key: PROJ-25's three by their conversations' titles, review-proj-30's two by their number after the key; PROJ-12, alone in its key, as ever`,
      [whole('PROJ-25'), whole('review-proj-30'), reads('PROJ-12')],
      [['PROJ-25 Fix the failing last-page paging test', 'PROJ-25 Document the cursor in the API guide', 'PROJ-25 Answer the review round on the totals'],
        ['review-proj-30 #1 Review the cache warmup change', 'review-proj-30 #2 Review the cache warmup change'], ['PROJ-12 Export invoices as CSV']]);
    const pick = (k, i) => { $1('.rs-ttl', rowsOf(k)[i]).click(); return words($1('h3', prev())); };
    check(`${AT}: the preview heads a row of a shared key with the words that tell it apart`,
      [pick('PROJ-25', 1), pick('review-proj-30', 1), pick('PROJ-40', 2), pick('PROJ-12', 0)],
      ['PROJ-25 Document the cursor in the API guide', 'review-proj-30 #2 Review the cache warmup change', 'PROJ-40 Fix the paging test for the export of credit notes', 'PROJ-12 Export invoices as CSV']);
    await RSAPART(AT, m, { check, until });
  }

  async function none() {
    await payload();
    await sleep(300);
    const cmd = CB.palette.commands().find(c => c.id === 'restart.resume');
    check(`${AT}: no restart: no dialog, no Resume stopped… on Home, no ⌘K entry`, [!!dialog(), !!$1('.hm-again'), CB.restart.left(), !!cmd && cmd.when({})], [false, false, 0, false]);
  }

  async function inner() {
    await until(() => window.READY && CB.dash && CB.modal && CB.restart, 30000, 'the app is ready');
    await part(MODE ? { keys: keyboard, job, jobok, live }[MODE] : { typical, long, cant, other, none, shared }[WORLD]);
    OUT.error = (window.ERRORS || []).join('\n') || null;
  }

  // framed runs the page in a frame of each world and size of RUNS, one after the other, and gathers
  // what each wrote
  async function framed() {
    for (const [world, w, h, mode] of RUNS) {
      const f = document.createElement('iframe');
      f.style.cssText = `position:fixed;left:0;top:0;border:0;width:${w}px;height:${h}px;z-index:9999`;
      const got = new Promise(done => {
        const on = e => { if (e.source === f.contentWindow && e.data && e.data.rsOut) { removeEventListener('message', on); done(e.data.rsOut); } };
        addEventListener('message', on);
        setTimeout(() => done({ cases: [], error: `the ${world} ${mode || ''} ${w} x ${h} frame wrote nothing in 60s` }), 60000);
      });
      f.src = `${location.href.split(/[?#]/)[0]}?world=${world}${mode ? `&mode=${mode}` : ''}#${w}x${h}`;
      document.body.appendChild(f);
      const r = await got;
      OUT.cases.push(...r.cases);
      if (r.error) OUT.error = [OUT.error, `${world} ${mode || ''} ${w} x ${h}: ${r.error}`].filter(Boolean).join('\n');
      f.remove();
    }
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      if (TAB) return; // a tab of restarttabs.html: its cases drive it
      if (outer) await framed(); else await inner();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    if (location.hash) window.parent.postMessage({ rsOut: OUT }, '*');
    else document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
