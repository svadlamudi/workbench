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
      background: '#1A1A1A', foreground: '#EEFFFF', cursor: '#FFCC00', cursorAccent: '#1A1A1A',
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

  // look is the density, text size and selected style kept in storage (CB.prefs' ui.density,
  // ui.textSize and ui.selectedStyle), each its default when unset or not one of its choices.
  const DENSITIES = ['comfortable', 'compact'];

  // The type scale. One setting (ui.textSize, TEXT_MIN to TEXT_MAX, TEXT_BASE when unset) sizes
  // every token: FS are the font sizes and RHYTHM the heights of the things that hold a line of
  // text, both as they are at TEXT_BASE. type() scales them by size / TEXT_BASE, fonts to the half
  // pixel and heights to the whole one, so hairlines stay sharp. app.css holds the same values at
  // TEXT_BASE for a page painted without this script.
  const TEXT_BASE = 13, TEXT_MIN = 12, TEXT_MAX = 18, CODE_MIN = 10, CODE_MAX = 24, SAME = 'same';
  const FS = { '2xs': 11, xs: 11.5, sm: 12, md: 12.5, base: 13, lg: 14, xl: 15, '2xl': 16, '3xl': 18, '4xl': 20, '5xl': 22, display: 36 };
  const RHYTHM = { chip: 18, pill: 20, row: 22, ctl: 24, 'row-lg': 26, btn: 28, tab: 30, head: 32, bar: 34 };
  const whole = v => { const n = Number(v); return v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(n) ? Math.round(n) : NaN; };
  const textSize = v => { const n = whole(v); return n >= TEXT_MIN && n <= TEXT_MAX ? n : TEXT_BASE; };
  const stepText = (size, step) => Math.min(TEXT_MAX, Math.max(TEXT_MIN, textSize(size) + step));
  // codePref is the Editor's or the Terminal's own setting: 'same' (follow the interface) or
  // CODE_MIN to CODE_MAX; codeSize is the size that gives beside the interface's.
  const codePref = v => { const n = whole(v); return n >= CODE_MIN && n <= CODE_MAX ? n : SAME; };
  const codeSize = (pref, ui) => (codePref(pref) === SAME ? textSize(ui) : codePref(pref));
  function type(size) {
    const s = textSize(size), k = s / TEXT_BASE, out = { '--ui-size': s + 'px', '--k': String(Math.round(k * 10000) / 10000) };
    for (const [name, px] of Object.entries(FS)) out['--fs-' + name] = Math.round(px * k * 2) / 2 + 'px';
    for (const [name, px] of Object.entries(RHYTHM)) out['--h-' + name] = Math.round(px * k) + 'px';
    return out;
  }
  // sizeKey is what a key does to the interface text size: 1 (⌘+ or ⌘=), -1 (⌘−), 0 (⌘0), or
  // null when the key is not one of them or the focus is in an editor or a terminal, which keep
  // their own zoom.
  function sizeKey(e, { editor = false, terminal = false } = {}) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || editor || terminal) return null;
    if (e.key === '=' || e.key === '+') return 1;
    if (e.key === '-' || e.key === '_') return -1;
    return e.key === '0' && !e.shiftKey ? 0 : null;
  }
  // SELECTED_STYLES are the ways "the one you're on" is drawn (look.css's --sel-* tokens under
  // <html data-sel-style>); the first is the default.
  const SELECTED_STYLES = ['hairline', 'soft', 'raised'];
  const selectedStyle = id => (SELECTED_STYLES.includes(id) ? id : SELECTED_STYLES[0]);
  function look(storage) {
    const read = key => { try { return JSON.parse(storage().getItem('cb.' + key)); } catch { return null; } };
    const density = read('ui.density'), size = read('ui.textSize');
    return { density: DENSITIES.includes(density) ? density : DENSITIES[0], textSize: textSize(size), selectedStyle: selectedStyle(read('ui.selectedStyle')) };
  }

  // paint sets the theme, the density and the text size on the root element before the first frame.
  function paint(root, storage) {
    const l = look(storage);
    root.dataset.theme = stored(storage);
    root.dataset.density = l.density;
    root.dataset.selStyle = l.selectedStyle;
    paintType(root, l.textSize);
  }

  // paintType sets the type scale's tokens on the root element.
  function paintType(root, size) {
    for (const [name, value] of Object.entries(type(size))) root.style.setProperty(name, value);
  }

  return {
    LIST, DEFAULT, SELECTED_STYLES, selectedStyle, pick, stored, store, current, look, paint, paintType,
    TEXT_BASE, TEXT_MIN, TEXT_MAX, CODE_MIN, CODE_MAX, SAME, FS, RHYTHM, textSize, stepText, codePref, codeSize, type, sizeKey,
    name: id => byId(id).name,
    monaco: id => byId(id).monaco,
    terminal: id => ({ ...TERMINAL[pick(id)] }),
  };
})();

if (typeof module !== 'undefined') module.exports = themes;
else themes.paint(document.documentElement, () => localStorage);
