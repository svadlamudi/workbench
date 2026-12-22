'use strict';
// segguard.js: the guard of a segmented control's hidden inputs (seg-radios). SEGGUARD.scan(root)
// takes every radio and checkbox under root that a stylesheet hides (opacity 0 when enabled) or that
// carries .seg-in, and puts each through every state it can be in: checked, unchecked, keyboard focus,
// disabled while checked and disabled (held while its dialog reads, or once it sent). It answers
// {inputs, unmarked, shown, unsettled}: how many it took, the hidden ones without .seg-in (the one rule
// that keeps them hidden would not reach them), each state in which one was painted, and each way a
// control did not settle (seg-settled). Each control (its options' parent) is disabled with each of
// its options chosen in turn: the chosen option must look as it did and show no pointer, the others be
// in the disabled text, take no pointer and show none, but an option the dialog marked .off keeps the
// pointer and a tooltip saying why. Each input is put back as it was.
(() => {
  const named = i => `${i.name || i.type}=${i.value}`;
  const painted = i => { const r = i.getBoundingClientRect(); return getComputedStyle(i).opacity !== '0' && r.width > 0 && r.height > 0; };
  // hidden: a stylesheet hides it, read enabled whatever state its dialog left it in (a sent dialog's
  // inputs are disabled, which is where one showed)
  const hidden = i => {
    if (i.classList.contains('seg-in')) return true;
    const off = i.disabled;
    i.disabled = false;
    const yes = getComputedStyle(i).opacity === '0';
    i.disabled = off;
    return yes;
  };
  // a settled control (its inputs disabled): the chosen option looks as it did enabled, and shows no
  // pointer; each other option is in the disabled text, every part of it, takes no pointer (so no
  // hover lights it and no tooltip offers it) and shows none. An option the dialog marks .off keeps
  // the pointer, as its tooltip says why it is off, and shows none.
  const OFF = () => { const p = document.createElement('i'); p.style.color = 'var(--text-disabled)'; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; };
  const pointer = (i, label, state, out) => { for (const el of [label, i]) if (getComputedStyle(el).cursor !== 'default') out.push(`${named(i)} ${state}: ${el === i ? 'its input' : 'its option'} shows cursor ${getComputedStyle(el).cursor}`); };
  const lookOf = el => { const cs = getComputedStyle(el); return [cs.color, cs.backgroundColor, cs.boxShadow, cs.opacity].join(' | '); };
  function settledChosen(i, label, before, out) {
    const now = lookOf(label);
    if (now !== before) out.push(`${named(i)} chosen, settled: looks ${now}, not as enabled (${before})`);
    pointer(i, label, 'chosen, settled', out);
  }
  function settledOther(i, label, out) {
    if (label.classList.contains('off')) {
      if (!label.title) out.push(`${named(i)} marked off: no tooltip says why`);
      if (getComputedStyle(label).pointerEvents === 'none') out.push(`${named(i)} marked off: its option takes no pointer, so its tooltip cannot say why`);
      pointer(i, label, 'marked off', out);
      return;
    }
    const off = OFF(), parts = [label, ...label.querySelectorAll('*')].filter(el => el !== i && getComputedStyle(el).display !== 'none');
    const lit = parts.filter(el => getComputedStyle(el).color !== off).map(el => `${el.tagName.toLowerCase()} ${getComputedStyle(el).color}`);
    if (lit.length) out.push(`${named(i)} unchosen, settled: not in the disabled text ${off}: ${lit.join(', ')}`);
    if (getComputedStyle(label).pointerEvents !== 'none') out.push(`${named(i)} unchosen, settled: its option still takes the pointer (hover, tooltip)`);
    const r = label.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (r.width && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
      const hit = document.elementFromPoint(x, y);
      if (hit && (hit === label || label.contains(hit))) out.push(`${named(i)} unchosen, settled: the pointer over it lands on ${hit.tagName.toLowerCase()} in it`);
    }
    pointer(i, label, 'unchosen, settled', out);
  }
  // group is the control an input's option belongs to: the element its option sits in
  const group = i => { const l = i.closest('label'); return l && l.parentElement; };
  // settle disables group gi's inputs with each of them chosen in turn
  function settle(gi, out) {
    for (const c of gi) {
      gi.forEach(x => { x.disabled = false; });
      c.checked = true;
      const before = lookOf(c.closest('label'));
      gi.forEach(x => { x.disabled = true; });
      settledChosen(c, c.closest('label'), before, out);
      for (const o of gi) if (o !== c) settledOther(o, o.closest('label'), out);
    }
  }
  function scan(root) {
    const inputs = [...root.querySelectorAll('input[type="radio"], input[type="checkbox"]')].filter(hidden);
    const unmarked = inputs.filter(i => !i.classList.contains('seg-in')).map(named), shown = [], unsettled = [];
    const was = inputs.map(i => [i.checked, i.disabled]), focused = document.activeElement;
    const look = (i, state) => { if (painted(i)) shown.push(`${named(i)} ${state}: opacity ${getComputedStyle(i).opacity}`); };
    for (const i of inputs) {
      look(i, 'at rest');
      i.checked = true; look(i, 'checked');
      i.checked = false; look(i, 'unchecked');
      i.focus({ focusVisible: true, preventScroll: true });
      if (i.matches(':focus-visible')) look(i, 'focus-visible');
      i.blur();
      i.disabled = true; i.checked = true; look(i, 'disabled, checked');
      i.checked = false; look(i, 'disabled');
      i.disabled = false;
    }
    const segs = inputs.filter(i => i.classList.contains('seg-in') && group(i));
    for (const g of new Set(segs.map(group))) settle(segs.filter(i => group(i) === g), unsettled);
    inputs.forEach((i, n) => { [i.checked, i.disabled] = was[n]; });
    if (focused && focused.focus) focused.focus({ preventScroll: true });
    return { inputs: inputs.length, unmarked, shown, unsettled };
  }
  // shownNow is the painted ones of root's hidden inputs as they are, in the state the dialog put them in
  const shownNow = root => [...root.querySelectorAll('input[type="radio"], input[type="checkbox"]')].filter(hidden).filter(painted)
    .map(i => `${named(i)}${i.disabled ? ' disabled' : ''}${i.checked ? ' checked' : ''}: opacity ${getComputedStyle(i).opacity}`);
  // unsettledNow is how root's disabled options fall short of settled as the dialog left them: the
  // chosen ones' pointer (their look is scan's to compare) and the others as settledOther reads them
  const unsettledNow = root => {
    const out = [];
    for (const i of root.querySelectorAll('input.seg-in:disabled')) {
      const label = i.closest('label');
      if (!label) continue;
      if (i.checked) pointer(i, label, 'chosen, settled', out); else settledOther(i, label, out);
    }
    return out;
  };
  window.SEGGUARD = { scan, shownNow, unsettledNow };
})();
