'use strict';
// composerpress.js: a press at the middle of the Agent's composer, for the pages that check it
// (agentnarrow.html, agentroom.html; w126c: at 68px docked short Send lay over the composer's middle,
// and a click there sent the question). COMPOSER.pressMiddle(pane) presses .ag-box at its middle as a
// click starts (a mousedown on what lies there) and lists what went wrong: the press on Send, the text
// left without the focus (neither pressed nor given it), or Send over the text's line leaving it less
// than 24px. With of 'text' it presses the middle of the text's own box instead (tall, the picker row
// under the text is most of a narrow composer: its pickers are pressed there, never Send). It leaves
// the composer as it found it, unfocused.
window.COMPOSER = (() => {
  function pressMiddle(pane, of = 'box') {
    const box = pane.querySelector('.ag-box'), ta = pane.querySelector('.ag-input'), send = pane.querySelector('.ag-send'), out = [];
    const b = (of === 'text' ? ta : box).getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !box.contains(hit)) return [`the middle lands outside the composer (${hit ? hit.className || hit.tagName : 'nothing'})`];
    if (send.contains(hit)) out.push('the middle lands on Send');
    else {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
      const plain = hit.dispatchEvent(down);
      // a mousedown not cancelled on the textarea focuses it, as the browser does
      if (plain && hit === ta) ta.focus();
      if (document.activeElement !== ta) out.push(`a press at the middle (${hit.className || hit.tagName}) leaves the text without the focus`);
    }
    const t = ta.getBoundingClientRect(), s = send.getBoundingClientRect();
    if (s.width && s.top < t.bottom && s.bottom > t.top && s.left < t.right && s.left - t.left < 24) out.push(`Send over the text's line leaves it ${Math.round(s.left - t.left)}px`);
    ta.blur();
    return out;
  }
  return { pressMiddle };
})();
