// asker/terminal.js: a script named as the Terminals' own (web/terminal.js), so CB.rp answers it
// about the slot the Terminals are docked in (app.js askedSlot reads the caller's file name).
window.askAsTerminal = () => ({ visible: CB.rp.visible(), active: CB.rp.active() });
