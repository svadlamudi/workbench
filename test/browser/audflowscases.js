'use strict';
// audflowscases.js: the browser test of the flows audit (aud-flows), run in audflows.html on the app
// as it ships. A dialog and its scrim come in by CB.motion alone, no stylesheet animating them, and
// the setup wizard comes in the same way with the anvil in its header; Pull in latest main opens at
// the height it keeps while its repos are read again; a Settings change says Saved on its row's line,
// the row keeping its height; Settings has one secondary button, one control height, a toggle for
// show ignored files and a Check again that says when it answered; the palette's footer hints all
// show; the status letters of Break up, the Changes pane and ⌘J's preview wear the tree's colours;
// the dim words of the dialogs and Help's CI sample read at 4.5:1; Run QA again's composer lies over
// the panes, starts a session where none runs, and closes on Esc; Picked files grows with its list
// and Pull in latest main's strategies are Send round's segmented control. It writes {cases, error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const box = el => el.getBoundingClientRect();
  const px = n => Math.round(n * 10) / 10;

  // animatedBy lists the stylesheet rules that match el and set it an animation, those that apply
  // only under reduced motion aside: what would animate it beside CB.motion
  function animatedBy(el) {
    const out = [];
    const walk = rules => {
      for (const r of rules) {
        if (r.media) { if (!/prefers-reduced-motion:\s*reduce/.test(r.media.mediaText)) walk(r.cssRules); continue; }
        if (r.cssRules && !r.selectorText) { walk(r.cssRules); continue; }
        if (!r.selectorText || !/(?:^|;)\s*animation(?:-name)?\s*:\s*(?!none\b)/.test(r.style.cssText)) continue;
        try { if (el.matches(r.selectorText)) out.push(r.selectorText); } catch { /* a pseudo-element's */ }
      }
    };
    for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch { /* another origin's */ } }
    return out;
  }
  // ink is a colour as the page computes it, from a custom property or a colour
  const ink = (value, host = document.body) => { const p = document.createElement('i'); p.style.color = value; host.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  // rgb is a computed colour's red, green and blue, 0-255: rgb() or a color-mix's color(srgb …)
  const rgb = c => { const v = (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number); return /^color\(srgb/.test(c) ? v.map(x => x * 255) : v; };
  const lum = c => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  // bgOf is the first opaque background under el
  const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (rgb(c).length === 3 && !/rgba\(.*,\s*0\)$/.test(c) && c !== 'transparent') return c; } return 'rgb(0, 0, 0)'; };
  // made is a fragment of markup placed in the page for its look, removed by done()
  const made = html => { const host = document.createElement('div'); host.innerHTML = html; document.body.appendChild(host); return host; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.modal && CB.motion && CB.settings);

      // ---- Z4-08 / Z8-05 / Z5-29: a dialog comes in by CB.motion alone
      await part(async () => {
        CB.motion.reduced(false);
        CB.settings.openWorkspace(OV.P.a12);
        const m = await upon(() => $1('.modal.wm')) && $1('.modal.wm');
        await upon(() => m.getAnimations().length > 0, 2000);
        const back = $1('#modalBack');
        check('a dialog and its scrim: no stylesheet rule animates them, CB.motion\'s entrance is the one', [animatedBy(m), animatedBy(back), m.getAnimations().filter(a => a.effect.target === m).length],
          [[], [], 1]);
        check('the dialog\'s CSS animation is none', getComputedStyle(m).animationName, 'none');
        $1('.wm-x', m).click();
        CB.motion.reduced(null);
        await until(() => !$1('.modal.wm:not(.mo-ghost)'), 5000, 'Workspace settings closes');
      });

      // ---- Z4-08 / Z4-18: the setup wizard comes in as a dialog does, the anvil in its header
      await part(async () => {
        CB.motion.reduced(false);
        CB.setup.open(null, { again: true });
        const wiz = await upon(() => $1('#setupWiz')) && $1('#setupWiz');
        check('Run setup again: the wizard comes in by CB.motion, one entrance', wiz.getAnimations().filter(a => a.effect.target === wiz).length, 1);
        CB.motion.reduced(null);
        const logo = $1('.sw-logo', wiz), mark = logo && $1('.anvil-mark svg', logo);
        check('its header: the anvil mark in its logo, drawn', [!!mark, !!mark && box(mark).width > 0, !!logo && box(logo).height <= 24], [true, true, true]);
        await until(() => $1('.sw-x', wiz) || $1('.sw-cancel', wiz), 5000);
        ($1('.sw-x', wiz) || $1('.sw-cancel', wiz)).click();
        await until(() => !$1('#setupWiz'), 5000, 'the wizard closes');
      });

      // ---- Z8-05: Pull in latest main opens at the height it keeps
      await part(async () => {
        // the last look is in once its answer is: the Pull in latest main button counts the 5 commits
        // behind (asked is not enough, the stub answers 200ms later)
        await until(() => CB.pullMain.applies(OV.P.a12) && $all('.cv-pull-n').some(n => !n.classList.contains('hidden') && n.textContent === '5'), 20000, 'the status bar reads ACME-12 5 commits behind origin/main');
        let release;
        MAIN.hold = new Promise(r => { release = r; });
        const asked = MAIN.asked;
        CB.pullMain.open(OV.P.a12);
        const m = await upon(() => $1('.modal.pm-dialog.wm')) && $1('.modal.pm-dialog');
        await until(() => MAIN.asked > asked, 5000, 'the dialog reads the repos again');
        await sleep(200);
        const opening = px(box(m).height), rowsThen = $all('.pm-row', m).length, held = $all('.pm-seg input', m).every(i => i.disabled);
        check('held, its strategies\' radios stay hidden behind their labels', $all('.pm-seg input', m).map(i => getComputedStyle(i).opacity).filter(o => o !== '0'), []);
        release();
        MAIN.hold = null;
        await until(() => $all('.pm-seg input', m).some(i => !i.disabled), 5000, 'the rows take their choices');
        await sleep(400);
        check('it opens on the rows the last look read, held while they are read again, and keeps its height once they are',
          [rowsThen, held, opening === px(box(m).height) ? 'same' : `${opening} → ${px(box(m).height)}`], [2, true, 'same']);
        // Z6-27: its strategies are Send round's segmented control
        const seg = $1('.pm-seg', m), opt = $1('.pm-seg label', m);
        check('its strategies are the dialogs\' segmented control: 26px options in a 30px box with the block\'s corners',
          [px(box(opt).height), px(box(seg).height), getComputedStyle(seg).borderTopLeftRadius], [26, 30, '8px']);
        $1('.btn.cancel', m).click();
        await until(() => !$1('.modal.pm-dialog:not(.mo-ghost)'), 5000, 'Pull in latest main closes');
      });

      // ---- Z8-05: New ticket workspace opens at the height it keeps
      await part(async () => {
        CB.dash.newTicketSession();
        const m = await upon(() => $1('.modal.dash-new.wm')) && $1('.modal.dash-new');
        await sleep(50);
        const opening = px(box(m).height);
        await sleep(1500);
        check('New ticket workspace keeps the height it opened at', opening === px(box(m).height) ? 'same' : `${opening} → ${px(box(m).height)}`, 'same');
        // Z8-12: its dim words read at 4.5:1 on the sheet
        const subs = $all('.dn-sub', m).filter(s => box(s).width > 0);
        check('its dim words (optional, …) read at 4.5:1 at least on the sheet', subs.length > 0 && subs.every(s => contrast(getComputedStyle(s).color, bgOf(s)) >= 4.5), true);
        m.querySelector('.btn.cancel, [data-wm="cancel"]').click();
        await until(() => !$1('.modal.dash-new:not(.mo-ghost)'), 5000, 'New ticket workspace closes');
      });

      // ---- Z8-12 / Z8-11 / Z8-09: colours, on the page's own rules
      await part(async () => {
        const host = made('<div class="modal wm" style="position:fixed;inset:auto;left:0;top:0"><div class="form"><span class="set-sub">Follows Settings</span><span class="dc-note">Takes its card off the board</span><span class="dn-sub">optional</span></div></div>'
          + '<div class="hp"><span class="hp-fail">✕ CI</span></div>');
        const sheet = $1('.modal.wm', host), dim = ink('var(--wm-dim)', sheet);
        check('in a dialog, Follows Settings, a Clean up note and New ticket workspace\'s optional are --wm-dim', ['.set-sub', '.dc-note', '.dn-sub'].map(s => getComputedStyle($1(s, host)).color === dim), [true, true, true]);
        check('--wm-dim reads at 4.5:1 on the sheet', contrast(dim, bgOf(sheet)) >= 4.5, true);
        const fail = $1('.hp-fail', host);
        check('Help\'s ✕ CI sample is --fail-text, 4.5:1 on its page', [getComputedStyle(fail).color === ink('var(--fail-text)'), contrast(getComputedStyle(fail).color, 'rgb(41, 41, 41)') >= 4.5], [true, true]);
        host.remove();
        const letters = made('<div class="pa-row cvp-file" data-letter="M"><span class="cvp-l">M</span></div><div class="pa-row cvp-file" data-letter="A"><span class="cvp-l">A</span></div><div class="pa-row cvp-file" data-letter="D"><span class="cvp-l">D</span></div>'
          + '<span class="jp-st" data-st="M">M</span><span class="jp-st" data-st="A">A</span><span class="jp-st" data-st="D">D</span>'
          + '<span class="bk-st" data-st="M">M</span><span class="bk-st" data-st="A">A</span><span class="bk-st" data-st="D">D</span>');
        const want = { M: ink('var(--chg-mod-text)'), A: ink('var(--chg-add-text)'), D: ink('var(--chg-del-text)') };
        const of = s => ['M', 'A', 'D'].map(l => getComputedStyle($1(s(l), letters)).color === want[l]);
        check('the status letter of the Changes pane, ⌘J\'s preview and Break up is the tree\'s colour for its kind', [of(l => `[data-letter="${l}"] .cvp-l`), of(l => `.jp-st[data-st="${l}"]`), of(l => `.bk-st[data-st="${l}"]`)],
          [[true, true, true], [true, true, true], [true, true, true]]);
        letters.remove();
        // Z6-27: Picked files grows with its list
        const files = made('<div class="modal wm"><div class="form"><div class="rs-files"></div></div></div>');
        const fl = $1('.rs-files', files);
        check('Send round\'s Picked files is no scroll box of its own: the dialog\'s body scrolls', [getComputedStyle(fl).maxHeight, getComputedStyle(fl).overflowY], ['none', 'visible']);
        files.remove();
      });

      // ---- AX-03: the palette's footer hints all show
      await part(async () => {
        // the longest footer: a row with choices picked, its hints ↵ Choose, ⇥ Choices and Esc Close at the
        // left, at the largest interface text size (where a web font's wider letters land at 13)
        CB.prefs.set('ui.textSize', 18);
        CB.palette.open({ query: 'workspace' });
        const root = await upon(() => $1('.pal-foot .pal-scopes span') && /Choices/.test($1('.pal-foot').textContent)) && $1('.pal-foot').closest('.modal, [role="dialog"], .pal') || $1('.pal-foot').parentElement;
        const foot = $1('.pal-foot'), right = box(foot).right - parseFloat(getComputedStyle(foot).paddingRight);
        const scopes = $1('.pal-scopes', foot), sb = box(scopes), hints = $all('.pal-scopes > span', foot);
        // a hint is cut when it reaches past the footer, or past the box of hints that clips it
        const cut = hints.filter(h => box(h).right > Math.min(right, sb.right) + 0.5 || box(h).left < sb.left - 0.5 || box(h).width < 1).map(h => h.textContent.trim());
        check('at 1280 and text size 18, a row with choices picked, the palette\'s footer shows every hint whole, ? ask the last', [hints.length > 0, cut, hints.length ? hints[hints.length - 1].textContent.trim() : ''], [true, [], '? ask']);
        check('its footer stays inside the sheet', box(foot).right <= box(root).right + 0.5, true);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        if (document.activeElement) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await until(() => !$1('.pal-foot') || !$1('.pal-foot').offsetParent, 5000, 'the palette closes');
        CB.prefs.reset('ui.textSize');
      });

      // ---- Z4-07 / Z4-16: Settings
      await part(async () => {
        CB.settings.open();
        await until(() => $1('.set-page .set-row[data-key="ui.selectedStyle"]'), 10000, 'Settings shows Look & keys');
        const row = $1('.set-row[data-key="ui.selectedStyle"]'), next = $1('.set-row[data-key="ui.density"]');
        const h0 = px(box(row).height), t0 = px(box(next).top);
        const opt = [...row.querySelectorAll('.set-opt')].find(b => b.getAttribute('aria-checked') !== 'true');
        opt.click();
        const rowNow = () => $1('.set-row[data-key="ui.selectedStyle"]');
        await upon(() => !!rowNow().querySelector('.set-saved'), 3000);
        const tick = rowNow().querySelector('.set-saved'), name = rowNow().querySelector('.set-name');
        check('a change says Saved on its row\'s name line, just after the name: the row keeps its height and the next row its place',
          [!!tick, !!tick && Math.abs((box(tick).top + box(tick).bottom) / 2 - (box(name).top + box(name).bottom) / 2) < 3, !!tick && box(tick).left - box(name).right < 16, px(box(rowNow()).height), px(box($1('.set-row[data-key="ui.density"]')).top)], [true, true, true, h0, t0]);
      });
      await part(async () => {
        CB.settings.open('agents');
        await until(() => $1('.set-codex[data-codex="found"]'), 10000, 'Settings › Agents shows Codex found');
        CB.settings.open('connections');
        await until(() => $1('.set-found .sw-recheck'), 10000, 'Settings › Connections shows On this machine');
        const page = $1('.set-page');
        const secondary = $all('.set-body :is(.btn-ghost, .sw-btn)', page).filter(b => box(b).width > 0);
        const looks = [...new Set(secondary.map(b => { const cs = getComputedStyle(b); return `${px(box(b).height)} ${cs.borderTopWidth} ${cs.borderTopStyle}`; }))];
        check('Settings has one secondary button: one height, one border', [secondary.length > 4, looks], [true, ['26 1px solid']]);
        const checks = $all('[data-act="recheck"], [data-act="codex-check"]', page);
        const look = b => { const cs = getComputedStyle(b); return [px(box(b).height), cs.borderTopWidth, cs.borderTopStyle, cs.backgroundColor, !!$1('svg', b), b.textContent.trim()].join(' '); };
        check('both Check again buttons are the same button: its look, its icon, its words', [checks.length, new Set(checks.map(look)).size], [2, 1]);
        const seg = $1('.set-seg', page), input = $1('.set-input', page);
        check('a segmented control is as tall as an input', [!!seg && !!input, seg && px(box(seg).height), input && px(box(input).height)], [true, 26, 26]);
        CB.settings.open('projects');
        await until(() => $1('.set-row[data-project] [data-ignored]'), 10000, 'Settings › Projects lists the projects');
        const t = $1('[data-ignored]');
        check('show ignored files is a toggle', [t.getAttribute('role'), t.classList.contains('set-toggle'), $all('.set-page input[type="checkbox"]').length], ['switch', true, 0]);
        const id = t.dataset.ignored, was = t.getAttribute('aria-checked');
        t.click();
        await until(() => $1(`[data-ignored="${id}"]`) && $1(`[data-ignored="${id}"]`).getAttribute('aria-checked') !== was, 5000, 'the toggle turns over');
        check('it writes the project\'s show_ignored', (POSTS['POST /api/projects/settings'] || []).slice(-1)[0], { project: id, show_ignored: was === 'true' ? '0' : '1' });
        CB.settings.open('agents');
        await until(() => $1('[data-act="codex-check"]'), 10000);
        $1('[data-act="codex-check"]').click();
        await until(() => $1('.set-codex[data-codex="found"] .set-checked'), 5000, 'Codex\'s Check again answers');
        check('Codex\'s Check again says when it answered', ($1('.set-codex .set-checked') || {}).textContent, 'Checked just now');
        CB.settings.close();
      });

      // ---- Z6-02 / Z6-11 / Z6-13: Run QA again's composer, where no session runs
      await part(async () => {
        CB.ws.open(OV.P.a14);
        await until(() => S.pid === 'acme-14' && $1('#wshead:not(.hidden) .wh-key'), 10000, 'ACME-14 shows');
        const head = $1('#wshead'), left = $1('#sidebar'), h0 = px(box(head).height), l0 = px(box(left).top);
        check('Run QA again opens the composer for ACME-14', CB.wsHeader.message(OV.P.a14, 'Run QA again on the current code of ACME-14.'), true);
        const c = await upon(() => $1('#wshead .crew-compose')) && $1('#wshead .crew-compose'), ta = $1('textarea', c), send = $1('[data-cc="send"]', c);
        check('it lies over the panes: the header and the panes under it stay where they were', [getComputedStyle(c).position, px(box(head).height), px(box(left).top), box(c).top >= box(head).bottom - 1], ['absolute', h0, l0, true]);
        check('with no session it offers to start one with the message, the ask written and ready', [ta.disabled, ta.value, send.disabled, send.textContent.replace(/\s*⌘↵/, '').trim(), /starts one/.test($1('.ask-composer-cons', c).textContent)],
          [false, 'Run QA again on the current code of ACME-14.', false, 'Start a session and send', true]);
        const posts = (POSTS['POST /api/tickets/message'] || []).length;
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
        await until(() => (POSTS['POST /api/tickets/message'] || []).length > posts && !$1('#wshead .crew-compose'), 5000, 'it sends and closes');
        check('⌘↵ sends it to the ticket, asking for a new session where none can be resumed', (POSTS['POST /api/tickets/message'] || []).slice(-1)[0], { key: 'ACME-14', text: 'Run QA again on the current code of ACME-14.', fresh: true });
        // a workspace with nowhere to send it: the field off, the keyboard on Cancel, Esc closes it
        const it = CB.inventory.get(OV.P.a14), key = it.key;
        it.key = '';
        CB.wsHeader.message(OV.P.a14, 'Run QA again.');
        const d = await upon(() => $1('#wshead .crew-compose')) && $1('#wshead .crew-compose');
        check('with nowhere to send it, the field is off and the keyboard is on Cancel', [$1('textarea', d).disabled, document.activeElement === $1('[data-cc="cancel"]', d)], [true, true]);
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        check('Esc closes it', !!$1('#wshead .crew-compose'), false);
        it.key = key;
        CB.ws.open(OV.P.a12);
        await until(() => S.pid === 'acme-12', 10000, 'ACME-12 shows again');
      });

      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
