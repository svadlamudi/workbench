'use strict';
// agentnarrowcases.js: the Agent tab's chat at the widths the bottom slot gives it, in agentnarrow.html
// (agentchat.html's stand-ins), at the page's width and again in 412px and 380px frames (narrow.js).
// In the app at 412 the bottom slot gets 100px beside the left slot at its least, at 380 68px: the
// workspace rail 76, the tool strip 38, the left slot 160, the right strip 38 (o-home's W124 walk).
// The composer's placeholder is whole on one line, or cut where a word ends, or none, its whole
// sentence its tooltip while cut: never wrapped inside a word ("PRO J-12…", w125c), at every width
// from the page's down to 48px, the pane tall and docked short. At those widths, tall, short and short
// with the composer focused, a new chat and one with a question and its answer: Send lies in the
// composer, each picker in it and its words whole, without its key or cut where a word ends, never
// past its box; a question's bubble, an answer's words and code, a new chat's title and words never
// past their boxes nor the pane (w125c2). It writes {cases, error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 120)}`, 'timed out', 'done'); return false; } await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const pane = $('#rpAgent'), host = $('#host'), input = () => pane.querySelector('.ag-input');
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  // lines: the lines the placeholder takes in the composer, as a textarea lays it out (its width, its
  // paddings and font, its text wrapped where a word ends and inside one that does not fit)
  const lines = (ta, words = ta.placeholder) => {
    if (!words) return 0;
    const cs = getComputedStyle(ta), d = document.createElement('div');
    d.style.cssText = `position: absolute; visibility: hidden; left: 0; top: 0; border: 0; box-sizing: ${cs.boxSizing}; width: ${cs.width}; padding: ${cs.padding};`
      + ` font: ${cs.font}; letter-spacing: ${cs.letterSpacing}; white-space: pre-wrap; overflow-wrap: break-word;`;
    d.textContent = words;
    document.body.append(d);
    const n = Math.round((d.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight));
    d.remove();
    return n;
  };
  // best: the most of the sentence that lies on one line in the composer as it is now
  const WHOLE = 'Ask about PROJ-12…', CUTS = [WHOLE, 'Ask about…', 'Ask…', ''], best = ta => CUTS.find(t => lines(ta, t) <= 1);
  try {
    CB.rpTabs.agent.show();
    await until(() => text(pane.querySelector('.ag-empty-title')) === 'Ask about PROJ-12', 8000, 'the new chat drawn');
    const AT = window.NARROW ? `at ${window.NARROW}` : 'at the page\'s width';
    const app = window.NARROW ? window.NARROW - 312 : 0;
    const widths = [...new Set([560, 400, 320, 240, 200, 160, 140, app, 120, 100, 80, 68, 48])].filter(w => w && w <= innerWidth);
    const seen = [], bad = [];
    for (const [tall, h] of [['tall', 640], ['short', 247]]) for (const w of widths) {
      Object.assign(host.style, { width: `${w}px`, height: `${h}px` });
      await until(() => input().clientWidth > 0 && pane.classList.contains('ag-short') === (tall === 'short') && input().placeholder === best(input()), 2000, false);
      const ta = input(), ph = ta.placeholder, row = `${tall} ${w}: ${JSON.stringify(ph)}`;
      seen.push(row);
      if (ph !== best(ta) || lines(ta) > 1 || (ph === WHOLE ? ta.hasAttribute('title') : ta.title !== WHOLE)) bad.push(`${row} in ${lines(ta)} lines (the most on one line: ${JSON.stringify(best(ta))}), title ${JSON.stringify(ta.title)}`);
    }
    OUT.seen = seen;
    check(`${AT}: the composer's placeholder is the most of it that lies on one line, whole or cut where a word ends, never wrapped inside a word, at every width down to 48, tall and short`, bad, []);
    if (app) {
      // docked short (the slot's 280px, as the app opens it) the send button takes 30px of the composer's
      // line: "Ask…" fits beside it at 100px; at 68px Send is on its own line under the text (w126c),
      // which keeps "Ask…"; tall, "Ask about…" and "Ask…" (the narrow pane's paddings, w125c2)
      const at = async h => {
        Object.assign(host.style, { width: `${app}px`, height: `${h}px` });
        await until(() => pane.classList.contains('ag-short') === (h < 300) && input().placeholder === best(input()), 2000, false);
        return [input().placeholder, lines(input()), input().title];
      };
      check(`${AT}: beside the left slot at its least (${app}px), the placeholder is cut where a word ends or gone, the whole sentence its tooltip`,
        [await at(247), await at(640)], window.NARROW === 412 ? [['Ask…', 1, WHOLE], ['Ask about…', 1, WHOLE]] : [['Ask…', 1, WHOLE], ['Ask…', 1, WHOLE]]);
    }
    // w125c2: the composer's row and the transcript at each width, tall, short and short focused
    const inBox = (r, b) => r.left >= b.left - 0.5 && r.right <= b.right + 0.5;
    const drawn = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 0;
    const PICKS = '.ag-agent, .ag-model, .ag-effort, .ag-access', WORDS = '.ag-user, .ag-md p, .ag-md code, .ag-empty-title, .ag-empty-text';
    const spills = () => {
      const box = pane.querySelector('.ag-box').getBoundingClientRect(), pr = pane.getBoundingClientRect(), send = pane.querySelector('.ag-send'), out = [];
      if (drawn(send) && !inBox(send.getBoundingClientRect(), box)) out.push('Send outside the composer');
      for (const el of pane.querySelectorAll(PICKS)) {
        if (!drawn(el)) continue;
        const v = el.querySelector('.ag-pick-v'), whole = v && (v.dataset.whole ?? v.textContent), cut = v && v.textContent !== whole;
        if (!inBox(el.getBoundingClientRect(), box)) out.push(`${text(el)}: outside the composer`);
        if (wbutil.overflows(el)) out.push(`${text(el)}: past its box`);
        if (v && !['', whole].includes(v.textContent) && !(v.textContent.endsWith('…') && whole.startsWith(v.textContent.slice(0, -1) + ' '))) out.push(`${text(el)}: not cut where a word ends`);
        if ((cut || el.classList.contains('nokey')) && !String(el.getAttribute('aria-label') || '').endsWith(whole)) out.push(`${text(el)}: cut, named ${JSON.stringify(el.getAttribute('aria-label'))}`);
      }
      for (const el of pane.querySelectorAll(WORDS)) {
        if (!drawn(el)) continue;
        if (wbutil.overflows(el)) out.push(`${el.className || el.tagName.toLowerCase()} "${text(el).slice(0, 20)}": past its box`);
        if (!inBox(el.getBoundingClientRect(), pr)) out.push(`${el.className || el.tagName.toLowerCase()} "${text(el).slice(0, 20)}": past the pane`);
      }
      return out;
    };
    const sweep = async what => {
      const bad = [];
      for (const [how, h] of [['tall', 640], ['short', 247], ['short focused', 247]]) for (const w of widths) {
        Object.assign(host.style, { width: `${w}px`, height: `${h}px` });
        if (how === 'short focused') input().focus(); else input().blur();
        await until(() => pane.classList.contains('ag-short') === (h < 300) && pane.querySelector('.ag-box').matches(':focus-within') === (how === 'short focused') && !spills().length, 2000, false);
        if (pane.querySelector('.ag-box').matches(':focus-within') !== (how === 'short focused')) bad.push(`${how} ${w}: the composer's focus not as asked`);
        for (const s of spills()) bad.push(`${how} ${w}: ${s}`);
      }
      input().blur();
      check(`${AT}: ${what}: Send in the composer, its pickers whole, without their key or cut where a word ends, the words in their boxes, at every width down to 48, tall, short and focused`, bad, []);
    };
    await sweep('a new chat');
    // w126c: a press at the composer's middle, empty or a word written in it (Send ready, the text on
    // one line, as it is once a question is sent), at every width down to 48: docked short (the composer its text and Send) what it lands on is the text, or a part
    // of the composer that gives the text the focus, never Send; tall, a press at the text's middle is
    // the text's (the picker row under it is most of a narrow composer); Send leaves the text 24px at
    // least where it lies over its line
    const centre = [];
    for (const draft of ['', 'Hi']) {
      input().value = draft;
      input().dispatchEvent(new Event('input', { bubbles: true }));
      for (const [how, h] of [['tall', 640], ['short', 247]]) for (let w = 48; w <= Math.min(560, innerWidth); w++) {
        Object.assign(host.style, { width: `${w}px`, height: `${h}px` });
        input().blur();
        await until(() => pane.classList.contains('ag-short') === (h < 300) && !pane.querySelector('.ag-box').matches(':focus-within') && input().clientWidth > 0, 2000, false);
        for (const s of COMPOSER.pressMiddle(pane, how === 'tall' ? 'text' : 'box')) centre.push(`${JSON.stringify(draft)} ${how} ${w}: ${s}`);
      }
    }
    input().blur();
    check(`${AT}: a press at the composer's middle (short) or its text's (tall), empty or a word written, gives its text the focus at every width down to 48, never Send`, centre.length > 6 ? [...centre.slice(0, 6), `and ${centre.length - 6} more`] : centre, []);
    check(`${AT}: the word pressed around is still in the composer, not sent`, input().value, 'Hi');
    input().value = 'What is left on PROJ-12 before review?';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await until(() => window.TURN, 4000, 'the question asked');
    TURN.tool('Read', 'api/export.go');
    TURN.text_('The export streams rows through `writeRows` in [export.go](api/export.go); left: the cursor test and the docs.');
    TURN.end();
    await until(() => !window.TURN && pane.querySelector('.ag-md p'), 4000, 'the answer drawn');
    await sweep('a question and its answer');

    Object.assign(host.style, { width: '', height: '' });
    await until(() => input().placeholder === WHOLE, 2000, false);
    check(`${AT}: given its room back, the placeholder is whole again, no tooltip`, [input().placeholder, input().hasAttribute('title')], [WHOLE, false]);
  } catch (err) {
    OUT.error = String((err && err.stack) || err);
  }
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
