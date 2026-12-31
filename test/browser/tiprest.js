'use strict';
// tiprest.js: the pointer at rest on a titled element as a user's is (w133c), for the cases that hold
// every tooltip to the app's popover (tips.js): mouseover on what document.elementFromPoint finds at
// the element's middle, tiputil.DELAY and a little, then what shows. tipRest(el) answers
//   'popover'      the app's popover shows el's title and el's title attribute is away, so no browser
//                  tooltip doubles it
//   'card'         a hover card open meanwhile shows el's title in its words, so no tooltip repeats it
//                  (tips.js, W134e), and el's title attribute is away, so the browser's shows none either
//   'native'       nothing took it: only the browser's own tooltip shows it
//   'both'         a popover of its own shows, but its title stays for the browser too
//   'wrong <who>'  a titled control around it took its own title: el's shows only in the browser's
//   'lost <who>'   the pointer lands on <who> around it (it, or a box between, lets the pointer through)
//   'covered <who>' something else is drawn over its middle
//   'popdiff "…"'  it was taken but the popover shows something else
// tipSweep(root) is [name, answer] of every titled element shown under root whose answer is not
// 'popover' or 'card', a name a tag and its first classes (a bare tag's parent too). They leave the tip as they
// found it.
(() => {
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const own = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 3).join('.') : '');
  // a bare tag is named by where it is too: "span < div.hm-legend"
  const nameOf = e => own(e) + (!e.id && !(typeof e.className === 'string' && e.className.trim()) && e.parentElement ? ' < ' + own(e.parentElement) : '');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const leave = hit => { hit.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body, view: window })); CB.tips.restore(); CB.shell.pop.hide(); };

  // no tip shows while a workspace switch is timed (tips.js): a rest starts once none is
  const timing = () => !!(CB.switchPerf && CB.switchPerf.timing && CB.switchPerf.timing());
  const untimed = async () => { for (const t0 = performance.now(); timing() && performance.now() - t0 < 10000;) await sleep(50); return !timing(); };
  window.tipRest = async el => {
    if (!await untimed()) return 'a workspace switch still timed after 10s';
    CB.tips.restore(); CB.shell.pop.hide();
    const title = el.getAttribute('title');
    if (!title) return 'no title';
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit) return 'off the page';
    if (hit !== el && !el.contains(hit)) return `${hit.contains(el) ? 'lost' : 'covered'} ${nameOf(hit)}`;
    // the pointer comes from outside the page's last press (shell.js keeps a tip off the box pressed
    // until the pointer has left it), then rests here
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: -10, clientY: -10, view: window }));
    hit.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, view: window }));
    // a scroll during the rest hides the tip until its end takes the element again (tips.js, W133o):
    // tipEach putting back the last one's scroll does so, its events late in some runs under run.mjs's
    // virtual time, so the rest is read a rest after that scroll's end
    let moved = 0, ended = 0;
    const onScroll = e => { if (e.type === 'scroll') moved++; else ended = performance.now(); };
    addEventListener('scroll', onScroll, true);
    addEventListener('scrollend', onScroll, true);
    hit.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body, clientX: x, clientY: y, view: window }));
    // what took it is known at once: the title moved to data-tip, so no browser tooltip shows it
    const took = CB.tips.current(), away = took === el && !el.hasAttribute('title');
    await sleep(tiputil.DELAY + 80);
    for (const t0 = performance.now(); moved && performance.now() - t0 < 3000 && (!ended || performance.now() - ended < tiputil.DELAY + 80);) await sleep(20);
    removeEventListener('scroll', onScroll, true);
    removeEventListener('scrollend', onScroll, true);
    const p = document.getElementById('pop'), pop = p && !p.classList.contains('hidden') ? norm(p.innerText) : '';
    // the tooltip as it is now (a page may write a new one while it shows: tips.js keeps it in
    // data-tip), while the tip is still el's: a page that drew el anew, wrote its title attribute back
    // or moved the tip on meanwhile (its own redraw, not the pointer) leaves what the rest showed unread
    const still = el.hasAttribute('title'), now = el.title, held = CB.tips.current() === el && el.isConnected && !still;
    const card = !pop && !!CB.hoverCards && !!CB.hoverCards.says && CB.hoverCards.says(now);
    leave(hit);
    if (took === el) return !away ? 'its title stayed' : !held || pop === norm(now) ? 'popover' : card ? 'card' : `popdiff "${pop.slice(0, 60)}" for "${norm(now).slice(0, 60)}"${still ? ', its title back' : ''}`;
    if (took) return `wrong ${nameOf(took)}`;
    // a popover of its own (the strip's and pane heads', shell.js): its title moved away too
    if (pop && !still) return 'popover';
    return (pop ? 'both' : 'native') + (CB.switchPerf && CB.switchPerf.timing && CB.switchPerf.timing() ? ' (a switch was being timed)' : '');
  };

  // tipEach(sel) rests on each titled element shown that matches sel: [some were, [name, answer] of
  // each one whose answer is not 'popover' or 'card'] (a case wants [true, []])
  window.tipEach = async sel => {
    const bad = [];
    let n = 0;
    for (const e of [...document.querySelectorAll(sel)].filter(e => norm(e.getAttribute('title')) && e.getClientRects().length && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) {
      // one past the window is brought in as a scroll would, and everything scrolled put back after
      const r = e.getBoundingClientRect(), off = r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth || r.top + r.height / 2 >= innerHeight || r.left + r.width / 2 >= innerWidth;
      const was = [];
      if (off) { for (let a = e.parentElement; a; a = a.parentElement) was.push([a, a.scrollLeft, a.scrollTop]); was.push([null, scrollX, scrollY]); e.scrollIntoView({ block: 'center', inline: 'center' }); }
      const got = await tipRest(e);
      for (const [a, x, y] of was) if (a) { a.scrollLeft = x; a.scrollTop = y; } else scrollTo(x, y);
      if (got.startsWith('covered')) continue;
      n++;
      if (got !== 'popover' && got !== 'card') bad.push([nameOf(e), got]);
    }
    return [n > 0, bad];
  };

  window.tipSweep = async (root = document) => {
    const out = [];
    if (!await untimed()) return [['the page', 'a workspace switch still timed after 10s']];
    const els = [...root.querySelectorAll('[title]')].filter(e => norm(e.getAttribute('title')) && e.getClientRects().length && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    for (const e of els) {
      if (!e.isConnected || !e.hasAttribute('title')) continue;
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (r.width < 1 || r.height < 1 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      // its middle on a titled child: that child is looked at on its own; on the page itself: cut away
      // by a box that scrolls or clips it, so no pointer reaches it there
      if (hit && e.contains(hit) && hit.closest('[title]') !== e) continue;
      if (!hit || hit === document.documentElement || hit === document.body) continue;
      const got = await tipRest(e);
      if (got !== 'popover' && got !== 'card' && !got.startsWith('covered')) out.push([nameOf(e), got]);
    }
    return out;
  };
})();
