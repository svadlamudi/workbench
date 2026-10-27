'use strict';
// theme.js: the colour themes. Material Darker (GoLand's Material Theme UI, the default) and New UI
// Dark (IntelliJ's): app.css's tokens under <html data-theme>, a Monaco theme each (editorutil.js)
// and the terminals' colours (here). It loads in <head>, before the stylesheets, so the page paints
// in the theme picked from the first frame; CB.theme (app.js) switches it live. No DOM beyond that
// attribute, so the node tests load it; the browser sees it as the global themes.

const themes = (() => {
  // LIST is every theme: its id (the data-theme value), its name and its Monaco theme.
  const LIST = [
    { id: 'material-darker', name: 'Material Darker', monaco: 'cb-material-darker' },
    { id: 'new-ui-dark', name: 'New UI Dark', monaco: 'cb-dark' },
  ];
  const DEFAULT = LIST[0].id;
  const KEY = 'cb.theme'; // in localStorage, JSON like app.js's store

  // pick is id when it names a theme, else the default.
  const pick = id => (LIST.some(t => t.id === id) ? id : DEFAULT);
  const byId = id => LIST.find(t => t.id === pick(id));

  // stored is the theme kept in storage (storage() is localStorage): the default when none is kept
  // or storage fails, as in a private window or with site data blocked.
  function stored(storage) {
    try { return pick(JSON.parse(storage().getItem(KEY))); } catch { return DEFAULT; }
  }
  function store(storage, id) {
    try { storage().setItem(KEY, JSON.stringify(pick(id))); } catch { /* private mode */ }
  }

  // current is the theme the page shows.
  const current = () => pick(typeof document === 'undefined' ? null : document.documentElement.dataset.theme);

  // TERMINAL are xterm.js's colours per theme. Selections are translucent, as xterm.js turns opaque
  // ones 70% transparent.
  const TERMINAL = {
    // The scheme's console: background, normal output, caret, selection (SELECTION_BACKGROUND over
    // the background) and its ANSI colours, Gray being ANSI white and White bright white. Black, dark
    // gray and the bright colours it leaves to Darcula: black, Material's dark grey and the normal
    // colours, as Material Theme's terminals have them.
    'material-darker': {
      background: '#212121', foreground: '#EEFFFF', cursor: '#FFCC00', cursorAccent: '#212121',
      selectionBackground: '#FFFFFF17', selectionForeground: '#FFFBF7', selectionInactiveBackground: '#FFFFFF0D',
      black: '#000000', red: '#FF5370', green: '#C3E88D', yellow: '#FFCB6B', blue: '#82AAFF', magenta: '#C792EA', cyan: '#89DDFF', white: '#616161',
      brightBlack: '#545454', brightRed: '#FF5370', brightGreen: '#C3E88D', brightYellow: '#FFCB6B',
      brightBlue: '#82AAFF', brightMagenta: '#C792EA', brightCyan: '#89DDFF', brightWhite: '#F8F8F0',
    },
    // Background, foreground and caret of app.css, the Darcula console's ANSI colours
    'new-ui-dark': {
      background: '#1E1F22', foreground: '#BCBEC4', cursor: '#CED0D6', cursorAccent: '#1E1F22',
      selectionBackground: '#3E67BA80', selectionInactiveBackground: '#54575E80',
      black: '#000000', red: '#F0524F', green: '#5C962C', yellow: '#A68A0D', blue: '#3993D4', magenta: '#A771BF', cyan: '#00A3A3', white: '#808080',
      brightBlack: '#595959', brightRed: '#FF4050', brightGreen: '#4FC414', brightYellow: '#E5BF00',
      brightBlue: '#1FB0FF', brightMagenta: '#ED7EED', brightCyan: '#00E5E5', brightWhite: '#FFFFFF',
    },
  };

  return {
    LIST, DEFAULT, pick, stored, store, current,
    name: id => byId(id).name,
    monaco: id => byId(id).monaco,
    terminal: id => ({ ...TERMINAL[pick(id)] }),
  };
})();

if (typeof module !== 'undefined') module.exports = themes;
else document.documentElement.dataset.theme = themes.stored(() => localStorage);
