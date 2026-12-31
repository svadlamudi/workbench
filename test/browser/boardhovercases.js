'use strict';
// boardhovercases.js: a Board card's hover card (W134c), run in boardhover.html, at the page's width
// and again in 412px and 380px frames (narrow.js). At 412 the card's hover card opened on top of the
// card (o-home2's w133m walk): beside it on the right did not fit, nor on the left, so hoverutil.place
// clamped it over the card, and the card's own tooltips and buttons could not be reached while it was
// open. It holds: resting on a card, its hover card opens beside it in a wide window (its right, or
// its left near the window's edge) or below or above it in a narrow one, inside the window and clear
// of the card; and a hover card with no room anywhere off its anchor does not open, unless the
// keyboard asked for it (pinned). And one thing shows, not two (W134e: at 412 a card's clipped title
// showed its tooltip under the card's hover card): with the hover card open, resting on the card's
// title, whose words the hover card holds, shows no tooltip (nor the browser's: the title stays away);
// resting on a control of the card with words of its own (or part of one of its words) shows its
// tooltip, which goes back on the title, or when the page writes it to words the hover card holds. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const $1 = s => document.querySelector(s);
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const boxOf = el => el.getBoundingClientRect();
  const shown = () => { const c = $1('.hovcard.pop-bcard'); return c && !c.classList.contains('hidden') && c.getClientRects().length ? c : null; };
  const apart = (a, b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
  const inWindow = r => r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
  const sideOf = (c, a) => c.left >= a.right - 0.5 ? 'right' : c.right <= a.left + 0.5 ? 'left' : c.top >= a.bottom - 0.5 ? 'below' : c.bottom <= a.top + 0.5 ? 'above' : 'over';
  // rest puts the pointer on the card's middle, as a hover does, and waits for its hover card
  async function rest(card) {
    const r = boxOf(card), x = r.left + Math.min(r.width / 2, 60), y = r.top + Math.min(r.height / 2, 30), hit = document.elementFromPoint(x, y);
    const o = { bubbles: true, clientX: x, clientY: y, view: window };
    hit.dispatchEvent(new MouseEvent('mousemove', o));
    hit.dispatchEvent(new MouseEvent('mouseover', { ...o, relatedTarget: document.body }));
    await until(() => !!shown(), 2000, false);
    await sleep(300); // its enter settled
    return { x, y };
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const W = window.NARROW || innerWidth;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await sleep(500);
      CB.dash.show();
      CB.dash.setView('board');
      await until(() => document.querySelectorAll('#dash .bcard[data-id^="t:"]').length > 1, 8000, 'the Board\'s ticket cards');
      await sleep(400);
      const cards = [...document.querySelectorAll('#dash .bcard[data-id^="t:"]')].filter(c => { const r = boxOf(c); return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; }).slice(0, 3);
      const got = [];
      for (const card of cards) {
        const p = await rest(card), hov = shown(), a = boxOf(card);
        if (!card.isConnected) { got.push([card.dataset.id, 'drawn again']); continue; }
        if (!hov) { got.push([card.dataset.id, 'none']); continue; }
        const c = boxOf(hov), top = document.elementFromPoint(p.x, p.y);
        const side = sideOf(c, a);
        got.push([card.dataset.id, W > 700 ? (/right|left/.test(side) ? 'beside' : side) : (/below|above/.test(side) ? 'below or above' : side), apart(c, a), inWindow(c), !!top && card.contains(top)]);
        CB.hoverCards.closeAll();
        await until(() => !shown(), 2000, false);
      }
      const want = cards.map(c => [c.dataset.id, W > 700 ? 'beside' : 'below or above', true, true, true]);
      check(`at ${W}: resting on a Board card, its hover card opens ${W > 700 ? 'beside it (right, or left near the edge)' : 'below or above it'}, inside the window and clear of the card, the card's own middle still the card's`,
        [cards.length > 1, got], [true, want]);
      // the card's own tooltips beside its hover card: none that only repeats it
      await part(async () => {
        const card = cards[0], pop = () => { const p = $1('#pop'); return p && !p.classList.contains('hidden') ? p.innerText.replace(/\s+/g, ' ').trim() : ''; };
        const restOn = async el => {
          const r = boxOf(el), x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
          const o = { bubbles: true, clientX: x, clientY: y, view: window };
          hit.dispatchEvent(new MouseEvent('mousemove', o));
          hit.dispatchEvent(new MouseEvent('mouseover', { ...o, relatedTarget: card }));
          await sleep((window.tiputil ? tiputil.DELAY : 350) + 200);
          return hit;
        };
        await rest(card);
        const title = card.querySelector('.bc-title'), words = title.getAttribute('title') || title.dataset.tip; // the rest on the card may have taken it
        await restOn(title);
        const dup = [!!shown(), shown() ? shown().innerText.includes(words) : false, pop(), title.hasAttribute('title')];
        const own = document.createElement('button');
        own.className = 'w134e-own';
        own.title = 'Only this button says this';
        own.textContent = 'x';
        own.style.cssText = 'position:relative;z-index:1';
        title.after(own);
        await restOn(own);
        const mine = [!!shown(), pop()];
        // back on the title: the control's tooltip goes, and the title's shows none
        await restOn(card.querySelector('.bc-title'));
        mine.push(pop());
        // a part of one of the hover card's words is not its words: "Tid" of "Tidy" still shows
        const part0 = (words.split(' ').find(w => w.length >= 4) || 'Tidy').slice(0, -1);
        own.title = part0;
        await restOn(own);
        mine.push(pop() === part0);
        // the page writing the shown tip anew, to words the hover card holds: it goes
        own.title = words;
        await sleep(100);
        mine.push(pop());
        own.remove();
        CB.hoverCards.closeAll();
        CB.shell.pop.hide();
        check(`at ${W}: the card's hover card open, resting on the card's title (words the hover card holds) shows no tooltip, nor the browser's; a control of the card with words of its own shows its tooltip`,
          [dup, mine], [[true, true, '', false], [true, 'Only this button says this', '', true, '']]);
      });
      // no room anywhere off its anchor: an anchor over the whole window
      const big = document.createElement('div');
      big.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:1';
      document.body.append(big);
      const body = () => { const d = document.createElement('div'); d.textContent = 'ACME-12: Remind customers of overdue invoices'; return d; };
      const opened = CB.hoverCards.open(big, body(), { key: 'w134c-big', side: 'right', cls: 'pop-bcard' }), loose = [opened, !!shown(), big.hasAttribute('data-hov-open')];
      CB.hoverCards.closeAll();
      const pinned = CB.hoverCards.open(big, body(), { key: 'w134c-big', side: 'right', cls: 'pop-bcard', pinned: true }), kept = [pinned, !!shown()];
      CB.hoverCards.closeAll();
      big.remove();
      check(`at ${W}: a hover card with no room anywhere off its anchor does not open (nor marks it open), one the keyboard asked for (pinned) does`, [loose, kept], [[false, false, false], [true, true]]);
      if (window.ERRORS && ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
