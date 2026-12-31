'use strict';
// homecases.js: the browser test of the Home tab (home.js) on overviewstub.js's workspaces and
// homestub.js's asks: the state bar against the rows and the badge, the Needs you rows (one verb,
// click, Enter, j and k, the row opened in place with its options and Send delivering, Reply), the
// state bar's filter, the fleet's click, the merge ladder's Merge going to the PRs pane and never
// merging, the layout at three widths, reduced motion, and the Needs you id sent to Home.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const home = s => $1('#tabview section[data-tab="home"] ' + s);
  const homes = s => $$('#tabview section[data-tab="home"] ' + s);
  const text = s => ((home(s) || {}).textContent || '').trim();
  const text2 = s => (($1(s) || {}).textContent || '').replace(/\s+/g, ' ').trim();
  const key = (k, over = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...over }));
  const rowNames = () => homes('.hm-row:not(.hm-sub) .hm-name').map(n => n.textContent);
  const selected = () => (home('.hm-row[aria-selected="true"]') || { dataset: {} }).dataset.key || '';
  const seg = id => home(`.hm-seg[data-seg="${id}"]`);
  const segN = id => +seg(id).querySelector('.hm-seg-n').textContent;
  const showHome = async () => {
    CB.shell.tabs.show('home');
    // Home shows once it is drawn, with its rows or with the line that says nothing needs you (every
    // ask answered: the stub's sessions never move on from the reply)
    if (await until(() => CB.shell.tabs.current() === 'home' && !home('.hm[data-loading]') && (!!home('.hm-row') || !!home('.hm-needs .hm-empty')), 20000, false)) return;
    check('Home shows, drawn (showHome)', [CB.shell.tabs.current(), !!home('.hm'), !!home('.hm[data-loading]'), (home('.hm-needs') || { textContent: '' }).textContent.trim().slice(0, 120)], ['home', true, false, '…']);
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      const posts = [];
      const served = window.fetch;
      window.fetch = (url, opts = {}) => { if (String(opts.method || 'GET').toUpperCase() !== 'GET') posts.push(new URL(String(url), 'http://workbench.test').pathname); return served(url, opts); };
      const opened = [];
      window.open = url => { opened.push(String(url)); return null; };
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => CB.inventory.askCount() >= 5 && !!CB.today.inbox());
      notifyutil.LIFE.hold = 40; // the answers' holds go at once here
      await showHome();
      check('Home mounts over the dashboard', [CB.shell.tabs.current(), CB.dash.view()], ['home', 'today']);
      check('what is cut stays cut: no Today rail, Overseer band, view toggle or yesterday card',
        ['.hm-today', '.hm-overseer', '.hm-vt', '.hm-yday', '.td-chips', '.hm-gcard'].map(s => !!home(s)).concat($1('#homeTools').childElementCount), [false, false, false, false, false, false, 0]);

      // ---- one classifier: the bar, the rows, the badge and the fleet agree
      const items = CB.inventory.all(), asks = homeutil.dedupe(CB.asks.list(), CB.inventory.all());
      const outside = g => !g.path || !homeutil.inFleet(CB.inventory.get(g.path));
      const looseN = homeutil.rows(CB.asks.list(), items, {}).groups.filter(outside).length;
      const counts = { ...homeutil.counts(items, asks) };
      counts.you += looseN; // You also counts each Needs you place outside the fleet, as the badge does
      check('the state bar says the classifier\'s counts, every state always there', homeutil.STATES.map(segN), homeutil.STATES.map(s => counts[s]));
      check('a segment grows by its count', homeutil.STATES.map(s => +getComputedStyle(seg(s)).flexGrow), homeutil.STATES.map(s => counts[s]));
      const badge = () => ($1('#homeTabs [data-tab="home"] .tab-badge') || {}).textContent || '';
      const need = steputil.needing(CB.asks.list(), items), places = new Set(asks.map(a => a.workspace || 'loose:' + a.id)).size;
      check('the Needs you count, the tab badge and the anvil badge are one number: the workspaces with an ask, a loose ask counting as one', [text('.hm-needs .hm-n'), badge(), String(CB.shell.home.badge().n), need.n], [String(places), String(places), String(places), places]);
      check('the badge\'s tooltip says the asks behind the number', [CB.shell.home.badge().tip, need.asks, need.asks >= need.n], [need.tip, asks.length, true]);
      const fleet = homeutil.lanes(items);
      check('the fleet holds every workspace once', [homes('.hm-fleet [data-path]').length, new Set(homes('.hm-fleet [data-path]').map(c => c.dataset.path)).size], [fleet.total, fleet.total]);

      // ---- the rows
      const rows = homes('.hm-row');
      check('every row has a name, a sentence and one verb that names what you do', rows.every(r => r.querySelector('.hm-name') && r.querySelector('.hm-text').textContent.trim() && r.querySelectorAll('.hm-verb').length === 1
        && [...homeutil.VERBS, homeutil.RESUME, 'Start…'].includes(r.querySelector('.hm-verb').textContent)), true);
      check('no row says a placeholder, an internal key or a bare number', rows.map(r => r.textContent).filter(t => /Reply to the session|Answer the session|~reviews|^\d+$/.test(t)), []);
      check('a row\'s age is the chips\' one form: 8m, 36h, 2d', homes('.hm-age').map(e => e.textContent.trim()).filter(t => !/^(|now|\d+[mhd])$/.test(t)), []);
      check('every row says where it goes', rows.every(r => /^(Opens|Attaches|Open) /.test(r.querySelector('.hm-verb').title)), true);
      const leads = homeutil.rows(CB.asks.list(), items, { sessions: CB.ws.dashData().sessions, inbox: CB.today.inbox() }).groups.filter(g => g.path && g.rows.some(r => r.kind === 'ask'))
        .map(g => [g.path, g.rows.find(r => r.kind === 'ask').id, ((CB.inventory.get(g.path) || {}).asks || [])[0]]).map(([p, id, a]) => [p, id, a ? a.id : '']);
      check('a workspace\'s top row is the ask its inventory item leads with', [leads.length > 0, leads.filter(([, id, inv]) => id !== inv)], [true, []]);
      check('the gate of a ticket shows once, as its ask', rows.filter(r => r.dataset.group.endsWith('ACME-15')).length, 1);
      check('one row is selected and open in place, and only it is orange', [homes('.hm-row[aria-selected="true"]').length, homes('.hm-detail').length, $$('#tabview .bp').length], [1, 1, 1]);
      check('the oldest agent blocked on you leads, open with its options', [rowNames()[0], selected(), homes('.hm-detail .hm-tile').length, text('.hm-detail .bp').replace(/\s*⌘↵$/, '')], ['ACME-14', 's-gap', 3, 'Send ① to the agent']);

      // ---- j, k, Enter, click
      home('.hm-row[aria-selected="true"]').focus();
      const order = rows.map(r => r.dataset.key);
      key('j');
      await until(() => selected() === order[1]);
      check('j moves the selection down, the open row with it', [selected(), home('.hm-detail').dataset.for], [order[1], order[1]]);
      key('k');
      await until(() => selected() === order[0]);
      check('k moves it back', selected(), order[0]);
      key(' ');
      await until(() => !home('.hm-detail'));
      check('Space folds the open row', [!!home('.hm-detail'), home('.hm-row[aria-selected="true"] .hm-caret').getAttribute('aria-expanded')], [false, 'false']);
      home(`.hm-row[data-key="${order[0]}"] .hm-caret`).click();
      await until(() => !!home('.hm-detail'));
      check('the caret opens it again, in place', home('.hm-detail').previousElementSibling.dataset.key, order[0]);

      home('.hm-tile[data-o="1"]').click();
      await until(() => /Send ②/.test(text('.hm-detail .bp')));
      check('a tile picks the option Send names', /^Send ② to the agent/.test(text('.hm-detail .bp')), true);
      key('Enter', { metaKey: true });
      await until(() => ANSWERS.length === 1 && !!home('.hm-sent[data-status="delivered"]'));
      check('⌘↵ sends the pick to the agent and shows delivered', [ANSWERS[0] && ANSWERS[0].ids, ANSWERS[0] && ANSWERS[0].choices, text('.hm-sent')], [['s-gap'], [1], 'Sent to ACME-14: delivered']);
      await until(() => !home('.hm-row[data-key="s-gap"]'));
      check('the answered ask leaves and the count follows', [!!home('.hm-row[data-key="s-gap"]'), text('.hm-needs .hm-n') === String(steputil.needing(CB.asks.list(), CB.inventory.all()).n)], [false, true]);

      const went = [];
      const toAsk = CB.direct.toAsk, toWorkspace = CB.direct.toWorkspace;
      CB.direct.toAsk = a => { went.push(['ask', a.kind, a.workspace]); };
      CB.direct.toWorkspace = p => { went.push(['workspace', p]); };
      const plan = home('.hm-row[data-key="s-plan"]');
      plan.querySelector('.hm-text').click();
      plan.querySelector('.hm-verb').click();
      CB.home.select('s-plan');
      await until(() => selected() === 's-plan');
      key('Enter');
      check('a click on the row, its verb and Enter all go to the same place', went, [['ask', 'decision', P.nt], ['ask', 'decision', P.nt], ['ask', 'decision', P.nt]]);
      check('the open row\'s button names the verb and the place', text('.hm-detail [data-act="go"]').replace(/\s*↵$/, ''), 'Answer in nt-tidy-docs');

      // ---- the fleet and the ladder go to the workspace, and nothing merges
      went.length = 0;
      const chip = home('.hm-fleet [data-path]');
      chip.click();
      check('a workspace of the fleet opens that workspace', went, [['workspace', chip.dataset.path]]);
      went.length = 0;
      const ladder = homeutil.ladder(CB.today.inbox(), { steps: todayutil.prSteps, pathOf: k => (CB.inventory.all().find(i => i.key === k) || {}).path || '' });
      check('the ladder shows every open PR of yours on one rung', [homes('.hm-pr').length, homes('.hm-rung').length], [ladder.open, 5]);
      check('a draft is on its own rung, not with the reviewers', [homes('.hm-rung[data-rung="draft"] .hm-pr').map(p => p.textContent.includes('lib#9')), homes('.hm-rung[data-rung="reviewers"] .hm-pr').some(p => p.textContent.includes('lib#9'))], [[true], false]);
      const before = posts.length;
      const merge = home('.hm-rung[data-rung="ready"] .hm-merge');
      if (merge) {
        const pr = ladder.rungs[0].prs[0];
        merge.click();
        check('Merge on a ready PR opens its workspace\'s PRs pane, or GitHub with none', pr.path ? went : opened, pr.path ? [['ask', 'merge', pr.path]] : [pr.url]);
      } else check('no PR is ready, so the ladder offers no Merge on', [ladder.rungs[0].prs.length, homes('.hm-merge:not(:disabled)').length], [0, 0]);
      check('only a ready PR carries Merge on; every other PR\'s stands off, saying why (w127d2)', [homes('.hm-merge:not(:disabled)').length, homes('.hm-merge:disabled').length, [...new Set(homes('.hm-merge:disabled').map(b => b.title))]],
        [ladder.rungs[0].prs.length, homes('.hm-pr').length - ladder.rungs[0].prs.length, homes('.hm-pr').length > ladder.rungs[0].prs.length ? ['Not ready to merge: checks or review still pending'] : []]);
      // polish1 C1: Merge is an action, so a neutral button; green is a merge done, not one you can do
      const neutral = c => { const [r, g, b] = (c.match(/\d+(\.\d+)?/g) || []).map(Number); return Math.max(r, g, b) - Math.min(r, g, b) < 24; };
      const mergeBtn = home('.hm-rung[data-rung="ready"] .hm-merge');
      check('polish1 C1: the ladder\'s Merge is a neutral button, its words and its outline grey',
        [!!mergeBtn, mergeBtn && neutral(getComputedStyle(mergeBtn).color), mergeBtn && neutral(getComputedStyle(mergeBtn).borderTopColor)], [true, true, true]);
      check('nothing was written by going places', posts.slice(before), []);
      CB.direct.toAsk = toAsk;
      CB.direct.toWorkspace = toWorkspace;

      // ---- the state bar filters
      const you = homeutil.glance(CB.inventory.all()).you.map(i => i.path);
      const stateOfGroup = Object.fromEntries(homeutil.rows(CB.asks.list(), CB.inventory.all(), { sessions: CB.ws.dashData().sessions }).groups.map(g => [g.id, g.state]));
      seg('you').click();
      await until(() => seg('you').getAttribute('aria-pressed') === 'true');
      check('a click on a state shows only its workspaces, in the rows and the fleet',
        [homes('.hm-row').map(r => r.dataset.group).filter(g => stateOfGroup[g] !== 'you'), homes('.hm-fleet [data-path]:not([data-dim])').map(c => c.dataset.path).sort(), !!home('[data-act="unfilter"]')],
        [[], homes('.hm-fleet [data-path]').map(c => c.dataset.path).filter(p => you.includes(p)).sort(), true]);
      seg('you').click();
      await until(() => seg('you').getAttribute('aria-pressed') === 'false');
      check('a second click shows every state again', [!!home('[data-act="unfilter"]'), homes('.hm-fleet [data-dim]').length], [false, 0]);
      { // Z5-18: from the keyboard a segment toggles and keeps the keyboard, so a second Enter takes the filter off
        const keyOn = el => { const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); el.dispatchEvent(ev); if (!ev.defaultPrevented) el.click(); };
        seg('you').focus();
        keyOn(seg('you'));
        await until(() => seg('you').getAttribute('aria-pressed') === 'true');
        await sleep(50);
        const onSeg = document.activeElement === seg('you');
        keyOn(document.activeElement);
        await until(() => seg('you').getAttribute('aria-pressed') === 'false');
        check('Enter on a stage segment filters and leaves the keyboard on it; a second Enter shows every state again (Z5-18)',
          [onSeg, document.activeElement === seg('you'), seg('you').getAttribute('aria-pressed'), CB.shell.tabs.current()], [true, true, 'false', 'home']);
        if (CB.shell.tabs.current() !== 'home') { CB.shell.tabs.show('home'); await until(() => seg('you').isConnected && !!home('.hm-rows')); }
        if (seg('you').getAttribute('aria-pressed') === 'true') { seg('you').click(); await until(() => seg('you').getAttribute('aria-pressed') === 'false'); }
      }
      { // Z8-18: no colour band on Home: segments, the open row, the reader and the ladder are neutral; only You and Stopped wear a dot while they count any
        const probe = v => { const p = document.createElement('span'); p.style.color = `var(${v})`; home('.hm').appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
        const tones = ['--you', '--work', '--fail', '--wait', '--done', '--idle'].map(probe);
        const bands = homes('.hm-seg, .hm-detail, .hm-reader, .hm-rung').filter(el => { const cs = getComputedStyle(el); return ['Top', 'Left'].some(side => parseFloat(cs[`border${side}Width`]) >= 2 && tones.includes(cs[`border${side}Color`])); }).map(el => el.className);
        const dots = homes('.hm-seg').filter(e => getComputedStyle(e, '::before').content !== 'none').map(e => [e.dataset.seg, segN(e.dataset.seg) > 0]);
        check('Home has no colour band; a dot marks only You and Stopped, and only while they count any (Z8-18)',
          [bands, !!home('.hm-detail'), dots.filter(([id, n]) => !['you', 'stopped'].includes(id) || !n), dots.length > 0], [[], true, [], true]);
      }
      { // Z5-20: a row's hover card says the row's verb, as an orange outline, never a second filled orange; its buttons are 24px
        const cards = [];
        for (const row of homes('.hm-rows > .hm-row').filter(r => r.querySelector('.hm-name[data-path]'))) {
          const name = row.querySelector('.hm-name[data-path]'), b = name.getBoundingClientRect();
          CB.hoverCards.closeAll();
          name.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: b.left + 2, clientY: b.top + 2 }));
          await until(() => !!document.querySelector('.hovcard:not(.hidden) .rpv'), 2000);
          const card = document.querySelector('.hovcard:not(.hidden) .rpv'), sc = card && card.querySelector('.sc'), cseg = sc && sc.querySelector('.cseg');
          if (sc && sc.dataset.tone === 'you' && cseg) cards.push([cseg.textContent === row.querySelector('.hm-verb').dataset.verb, getComputedStyle(cseg).backgroundColor, [...card.querySelectorAll('.rpv-btn, .rpv-ico')].every(x => Math.round(x.getBoundingClientRect().height) >= 24)]);
        }
        CB.hoverCards.closeAll();
        check('a row\'s hover card names its action with the row\'s verb, in an orange outline (no fill), its buttons 24px (Z5-20)',
          [cards.length > 0, cards.filter(c => !(c[0] && c[1] === 'rgba(0, 0, 0, 0)' && c[2]))], [true, []]);
      }
      { // W65 (b8deep r23, on home r5's list motion): the state filter on CB.motion, ACME-14 parked for it so a state takes rows and dims chips. Motion on
        // for this look; each change read as drawn, then finished
        const durs = el => el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration);
        const endAll = () => { for (const x of document.getAnimations()) x.finish(); };
        const park = d => { d.tickets = d.tickets.map(t => (t.key === 'ACME-14' ? { ...t, status: 'parked', column: 'parked' } : t)); };
        DASH_TWEAKS.push(park);
        CB.dash.refresh();
        await until(() => !seg('parked').disabled && homes('.hm-rows > .hm-row').length > 0);
        await sleep(60);
        endAll();
        CB.motion.reduced(false);
        try {
          const rowsEl = home('.hm-rows'), hadPaths = new Set(homes('.hm-fleet [data-path]').map(e => e.dataset.path)), had = hadPaths.size;
          seg('parked').click();
          const ghosts = homes('.hm-rows > .hm-row.mo-ghost'), dimmed = homes('.hm-fleet [data-dim]'), panel = home('.hm-needs').getAnimations().map(x => [x.effect.getTiming().duration, x.effect.getKeyframes()[0].overflow, 'height' in x.effect.getKeyframes()[0]]);
          check('W65: the state filter keeps the rows list the element it was; the rows it takes leave as ghosts no one can click (--motion-fast), the panel easing to its new height, clipped (--motion-size); the fleet lines it dims ease there (--motion-fast)',
            [home('.hm-rows') === rowsEl, ghosts.length > 0 && ghosts.every(g => g.inert && durs(g).includes(120)), panel, had > 0 && dimmed.filter(d => hadPaths.has(d.dataset.path)).length === had && dimmed.every(d => durs(d).includes(120))], [true, true, [[170, 'clip', true]], true]);
          endAll();
          seg('parked').click();
          const back = homes('.hm-rows > .hm-row:not(.mo-ghost)').filter(r => durs(r).includes(120)), lit = homes('.hm-fleet [data-path]:not(.mo-ghost)').filter(e => hadPaths.has(e.dataset.path) && durs(e).includes(120));
          check('W65: every state shown again, the rows it brings back come in (--motion-fast) and the fleet lines it had dimmed light again (--motion-fast)', [back.length, lit.length], [ghosts.length, had]);
          endAll();
        } finally { CB.motion.reduced(null); }
        DASH_TWEAKS.splice(DASH_TWEAKS.indexOf(park), 1);
        CB.dash.refresh();
        await until(() => seg('parked').disabled);
        await sleep(60);
      }

      // ---- one count: the bar, the head, the fleet and the merged list (the live recheck, N-01 to N-13)
      const model = () => homeutil.rows(CB.asks.list(), CB.inventory.all(), { sessions: CB.ws.dashData().sessions, inbox: CB.today.inbox() });
      const side = () => new Set(homes('.hm-side [data-path]:not([data-dim])').map(c => c.dataset.path)).size;
      const fl = homeutil.lanes(CB.inventory.all());
      const looseRows = () => model().groups.filter(outside).length;
      check('the bar adds up to what the fleet shows, parks and lists as merged, and the Needs you places outside the fleet', homeutil.STATES.reduce((n, s) => n + segN(s), 0), fl.total + fl.parked + fl.done + looseRows());
      check('a merged workspace is listed once, under the ladder', [homes('.hm-fleet [data-state="done"]').length, homes('.hm-wrap [data-path]').length], [0, fl.done]);
      const lit = {}, want = {};
      let youRows = true;
      for (const s of homeutil.STATES.filter(x => segN(x) > 0)) {
        want[s] = segN(s) - (s === 'you' ? looseRows() : 0);
        seg(s).click();
        await until(() => seg(s).getAttribute('aria-pressed') === 'true' && !!home('[data-act="unfilter"]'));
        await sleep(60);
        lit[s] = side();
        if (s === 'you') youRows = model().groups.filter(outside).every(g => !!home(`.hm-row[data-key="${CSS.escape(g.rows[0].id)}"]`));
        seg(s).click();
        await until(() => seg(s).getAttribute('aria-pressed') === 'false' && !home('[data-act="unfilter"]'));
      }
      check('every segment lights as many workspaces as it counts: none filters to nothing', lit, want);
      check('under You an ask of no workspace keeps its own row', [looseRows() > 0, youRows], [true, true]);
      const tileStats = wspreview.model(null, { home: homeutil.summary(CB.inventory.all(), CB.asks.list()) }).stats.map(x => [x.id, x.n]);
      const barStats = homes('.hm-seg[data-seg]').map(e => [e.dataset.seg, +e.querySelector('.hm-seg-n').textContent]).filter(([id, n]) => n > 0 || id === 'you');
      check('the switcher\'s Home look says the bar\'s numbers, in its order', [tileStats.length > 0, tileStats], [true, barStats]);
      const quietSeg = homeutil.STATES.find(x => segN(x) > 0 && !model().groups.some(g => g.state === x));
      if (quietSeg) {
        seg(quietSeg).click();
        await until(() => !!home('.hm-empty'));
        check('a state with no ask says so in a sentence, singular or plural as its count', /^\d+ workspaces? [a-z ]+\. Nothing for you there\.$/.test(text('.hm-needs .hm-empty')) && (segN(quietSeg) === 1) === /^1 workspace (has|is|waits) /.test(text('.hm-needs .hm-empty')), true);
        seg(quietSeg).click();
        await until(() => !home('[data-act="unfilter"]'));
      }
      const tips = homes('.hm-fleet [data-path][data-state="you"]').map(c => c.title);
      check('a chip\'s tooltip counts its asks once', tips.filter(t => (t.match(/\bask/g) || []).length > 1), []);
      check('the head says the bar\'s stopped count', +(/(\d+) stopped/.exec(text('.hm-needs .hm-headsub')) || [0, 0])[1], segN('stopped'));
      await until(() => /\d/.test(text('.hm-env')));
      check('the bar counts the environments on Home\'s own load, Environments never opened', text('.hm-env').split(' · ')[0], '1 environment');
      const twice = [], replies = [], tierOf = Object.fromEntries(model().groups.flatMap(g => g.rows).map(r => [r.id, r.tier]));
      for (const g of model().groups.filter(x => x.more && !home(`.hm-row[data-group="${CSS.escape(x.id)}"].hm-sub`))) home(`.hm-row[data-group="${CSS.escape(g.id)}"] .hm-more`).click();
      await sleep(80);
      const walked = homes('.hm-row').map(r => r.dataset.key);
      for (const k of walked) {
        CB.home.select(k);
        await until(() => selected() === k && !!home('.hm-detail'));
        const lines = homes('.hm-detail .hm-q, .hm-detail .hm-full, .hm-detail .hm-sub2, .hm-detail .hm-dq').map(e => e.textContent.replace(/^\d+ of \d+ · /, '').trim())
          .concat(homes('.hm-detail .hm-ctx').flatMap(e => e.textContent.split(' · ')));
        const again = lines.filter((l, i) => l && lines.indexOf(l) !== i);
        if (again.length) twice.push([k, again]);
        if (tierOf[k] !== 0 && home('.hm-detail [data-act="reply"]')) replies.push(k);
      }
      check('an open row prints no line twice', [walked.length >= 5, twice], [true, []]);
      check('Reply here… is offered only on an ask an agent raised', replies, []);
      const fixes = model().groups.flatMap(g => g.rows).filter(r => r.ask && ['ci', 'conflict'].includes(r.ask.kind));
      check('a failed check or a conflict says Fix, on the row and on its button', fixes.map(r => [r.verb, (home(`.hm-row[data-key="${CSS.escape(r.id)}"] .hm-verb`) || {}).textContent]), fixes.map(() => ['Fix', 'Fix']));
      CB.home.select(walked[walked.length - 1]);
      await until(() => selected() === walked[walked.length - 1] && !!home('.hm-detail'));
      await sleep(60);
      check('the last row opens with its whole detail in view', home('.hm-detail').getBoundingClientRect().bottom <= innerHeight + 1, true);
      check('a chip keeps one colour: the dot of a workspace whose agent runs is its own tone, not the agent\'s',
        homes('.hm-side [data-working]:not([data-tone="work"]) .hm-chip-dot').filter(d => getComputedStyle(d).backgroundColor === 'rgb(130, 170, 255)').length, 0);
      check('every fleet chip says its state, its asks and where a click goes on hover', homes('.hm-fleet [data-path]').every(c => /Click opens it\.$/.test(c.title)), true);
      await until(() => !!home('.hm-spark-dot'));
      const dot = home('.hm-spark-dot').getBoundingClientRect(), panel = home('.hm-spark-dot').closest('.hm-panel').getBoundingClientRect();
      check('the sparkline\'s last point is a round dot inside its panel, each day readable on hover',
        [Math.round(dot.width), Math.round(dot.height), dot.right <= panel.right, homes('.hm-spark-days i').every(i => /: \d+ shipped$/.test(i.title))], [8, 8, true, true]);

      // ---- the layout at three widths
      const root = home('.hm');
      // Home is built anew each time it mounts (home.js build), so each layout sizes the .hm that shows,
      // never one kept from before
      const layout = async w => {
        const root = home('.hm');
        document.body.style.width = w + 'px';
        $1('#tabview').style.width = w + 'px';
        root.style.width = w + 'px';
        await until(() => root.dataset.w === (w >= 1800 ? 'wide' : w >= 1300 ? 'mid' : 'narrow'));
        await sleep(100);
        const box = root.getBoundingClientRect();
        const over = [...root.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > box.right + 1 && getComputedStyle(el).position !== 'fixed').length;
        const scrollers = [...root.querySelectorAll('*')].filter(el => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).length;
        const needs = home('.hm-needs').getBoundingClientRect(), side = home('.hm-side').getBoundingClientRect();
        return [root.dataset.w, side.left >= needs.right ? 'side by side' : 'stacked', over, scrollers, !!home('.hm-lanes'), !!home('.hm-lines')];
      };
      check('2560: 12 columns, the fleet a line per workspace, nothing cut and no scroller inside', await layout(2498), ['wide', 'side by side', 0, 0, false, true]);
      const lw = sel => homes(sel).map(l => l.getBoundingClientRect().width);
      const nb = home('.hm-needs').getBoundingClientRect(), lb = home('.hm-ladder').getBoundingClientRect();
      check('2560: the merge ladder sits under the rows, in their column, so that column is not empty below a short list', [!!home('.hm-col > .hm-ladder'), !!home('.hm-side .hm-ladder'), lb.top >= nb.bottom, Math.abs(lb.left - nb.left) < 2], [true, false, true, true]);
      const colW = ['.hm-col', '.hm-reader', '.hm-side'].map(c => home(c).getBoundingClientRect().width);
      check('2560: the rows column is the widest, Shipped stops at its chart, and the long labels show',
        [colW[0] > colW[1] && colW[0] > colW[2], home('.hm-trend').hidden || home('.hm-trend').getBoundingClientRect().height < 320, getComputedStyle(seg('agent').querySelector('.hm-seg-l')).display !== 'none'], [true, true, true]);
      const withPRs = homeutil.rows(CB.asks.list(), CB.inventory.all(), { sessions: CB.ws.dashData().sessions, inbox: CB.today.inbox() }).groups.flatMap(g => g.rows).find(r => r.pips.length && home(`.hm-row[data-key="${CSS.escape(r.id)}"]`));
      if (withPRs) { CB.home.select(withPRs.id); await until(() => !!home('.hm-reader .hm-prlines')); }
      // Space selects inside its keydown and Home draws at once (home.js select → render): looked at then
      key(' ');
      check('2560: the reader is never empty: Space does not fold the selected row there', !!home('.hm-reader .hm-detail'), true);
      check('2560: one day shipped anything, so the trend is a short line with a dot and its count, dated at both ends; the fleet shows the parked workspaces',
        [homes('.hm-dot-day').length, text('.hm-dot-day b'), homes('.hm-axis-x b').length, /30 days/.test(text('.hm-trend .hm-headsub')), home('.hm-chart').getBoundingClientRect().height < 110, !!home('.hm-spark'), /not shown/.test(text('.hm-fleet .hm-headsub'))], [1, '2', 3, true, true, false, false]);
      check('w133c: the trend\'s day dots and the fleet legend show their tooltips in the app popover', [await tipEach('.hm-dot-day'), await tipEach('.hm-legend [title]')], [[true, []], [true, []]]);
      const stoppedRow = model().groups.map(g => g.rows[0]).find(r => homeutil.nextRows(model().groups, r.id).rows.length && home(`.hm-row[data-key="${CSS.escape(r.id)}"]`));
      if (stoppedRow) {
        CB.home.select(stoppedRow.id);
        await until(() => !!home('.hm-reader .hm-alsos'));
        const nextIds = homes('.hm-reader [data-sel]').map(b => b.dataset.sel), want = homeutil.nextRows(model().groups, stoppedRow.id).rows.map(r => r.id);
        check('2560: under a short open row the reader lists what is next, and a click opens it there', [nextIds, nextIds.length > 0, /^(Also in |Up next)/.test(text('.hm-reader .hm-lbl'))], [want, true, true]);
        home('.hm-reader [data-sel]').click();
        await until(() => home('.hm-reader .hm-detail') && home('.hm-reader .hm-detail').dataset.for === nextIds[0]);
        check('2560: the next row opened in the reader', home('.hm-reader .hm-detail').dataset.for, nextIds[0]);
      }
      const cols = () => ['.hm-needs', '.hm-reader', '.hm-side'].map(c => home(c).getBoundingClientRect());
      const [cn, cr, cs] = cols(), page = root.getBoundingClientRect();
      check('2560: three columns, the open row\'s detail in the reader and not under its row, each panel ending where its content ends',
        [cn.right <= cr.left && cr.right <= cs.left, !!home('.hm-reader .hm-detail'), !!home('.hm-needs .hm-detail'), text('.hm-reader h2') !== '', ['.hm-needs', '.hm-reader'].every(p => { const end = [...home(p).children].filter(c => c.getBoundingClientRect().height > 0).pop(); return home(p).getBoundingClientRect().bottom - end.getBoundingClientRect().bottom < 40; }),
          homes('.hm-reader *').filter(el => el.getBoundingClientRect().right > cr.right + 1).length],
        [true, true, false, true, true, 0]);
      let heard = '';
      for (const r of model().groups.map(g => g.rows[0])) {
        if (!home(`.hm-row[data-key="${CSS.escape(r.id)}"]`)) continue;
        CB.home.select(r.id);
        await sleep(250);
        heard = homes('.hm-reader .hm-recent').map(e => e.textContent).find(t => /Ran the migration dry run/.test(t)) || '';
        if (heard) break;
      }
      check('2560: Recent says what the agent\'s session last did, read from its transcript', /Ran the migration dry run/.test(heard), true);
      const keep = CB.direct.toAsk, gone = [];
      CB.direct.toAsk = a => { gone.push(a.id); };
      home('.hm-reader .hm-detail [data-act="go"]').click();
      CB.direct.toAsk = keep;
      check('the reader\'s button goes where its row goes', gone, [selected()]);
      const at1900 = (await layout(1900))[0];
      await until(() => home('.hm-reader').hidden, 3000);
      check('1900: the ladder is back between the fleet and the trend, and the rows are the grid\'s own', [!!home('.hm-side > .hm-fleet + .hm-ladder'), !!home('.hm-col'), home('.hm-needs').parentElement === home('.hm-grid')], [true, false, true]);
      check('1900: wide without the reader, the detail under its row', [at1900, home('.hm-reader').hidden, !!home('.hm-needs .hm-detail')], ['wide', true, true]);
      check('1900: the stage lanes: an empty lane is only its label, the lanes with workspaces share the width',
        [!!home('.hm-lanes'), homes('.hm-lane[data-empty]').length > 0, Math.max(0, ...lw('.hm-lane[data-empty]')) < Math.min(...lw('.hm-lane:not([data-empty])'))], [true, true, true]);
      check('W118a: 1900: a stage lane\'s workspace name too long for its chip is cut where a word ends',
        home('.hm-chip > span') ? await WORDCUT.fill(home('.hm'), home('.hm-chip > span'), 'nt-make-the-csv-export-page-stream-the-csv-rows-with-their-totals') : 'no chip', { wclip: true, mid: [], cut: true });
      const shippedAt = () => [/^in 30 days/.test(text('.hm-trend .hm-headsub')), !!home('.hm-trend .hm-axis-x') && home('.hm-trend .hm-axis-x').getBoundingClientRect().width > 0];
      const shipped = [['2560', shippedAt()]];
      check('1440: 7 + 5, the fleet as lines', await layout(1378), ['mid', 'side by side', 0, 0, false, true]);
      shipped.push(['1440', shippedAt()]);
      const stageWords = homeutil.LANES.map(([, w]) => w);
      check('1440: a fleet line says what the workspace does without repeating the stage its bar shows', homes('.hm-line-now').map(e => e.textContent).filter(t => /^(Agent (stopped|working)|No agent session)/.test(t) && stageWords.some(w => new RegExp(`(during|at) ${w}\\b`).test(t))), []);
      const cutNow = homes('.hm-line-now').filter(e => e.scrollWidth > e.clientWidth + 1 && e.clientWidth < home('.hm-lines').getBoundingClientRect().width * 0.5 - 12);
      check('1440: a fleet line\'s status has its whole width before the name takes any (to half the line)', cutNow.map(e => e.textContent), []);
      check('1440: the fleet lines\' stage bars stay in one column', new Set(homes('.hm-line .hm-stagebar').map(e => Math.round(e.getBoundingClientRect().left))).size, 1);
      const segW = homeutil.STATES.filter(s => segN(s) > 0).map(s => [segN(s), seg(s).getBoundingClientRect().width]);
      check('1440: a segment is never wider than one that counts more, and the fleet line gives the stage word\'s room to the sentence',
        [segW.filter(([n, w]) => segW.some(([n2, w2]) => n2 > n && w2 < w - 1)), text('.hm-seg[data-seg="agent"] .hm-seg-l'), homes('.hm-line-stage').filter(e => getComputedStyle(e).display !== 'none').length], [[], 'Working', 0]);
      check('1280: one column', await layout(1218), ['narrow', 'stacked', 0, 0, false, true]);
      shipped.push(['1280', shippedAt()]);
      check('Shipped counts the same 30 days at every width, with its axes (Z5-22)', shipped, [['2560', [true, true]], ['1440', [true, true]], ['1280', [true, true]]]);
      check('1280: the bar says the one table\'s short words, none cut', [homeutil.STATES.map(s => text(`.hm-seg[data-seg="${s}"] .hm-seg-l`)), homes('.hm-seg').filter(e => e.scrollWidth > e.clientWidth).map(e => [e.dataset.seg, e.scrollWidth, e.clientWidth]),
        home('.hm-meta').getBoundingClientRect().top < home('.hm-segs').getBoundingClientRect().bottom, home('.hm-bar').scrollWidth <= home('.hm-bar').clientWidth],
        [['Stopped', 'You', 'Working', 'Blocked', 'Idle', 'Done', homeutil.segments(CB.inventory.all()).find(x => x.id === 'parked').label], [], true, true]);
      const panelRight = home('.hm-needs').getBoundingClientRect().right, verbs = homes('.hm-row .hm-verb');
      const fits = b => b.getBoundingClientRect().right <= panelRight && b.scrollWidth <= b.clientWidth + 1;
      const was = verbs[0].textContent;
      verbs[0].textContent = 'Start…';
      const startFits = fits(verbs[0]);
      verbs[0].textContent = was;
      check('1280: no verb button runs past the Needs you panel or cuts its word, Start… included', [verbs.filter(b => !fits(b)).length, startFits], [0, true]);
      { // W116 #5: at a phone's width (its 412 window less the rail: 336) Home ran past its right edge and
        // scrolled sideways: the strip, the rows' verbs and the ladder's Merge; at 560 the side panels too
        for (const w of [560, 336]) {
          const over = (await layout(w))[2], hm = home('.hm'), needsRight = home('.hm-needs').getBoundingClientRect().right;
          const lefts = new Set(homes('.hm-side > .hm-panel:not([hidden])').map(p => Math.round(p.getBoundingClientRect().left)));
          check(`${w}: nothing runs past Home's edge or scrolls it sideways; the side panels one above the other; every verb inside Needs you`,
            [over, hm.scrollWidth <= hm.clientWidth, lefts.size, homes('.hm-row .hm-verb').filter(b => b.getBoundingClientRect().right > needsRight + 0.5).length], [0, true, 1, 0]);
          // a row's words and their "+1 more" have room of their own: none is drawn over a neighbour
          const crowded = homes('.hm-row').filter(r => { const say = r.querySelector('.hm-say'); if (!say) return false; const s = say.getBoundingClientRect();
            return [...say.children].some(c => c.getBoundingClientRect().right > s.right + 1) || [...r.children].some(c => c !== say && c.getClientRects().length && (() => { const b = c.getBoundingClientRect(); return b.width > 0 && b.left < s.right - 1 && b.right > s.left + 1 && b.top < s.bottom - 1 && b.bottom > s.top + 1; })()); });
          check(`${w}: a row's words, its "+1 more" too, lie in a cell of their own, over nothing`, crowded.map(r => r.textContent.trim().slice(0, 30)), []);
          // a rung of the ladder has the panel's width for its PRs: each PR's Merge beside its chip
          const merges = homes('.hm-pr').filter(p => p.querySelector('.hm-merge'));
          check(`${w}: the ladder's PRs (${merges.length}) each one line, Merge beside its chip`,
            [merges.length > 0, merges.filter(p => Math.abs(p.querySelector('.hm-merge').getBoundingClientRect().top - p.querySelector('.hm-pr-open').getBoundingClientRect().top) > 2).length], [true, 0]);
        }
        await layout(1218);
      }
      { // M8: a resize shows the new tier in its first frame. The tiers' styles are container queries, right
        // before home.js hears of the size (its data-w still the old tier), and what a tier draws apart (the
        // fleet's lanes, the reader's columns) is drawn in the ResizeObserver, after that frame's layout and
        // before its paint. tier() reads a style of each tier's: Needs you across the grid (narrow), the
        // larger type (wide), and a row's verb column (64px narrow, 56px mid, 92px wide, 72px beside the reader).
        const r = home('.hm'), loops = [];
        const size = w => { document.body.style.width = w + 'px'; $1('#tabview').style.width = w + 'px'; r.style.width = w + 'px'; };
        const tier = () => [getComputedStyle(home('.hm-needs')).gridColumnEnd === '-1' ? 'across' : 'beside',
          getComputedStyle(home('.hm-grid')).fontSize === getComputedStyle(r).fontSize ? 'type' : 'larger type', getComputedStyle(home('.hm-row')).gridTemplateColumns.split(' ')[4]].join(', ');
        const NARROW = 'across, type, 64px', MID = 'beside, type, 56px', WIDE = 'beside, larger type, 92px';
        const painted = () => new Promise(res => requestAnimationFrame(() => setTimeout(res, 0)));
        const loopSeen = e => { if (/ResizeObserver/.test(e.message || '')) loops.push(e.message); };
        addEventListener('error', loopSeen);
        const styled = [1900, 1378, 1218].map(w => { size(w); return [w, r.dataset.w, tier()]; });
        check('M8: a resize styles the new tier at once, before home.js hears of it', styled, [[1900, 'narrow', WIDE], [1378, 'narrow', MID], [1218, 'narrow', NARROW]]);
        size(1900);
        await painted();
        const lanes = [r.dataset.w, !!home('.hm-lanes'), !!home('.hm-lines')];
        size(2498);
        await painted();
        const reader = [r.hasAttribute('data-reader'), !!home('.hm-col > .hm-ladder'), home('.hm-reader').hidden];
        check('M8: the first frame at a new tier draws that tier: the fleet\'s lanes at 1900, the reader\'s columns at 2498, and no ResizeObserver loop',
          [lanes, reader, loops], [['wide', true, false], [true, true, false], []]);
        // the tier home.js draws and the tier the styles show begin at the same pixel of Home's width
        const edges = [];
        for (const w of [1299, 1300, 1799, 1800, 2199, 2200]) { size(w); await painted(); edges.push([w, r.dataset.w, tier(), r.hasAttribute('data-reader')]); }
        removeEventListener('error', loopSeen);
        check('M8: at each edge between tiers home.js and the styles agree', edges,
          [[1299, 'narrow', NARROW, false], [1300, 'mid', MID, false], [1799, 'mid', MID, false], [1800, 'wide', WIDE, false], [2199, 'wide', WIDE, false], [2200, 'wide', 'beside, larger type, 72px', true]]);
        await layout(1218);
      }
      { // K4: at a 380 window (Home 304px, 268 inside) the facts beside the strip (+ main, the environments,
        // GitHub read …) ran 28px past Home's edge, "GitHub read 2m ag" cut by the window. They wrap: each
        // fact whole on a line, one wider than Home at its words, none past the edge; wide they keep one line.
        const facts = () => {
          const meta = home('.hm-meta'), right = home('.hm').getBoundingClientRect().right - parseFloat(getComputedStyle(home('.hm')).paddingRight);
          const items = [...meta.children].filter(c => c.getClientRects().length);
          return [meta.getBoundingClientRect().right <= right + 0.5, items.filter(c => c.getBoundingClientRect().right > right + 0.5 || c.scrollWidth > c.clientWidth + 1).map(c => c.textContent.trim()),
            new Set(items.map(c => Math.round(c.getBoundingClientRect().top))).size];
        };
        await layout(304);
        const narrow = facts();
        const env = home('.hm-env span'), envWas = env.textContent;
        env.textContent = '3 environments · 1 in trouble · dev env held by ACME-14';
        const lines = document.createRange();
        lines.selectNodeContents(env);
        const long = facts(), envLefts = [...lines.getClientRects()].map(r => Math.round(r.left));
        env.textContent = envWas;
        await layout(1218);
        check('K4: at 380 the facts wrap inside Home, none cut; a fact wider than Home wraps at its words, its lines flush left; at 1280 they keep one line',
          [narrow[0], narrow[1], narrow[2] > 1, long[0], long[1], envLefts.length > 1, new Set(envLefts).size, facts()[2]], [true, [], true, true, [], true, 1, 1]);
      }
      { // Z5-21: at text size 16 the header facts drop below the stage strip rather than run under it, and no verb is cut
        CB.prefs.set('ui.textSize', 16);
        await until(() => getComputedStyle(document.documentElement).getPropertyValue('--k').trim() !== '1');
        await sleep(100);
        const extra = document.createElement('span');
        // the facts made 560px wide: too wide to sit beside the whole strip, narrow enough to be offered the room
        const w0 = home('.hm-meta').getBoundingClientRect().width;
        extra.style.cssText = `display: inline-block; width: ${Math.max(0, 560 - w0 - 14)}px`;
        home('.hm-meta').appendChild(extra);
        const segsBox = home('.hm-segs').getBoundingClientRect(), metaBox = home('.hm-meta').getBoundingClientRect(), segsWide = home('.hm-segs').scrollWidth;
        extra.remove();
        const overlap = metaBox.left < segsBox.left + segsWide && metaBox.top < segsBox.bottom && metaBox.width > 0; // the strip's content, not its box
        const right = home('.hm-needs').getBoundingClientRect().right;
        const cut = homes('.hm-row .hm-verb').filter(b => b.getBoundingClientRect().right > right || b.scrollWidth > b.clientWidth + 1).map(b => b.textContent);
        const segCut = homes('.hm-seg').filter(e => e.scrollWidth > e.clientWidth).map(e => e.dataset.seg);
        CB.prefs.set('ui.textSize', null);
        await until(() => getComputedStyle(document.documentElement).getPropertyValue('--k').trim() === '1');
        await sleep(100);
        check('1280 at text size 16: the facts sit clear of the stage strip, no segment and no verb cut (Z5-21)', [overlap, segCut, cut], [false, [], []]);
      }
      if (!home('.hm-row[data-key="s-long"]')) { home(`.hm-row[data-group="${CSS.escape(P.web)}"] .hm-more`).click(); await until(() => !!home('.hm-row[data-key="s-long"]')); }
      const long = home('.hm-row[data-key="s-long"]');
      check('1280: a 300-character ask is its question on at most two lines, the age on one, the name cut clean',
        [long.querySelector('.hm-text').textContent, long.getBoundingClientRect().height <= 64, long.querySelector('.hm-age').getBoundingClientRect().height <= 24, long.querySelector('.hm-text').scrollWidth <= long.querySelector('.hm-text').clientWidth + 1],
        ['Should the new index go in with this change or in its own?', true, true, true]);
      check('W118a: 1280: a fleet line\'s workspace name and a section\'s sub-head, too long for them, are cut where a word ends ("nt-make-the-…", "your open PRs by…")',
        [home('.hm-line b') ? await WORDCUT.fill(home('.hm'), home('.hm-line b'), 'nt-make-the-csv-export-page-stream-the-csv-rows-with-their-totals') : 'no fleet line',
          home('.hm-ladder .hm-headsub') ? await WORDCUT.fill(home('.hm'), home('.hm-ladder .hm-headsub'), 'your open PRs by distance to merge, the nearest first and the blocked ones after them '.repeat(3)) : 'no ladder sub-head'],
        [{ wclip: true, mid: [], cut: true }, { wclip: true, mid: [], cut: true }]);
      check('W117b K5: a Home row\'s name and its sentence, too long for them, are cut where a word ends',
        [await WORDCUT.fill(long.closest('.hm'), long.querySelector('.hm-text'), 'Remind customers of overdue invoices by email before the statement closes for the month '.repeat(6)), await WORDCUT.fill(long.closest('.hm'), long.querySelector('.hm-name'), 'Remind customers of overdue invoices by email before the statement closes for the month')], [{ wclip: true, mid: [], cut: true }, { wclip: true, mid: [], cut: true }]);
      CB.home.select('s-long');
      await until(() => !!home('.hm-detail .hm-full'));
      check('opened, it shows the whole text', text('.hm-detail .hm-full').length > 300, true);
      const longAsk = ASKS.find(a => a.id === 's-long'), keepTitle = longAsk.title;
      longAsk.title = 'A sentence of the report that goes on. '.repeat(40) + 'Should the new index go in with this change or in its own?';
      CB.asks.load();
      await until(() => !!home('.hm-detail [data-act="body"]'));
      const folded = text('.hm-detail .hm-full');
      check('a very long message folds at a sentence end, with More', [folded.length < 760, /\.$/.test(folded), text('.hm-detail [data-act="body"]')], [true, true, 'More']);
      home('.hm-detail [data-act="body"]').click();
      await until(() => text('.hm-detail [data-act="body"]') === 'Less');
      check('More shows the rest', text('.hm-detail .hm-full').length > 1400, true);
      longAsk.title = keepTitle;
      CB.asks.load();
      await until(() => !home('.hm-detail [data-act="body"]'));
      for (const el of [document.body, $1('#tabview'), root]) el.style.width = '';

      // ---- reduced motion (run.mjs forces it): nothing moves
      // looked at as the select returns (Home draws at once), where an animation would start: with frames
      // drawn, a pause could let a short one end before the look
      CB.home.select(order[1] && home(`.hm-row[data-key="${order[1]}"]`) ? order[1] : selected());
      check('under reduced motion nothing animates', [root.getAnimations({ subtree: true }).length, homes('.hm-fleet [data-working]').map(c => getComputedStyle(c).animationName).filter(n => n !== 'none')], [0, []]);

      // ---- every target is reachable by keyboard: one tab stop in the list, buttons elsewhere
      check('the rows are one tab stop that the arrows move; the fleet, the ladder and the bar are buttons',
        [homes('.hm-row[tabindex="0"]').length, homes('.hm-row[tabindex="0"]')[0] === home('.hm-row[aria-selected="true"]'), homes('.hm-fleet [data-path], .hm-ladder [data-act], .hm-seg').every(el => el.tagName === 'BUTTON')], [1, true, true]);
      const at = selected();
      home('.hm-row[aria-selected="true"]').focus();
      key('ArrowDown');
      await until(() => selected() !== at);
      check('↓ moves it, and the focus goes with the tab stop', [selected() !== at, document.activeElement === home('.hm-row[tabindex="0"]')], [true, true]);

      // ---- the server out of reach
      const reachable = window.fetch;
      window.fetch = (url, opts) => (String(url).includes('/api/asks') && !(opts && opts.method) ? Promise.reject(new TypeError('Failed to fetch')) : reachable(url, opts));
      await CB.home.probe();
      check('one missed answer says nothing', !!home('.hm-down'), false);
      await CB.home.probe();
      await until(() => !!home('.hm-down'));
      check('two in a row: one quiet band over Home, with Try again', [text('.hm-down span'), text('.hm-down [data-act="retry"]'), homes('.hm-down').length, home('.hm').firstElementChild === home('.hm-down')],
        ["Can't reach Workbench. This is what it last showed.", 'Try again', 1, true]);
      window.fetch = reachable;
      home('.hm-down [data-act="retry"]').click();
      await until(() => !home('.hm-down'));
      check('Try again reaches it and the band goes', !!home('.hm-down'), false);
      // a server that takes the probe and answers nothing for 8 s is slow, in the same band
      // only the probe hangs (it alone can give up, by its signal): a poll of the asks that never ends would keep them from loading again
      window.fetch = (url, opts) => (String(url).includes('/api/asks') && opts && opts.signal && !opts.method ? new Promise((_, no) => { if (opts && opts.signal) opts.signal.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))); }) : reachable(url, opts));
      await CB.home.probe();
      await until(() => !!home('.hm-down'));
      check('a probe unanswered for 8 s: the band says Workbench is slow, with Try again', [text('.hm-down span'), text('.hm-down [data-act="retry"]'), CB.reach.slow(), CB.reach.down()],
        ['Workbench is slow to answer. Still waiting.', 'Try again', true, false]);
      window.fetch = reachable;
      home('.hm-down [data-act="retry"]').click();
      await until(() => !home('.hm-down'));
      check('it answers again and the band goes', [!!home('.hm-down'), CB.reach.slow()], [false, false]);

      const tiny = homes('.hm-more, .hm-tostats').filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top > 60 && r.bottom < innerHeight - 30; });
      const lands = (el, dy) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, dy < 0 ? r.top + dy : r.bottom + dy); return !!at && (at === el || el.contains(at)); };
      check('Home\'s +N more and History take the click two pixels above and below their box', [tiny.length > 0, tiny.filter(e => !lands(e, -2) || !lands(e, 2)).map(e => e.className)], [true, []]);
      const carets = homes('.hm-row:not(.hm-sub) .hm-caret').map(e => e.getBoundingClientRect()).filter(r => r.width > 0);
      check('a row\'s caret is a 24px box of its own (G-34), in its column: the name starts where it did', [carets.length > 0, carets.filter(r => r.width < 24 || r.height < 24).length, homes('.hm-row:not(.hm-sub)').filter(r => r.getBoundingClientRect().width > 0).every(r => Math.abs(r.querySelector('.hm-name').getBoundingClientRect().left - r.getBoundingClientRect().left - 50) < 1)], [true, 0, true]);
      const refs = homes('.hm-pips .hm-pip > span').filter(x => x.getBoundingClientRect().width > 0);
      check('a pip is whole or bare: no visible ref is narrower than its text, and none runs out of its row\'s pips', [refs.filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent), homes('.hm-pips').filter(b => b.clientWidth > 0 && [...b.children].some(p => p.offsetWidth > 0 && p.getBoundingClientRect().left < b.getBoundingClientRect().left - 1)).length], [[], 0]);
      const echo = homes('.hm-row').filter(r => [...r.querySelectorAll('.hm-pips .hm-pip:not(.hm-pip-bare) > span')].some(x => r.querySelector('.hm-text').textContent.includes(x.textContent))).map(r => r.dataset.key);
      check('a pip does not repeat a PR its sentence names: it is the two marks, the ref in its label', [echo, homes('.hm-pip-bare').every(x => !!x.getAttribute('aria-label') && x.getBoundingClientRect().width >= 26)], [[], true]);
      const envBtn = home('.hm-env');
      if (envBtn) {
        const r = envBtn.getBoundingClientRect(), above = document.elementFromPoint(r.left + 12, r.top - 2), below = document.elementFromPoint(r.left + 12, r.bottom + 2);
        check('the environments line takes the click a pixel above and below its 17px of text', [r.height < 24, above === envBtn || envBtn.contains(above), below === envBtn || envBtn.contains(below)], [true, true, true]);
      }
      // ---- D-30: Today is no page. The palette's "Today" lands on Home, which holds today's list as one
      // compact card; Copy standup and Copy detailed copy yesterday from the history with no page
      CB.shell.tabs.show('board');
      await until(() => CB.shell.tabs.current() === 'board');
      CB.palette.open({ scope: '>', query: 'Today' });
      await until(() => CB.palette.state().rows.length);
      await sleep(100);
      const todayRow = CB.palette.state().active;
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await until(() => !CB.palette.isOpen(), 2000);
      await until(() => CB.shell.tabs.current() === 'home' && !!home('.hm-tasks .tk-row'), 4000);
      await sleep(500); // the palette keeps the clicks of the next 400 ms from what it ran
      const cmds = CB.palette.commands();
      check('the palette\'s Today lands on Home (D-30)', [todayRow, CB.shell.tabs.current(), CB.dash.view()], ['cmd:dash.show', 'home', 'today']);
      check('no page duplicates Home\'s cards: no Today tab, page or second list; the palette copies yesterday, opening nothing',
        [CB.shell.tabs.list().some(t => t.id === 'today'), cmds.some(c => c.id === 'today.show'), $$('.hm-tasks').length, $$('.td-root, .tq-card, .tq-band').length, !document.getElementById('dashToday') && !('todayHost' in CB.dash),
          ['today.copyStandup', 'today.copyDetailed'].map(id => (cmds.find(c => c.id === id) || {}).title)],
        [false, false, 1, 0, true, ['Copy standup', 'Copy detailed']]);
      const taskRows = () => homes('.hm-tasks .tk-row').map(r => [r.dataset.id, r.querySelector('.tk-text').textContent, (r.querySelector('.tk-due') || {}).textContent || '', !!r.querySelector('.tk-due[data-you]')]);
      check('Today\'s list on Home: the open tasks alone, the done one counted in the head, the deadline due today orange as it waits on you',
        [home('.hm-tasks h2').textContent, home('.hm-tasks .hm-n').textContent, home('.hm-tasks .hm-headsub').textContent, taskRows()],
        ['Today\'s list', '1', '1 done today', [['t2', 'Reply to ops about the retry budget', 'due today', true]]]);
      const colourOf = el => getComputedStyle(el).color;
      const probe = document.body.appendChild(Object.assign(document.createElement('span'), { style: 'color: var(--you-text)' })), youText = colourOf(probe);
      probe.remove();
      check('the card is compact and neutral: one 26px line a task, a neutral count, orange only on the deadline due',
        [Math.round(home('.hm-tasks .tk-row').getBoundingClientRect().height), colourOf(home('.hm-tasks .hm-n')) === youText, colourOf(home('.hm-tasks .tk-text')) === youText, colourOf(home('.hm-tasks .tk-due')) === youText],
        [26, false, false, true]);

      // Z8-02: Tab from the top of Home reaches a Home control within 3 stops, and nothing hidden under
      // Home (the dashboard's views it is drawn over) takes the keyboard. The stops are the sequential
      // focus order (tabindex >= 0, rendered, not inert, not disabled); a stop no one can see is one
      // whose centre shows something else (elementFromPoint), or that has no box.
      const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
      const stops = () => $$(FOCUSABLE).filter(e => e.tabIndex >= 0 && !e.disabled && !e.closest('[inert]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
      const unseen = e => {
        const r = e.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return true;
        const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
        if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false; // off the screen, scrolled to on focus
        for (let p = e.parentElement; p; p = p.parentElement) {
          if (!/auto|scroll|hidden/.test(getComputedStyle(p).overflowY + getComputedStyle(p).overflowX)) continue;
          const c = p.getBoundingClientRect();
          if (r.top < c.top || r.bottom > c.bottom || r.left < c.left || r.right > c.right) return false; // out of its scroller's view: focus scrolls to it
        }
        const at = document.elementFromPoint(x, y);
        return !at || !(at === e || e.contains(at) || at.contains(e) || (e.labels && [...e.labels].some(l => l.contains(at))));
      };
      const hmRoot = home(".hm"), tabStops = stops(), from = tabStops.findIndex(e => hmRoot.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
      const next3 = [...tabStops.slice(from), ...tabStops.slice(0, from)].slice(0, 3);
      const hidden = tabStops.filter(unseen).map(e => (e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + [...e.classList].join('.')) + ' in ' + ((e.closest('[id]') || {}).id || '?'));
      check('Z8-02: Tab from the top of Home lands on a Home control within 3 stops, and no control hidden under Home takes the keyboard',
        [next3.some(e => hmRoot.contains(e) && !unseen(e)), hidden], [true, []]);

      // add, tick and Work on this, against a server that keeps the list
      const listFetch = window.fetch, listOps = [], copied = [], clipWas = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      // the day is the one the card posts for; yesterday the day before it
      let kept = null, dayNow = '';
      const ydayOf = d => new Date(Date.parse(d + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
      window.fetch = async (url, opts = {}) => {
        const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
        const jsonOf = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (method === 'GET' && u.pathname === '/api/today') {
          return jsonOf({ day: dayNow, dayStart: '00:00', statusSince: {}, windows: { yesterday: { from: new Date(Date.now() - 2 * 86400000).toISOString(), to: new Date(Date.now() - 60000).toISOString() } },
            recap: { yesterday: { groups: [{ kind: 'tasks', days: [{ day: ydayOf(dayNow), done: 1, total: 1 }] }] } } });
        }
        if (u.pathname !== '/api/today/tasks') return listFetch(url, opts);
        if (method === 'GET' && (!dayNow || u.searchParams.get('day') !== dayNow)) return listFetch(url, opts);
        const body = method === 'POST' ? JSON.parse(opts.body) : {};
        dayNow = dayNow || body.day;
        if (!kept) kept = await (await listFetch('/api/today/tasks?day=' + dayNow)).json();
        if (method !== 'POST') return jsonOf(kept);
        listOps.push([body.op, body.text || body.id || '', body.done]);
        if (body.op === 'add') kept = { ...kept, items: [...kept.items, { id: 't9', text: body.text, ref: { ticket: '', pr: '' }, done: false, doneAt: '', due: '2099-01-05' }] };
        if (body.op === 'update') kept = { ...kept, items: kept.items.map(i => (i.id === body.id ? { ...i, done: body.done } : i)) };
        return jsonOf(kept);
      };
      const add = home('.hm-tasks .tk-add-in');
      add.value = 'Write the release notes';
      // polish2 M5: with motion on, the task added eases in and the list's height eases with it
      // (CB.motion.list); motion is off again before the rows are counted any further
      CB.motion.reduced(false);
      add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await until(() => taskRows().length === 2, 4000);
      {
        const props = el => (el ? el.getAnimations().map(a => Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort().join(' ')) : []);
        const got = [props(home('.hm-tasks .tk-row[data-id="t9"]')).some(k => k.includes('opacity')), props(home('.hm-tasks .tk-rows')).some(k => k.includes('height'))];
        document.getAnimations().forEach(a => { if (a.effect && a.effect.getTiming().iterations !== Infinity) a.finish(); });
        CB.motion.reduced(null);
        check('polish2 M5: a task added to Today\'s list eases in, the list\'s height easing with it', got, [true, true]);
      }
      check('Add a task adds it at once; a deadline days away stays neutral', [listOps[0], add.value, taskRows()[1]], [['add', 'Write the release notes', undefined], '', ['t9', 'Write the release notes', 'due Mon Jan 5 2099', false]]);
      const worked = [], twWas = CB.taskWork;
      CB.taskWork = { open: (t, day) => worked.push([t.id, day]) };
      home('.hm-tasks .tk-row[data-id="t9"] [data-tk="work"]').click();
      CB.taskWork = twWas;
      {
        // Work on task left by Esc with something changed goes at once, asking nothing; its Undo brings
        // it back as it was
        CB.taskWork.open({ id: 't9', text: 'Write the release notes', ref: { ticket: '', pr: '' }, done: false }, dayNow, { kind: 'research' });
        await until(() => !!document.querySelector('.modal.tw-dialog'), 4000);
        const tw = document.querySelector('.modal.tw-dialog'), title = tw.querySelector('.tw-title');
        title.value = 'Release notes, mine';
        title.dispatchEvent(new Event('input', { bubbles: true }));
        title.focus();
        key('Escape');
        const pillOf = text => [...document.querySelectorAll('#toast > .nb:not(.mo-ghost)')].find(t => t.textContent.includes(text));
        await until(() => !!pillOf('Closed Work on task'), 4000);
        check('Esc on Work on task with a change closes it at once with an Undo, asking nothing',
          [!!document.querySelector('.modal.tw-dialog'), !!document.querySelector('.cf-dialog'), !!pillOf('Closed Work on task').querySelector('.nb-undo')], [false, false, true]);
        pillOf('Closed Work on task').querySelector('.nb-undo').click();
        await until(() => !!document.querySelector('.modal.tw-dialog'), 4000);
        check('its Undo brings the dialog back as it was, the keyboard where it was, the scrim up',
          [document.querySelector('.modal.tw-dialog .tw-title').value, document.activeElement === document.querySelector('.modal.tw-dialog .tw-title'), $('#modalBack').classList.contains('hidden')], ['Release notes, mine', true, false]);
        document.querySelector('.modal.tw-dialog .cancel').click();
        await until(() => !document.querySelector('.modal.tw-dialog'), 4000);
      }
      home('.hm-tasks .tk-row[data-id="t9"] .tk-check').click();
      await until(() => taskRows().length === 1, 4000);
      check('Work on this opens its work; the tick checks it off the card', [worked, listOps[1], taskRows().map(r => r[0]), home('.hm-tasks .hm-headsub').textContent], [[['t9', dayNow]], ['update', 't9', true], ['t2'], '2 done today']);

      // a task's start runs as a job (taskjob.go): its row shows the job's line while it runs, and once
      // it failed "Not started" with Retry; a click on the line brings the job's dialog back
      const jobLine = () => { const r = home('.hm-tasks .tk-row[data-id="t2"] .tk-jobrow'); return r ? [...r.children].map(e => e.textContent.trim()).join(' · ') : ''; };
      const taskJob = (state, step) => ({ id: 'jt2', kind: 'job', state, key: '', place: { view: 'today', ref: `task:${dayNow} t2` }, text: 'Making the task space for Reply to ops', at: Date.now() - 2000,
        changed: Date.now(), ended: state === 'running' ? 0 : Date.now(), seen: false, can: { stop: false, retry: state === 'failed' }, job: { name: 'task.start', step, n: 0, of: 0, usually: 5000 } });
      // the job is a record of the page's activity server (notifyfake.js), put in and changed there
      const putJob = r => { const i = FAKE.records.findIndex(x => x.id === 'jt2'); if (i >= 0) FAKE.records.splice(i, 1); if (r) FAKE.records.unshift(r); FAKE.changed(); };
      putJob(taskJob('running', 'making the task space'));
      CB.activity.refresh();
      await until(() => jobLine(), 4000);
      check('a task being started shows its job\'s line on its row, with the spinner, its Retry off saying why (w127d2)', [jobLine(), !!home('.hm-tasks .tk-row[data-id="t2"] .tk-job .ld-spin'), [home('.hm-tasks .tk-row[data-id="t2"] [data-tk="job-retry"]').disabled, home('.hm-tasks .tk-row[data-id="t2"] [data-tk="job-retry"]').title]],
        ['Starting · making the task space · Retry', true, [true, 'Still starting: it can be retried if it fails']]);
      const jobOpened = [], jobsWas = CB.jobs.open;
      CB.jobs.open = id => jobOpened.push(id);
      home('.hm-tasks .tk-row[data-id="t2"] .tk-job').click();
      CB.jobs.open = jobsWas;
      check('a click on the line brings its dialog back', jobOpened, ['jt2']);
      putJob(taskJob('failed', ''));
      CB.activity.refresh();
      await until(() => /Not started/.test(jobLine()), 4000);
      check('once it failed, the row says so with Retry, which retries its job', jobLine(), 'Not started · Retry');
      const actsWas = FAKE.ACTS.length;
      home('.hm-tasks .tk-row[data-id="t2"] [data-tk="job-retry"]').click();
      await until(() => FAKE.ACTS.length > actsWas, 4000);
      check('Retry posts its job\'s retry', FAKE.ACTS.slice(actsWas), ['POST /api/activity/jt2/retry']);
      putJob(null);
      CB.activity.refresh();
      await until(() => !jobLine(), 4000);
      check('cleared from the list, its line leaves the row', jobLine(), '');

      // Copy standup and Copy detailed read the day from the history when asked, from anywhere
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { copied.push(text); } } });
      CB.shell.tabs.show('board');
      await until(() => CB.shell.tabs.current() === 'board');
      await cmds.find(c => c.id === 'today.copyStandup').run();
      await cmds.find(c => c.id === 'today.copyDetailed').run();
      check('Copy standup and Copy detailed copy yesterday from the history, the Board still showing',
        [CB.shell.tabs.current(), copied[0], String(copied[1]).replace(/^yesterday \([^)]*\)/, 'yesterday (…)')],
        ['board', 'Yesterday:\n- Draft the exporter plan\nToday:\n- Will open PRs for ACME-14 · Rotate the signing keys\n- Work on ACME-12: QA on the sandbox\n'
          + '- Work on nt-tidy-docs · Tidy the onboarding docs\n- Work on ACME-15: gate: the plan, the cursor and the page size\n- Reply to ops about the retry budget',
        'yesterday (…)\n\nNothing recorded\n\nTasks: 1 of 1 done']);
      Object.defineProperty(navigator, 'clipboard', clipWas || { configurable: true, value: undefined });
      window.fetch = listFetch;
      await showHome();

      // ---- before the board's first answer: nothing for 300ms, then the skeleton; never an empty line or a 0 (W58-2)
      const dataWas = CB.dash.data;
      CB.dash.data = () => null;
      CB.home.render();
      const early = [!!home('.hm-needs .pa-sks'), !!home('.hm-fleet .pa-sks'), /No workspaces yet|Nothing needs you/.test(home('.hm').textContent), (homes('.hm-seg').every(b => b.disabled && b.querySelector('.hm-seg-n').textContent === '–') ? 'unsaid' : 'said')];
      await sleep(450);
      CB.home.render();
      const later = [!!home('.hm-needs .pa-sks'), !!home('.hm-fleet .pa-sks'), /No workspaces yet|Nothing needs you/.test(home('.hm').textContent), Math.round(home('.hm-bar').getBoundingClientRect().height)];
      check('before the board answers: nothing at first, the skeleton after 300ms, no empty line, the bar\'s numbers unsaid at its height (its segments off: w127d2)', [early, later], [[false, false, false, 'unsaid'], [true, true, false, 44]]);
      CB.dash.data = dataWas;
      CB.home.render();
      await until(() => !!home('.hm-row') && !home('.pa-sks'));
      check('its answer replaces the skeleton', [!!home('.hm-row'), !!home('.pa-sks'), home('.hm').hasAttribute('data-loading')], [true, false, false]);

      // ---- Home with no workspace: one card, one primary
      const all = CB.inventory.all, asksOf = CB.asks.list;
      CB.inventory.all = () => [];
      CB.asks.list = () => [];
      CB.home.render();
      check('with no workspace Home is one card: what Workbench does, one primary, a second way in',
        [text('.hm-first h2'), $$('#tabview .bp').map(b => b.textContent), text('.hm-first [data-first="project"]'), !!home('.hm-first [data-first="sample"]'), getComputedStyle(home('.hm-bar')).display],
        ['No workspaces yet', [homeutil.firstStep(wbprofile.get().features).primary.label], 'Open a folder…', true, 'none']);
      // its connect link, with setup done once already, opens Setup with its exits: Esc goes back to Home (L-H5)
      home('.hm-first').insertAdjacentHTML('beforeend', '<button data-first="connect">connect</button>');
      home('.hm-first [data-first="connect"]').click();
      await until(() => !!$1('#setupWiz'), 4000);
      check('connect opens Setup again, with a way out', [!!$1('#setupWiz .sw-x'), /· setup/.test(text2('#setupWiz .sw-top')), /first launch/.test(text2('#setupWiz .sw-top'))], [true, true, false]);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !$1('#setupWiz'), 4000);
      check('Esc closes it and Home is still shown', [!!$1('#setupWiz'), CB.shell.tabs.current()], [false, 'home']);
      CB.inventory.all = all;
      CB.asks.list = asksOf;
      CB.home.render();
      check('the first-run card gives way to the rows at the next paint: no redraw is skipped after it (perf #10)', await until(() => !!home('.hm-row'), 2000), true);

      // ---- Stats with an empty history says so: one line, no tiles of dashes, no period switch (L-H3)
      const statsFetch = window.fetch;
      window.fetch = (url, opts = {}) => (new URL(String(url), location.href).pathname === '/api/today/history' && String(opts.method || 'GET').toUpperCase() === 'GET'
        ? sleep(900).then(() => new Response(JSON.stringify({ day: new Date().toISOString().slice(0, 10), days: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : statsFetch(url, opts));
      const statsFirst = !$1('.sx-page');
      CB.shell.tabs.show('stats', 'home');
      await sleep(500);
      if (statsFirst) check('Stats\' first load waits as every pane does: the skeleton after 300ms, no "Reading the history…"', [!!$1('.sx-page .sx-wait .pa-sks'), /Reading the history/.test($1('.sx-page').textContent)], [true, false]);
      await until(() => !!$1('.sx-page .sx-empty'), 6000);
      check('Stats with nothing shipped: one line and its hint, no tiles, the period switch off (w127d)', [text2('.sx-page .sx-empty b'), text2('.sx-page .sx-empty span'), $$('.sx-page .sx-tile').length, $$('.sx-page .sx-seg button:not(:disabled)').length], ['Nothing shipped yet.', 'Tiles fill in as tickets ship.', 0, 0]);
      {
        // w133a: the period picked and off reads as the others off do (no fill, no ring, their text); the
        // same button let live keeps the picked look, LIVE as the base computes it
        const LIVE = ['rgb(255, 255, 255)', 'color(srgb 1 1 1 / 0.06)', 'color(srgb 1 1 1 / 0.17) 0px 0px 0px 1px inset', '1'];
        const look = b => { const c = getComputedStyle(b); return [c.color, c.backgroundColor, c.boxShadow, c.opacity]; };
        const on = $1('.sx-page .sx-seg button.on'), other = $$('.sx-page .sx-seg button:not(.on)')[0], offs = [on.disabled, look(on), look(other)];
        on.disabled = false;
        const live = look(on);
        on.disabled = true;
        check('w133a: Stats with nothing shipped: the period picked is off and reads as the periods off do; let live, it keeps the picked look', [...offs, live], [true, offs[2], offs[2], LIVE]);
      }
      window.fetch = statsFetch;
      await showHome();

      // ---- Needs you is Home
      CB.shell.tabs.show('board');
      await until(() => CB.shell.tabs.current() === 'board');
      CB.shell.tabs.show('needs');
      await until(() => CB.shell.tabs.current() === 'home');
      check('the Needs you tab is Home: its id lands here and the tab row has no such tab', [CB.shell.tabs.current(), $$('#homeTabs .tab').map(b => b.dataset.tab).includes('needs'), !!CB.needs], ['home', false, false]);
      CB.home.selectAsk('s-plan');
      await until(() => selected() === 's-plan' && !!home('.hm-detail'));
      check('an ask opened from elsewhere is selected and open here', [selected(), homes('.hm-detail .hm-dq').length], ['s-plan', 2]);

      // ---- keys of the dashboard
      CB.dash.setView('board');
      await until(() => CB.shell.tabs.current() === 'board' && $1('#tabview').classList.contains('hidden'));
      check('B on Home goes to Board', CB.shell.tabs.current(), 'board');
      CB.dash.setView('today');
      await until(() => CB.shell.tabs.current() === 'home' && !$1('#tabview').classList.contains('hidden'));
      check('and back to Home', CB.shell.tabs.current(), 'home');

      // ---- the gate on ACME-15, a ticket with no workspace or session
      const rowOf = k => homes('.hm-row').find(r => r.querySelector('.hm-name').textContent === k);
      await until(() => !!rowOf('ACME-15'));
      CB.home.select(rowOf('ACME-15').dataset.key);
      await until(() => !!home('.hm-detail'));
      const acts = () => homes('.hm-detail .hm-acts button').map(b => [b.classList.contains('bp') ? 'primary' : 'more', b.textContent.replace(/\s*[⌘↵]+$/, '').trim()]);
      check('a gate with no session offers Start session… as its one primary; Reply stands off, saying why (w127d2)', [acts().filter(a => a[0] === 'primary'), [...homes('.hm-detail .hm-acts [data-act="reply"]')].map(b => [b.disabled, b.title])], [[['primary', 'Start session…']], [[true, 'No agent session running to reply to']]]);
      check('it says its ticket, where nothing runs yet, and its questions', [text('.hm-detail .hm-q') !== '', homes('.hm-detail .hm-topics li').map(li => li.textContent)], [true, ['the plan', 'the cursor', 'the page size']]);

      // ---- ACME-12's waiting session: Reply here opens the composer
      DASH_TWEAKS.push(d => { d.sessions = d.sessions.filter(x => x.id !== 'sweb'); d.tickets = d.tickets.filter(t => t.key !== 'ACME-15').map(t => (t.key === 'ACME-14' ? { ...t, status: 'implementing', column: 'in-progress' } : t)); });
      for (const a of ASKS) a.state = 'answered';
      CB.dash.refresh();
      CB.asks.load();
      await until(() => !rowOf('ACME-15') && !rowOf('nt-tidy-docs') && !!rowOf('ACME-12'));
      CB.home.select(rowOf('ACME-12').dataset.key);
      await until(() => !!home('.hm-detail [data-act="reply"]'));
      const sent = ANSWERS.length;
      const openReply = async () => { home('.hm-detail [data-act="reply"]').click(); await until(() => !!home('.hm-reply textarea') && document.activeElement === home('.hm-reply textarea')); };
      await openReply();
      check('Reply here opens a composer that says where it goes', [text('.hm-reply .ask-composer-to'), !!home('.hm-reply [data-act="reply-send"]'), !!home('.hm-reply [data-act="reply-cancel"]'), /nothing commits or pushes/.test(text('.hm-detail'))],
        ['Reply to the ACME-12 agent · claude in s12', true, true, true]);
      check('while it is open its Send is the one primary', $$('#tabview .bp').map(b => b.dataset.act), ['reply-send']);
      home('.hm-reply textarea').value = 'not this';
      home('.hm-reply textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !home('.hm-reply'));
      check('Esc closes it without sending', [!!home('.hm-reply'), ANSWERS.length - sent], [false, 0]);
      await openReply();
      check('it opens empty again', home('.hm-reply textarea').value, '');
      check('with nothing typed its Send waits, neutral (Z5-19)', [home('.hm-reply [data-act="reply-send"]').disabled, getComputedStyle(home('.hm-reply [data-act="reply-send"]')).backgroundColor], [true, 'rgba(0, 0, 0, 0)']);
      home('.hm-reply textarea').value = 'Use the cursor';
      home('.hm-reply textarea').dispatchEvent(new Event('input', { bubbles: true }));
      home('.hm-reply [data-act="reply-send"]').click();
      home('.hm-reply [data-act="reply-send"]') && home('.hm-reply [data-act="reply-send"]').click();
      await until(() => ANSWERS.length > sent && !!home('.hm-sent[data-status="delivered"]'));
      const last = ANSWERS[ANSWERS.length - 1] || {};
      check('Send posts once, to the session, with the words', [ANSWERS.length - sent, last.session, last.key, last.text, !!home('.hm-reply')], [1, 's12', 'ACME-12', 'Use the cursor', false]);
      {
        // the reply hides the session's ask (derived:waiting:s12) while the session still waits on it;
        // once it works on the reply and waits again, the same ask (the same id) is on Home again
        const askId = 'derived:waiting:s12', asked = () => CB.inventory.asks().some(a => a.id === askId);
        const working = d => { d.sessions = d.sessions.map(x => (x.id === 's12' ? { ...x, state: 'working' } : x)); };
        check('the reply hides its ask from Home while the session has not moved on', [asked(), !!rowOf('ACME-12')], [true, false]);
        DASH_TWEAKS.push(working);
        await CB.dash.refresh();
        const moved = await until(() => !asked(), 5000);
        DASH_TWEAKS.splice(DASH_TWEAKS.indexOf(working), 1);
        await CB.dash.refresh();
        const again = await until(() => asked() && !!rowOf('ACME-12'), 5000, false);
        check('the session waiting on you again after it worked is on Home again', [moved, again, !!rowOf('ACME-12')], [true, true, true]);
      }

      // ---- the last segment says what rests: one parked by you (ACME-14), one quiet for 9 days (nt-tidy-docs)
      const daysAgo = d => new Date(Date.now() - d * 86400000).toISOString();
      DASH_TWEAKS.push(d => { d.sessions = d.sessions.filter(x => x.id !== 'snt'); d.tickets = d.tickets.map(t => (t.key === 'ACME-14' ? { ...t, status: 'parked', column: 'parked' } : t.key === 'nt-tidy-docs' ? { ...t, lastActivity: daysAgo(9) } : t)); });
      CB.dash.refresh();
      await until(() => segN('parked') === 2 && text('.hm-seg[data-seg="parked"] .hm-seg-l') === 'Parked & quiet');
      const restBar = async w => { await layout(w); return [text('.hm-seg[data-seg="parked"] .hm-seg-l'), homes('.hm-seg').filter(e => e.scrollWidth > e.clientWidth).map(e => e.dataset.seg), home('.hm-bar').scrollWidth <= home('.hm-bar').clientWidth]; };
      const rest2560 = await restBar(2498), fleetSub = home('.hm-fleet .hm-headsub'), subWas = fleetSub.textContent;
      fleetSub.textContent = `${subWas} · 12 merged below`; // the longest it says: every part of it
      const subWhole = [fleetSub.textContent, fleetSub.scrollWidth <= fleetSub.clientWidth + 1];
      fleetSub.textContent = subWas;
      check('one parked and one quiet: the last segment says both at 2560 and at 1280, nothing in the bar cut', [rest2560, await restBar(1218)], [['Parked & quiet', [], true], ['Parked & quiet', [], true]]);
      check('2560, parked and quiet ones dashed: the Fleet subtitle is whole, its legend beside it or on the next line (Z5-23)', subWhole, [subWhole[0], true]);
      check('its tip counts each', seg('parked').title.startsWith('Parked & quiet · 2: 1 parked by you, 1 quiet (nothing moved for over 7 days).'), true);
      // with the reader open the fleet shows them dashed; without, its head says which it leaves out
      check('the fleet\'s head says which it leaves out', [homeutil.restWords(homeutil.lanes(CB.inventory.all()).rest), /parked and quiet ones dashed|· 1 parked · 1 quiet not shown/.test(text('.hm-fleet .hm-headsub'))], ['1 parked · 1 quiet', true]);
      seg('parked').click();
      await until(() => !!home('[data-act="unfilter"]') && !!home('.hm-fleet [data-path$="/nt-tidy-docs"]'));
      const quietChip = home('.hm-fleet [data-path$="/nt-tidy-docs"]');
      check('filtered: the chip says the segment\'s words, the fleet shows both dashed, the quiet one says its days',
        [text('[data-act="unfilter"]'), homes('.hm-fleet [data-state="parked"]').length, /Quiet · 9d/.test(quietChip.title), text('.hm-needs .hm-empty')], ['Only Parked & quiet', 2, true, '2 workspaces are parked or quiet. Nothing for you there.']);
      seg('parked').click();
      await until(() => !home('[data-act="unfilter"]'));

      // ---- a new day opens on Home (the dashboard's 'today' view is Home's), never the Today page, which only ⌘K opens (L-H4)
      const dayOpen = async first => {
        CB.dash.hide();
        localStorage.setItem('cb.board.view', JSON.stringify({ view: 'board', day: '2000-01-01' }));
        if (first == null) localStorage.removeItem('cb.board.todayFirst'); else localStorage.setItem('cb.board.todayFirst', JSON.stringify(first));
        CB.dash.show();
        await sleep(100);
        return [CB.dash.view(), CB.shell.tabs.current()];
      };
      const dayViews = [await dayOpen(null), await dayOpen(false)];
      check('a new day\'s first show: Home by default; the Board shown last with the morning switch off; never the Today page', dayViews, [['today', 'home'], ['board', 'board']]);
      localStorage.removeItem('cb.board.todayFirst');
      await showHome();

      // ---- a merged ticket whose session's turn ended: no row, not under You, counted Done (H62)
      const nOf = id => (seg(id) ? segN(id) : 0);
      DASH_TWEAKS.push(d => { d.sessions = d.sessions.map(x => (x.id === 's12' ? { ...x, state: 'idle', detail: '', agent: 'claude' } : x)); });
      CB.dash.refresh();
      await until(() => CB.inventory.asks().some(a => a.kind === 'turn' && a.key === 'ACME-12'), 6000);
      const turnAsk = CB.inventory.asks().find(a => a.kind === 'turn' && a.key === 'ACME-12');
      check('ACME-12\'s session ended its turn: an ask, a row', [!!turnAsk, !!rowOf('ACME-12')], [true, true]);
      const doneWas = nOf('done'), youWas = nOf('you');
      DASH_TWEAKS.push(d => { d.tickets = d.tickets.map(t => (t.key === 'ACME-12' ? { ...t, status: 'merged', column: 'done' } : t)); });
      CB.dash.refresh();
      await until(() => nOf('done') === doneWas + 1, 6000);
      const merged = CB.inventory.all().find(x => x.key === 'ACME-12') || { step: {} };
      check('merged with its turn ended: the step is Done, its turn no ask, no row, You one less, Done one more',
        [merged.step.word, merged.step.tone, CB.inventory.asks().some(a => a.kind === 'turn' && a.key === 'ACME-12'), !!rowOf('ACME-12'), nOf('you'), nOf('done')],
        ['Done', 'done', false, false, youWas - 1, doneWas + 1]);
      DASH_TWEAKS.pop();
      DASH_TWEAKS.pop();
      CB.dash.refresh();
      await until(() => nOf('done') === doneWas);

      // ---- Today's list's Undo is the app's toast (r12): Del on a task of Home's card says what went with Undo,
      // and its key does too; either puts the task back
      const todayFetch = window.fetch, todayOps = [];
      window.fetch = async (url, opts = {}) => {
        const path = new URL(String(url), 'http://workbench.test').pathname;
        if (String(opts.method || 'GET').toUpperCase() !== 'POST' || path !== '/api/today/tasks') return todayFetch(url, opts);
        const body = JSON.parse(opts.body), list = await (await todayFetch('/api/today/tasks?day=' + body.day)).json();
        todayOps.push(body.op);
        const out = body.op === 'delete' ? { ...list, items: list.items.filter(i => i.id !== body.id), deleted: list.items.find(i => i.id === body.id) } : list;
        return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      const undoOf = () => [...document.querySelectorAll('#toast > .nb:not(.mo-ghost)')].find(t => /^Deleted /.test(t.querySelector('.nb-t').textContent));
      const delOf = () => home('.hm-tasks .tk-row[data-id="t2"]');
      const del = () => { const row = delOf(); row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); };
      CB.shell.tabs.show('home');
      await until(() => !!delOf(), 6000);
      del();
      await until(() => !!undoOf(), 6000);
      const undoToastEl = undoOf(), undoAct = undoToastEl.querySelector('.nb-undo');
      const undoSeen = [undoToastEl.parentElement.id, undoToastEl.querySelector('.nb-t').textContent, /^Undo\s*(⌘Z|Ctrl\+Z)$/.test(undoAct.textContent.trim()), undoAct.getAttribute('aria-keyshortcuts'), !!undoToastEl.querySelector('.nb-x')];
      undoAct.click();
      // the restore is sent before the tab reads the record undone: until then the first pill stays,
      // its Undo pressed; the next Delete waits for it to go
      await until(() => todayOps.length === 2 && !!delOf() && !undoOf(), 6000);
      const byClick = [todayOps.slice(), !!undoOf()];
      del();
      await until(() => !!undoOf(), 6000);
      const mac = undoOf().querySelector('.nb-undo').getAttribute('aria-keyshortcuts') === 'Meta+Z';
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
      await until(() => todayOps.length === 4 && !!delOf() && !undoOf(), 6000);
      const byKey = [todayOps.slice(2), !!undoOf()];
      check('Today\'s list\'s Delete says so on the bar with Undo and its key (CB.notify\'s); Undo, or the key, puts the task back and the pill goes',
        [undoSeen, byClick, byKey],
        [['toast', 'Deleted “Reply to ops about the retry budget”', true, mac ? 'Meta+Z' : 'Control+Z', false], [['delete', 'restore'], false], [['delete', 'restore'], false]]);
      window.fetch = todayFetch;
      await showHome();

      { // C5: a merge run's PR merged (cb:pr-merged) has the PR inbox read again with Home not shown too,
        // as a workspace header's and ⌘J's "Merge …" ask is the inbox's
        const was = window.fetch;
        let reads = 0;
        window.fetch = (url, opts) => { if (/\/api\/inbox\b/.test(String(url))) reads++; return was(url, opts); };
        CB.shell.tabs.show('board');
        await until(() => CB.shell.tabs.current() === 'board');
        await sleep(300);
        reads = 0;
        CB.emit('pr-merged', { url: 'https://github.com/acme/api/pull/9', repo: 'acme/api' });
        await until(() => reads > 0, 3000, false);
        check('C5: a merge run\'s PR merged has the inbox read again on the Board, Home not shown', [CB.shell.tabs.current(), reads > 0], ['board', true]);
        window.fetch = was;
        await showHome();
      }

      { // w133c: every tooltip Home draws shows in the app's popover (tips.js), none in the browser's alone
        await showHome();
        check('w133c: every titled element on Home shows its tooltip in the app popover', await tipSweep(document), []);
        for (const tab of ['board', 'envs', 'stats']) {
          CB.shell.tabs.show(tab);
          await until(() => CB.shell.tabs.current() === tab);
          await sleep(600);
          check(`w133c: every titled element on ${tab} shows its tooltip in the app popover`, await tipSweep(document), []);
        }
        await showHome();
      }

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
