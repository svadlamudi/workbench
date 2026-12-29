'use strict';
// hidden-commentscases.js: the hidden-buttons sweep (w127e) on the Comments pane, run in
// hidden-comments.html (run.mjs). What the state rules out keeps its place, off, saying why, and a
// click on it does nothing: a sent comment's row menu keeps Leave out and Discard, off, why their
// second line; the slot head's ⋯ keeps Send round… with no comments and Copy drafts as text with no
// drafts going, off, why their second line. It writes {cases: [{label, ok, got, want}], error} into
// #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const row = id => q(`.cm-pane .pa-cr[data-id="${id}"]`);
  // menuRows are a menu's rows as [label, off, its second line, its tooltip]
  const menuRows = sel => qa(`${sel} .cb-mi`).map(r => [words(r.querySelector('.cb-mlabel')), r.classList.contains('disabled'), words(r.querySelector('.cb-mdesc')), r.title || '']);
  const closeMenus = async () => { if (CB.menu) CB.menu.close(); if (typeof hideMenu === 'function') hideMenu(); await until(() => !q('.cb-menu') && (!q('#menu') || q('#menu').classList.contains('hidden') || !q('#menu .cb-mi')), 3000, 'the menus close'); };
  // textEdges are the left edges, to the pixel, where the words of an open menu's rows start (T2-B,
  // Z6-16: one, the layout items' icons in the menu's column and not in their words)
  const textEdges = () => [...new Set([...document.querySelectorAll('#menu .cb-mi .cb-mlabel')].map(l => {
    const t = document.createTreeWalker(l, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode(), r = document.createRange();
    r.selectNodeContents(t);
    return Math.round(r.getClientRects()[0].left);
  }))];
  const headMenu = async () => {
    const b = q('.pane-head[data-slot="right"] [data-act="menu"]') || q('#rpHead [data-act="menu"]');
    b.click();
    await until(() => qa('#menu .cb-mi').length > 0, 5000, 'the slot head\'s menu opens');
    return menuRows('#menu');
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => window.READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE), 30000, 'the app is ready');
      CB.panes.show('comments', 'test');
      await until(() => qa('.cm-pane .tp-tab').length > 1, 10000, 'the pane\'s tabs');
      qa('.cm-pane .tp-tab')[1].click(); // Open: the comments sent
      await until(() => !!row('s1'), 10000, 'the sent comments are listed');
      const posts = () => POSTS.length, dialogs = [];
      const realDialog = CB.changes.submitDialog;
      CB.changes.submitDialog = (...a) => { dialogs.push(a); };

      // ---- a sent comment's row menu
      row('s1').querySelector('.tp-cr').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 300 }));
      await until(() => qa('.cb-menu .cb-mi').length > 0, 5000, 's1\'s menu opens');
      const offs = menuRows('.cb-menu').filter(r => r[1]);
      check('a sent comment\'s menu keeps Leave out and Discard, off, why their second line and their tooltip',
        offs, [['Leave out', true, 'Sent with round 1: only a draft is left out', 'Sent with round 1: only a draft is left out'], ['Discard', true, 'Sent with round 1: Resolve it instead', 'Sent with round 1: Resolve it instead']]);
      const before = [posts(), JSON.stringify(CB.reviews.state(SPACE).comments.find(c => c.id === 's1'))];
      qa('.cb-menu .cb-mi').filter(r => r.classList.contains('disabled')).forEach(r => r.click());
      await sleep(150);
      check('a click on an off row does nothing: nothing posts, the comment is as it was', [posts(), JSON.stringify(CB.reviews.state(SPACE).comments.find(c => c.id === 's1'))], before);
      await closeMenus();

      // ---- the slot head's ⋯ with drafts going: Send round… and Copy drafts as text on
      const live = await headMenu();
      check('T2-B: the slot head\'s ⋯ starts every row\'s words at one left edge, its layout items with the pane\'s', [textEdges().length, live.some(r => /^Move to/.test(r[0])), live.some(r => r[0] === 'Refresh')], [1, true, true]);
      check('with drafts going, the head\'s ⋯ has Send round 2 · 4 comments… (it threw: goingIn was never defined) and Copy drafts as text on', live.filter(r => /^Send round|^Copy drafts/.test(r[0])).map(r => [r[0], r[1]]), [['Send round 2 · 4 comments…', false], ['Copy drafts as text', false]]);
      await closeMenus();

      // ---- the review emptied: both off, saying why
      REVIEW.comments = [];
      REVIEW.rounds = [];
      await CB.reviews.load(SPACE);
      await until(() => !row('s1'), 5000, 'the rows go');
      const none = await headMenu();
      check('no comments: Send round 2… (the review is at round 2) and Copy drafts as text keep their place, off, why their second line and their tooltip',
        none.filter(r => /^Send round|^Copy drafts/.test(r[0])), [['Send round 2…', true, 'No comments to send yet', 'No comments to send yet'], ['Copy drafts as text', true, 'No drafts going', 'No drafts going']]);
      let copied = 0;
      const clip = navigator.clipboard && navigator.clipboard.writeText;
      if (navigator.clipboard) navigator.clipboard.writeText = async () => { copied++; };
      qa('#menu .cb-mi').filter(r => r.classList.contains('disabled')).forEach(r => r.click());
      await sleep(150);
      if (navigator.clipboard) navigator.clipboard.writeText = clip;
      check('a click on them does nothing: no dialog, nothing copied', [dialogs.length, copied], [0, 0]);
      await closeMenus();
      CB.changes.submitDialog = realDialog;
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
