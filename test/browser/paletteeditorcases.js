'use strict';
// paletteeditorcases.js: the ⌘K palette on the real Monaco, run in paletteeditor.html (run.mjs). F1
// in an editor opens the palette on its commands, Workbench's first; typed text brings the editor's
// actions, each with its key, Monaco's own among them as its F1 list showed them (Toggle Line Comment
// ⌘/, Ctrl+/ off the Mac). In
// the Compare dialog, which lies over the dialogs, F1 opens Monaco's own list, over the dialog with
// the keyboard in it, and never the palette, which would open under it. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // onTop reports whether the centre of el is el's own on screen, nothing drawn over it
  const onTop = el => { if (!el) return false; const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === el || el.contains(hit)); };
  // f1 presses F1 where the keyboard is
  const f1 = () => { const ev = new KeyboardEvent('keydown', { key: 'F1', code: 'F1', keyCode: 112, which: 112, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(ev); return ev; };
  // keyOf is the key the palette's row of an editor action shows, by the action's id
  const keyOf = id => { const r = document.querySelector(`.modal.pal [role="option"][data-id="ed:${id}"]`); return r ? (r.querySelector('.pal-k') || { textContent: '' }).textContent : 'no row'; };
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => LOG.some(e => e.what === 'cb:ready'));
      const monaco = await CB.monaco;
      CB.dash.hide();
      // a page of no project asks for one first (Add project): cancel it, as a page with a project has none
      const cancel = document.querySelector('.modal .btn.cancel');
      if (cancel) cancel.click();
      await sleep(50);
      check('no dialog is open', document.querySelectorAll('.modal').length, 0);
      const MAC = CB.palette.mac;

      // an editor of the app's on a Go file, the keyboard in it
      const host = document.createElement('div');
      host.style.cssText = 'position: fixed; left: 0; top: 40px; width: 600px; height: 300px;';
      document.body.appendChild(host);
      const ed = CB.editor.create(host, {});
      ed.setModel(monaco.editor.createModel('package main\n\nfunc main() {}\n', 'go'));
      ed.focus();
      await sleep(100);
      const pressed = f1();
      await until(() => CB.palette.isOpen(), 5000);
      check('F1 in an editor opens the palette on its commands', { taken: pressed.defaultPrevented, open: CB.palette.isOpen(), scope: CB.palette.state().scope },
        { taken: true, open: true, scope: '>' });
      check('nothing typed, the list is Workbench\'s: no editor action', document.querySelectorAll('.modal.pal [role="option"][data-id^="ed:"]').length, 0);
      const input = document.querySelector('.modal.pal input');
      input.value = 'comment';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await until(() => keyOf('editor.action.commentLine') !== 'no row', 5000);
      check('Monaco\'s own actions show the keys Monaco binds them to, as its F1 list did', { commentLine: keyOf('editor.action.commentLine'), addCommentLine: keyOf('editor.action.addCommentLine') },
        { commentLine: MAC ? '⌘/' : 'Ctrl+/', addCommentLine: MAC ? '⌘K ⌘C' : 'Ctrl+K Ctrl+C' });
      check('Toggle Block Comment shows its key too', !['', 'no row'].includes(keyOf('editor.action.blockComment')), true);
      const rows = [...document.querySelectorAll('.modal.pal [role="option"][data-id^="ed:"]')];
      OUT.editorRows = { rows: rows.length, withKey: rows.filter(r => r.querySelector('.pal-k')).length };
      CB.palette.close();
      await sleep(50);

      // the Compare dialog as editor.js's compare(f) builds it, the keyboard in its editor
      const back = document.createElement('div');
      back.className = 'cb-compare';
      back.innerHTML = '<div class="cb-compare-box"><div class="cb-compare-head"><span>On disk</span><span>In the editor</span><button class="cb-compare-close" title="Close (Esc)">&#x2715;</button></div><div class="cb-compare-body"></div></div>';
      document.body.appendChild(back);
      const de = monaco.editor.createDiffEditor(back.querySelector('.cb-compare-body'), { contextmenu: true, originalEditable: false, renderSideBySide: true });
      de.setModel({ original: monaco.editor.createModel('package main\n\nfunc main() {}\n', 'go'), modified: monaco.editor.createModel('package main\n\nfunc main() { run() }\n', 'go') });
      await sleep(300);
      de.getModifiedEditor().focus();
      await sleep(50);
      check('the keyboard is in the Compare dialog\'s editor, which keyScope counts as an editor', { inCompare: back.contains(document.activeElement), scope: CB.editor.keyScope(document.activeElement) },
        { inCompare: true, scope: 'edit' });
      f1();
      await until(() => { const q = back.querySelector('.quick-input-widget'); return !!q && !!q.offsetParent; }, 5000);
      const quick = back.querySelector('.quick-input-widget');
      check('F1 there opens Monaco\'s list of commands over the dialog, the keyboard in it, never the palette under it',
        { palette: CB.palette.isOpen(), quick: !!quick && !!quick.offsetParent, keyboardInIt: !!quick && quick.contains(document.activeElement), visible: onTop(quick) },
        { palette: false, quick: true, keyboardInIt: true, visible: true });
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
