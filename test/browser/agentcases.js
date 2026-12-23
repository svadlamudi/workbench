'use strict';
// agentcases.js: the browser tests of the Agent tab's writes to Jira and GitHub, run in agent.html
// (run.mjs): the board's answer's cards, what each says it does and where it writes, the people,
// teams and fields it sets by their names, the Markdown previews (rendered, sanitized, folded where
// taller than the fold, at any width), the keys and pull requests they link, whose pull request a
// review is, Apply calling each route with the action's fields and naming its card, the outcome the
// route recorded shown on the card, a write applied once (two clicks, another tab's apply, a stale
// page), a write being applied elsewhere shown as Applying… until its outcome is in, a write whose
// answer got lost, the cards that offer no Apply where GitHub or Workbench would refuse them, the
// proposals the page refuses, told the agent with the next question, the page told to read again
// what changed, the overseer's cards beside Today, with its answer's tool calls: its reads through
// Workbench's gate, a skill and an MCP tool, the cards that start a ticket session or fill in its
// dialog passing their review effort on to the board's flows, and a workspace's cards, its GitHub
// ones to its own repos alone. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const pane = $('#rpAgent');
  const cards = () => [...pane.querySelectorAll('.ag-card')];
  const card = i => cards()[i];
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const buttons = c => [...c.querySelectorAll('.ag-card-foot button')].map(b => b.textContent);
  const value = el => (el.tagName === 'OL' ? [...el.querySelectorAll('li')].map(text) : text(el));
  const rowsOf = c => { const r = [...c.querySelectorAll('.ag-rows > *')], out = []; for (let i = 0; i < r.length; i += 2) out.push([text(r[i]), value(r[i + 1])]); return out; };
  const tags = c => [...c.querySelectorAll('.ag-card-to')].map(text);
  const posts = path => CALLS.filter(x => x.method === 'POST' && x.path === path);
  const told = ref => posts('agent/applied').filter(x => x.body.ref === ref).map(x => x.body);
  const emitted = name => EMITTED.filter(([n]) => n === name).map(([, d]) => d);
  const state = i => card(i) && card(i).dataset.state;
  // apply clicks a card's Apply, and waits for what became of it: its ref
  async function apply(i, states = /^(done|failed)$/) {
    const ref = card(i).dataset.ref;
    card(i).querySelector('[data-ag="apply"]').click();
    await waitFor(() => card(i) && states.test(card(i).dataset.state));
    return ref;
  }

  const TITLES = ['Create a PROJ Task: Export the widget report as CSV', 'Create an OPS Task: Rotate the deploy keys', 'Update PROJ-1040: priority High, + label ui',
    'Move PROJ-1040 to In Review in Jira', 'Comment on PROJ-1040', 'Link PROJ-1040: blocks PROJ-1041', 'Comment on acme/api#175', 'Mark acme/web#255 ready for review',
    "Approve alice's acme/api#188", "Request changes on alice's acme/api#188", 'Rerun the failed jobs of run 9876543210 in acme/api', 'Ask alice and bob to review acme/api#175',
    'Approve your own acme/web#256', 'Mark acme/api#189 ready for review', 'Comment on example/website#12', 'Edit acme/api#188: title', 'Comment on PROJ-1041',
    'Comment on PROJ-1042', 'Comment on PROJ-1043', 'The action "jira_delete"', 'Create a Jira issue'];
  const OWN = 'GitHub does not let you approve your own pull request';
  const READY = 'acme/api#189 is ready for review already';
  const READY_THEN = ['Then', 'Its ticket, if any, moves to In Review once none of its PRs is a draft, and its issue too in Jira'];
  const UNKNOWN = 'Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; example/website is neither';

  // ---- the board's answer: a card per write, each saying what it does and where it writes
  async function shown() {
    CB.rpTabs.agent.show();
    await waitFor(() => cards().length === 21);
    await waitFor(() => /alice's/.test(text(card(8).querySelector('.ag-card-title'))) && state(12) === 'refused' && /Alice Example/.test(text(card(0).querySelector('.ag-rows'))));
    check('a card per write, and one per proposal the page refuses', cards().length, 21);
    check('each card says what applying it does', cards().map(c => text(c.querySelector('.ag-card-title'))), TITLES);
    check('each card says where it writes, a refused one that it is refused', cards().map(tags),
      [...Array(6).fill(['Jira']), ...Array(10).fill(['GitHub']), ...Array(3).fill(['Jira']), ['Refused'], ['Refused', 'Jira']]);
    check('each card offers its action, and Dismiss, but where it would be refused', cards().map(buttons), [['Create Issue', 'Dismiss'], ['Create Issue', 'Dismiss'], ['Update Issue', 'Dismiss'],
      ['Move in Jira', 'Dismiss'], ['Add Comment', 'Dismiss'], ['Link Issues', 'Dismiss'], ['Add Comment', 'Dismiss'], ['Mark Ready', 'Dismiss'], ['Approve', 'Dismiss'],
      ['Request Changes', 'Dismiss'], ['Rerun Failed Jobs', 'Dismiss'], ['Request Review', 'Dismiss'], ['Dismiss'], ['Dismiss'], ['Dismiss'], ['Edit PR', 'Dismiss'],
      ['Add Comment', 'Dismiss'], ['Add Comment', 'Dismiss'], ['Add Comment', 'Dismiss'], ['Dismiss'], ['Dismiss']]);
    check('a create names whom it assigns, its team and its fields as Jira does, and nothing it does not do', rowsOf(card(0)),
      [['Parent', 'PROJ-1036'], ['Assignee', 'Alice Example'], ['Labels', 'ui'], ['Team', 'Widgets team'], ['Fields', ['Story points: 3', 'Component: Backend']]]);
    const tips = [...card(0).querySelectorAll('.ag-rows .ag-v[title], .ag-rows li[title]')].map(el => el.title);
    check('their IDs are in the tips', tips, [ALICE, "jira_team's team", 'customfield_12345: 3', 'customfield_10050: {"id":"10001"}']);
    check('an edit names the new title as new', rowsOf(card(15)), [['New title', 'Retry twice on 502'], ['PR', 'Retry on 502 · by alice']]);
    check('nothing was written before Apply', CALLS.filter(x => x.method === 'POST').length, 0);
  }

  // ---- the previews: the Markdown each write posts, rendered as an answer's, nothing in it running
  async function previews() {
    const pv = card(0).querySelector('.ag-pv');
    check('a create previews its description as Markdown', [text(pv.querySelector('.ag-pv-label')), text(pv.querySelector('h2')), text(pv.querySelector('strong')), pv.querySelectorAll('li').length],
      ['Description', 'Goal', 'the widget report', 2]);
    check('a preview runs no script and loads no image from elsewhere: its alt text shows', [!!pv.querySelector('script'), !!pv.querySelector('img'), window.PWNED, /tracker/.test(pv.textContent)],
      [false, false, undefined, true]);
    check('a key in a preview opens its details', !!pv.querySelector('.ag-key[data-key="PROJ-1036"]'), true);
    const short = card(3).querySelector('.ag-pv');
    check('a short preview shows whole, with no Show all', [short.classList.contains('long'), getComputedStyle(short.querySelector('.ag-pv-more')).display], [false, 'none']);
    const long = card(4).querySelector('.ag-pv'), body = long.querySelector('.ag-pv-body');
    check('a tall preview shows folded, with Show all', [long.classList.contains('long'), long.classList.contains('open'), body.scrollHeight > body.clientHeight + 20, text(long.querySelector('.ag-pv-more'))],
      [true, false, true, 'Show all']);
    long.querySelector('.ag-pv-more').click();
    check('Show all shows it whole', [long.classList.contains('open'), body.scrollHeight <= body.clientHeight + 1, text(long.querySelector('.ag-pv-more'))], [true, true, 'Show less']);
    long.querySelector('.ag-pv-more').click();
    check('Show less folds it again', [long.classList.contains('open'), text(long.querySelector('.ag-pv-more'))], [false, 'Show all']);
    // the fold goes by height: a preview short at this width folds once a narrower panel makes it
    // tall. A ResizeObserver re-fits the previews as the panel's width changes, which headless Chrome
    // under a virtual time budget never runs: the render after it, which re-fits them too, stands in.
    const qa = () => card(18).querySelector('.ag-pv');
    const wide = qa().classList.contains('long');
    const host = document.getElementById('host');
    host.style.width = '230px';
    CB.emit('dashboard');
    await waitFor(() => qa().classList.contains('long'));
    check('a preview that fits a wide panel folds in a narrow one, and shows Show all', [wide, qa().classList.contains('long'), getComputedStyle(qa().querySelector('.ag-pv-more')).display !== 'none'],
      [false, true, true]);
    host.style.width = '';
    CB.emit('dashboard');
    await waitFor(() => !qa().classList.contains('long'));
    check('and shows whole again once the panel is wide', qa().classList.contains('long'), false);
    check('the previews say what they are; the writes that post no Markdown preview none', cards().slice(0, 19).map(c => text(c.querySelector('.ag-pv-label'))),
      ['Description', null, null, 'Comment', 'Comment', null, 'Comment', null, null, 'Review comment', null, null, null, null, 'Comment', null, 'Comment', 'Comment', 'Comment']);
  }

  // ---- the links: keys to their details, pull requests and runs to GitHub, whose pull request
  function links() {
    const pr = card(6).querySelector('.ag-card-title a.ag-pr');
    check('a pull request in a title opens on GitHub in a new tab, as the board\'s do', [pr && pr.getAttribute('href'), pr && pr.target, pr && pr.rel, text(pr)],
      ['https://github.com/acme/api/pull/175', '_blank', 'noopener', 'acme/api#175']);
    check('a card names its pull request as GitHub has it, yours as yours', [rowsOf(card(6)), rowsOf(card(7))],
      [[['PR', 'Renew the token before it lapses · by bob']], [READY_THEN, ['PR', 'Totals section first · draft · by you']]]);
    check('a review says plainly whose pull request it reviews and what the review does', [text(card(8).querySelector('.ag-card-title')), rowsOf(card(8))],
      ["Approve alice's acme/api#188", [['Review', 'Approves it, as you, on GitHub'], ['PR', 'Retry on 502 · by alice']]]);
    check('what each write writes to is read once: each repo and pull request, and the names', CALLS.filter(x => x.path === 'github/target' || x.path === 'jira/names')
      .map(x => x.path + x.query).sort(), ['github/target?repo=acme%2Fapi', 'github/target?repo=acme%2Fapi&number=175', 'github/target?repo=acme%2Fapi&number=188', 'github/target?repo=acme%2Fapi&number=189',
      'github/target?repo=acme%2Fweb&number=255', 'github/target?repo=acme%2Fweb&number=256', 'github/target?repo=example%2Fwebsite&number=12',
      'jira/names?account=0123456789abcdef01234567&team=default&project=PROJ&type=Task']);
    const run = card(10).querySelector('.ag-rows a.ag-url');
    check('a rerun links its run\'s page', [run && run.getAttribute('href'), run && run.target], ['https://github.com/acme/api/actions/runs/9876543210', '_blank']);
    DETAILS.length = 0;
    card(5).querySelector('.ag-card-title .ag-key[data-key="PROJ-1041"]').click();
    card(2).querySelector('.ag-card-title .ag-key[data-key="PROJ-1040"]').click();
    card(0).querySelector('.ag-rows .ag-key[data-key="PROJ-1036"]').click();
    check('the keys a card names open their details, as the board\'s do', DETAILS, ['PROJ-1041', 'PROJ-1040', 'PROJ-1036']);
  }

  // ---- a write's card says beside its Apply that it posts there as you; only a press of Apply applies
  // it: no Enter, ⌘↵ or Space elsewhere in the tab does
  async function deliberate() {
    const as = c => text(c.querySelector('.ag-as'));
    check('each write that offers Apply says it posts as you, and where', cards().map(c => (c.dataset.state === 'ready' ? as(c) : null)),
      [...Array(6).fill('Posts to Jira as you'), ...Array(6).fill('Posts to GitHub as you'), null, null, null, 'Posts to GitHub as you', ...Array(3).fill('Posts to Jira as you'), null, null]);
    check('Apply is a button of its own', cards().filter(c => c.dataset.state === 'ready').every(c => c.querySelector('[data-ag="apply"]').tagName === 'BUTTON'), true);
    const sent = () => CALLS.filter(x => x.method === 'POST').length, before = sent(), states = cards().map(c => c.dataset.state);
    const keys = [{ key: 'Enter' }, { key: 'Enter', metaKey: true }, { key: 'Enter', ctrlKey: true }, { key: ' ' }];
    const press = el => { el.focus(); for (const k of keys) for (const type of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, { ...k, bubbles: true, cancelable: true })); };
    const input = pane.querySelector('.ag-input');
    input.value = '';
    press(input);
    document.activeElement.blur();
    for (const k of keys) for (const type of ['keydown', 'keyup']) document.body.dispatchEvent(new KeyboardEvent(type, { ...k, bubbles: true, cancelable: true }));
    for (const el of [card(4), card(4).querySelector('.ag-card-title'), card(4).querySelector('.ag-pv') || card(4)]) { el.tabIndex = -1; press(el); }
    await sleep(100);
    check('no key outside Apply applies a card: from the empty composer, the page, or a card itself', [sent() - before, cards().map(c => c.dataset.state)], [0, states]);
  }

  // ---- a create applied: the route asked with its fields and its card, the outcome it recorded on the card
  async function create() {
    const ref = await apply(0), c = card(0);
    check('Create Issue asks POST /api/jira/create, naming its card, with the action\'s fields', posts('jira/create').map(x => [x.query, x.body]),
      [[`?conv=c0ffee01&ref=${ref}`, { project: 'PROJ', type: 'Task', summary: 'Export the widget report as CSV', description: PROPOSED[0].description, parent: 'PROJ-1036',
        assignee: ALICE, labels: ['ui'], team: 'default', fields: { customfield_12345: 3, customfield_10050: { id: '10001' } } }]]);
    check('the card shows the outcome the route recorded: the key made, which opens its details, and the issue in Jira',
      [c.dataset.state, text(c.querySelector('.ag-out')), !!c.querySelector('.ag-out .ag-key[data-key="PROJ-1047"]'), c.querySelector('.ag-out .ag-open') && c.querySelector('.ag-out .ag-open').getAttribute('href')],
      ['done', 'Created PROJ-1047, in To Do', true, 'https://example.atlassian.net/browse/PROJ-1047']);
    check('applied, the card offers it no more, and the page told the agent nothing itself', [buttons(c), told(ref)], [[], []]);
    check('the page reads again what the create changed: its parent, and To Do', emitted('jira-changed'), [{ keys: ['PROJ-1036', 'PROJ-1047'], created: true }]);
    DETAILS.length = 0;
    c.querySelector('.ag-out .ag-key').click();
    check('the key made opens its details', DETAILS, ['PROJ-1047']);
  }

  // ---- a create refused: why, on the card, and neither Retry nor Dismiss
  async function refused() {
    const ref = await apply(1), c = card(1), why = "OPS is not a project of the Board, and Jira shows you no such project: twg jira space get: No project could be found with key 'OPS'.";
    check('a create out of the board\'s projects is refused: said on the card, with no Retry', [c.dataset.state, text(c.querySelector('.ag-out')), buttons(c)], ['failed', why, []]);
    check('the route recorded why, for the agent', [outcomeOf('c0ffee01', ref).ok, outcomeOf('c0ffee01', ref).text], [false, why]);
  }

  // ---- once: two clicks at once update once; a card another tab applied is not applied again
  async function once() {
    const b = card(2).querySelector('[data-ag="apply"]');
    b.click();
    b.click();
    await waitFor(() => state(2) === 'done');
    check('two clicks at once write once', [posts('jira/update').length, posts('jira/update')[0].body], [1, { key: 'PROJ-1040', priority: 'High', add_labels: ['ui'] }]);
    check('the update says what it changed', text(card(2).querySelector('.ag-out')), 'Updated PROJ-1040: priority High, + label ui');
    // another tab applied the link meanwhile: this page, which does not know yet, asks; the route refuses
    const c = CONVS.c0ffee01, ref = card(5).dataset.ref;
    c.messages = [...c.messages, { id: 'ap900001', role: 'applied', ref, action: PROPOSED[5], ok: true, text: 'Linked PROJ-1040: blocks PROJ-1041', at: '2026-10-22T09:01:00Z' }];
    await apply(5);
    check('a card another tab applied is refused, and shows what that tab\'s apply did', [CALLS.filter(x => x.path === 'jira/link').length, card(5).dataset.state, text(card(5).querySelector('.ag-out')),
      buttons(card(5))], [1, 'done', 'Linked PROJ-1040: blocks PROJ-1041', []]);
  }

  // ---- the other Jira writes
  async function jira() {
    await apply(3);
    check('a move in Jira says where the issue went', [posts('jira/transition').map(x => x.body), text(card(3).querySelector('.ag-out'))],
      [[{ key: 'PROJ-1040', to: 'In Review', comment: PROPOSED[3].comment }], 'Moved PROJ-1040 from Open to In Review in Jira']);
    await apply(4);
    check('a long comment goes to Jira whole', posts('jira/comment').map(x => x.body.body === PROPOSED[4].body.trim()), [true]);
  }

  // ---- the GitHub writes
  async function github() {
    await apply(6);
    const c6 = card(6);
    check('Add Comment asks POST /api/github/pr/comment with the body', posts('github/pr/comment').map(x => x.body), [{ repo: 'acme/api', number: 175, body: PROPOSED[6].body }]);
    check('the comment made links on GitHub', [text(c6.querySelector('.ag-out')), c6.querySelector('.ag-out .ag-open').getAttribute('href')],
      ['Commented on acme/api#175', 'https://github.com/acme/api/pull/175#issuecomment-4242']);
    check('the page reads the pull request again', emitted('github-changed'), [{ url: 'https://github.com/acme/api/pull/175', repo: 'acme/api' }]);
    await apply(7);
    check('Mark Ready asks POST /api/github/pr/ready', [posts('github/pr/ready').map(x => x.body), text(card(7).querySelector('.ag-out'))],
      [[{ repo: 'acme/web', number: 255 }], 'Marked acme/web#255 ready for review']);
    await apply(8);
    check('an approval says whose pull request it approved', [posts('github/pr/review').map(x => x.body), text(card(8).querySelector('.ag-out'))],
      [[{ repo: 'acme/api', number: 188, event: 'approve' }], "Approved alice's acme/api#188"]);
    await apply(10);
    check('a failed rerun says why, with neither Retry nor Dismiss', [card(10).dataset.state, text(card(10).querySelector('.ag-out')), buttons(card(10))],
      ['failed', 'gh run rerun: run 9876543210 cannot be rerun: it is still in progress', []]);
    card(11).querySelector('[data-ag="apply"]').click();
    await waitFor(() => TOASTS.length > 0);
    await waitFor(() => state(11) === 'ready');
    check('a write whose route this Workbench lacks is not applied: it says so, and the card stays as it was', [TOASTS, card(11).dataset.state, buttons(card(11))],
      [['Not applied: 404 page not found'], 'ready', ['Request Review', 'Dismiss']]);
  }

  // ---- the cards that offer no Apply: GitHub, or Workbench, would refuse them
  async function refusals() {
    check('an approval of your own pull request is refused before Apply, saying why', [card(12).dataset.state, text(card(12).querySelector('.ag-out')), buttons(card(12))],
      ['refused', OWN, ['Dismiss']]);
    check('a pull request ready for review already is not marked ready', [card(13).dataset.state, text(card(13).querySelector('.ag-out')), rowsOf(card(13))],
      ['refused', READY, [READY_THEN, ['PR', 'Ready already · by alice']]]);
    check('a repo Workbench does not know is refused in your words, and nothing of it read', [card(14).dataset.state, text(card(14).querySelector('.ag-out')), rowsOf(card(14))],
      ['refused', UNKNOWN, []]);
    const ref = card(12).dataset.ref;
    card(12).querySelector('[data-ag="dismiss"]').click();
    await waitFor(() => state(12) === 'dismissed');
    check('Dismiss tells the agent why the card offered no Apply, and writes nothing', [told(ref).map(b => [b.dismissed, b.result]), posts('github/pr/review').length],
      [[[true, OWN]], 1]);
  }

  // ---- the proposals the page refuses: why, the proposal folded, Dismiss; the agent told with the next question
  async function refusedProposals() {
    const del = card(19), labels = card(20);
    check('a proposal of no action is a refused card saying why', [text(del.querySelector('.ag-out')), buttons(del), del.querySelector('details.ag-raw').open,
      text(del.querySelector('.ag-raw pre'))], ['Workbench offers no action "jira_delete" in this chat', ['Dismiss'], false, REFUSED[0]]);
    check('a create with a label Jira refuses says which, in your words', text(labels.querySelector('.ag-out')), 'Jira labels can\'t hold spaces: "needs review"');
    const input = pane.querySelector('.ag-input');
    input.value = 'Try that again';
    input.dispatchEvent(new Event('input'));
    pane.querySelector('[data-ag="send"]').click();
    await waitFor(() => posts('agent/ask').length === 1);
    const applied = posts('agent/ask')[0].body.applied || [];
    check('the next question tells the agent why the page refused its proposals', applied.map(o => [o.ref, o.refused, o.result]),
      [[del.dataset.ref, true, 'Workbench offers no action "jira_delete" in this chat'], [labels.dataset.ref, true, 'Jira labels can\'t hold spaces: "needs review"']]);
    check('and what it wrote', applied.map(o => o.action), [{ action: 'jira_delete', key: 'PROJ-1040' }, JSON.parse(REFUSED[1])]);
    const ref = del.dataset.ref;
    del.querySelector('[data-ag="dismiss"]').click();
    await waitFor(() => state(19) === 'dismissed');
    check('Dismiss tells the agent of the refusal, dismissed', told(ref).map(b => [b.refused, b.dismissed, b.result]), [[true, true, 'Workbench offers no action "jira_delete" in this chat']]);
  }

  // ---- a write being applied elsewhere shows Applying… until its outcome is in; one whose answer got lost says so
  async function elsewhere() {
    const c = CONVS.c0ffee01, ref = card(16).dataset.ref;
    c.messages = [...c.messages, { id: 'ap900002', role: 'applied', ref, action: PROPOSED[16], ok: false, applying: true, text: '', at: '2026-10-22T09:02:00Z' }];
    dispatchEvent(new Event('focus'));
    await waitFor(() => state(16) === 'busy');
    check('a write another tab applies shows Applying…, with nothing to click', [card(16).dataset.state, text(card(16).querySelector('.ag-out')), buttons(card(16))], ['busy', 'Applying…', []]);
    c.messages = c.messages.map(m => (m.id === 'ap900002' ? { ...m, applying: false, ok: true, text: 'Commented on PROJ-1041' } : m));
    await waitFor(() => state(16) === 'done', 10000);
    check('the page reads it again until its outcome is in', [card(16).dataset.state, text(card(16).querySelector('.ag-out'))], ['done', 'Commented on PROJ-1041']);
    LOSE.add('jira/comment');
    const lost = await apply(17, /^unknown$/);
    LOSE.delete('jira/comment');
    check('a write whose answer got lost may have gone through: the card says so, and offers nothing', [card(17).dataset.state, text(card(17).querySelector('.ag-out')), buttons(card(17))],
      ['unknown', 'Workbench gave no answer, so it may still be applying it: reload to see how it went', []]);
    c.messages = c.messages.map(m => (m.ref === lost && m.applying ? { ...m, applying: false, ok: true, text: 'Commented on PROJ-1042' } : m));
    dispatchEvent(new Event('focus'));
    await waitFor(() => state(17) === 'done');
    check('read again, it shows what became of it', text(card(17).querySelector('.ag-out')), 'Commented on PROJ-1042');
    check('a card applied once was asked once', posts('jira/comment').map(x => x.body.key), ['PROJ-1040', 'PROJ-1042']);
  }

  // ---- Dismiss: the agent told, nothing written
  async function dismiss() {
    const ref = card(9).dataset.ref;
    card(9).querySelector('[data-ag="dismiss"]').click();
    await waitFor(() => card(9).dataset.state === 'dismissed');
    check('Dismiss tells the agent and writes nothing', [told(ref).map(b => b.dismissed), posts('github/pr/review').length, buttons(card(9))], [[true], 1, []]);
  }

  // ---- beside Today: the overseer's writes are cards too
  async function today() {
    window.VIEW = 'today';
    CB.emit('dash-view', { view: 'today' });
    await waitFor(() => cards().length === 1 && /bob/.test(text(card(0).querySelector('.ag-rows'))));
    check('beside Today the overseer\'s writes are cards too', [text(card(0).querySelector('.ag-card-title')), tags(card(0)), buttons(card(0))],
      ['Comment on acme/api#175', ['GitHub'], ['Add Comment', 'Dismiss']]);
    const tools = pane.querySelector('.ag-tools');
    check('an answer sums up its reads of GitHub and Jira, the skills it loaded and the MCP tools it queried', text(tools && tools.querySelector('summary')),
      'Read Jira once, read GitHub twice, loaded 1 skill, queried 1 tool');
    check('each call says what it did, a read through the gate without the gate\'s path', [...pane.querySelectorAll('.ag-tool-list .wt-tool')].map(text), [
      'Reading GitHub: search prs \'review-requested:@me is:open\'', 'Reading GitHub: pr view 175 -R acme/api --comments', 'Reading Jira: jira workitem get PROJ-1040',
      'Loading the skill acme-observability:logs', 'search on logs (acme-observability): “error 502 api”']);
  }

  // ---- the cards that start a ticket session, or fill in its dialog, pass their review effort on
  async function starts() {
    window.VIEW = 'board';
    CB.emit('dash-view', { view: 'board' });
    await waitFor(() => cards().length === 21);
    const proposals = [{ action: 'start_ticket', key: 'PROJ-1036', model: 'opus', review: 'light' },
      { action: 'start_no_ticket', title: 'Fix the copy', review: 'medium', start: false }, { action: 'prefill_new_session', mode: 'jira', key: 'PROJ-1040', review: 'max' }];
    CONVS.c0ffee03 = { id: 'c0ffee03', title: 'Start the copy fix', created: at, updated: at, agent: 'claude', model: '', effort: '', scope: 'board', root: '', kind: '', messages: [
      { id: 'aaaa0003', role: 'user', text: 'Start the copy fix', at }, { id: 'bbbb0003', role: 'assistant', text: proposals.map(block).join('\n\n'), at }], running: false };
    CB.agent.open('c0ffee03');
    await waitFor(() => cards().length === 3);
    for (const i of [0, 1, 2]) await apply(i);
    check('Apply runs the board\'s flow with the review effort the card names', STARTS.map(([flow, a, b]) => (flow === 'createItem' ? [flow, a.title, a.review] : [flow, a, b.review])),
      [['startSession', 'PROJ-1036', 'light'], ['createItem', 'Fix the copy', 'medium'], ['newTicketSession', 'PROJ-1040', 'max']]);
    check('and each card says it went', cards().map(c => c.dataset.state), ['done', 'done', 'done']);

    // Archive is the Board's own hold (CONTRACT section 9: the same request is the same kind wherever
    // it is pressed): one click, its 5 s Undo the Board's, no request of the card's own
    CONVS.c0ffee05 = { id: 'c0ffee05', title: 'Archive the export', created: at, updated: at, agent: 'claude', model: '', effort: '', scope: 'board', root: '', kind: '', messages: [
      { id: 'aaaa0005', role: 'user', text: 'Archive the export', at }, { id: 'bbbb0005', role: 'assistant', text: block({ action: 'archive', key: 'PROJ-1036' }), at }], running: false };
    CB.agent.open('c0ffee05');
    await waitFor(() => cards().length === 1 && state(0) === 'ready');
    await apply(0);
    check('Archive runs the Board\'s Archive, a hold, and sends no request of its own', [STARTS.filter(([flow]) => flow === 'archive'), posts('tickets/archive').length, state(0), text(card(0).querySelector('.ag-out'))],
      [[['archive', 'PROJ-1036']], 0, 'done', 'Archived PROJ-1036']);
  }

  // ---- beside a workspace: its agent's writes are cards too, applied through the same routes, its
  // GitHub ones to the workspace's repos alone, which its card's reads ask with its chat
  async function workspace() {
    window.PLACE = 'editor';
    window.ACTIVE = { path: WS_ROOT, pid: 'proj-12', key: null };
    CB.emit('workspace');
    await waitFor(() => text(pane.querySelector('.ag-empty-title')) === 'Ask about PROJ-12');
    const access = pane.querySelector('.ag-access');
    check('a workspace\'s new chat has full access, and says its agent acts on what it is asked', [text(access), access.getAttribute('aria-pressed'), text(pane.querySelector('.ag-empty-text'))],
      ['Full access', 'true', "Claude sees the workspace's changes, its ticket, the file you have open, Jira and GitHub, and does what you ask: " +
        'it edits files and runs commands here, and asks before anything others would see. Make the chat Read-only to keep it to answers and cards.']);
    access.click();
    await waitFor(() => text(pane.querySelector('.ag-access')) === 'Read-only');
    check('Read-only keeps it to reading, and proposing cards in Jira and GitHub', [text(pane.querySelector('.ag-access')), text(pane.querySelector('.ag-empty-text'))],
      ['Read-only', "Claude reads the workspace's changes, its ticket, the file you have open, Jira and GitHub, and proposes actions as cards, there too. Nothing changes until you apply one."]);
    pane.querySelector('.ag-access').click();
    await waitFor(() => text(pane.querySelector('.ag-access')) === 'Full access');
    CB.agent.open('c0ffee04');
    await waitFor(() => cards().length === 4 && state(1) === 'refused' && /bob/.test(text(card(0).querySelector('.ag-rows'))));
    check('a workspace\'s writes are cards, each saying what it does and where it writes', cards().map(c => [text(c.querySelector('.ag-card-title')), tags(c)]),
      [['Comment on acme/api#175', ['GitHub']], ['Comment on acme/web#255', ['GitHub']], ['Comment on PROJ-1040', ['Jira']], ['Create a PROJ Task: Follow up the retry', ['Jira']]]);
    check('each offers its action but a repo not of the workspace, refused in its words before Apply', [cards().map(buttons), text(card(1).querySelector('.ag-out'))],
      [[['Add Comment', 'Dismiss'], ['Dismiss'], ['Add Comment', 'Dismiss'], ['Create Issue', 'Dismiss']],
        "From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; acme/web is neither"]);
    check('its cards read what they write to with its chat, which Workbench writes from to its repos alone', CALLS.filter(x => x.path === 'github/target' && /conv=/.test(x.query)).map(x => x.query).sort(),
      ['?repo=acme%2Fapi&number=175&conv=c0ffee04', '?repo=acme%2Fweb&number=255&conv=c0ffee04']);
    const gh = await apply(0), jira = await apply(2);
    check('Apply asks the same routes as the board\'s cards, naming the workspace\'s card', [posts('github/pr/comment').slice(-1).map(x => [x.query, x.body]), posts('jira/comment').slice(-1).map(x => [x.query, x.body])],
      [[[`?conv=c0ffee04&ref=${gh}`, { repo: 'acme/api', number: 175, body: 'Rebased on main.' }]], [[`?conv=c0ffee04&ref=${jira}`, { key: 'PROJ-1040', body: 'Blocked by PROJ-12.' }]]]);
    check('and shows what the route recorded', [state(0), text(card(0).querySelector('.ag-out')), state(2), text(card(2).querySelector('.ag-out'))],
      ['done', 'Commented on acme/api#175', 'done', 'Commented on PROJ-1040']);
    window.PLACE = 'board';
    window.ACTIVE = null;
    CB.emit('workspace');
  }

  // write puts the findings so far in #out, so that a page stopped short shows where
  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [shown, previews, links, deliberate, create, refused, once, jira, github, refusals, refusedProposals, elsewhere, dismiss, today, starts, workspace]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error, and toasted only the write it could not apply', [ERRORS, TOASTS], [[], ['Not applied: 404 page not found']]);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
