'use strict';
// breakupnarrowcases.js: Break Up Changes' dialog at every width, run in breakupnarrow.html (run.mjs:
// as it is, then 412 and 380 wide). Create holds the dialog's top: neither its Creating… line nor the
// job's view that follows moves it. Brought back, the making's dialog takes the keyboard on its
// primary wherever the keyboard was, running (Run in background) and ended (Done), with no button cut
// off. The form fits its room at every width (Groups, the bar, Suggest groups, the footer's line), and
// Suggest groups is a quiet secondary. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: (NARROW ? `${NARROW}: ` : '') + label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const ERRORS = [];
  addEventListener('error', e => ERRORS.push(String(e.message)));
  const dlg = () => document.querySelector('.modal.bk-dialog');
  const q = s => dlg() && dlg().querySelector(s);
  const top = () => Math.round(dlg().getBoundingClientRect().top);
  const btn = words => [...dlg().querySelectorAll('button')].find(b => b.textContent.trim() === words);
  // focused is the control the keyboard is on: its words, and whether it is the dialog's
  const focused = () => { const a = document.activeElement; return [a && a !== document.body ? a.textContent.trim() : '', !!dlg() && dlg().contains(a)]; };
  // elsewhere puts the keyboard on a control of the page outside any dialog, as a click there would
  const elsewhere = () => { const b = [...document.querySelectorAll('#statusbar button, #wsnav button, button')].find(x => !x.closest('.modal') && x.getClientRects().length && !x.disabled); b.focus(); return document.activeElement === b; };
  // fit lists what of the form does not fit its room: a control drawn over its neighbour in Groups,
  // words cut inside a button or the footer's line, a button's words wrapped onto a second line, a
  // control past the form's content edge (the field's)
  const fit = () => {
    const out = [], box = el => el.getBoundingClientRect(), edge = box(q('.bk-words'));
    const segs = [...q('.bk-count').children];
    segs.slice(1).forEach((b, i) => { if (box(segs[i]).right > box(b).left + 0.5) out.push(`"${segs[i].textContent}" over "${b.textContent}"`); });
    const shown = b => b.getClientRects().length && !b.closest('.hidden, [hidden]');
    for (const b of [...dlg().querySelectorAll('.bk-ask button, .bk-bar button, .row-btns button')].filter(shown)) {
      const w = b.textContent.trim();
      if (b.scrollWidth > b.clientWidth + 1) out.push(`"${w}" cut`);
      if (box(b).height > 32 || b.scrollHeight > b.clientHeight + 1 || b.getClientRects().length > 1) out.push(`"${w}" on two lines`);
      if (box(b).right > edge.right + 0.5 && !b.closest('.row-btns')) out.push(`"${w}" past the edge`);
    }
    const bar = box(q('.bk-bar')), list = box(q('.bk-buckets'));
    for (const b of [...q('.bk-bar').querySelectorAll('button')].filter(shown)) if (box(b).bottom > bar.bottom + 0.5 || box(b).bottom > list.top + 0.5) out.push(`"${b.textContent.trim()}" past the bar, over the groups`);
    const note = q('.wm-fnote > span');
    if (note && note.scrollWidth > note.clientWidth + 1) out.push(`"${note.textContent}" cut`);
    return out;
  };
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && wbprofile.isLoaded() && (wbprofile.get().dirs || {}).spaces === '/home/me/ws');
      if (!dlg()) CB.breakup.open();
      await until(() => q('.bk-buckets') && q('.ok'));
      await sleep(200);
      check('the form fits its room: nothing over its neighbour, cut, wrapped or past the edge', [q('.wm-fnote') ? q('.wm-fnote').textContent : '', fit()], ['Add a group first', []]);
      const quiet = getComputedStyle(q('[data-act="newpiece"]'));
      check('Suggest groups is a quiet secondary beside Create, as New group is', [q('.bk-propose').classList.contains('primary'), getComputedStyle(q('.bk-propose')).backgroundColor === quiet.backgroundColor, getComputedStyle(q('.bk-propose')).color === quiet.color], [false, true, true]);
      BREAKUP.makeHold = true;
      btn('Select all').click();
      await sleep(50);
      q('[data-act="newpiece"]').click();
      await sleep(50);
      const title = q('.bk-title');
      title.value = 'Wire the UI';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(300);
      btn('Select all').click();
      await sleep(600);
      check('with a selection, the bar (Move to, New group, Clear selection) still fits', fit(), []);
      btn('Clear selection').click();
      await sleep(50);
      check('the form is ready to create', [q('.ok').disabled, q('.ok').textContent], [false, 'Create 1 group']);
      const before = top();
      q('.ok').click();
      await sleep(30);
      const creating = [top(), !!q('.as-status:not(.hidden)') || dlg().dataset.state === 'running'];
      await until(() => dlg() && dlg().dataset.state === 'running');
      await sleep(300);
      check('Create holds the top: its Creating… line, then the job\'s view', [creating, top()], [[before, true], before]);

      const id = dlg().dataset.job;
      q('.row-btns .btn.ok').click();
      await until(() => !dlg());
      check('the keyboard is elsewhere on the page', elsewhere(), true);
      CB.activity.open(id);
      await until(() => dlg() && dlg().dataset.job === id);
      check('brought back running, it takes the keyboard on Run in background', focused(), ['Run in background', true]);
      BREAKUP.made('done');
      await until(() => dlg().dataset.state === 'done');
      check('ended in sight, the keyboard is on Done', focused(), ['Done', true]);
      btn('Done').click();
      await until(() => !dlg());
      check('the keyboard is elsewhere again', elsewhere(), true);
      CB.activity.open(id);
      await until(() => dlg() && dlg().dataset.state === 'done');
      check('brought back ended, it takes the keyboard on Done, beside Open stack', [focused(), [...dlg().querySelectorAll('.row-btns button')].map(b => b.textContent)], [['Done', true], ['Open stack', 'Done']]);
      check('no button of the dialog is cut off', window.NARROWGUARD ? NARROWGUARD.cut(dlg()) : [], []);
      btn('Done').click();
      await until(() => !dlg());
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
