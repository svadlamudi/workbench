'use strict';
// autoreloadcases.js: the browser test of a page left open across a deploy (autoreload.html). The
// first load boots on b1 and leaves ACME-14 open with Changes and the Agent tab shown and a question
// typed in the Agent composer, then holds still: no reload while the id stays b1. Told b2
// (an /api answer's X-WB-Build), it does not reload while the palette is open, a text field holds
// text it keeps no draft of, focused or not, or a pointer is held; the focus alone holds nothing (an
// empty field, the Agent composer, a terminal with a command begun). Let go with the focus in the
// terminal, it reloads by itself. The second load lands where the first was, its draft too, and does not reload again while
// the id stays; told b3 by another tab after it reloaded for b3 once already, it stays rather than
// loop. Each load keeps its findings in sessionStorage; the last writes them all,
// {cases: [{label, ok, got, want}], error}, into #out.
(() => {
  const KEPT = 'ar.cases', BEFORE = 'ar.before', QUIETED = 'ar.quieted', DONE = 'ar.done', DURING = 'ar.during';
  const cases = JSON.parse(sessionStorage.getItem(KEPT) || '[]');
  const check = (label, got, want) => { cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want }); sessionStorage.setItem(KEPT, JSON.stringify(cases)); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const { P } = window.OV;
  const tell = id => { window.BUILD = id; sessionStorage.setItem('ar.build', JSON.stringify(id)); };
  // terminal is a terminal's keyboard as xterm.js has it, its helper textarea in its .xterm host, the
  // start of a command in it (the stub app attaches no real one: its socket never opens)
  function terminal() {
    const host = document.createElement('div');
    host.className = 'xterm';
    host.innerHTML = '<textarea class="xterm-helper-textarea"></textarea>';
    document.body.appendChild(host);
    const keys = host.firstChild;
    keys.value = 'git st';
    return keys;
  }
  const blocks = () => CB.autoreload.blockers().filter(b => b !== 'input');
  const on = id => ['left', 'right', 'bottom'].some(slot => CB.panes.active(slot) === id);
  const where = () => [CB.ws.current(), CB.panes.active('left'), CB.panes.active('right'), CB.panes.active('bottom'), ($1('.ag-input') || {}).value];
  const loads = () => JSON.parse(sessionStorage.getItem('ar.load'));
  // stays waits past QUIET_MS and the check after it, and says whether this page is still the one
  // loaded; a reload meanwhile leaves DURING naming what held, for the next load to fail
  const stays = async what => {
    const me = window.AR_ME = window.AR_ME || Math.random();
    sessionStorage.setItem(DURING, what);
    await sleep(autoreloadutil.QUIET_MS + 2 * autoreloadutil.CHECK_MS);
    sessionStorage.removeItem(DURING);
    return window.AR_ME === me && loads() === AR_LOAD + 1;
  };
  // finish writes the findings, and keeps them for a load after it (DONE), which only shows them: a
  // page still stale (a case failed) reloads no more, its build marked tried
  function finish(error) {
    const OUT = { cases, error };
    OUT.passed = `${cases.filter(c => c.ok).length} of ${cases.length}`;
    const stale = window.CB && CB.autoreload && CB.autoreload.state().target;
    if (stale) sessionStorage.setItem(autoreloadutil.TRIED, stale);
    sessionStorage.setItem(DONE, JSON.stringify(OUT));
    $1('#out').textContent = JSON.stringify(OUT, null, 1);
  }

  async function first() {
    await until(() => READY && S.pid === 'acme-12', 20000, 'the app boots on ACME-12');
    CB.ws.open(P.a14);
    await until(() => S.pid === 'acme-14', 20000, 'ACME-14 is shown');
    CB.panes.show('changes');
    CB.panes.show('agent');
    await until(() => on('changes') && on('agent') && $1('.ag-input').getClientRects().length > 0, 10000, 'Changes and the Agent tab show');
    const box = $1('.ag-input');
    box.focus();
    box.value = 'Why does the export retry twice?';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    // the Agent tab takes the focus for its composer as it shows: the page is left with none
    await sleep(1000);
    document.activeElement.blur();
    await sleep(1000);
    check('the focus left nowhere', document.activeElement === document.body, true);
    check('the id staying b1, a quiet page does not reload: [still loaded, its state, blockers]', [await stays('a quiet page on b1'), CB.autoreload.state(), CB.autoreload.blockers()],
      [true, { boot: 'b1', target: '' }, []]);

    CB.palette.open();
    await until(() => !!$1('.modal.pal') && $1('.modal.pal').getClientRects().length > 0, 5000, 'the palette opens');
    tell('b2');
    await fetch('/api/projects');
    check('told b2 with the palette open, it waits: [state, blockers, still loaded]', [CB.autoreload.state(), blocks(), await stays('the palette')],
      [{ boot: 'b1', target: 'b2' }, ['dialog'], true]);

    // each case's blocker comes before the last one's goes: the page is never quiet in between
    const reply = document.createElement('textarea');
    document.body.appendChild(reply);
    reply.value = 'Half a reply';
    CB.palette.close();
    await until(() => !$1('.modal.pal') || !$1('.modal.pal').getClientRects().length, 5000, 'the palette closes');
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    check('text typed in a field that keeps no draft of it holds it', [blocks(), await stays('text not sent')], [['unsent'], true]);

    const filter = document.createElement('input');
    document.body.appendChild(filter);
    filter.value = 'acme';
    filter.focus();
    reply.remove();
    check('so does a field with the focus holding text it keeps no draft of', [blocks(), await stays('a field with text')], [['field'], true]);

    document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, bubbles: true }));
    filter.value = '';
    const empty = blocks();
    $1('.ag-input').focus();
    const composer = [document.activeElement === $1('.ag-input'), $1('.ag-input').value, blocks()];
    filter.remove();
    const term = terminal();
    term.focus();
    check('the focus alone holds nothing: an empty field, the Agent composer with its draft kept, a terminal; a pointer held does: [an empty field, the composer, the terminal]',
      [empty, composer, [document.activeElement === term, blocks()]], [['held'], [true, 'Why does the export retry twice?', ['held']], [true, ['held']]]);
    check('a pointer held holds it', [blocks(), await stays('a pointer held')], [['held'], true]);
    sessionStorage.setItem(BEFORE, JSON.stringify(where()));
    sessionStorage.setItem(QUIETED, JSON.stringify(Date.now()));
    // the pointer let go, the terminal keeping the focus: QUIET_MS on, it reloads
    document.body.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, bubbles: true }));
    await sleep(autoreloadutil.QUIET_MS + 10 * autoreloadutil.CHECK_MS);
    check('quiet at last, the page reloads by itself', 'still loaded', 'reloaded');
    finish();
  }

  async function second() {
    const before = JSON.parse(sessionStorage.getItem(BEFORE)), after = Date.now() - JSON.parse(sessionStorage.getItem(QUIETED));
    check('no reload while something held it', sessionStorage.getItem(DURING), null);
    check('it reloaded once quiet: QUIET_MS after the last input, within a check', after >= autoreloadutil.QUIET_MS && after <= autoreloadutil.QUIET_MS + 2 * autoreloadutil.CHECK_MS + 1000, true);
    await until(() => READY && S.pid === 'acme-14' && on('changes') && on('agent') && !!$1('.ag-input').value, 20000, 'the reload lands in ACME-14, the Agent tab and its draft shown');
    check('the reload lands where the page was: [workspace, left, right, bottom, the Agent draft]', where(), before);
    check('and runs b2, the id it booted with', CB.autoreload.state(), { boot: 'b2', target: '' });
    check('the id staying b2, it does not reload again', await stays('b2 staying'), true);

    // the answers tell no build now: only the other tab's news can tell b3
    sessionStorage.setItem(autoreloadutil.TRIED, 'b3');
    tell('');
    new BroadcastChannel('workbench-build').postMessage({ build: 'b3' });
    await until(() => CB.autoreload.state().target === 'b3', 5000, 'another tab\'s news of b3 comes in');
    check('another tab telling b3, one this tab reloaded for already, it stays rather than loop: [state, still loaded]', [CB.autoreload.state(), await stays('b3 tried')],
      [{ boot: 'b2', target: 'b3' }, true]);
    check('no errors', ERRORS, []);
    finish();
  }

  // a load after the findings were written is one too many: it shows them, failed for it
  function again() {
    const OUT = JSON.parse(sessionStorage.getItem(DONE));
    OUT.cases.push({ label: 'no load after the findings', ok: false, got: AR_LOAD, want: 'none' });
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT, null, 1);
  }

  addEventListener('DOMContentLoaded', () => (sessionStorage.getItem(DONE) ? Promise.resolve(again())
    : AR_LOAD === 0 ? first() : AR_LOAD === 1 ? second() : Promise.resolve(check('one reload only', AR_LOAD, 1)).then(() => finish()))
    .catch(err => finish(String((err && err.stack) || err))));
})();
