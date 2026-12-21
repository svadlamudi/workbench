'use strict';
// roundsanatomy.js: the Rounds pane's anatomy as one signature, for roundscases.js (a ticket's
// workspace) and rereviewcases.js (a review space) to check against the one ROUNDS_ANATOMY: both draw
// the same pane from the same code, so neither can drift into a lookalike. roundsAnatomy() reads the
// pane as it stands: the parts of its list (the convergence, the one-line convergence, a round's
// block: glyph, name, meta, outcome bar and label line), then with a round's detail open its view
// chips, in order, and the parts of its band (the big bar and the label line). Both read it pushed
// (docked narrow): split wide, a detail's comments take a column of their own and leave the chips.
(() => {
  const LIST = ['.pa-drill-list > .pa-conv.rd-conv', '.pa-drill-list > .rd-vl', '.rd-list > .rd-rb', '.rd-rb > .rd-rh > .pa-g', '.rd-rb > .rd-rh > b', '.rd-rb > .rd-rh > .m',
    '.rd-rb .rd-bar > .pa-stack', '.rd-rb .pa-lbl'];
  const BAND = ['.rd-band > .rd-bar.big > .pa-stack', '.rd-band > .pa-lbl'];
  window.ROUNDS_ANATOMY = { list: LIST, chips: ['note', 'comments', 'changes', 'checks'], band: BAND };
  window.roundsAnatomy = () => {
    const root = document.querySelector('#rpRounds .pa.rd');
    if (!root) return null;
    return { list: LIST.filter(s => root.querySelector(s)), chips: [...root.querySelectorAll('.pa-drill-bar [data-pa-dv]')].map(b => b.dataset.paDv), band: BAND.filter(s => root.querySelector(s)) };
  };
})();
