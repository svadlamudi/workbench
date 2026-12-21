'use strict';
// editorutil.js: pure helpers of the Monaco editor core (editor.js): language ids, the theme, the
// gopls semantic token remap, the symbol tree, the line diff that reloads a file changed on disk,
// decoration specs, diagnostics and the drafts of unsaved edits. No DOM, no Monaco and no app.js
// state, so the node tests load it; the browser sees it as the global editorutil.

const editorutil = (() => {
  const base = p => String(p).slice(String(p).lastIndexOf('/') + 1);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ---- languages

  // EXT_LANG maps file extensions to Monaco language ids. toml has no Monaco grammar; ini is close.
  const EXT_LANG = {
    go: 'go', ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    json: 'json', jsonc: 'json', yml: 'yaml', yaml: 'yaml', md: 'markdown', markdown: 'markdown', sql: 'pgsql', proto: 'proto',
    sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', toml: 'ini', ini: 'ini', py: 'python', rs: 'rust',
    c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
    cs: 'csharp', css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html', xml: 'xml', svg: 'xml', rb: 'ruby', php: 'php', lua: 'lua',
    r: 'r', scala: 'scala', dart: 'dart', graphql: 'graphql', gql: 'graphql', tf: 'hcl', hcl: 'hcl', ps1: 'powershell', bat: 'bat', cmd: 'bat',
    pl: 'perl', sol: 'solidity', ex: 'elixir', exs: 'elixir', clj: 'clojure', fs: 'fsharp', vb: 'vb',
  };
  const SHELL_FILES = new Set(['.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.zshenv', '.profile', '.envrc', '.env']);

  // IMAGE_EXT are the files the editor shows as pictures: the types GET /api/raw serves.
  const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico']);
  // BINARY_KINDS name the other files that are no text, by extension, in plain words.
  const BINARY_KINDS = {
    pdf: 'PDF document', zip: 'Zip archive', gz: 'Gzip archive', tgz: 'Gzip archive', tar: 'Tar archive', bz2: 'Bzip2 archive', xz: 'XZ archive', '7z': '7-Zip archive', jar: 'Java archive',
    mp4: 'Video', mov: 'Video', webm: 'Video', mkv: 'Video', mp3: 'Audio', wav: 'Audio', ogg: 'Audio', flac: 'Audio',
    woff: 'Font', woff2: 'Font', ttf: 'Font', otf: 'Font', so: 'Shared library', dylib: 'Shared library', dll: 'Shared library', a: 'Static library', o: 'Object file', exe: 'Program', wasm: 'WebAssembly module',
    db: 'Database', sqlite: 'Database', bin: 'Binary data', dat: 'Binary data', class: 'Java class', pyc: 'Compiled Python', docx: 'Word document', xlsx: 'Spreadsheet', pptx: 'Presentation', psd: 'Photoshop image', tiff: 'TIFF image', tif: 'TIFF image', heic: 'HEIC image',
  };
  const extOf = path => { const b = base(path).toLowerCase(), dot = b.lastIndexOf('.'); return dot > 0 ? b.slice(dot + 1) : ''; };
  const isImage = path => IMAGE_EXT.has(extOf(path));

  // sizeText is a file's size in plain units: 0 bytes, 1 byte, 512 bytes, 77 KB, 1.2 MB, 3.4 GB.
  function sizeText(n) {
    const b = Math.max(0, Math.round(+n || 0));
    if (b < 1024) return `${b} byte${b === 1 ? '' : 's'}`;
    if (b < 1048576) return `${Math.round(b / 1024)} KB`;
    if (b < 1073741824) return `${+(b / 1048576).toFixed(1)} MB`;
    return `${+(b / 1073741824).toFixed(1)} GB`;
  }

  // rawURL is where a picture's bytes come from: GET /api/raw, which serves the image types alone,
  // sandboxed; v (the file's stamp) makes a changed file load anew.
  const rawURL = (pid, path, v = '') => '/api/raw?' + new URLSearchParams({ project: pid || '', path, ...(v ? { v: String(v) } : {}) });

  // binaryView is what the editor shows for a file that is no text (GET /api/file's binary): a
  // picture for an image, else what the file is in plain words; both with its size.
  function binaryView(path, size) {
    const ext = extOf(path), image = IMAGE_EXT.has(ext);
    return { kind: image ? 'image' : 'binary', what: image ? `${ext === 'jpg' ? 'JPEG' : ext.toUpperCase()} image` : BINARY_KINDS[ext] || (ext ? `Binary file (.${ext})` : 'Binary file'), size: sizeText(size) };
  }

  // languageFor is the Monaco language id of a file, always passed explicitly when a model is made:
  // go.mod and go.work get the custom gomod grammar, Makefiles the makefile one, go.sum none.
  function languageFor(path) {
    const b = base(path).toLowerCase();
    if (b === 'go.mod' || b === 'go.work') return 'gomod';
    if (b === 'go.sum' || b === 'go.work.sum') return 'plaintext';
    if (b === 'makefile' || b === 'gnumakefile' || b.endsWith('.mk')) return 'makefile';
    if (/^(dockerfile|containerfile)(\.|$)/.test(b) || /\.(dockerfile|containerfile)$/.test(b)) return 'dockerfile';
    if (SHELL_FILES.has(b) || b.startsWith('.env.') || /\.(env|envrc)$/.test(b)) return 'shell';
    const dot = b.lastIndexOf('.');
    return dot > 0 ? EXT_LANG[b.slice(dot + 1)] || 'plaintext' : 'plaintext';
  }

  // FENCE_LANG maps Markdown fence tags and the language names Workbench used before Monaco to
  // Monaco ids, for CB.colorize.
  const FENCE_LANG = {
    golang: 'go', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript', ts: 'typescript', tsx: 'typescript',
    jsonc: 'json', json5: 'json', yml: 'yaml', toml: 'ini', py: 'python', python3: 'python', sh: 'shell', bash: 'shell', zsh: 'shell', console: 'shell',
    shellsession: 'shell', terminal: 'shell', env: 'shell', make: 'makefile', mk: 'makefile', md: 'markdown', 'go.mod': 'gomod', 'go.work': 'gomod',
    'go.sum': 'plaintext', 'c++': 'cpp', cs: 'csharp', rs: 'rust', kt: 'kotlin', protobuf: 'proto', sql: 'pgsql', postgres: 'pgsql', postgresql: 'pgsql',
    docker: 'dockerfile', containerfile: 'dockerfile', text: 'plaintext', txt: 'plaintext', plain: 'plaintext', diff: 'plaintext', patch: 'plaintext',
  };

  // colorLanguage resolves what callers of CB.colorize name a language by (a fence tag, a Monaco id,
  // or a file name or path) to a Monaco id; known lists the registered ids, plaintext otherwise.
  function colorLanguage(lang, known) {
    const l = String(lang == null ? '' : lang).trim().toLowerCase();
    if (!l) return 'plaintext';
    let id = FENCE_LANG[l] || l;
    if (!FENCE_LANG[l] && !(known && known.has(l)) && (l.includes('/') || /^[\w.-]*\.[a-z0-9]+$/.test(l) || /^(makefile|dockerfile|containerfile)$/.test(l))) id = languageFor(l);
    return !known || known.has(id) ? id : 'plaintext';
  }

  // goplsFile reports whether gopls reads the file, so an unsaved buffer of it goes to gopls.
  const goplsFile = path => /\.go$/.test(path) || /\/go\.(mod|work)$/.test(path) || /^go\.(mod|work)$/.test(path);

  // ---- theme: IntelliJ's New UI dark scheme, the colours of app.css

  // CHANGE_RULER are the theme colour ids of the change bars' marks in the overview ruler.
  const CHANGE_RULER = { add: 'cbChange.added', mod: 'cbChange.modified', del: 'cbChange.deleted' };

  const C = { bg: '1E1F22', code: 'BCBEC4', kw: 'CF8E6D', str: '6AAB73', num: '2AACB8', cm: '7A7E85', fn: '56A8F5', prop: 'C77DBB', tparam: '16BAAC', link: '548AF7', tag: 'D5B778', ann: 'B3AE60' };

  // Semantic token types the themes style and the only modifiers passed on, in a fixed order:
  // Monaco's standalone theme matches "<type>.<modifier>.<modifier>" by dotted prefix.
  const SEM_TYPES = ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event',
    'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'label'];
  const SEM_MODS = ['readonly', 'defaultLibrary', 'deprecated', 'definition'];
  const SEM_COLOR = { function: C.fn, method: C.fn, macro: C.fn, property: C.prop, enumMember: C.prop, typeParameter: C.tparam, keyword: C.kw, modifier: C.kw, comment: C.cm, string: C.str, regexp: C.str, number: C.num };

  // themeRules are the token rules of the cb-dark theme: Monarch tokens for files gopls doesn't
  // colour (and Go before it answers), then a rule for every semantic type and modifier subset.
  function themeRules() {
    const rules = [
      { token: '', foreground: C.code }, { token: 'identifier', foreground: C.code }, { token: 'delimiter', foreground: C.code }, { token: 'operator', foreground: C.code },
      { token: 'keyword', foreground: C.kw }, { token: 'string', foreground: C.str }, { token: 'string.escape', foreground: C.kw },
      { token: 'number', foreground: C.num }, { token: 'comment', foreground: C.cm }, { token: 'comment.doc', foreground: C.cm }, { token: 'annotation', foreground: C.ann },
      { token: 'variable', foreground: C.prop }, { token: 'variable.predefined', foreground: C.prop }, { token: 'tag', foreground: C.tag }, { token: 'metatag', foreground: C.tag },
      { token: 'attribute.name', foreground: C.code }, { token: 'attribute.value', foreground: C.str }, { token: 'regexp', foreground: C.str },
      { token: 'type.yaml', foreground: C.prop }, { token: 'string.key.json', foreground: C.prop }, { token: 'keyword.json', foreground: C.kw }, { token: 'key', foreground: C.prop },
      { token: 'keyword.md', foreground: C.kw, fontStyle: 'bold' }, { token: 'string.link.md', foreground: C.link }, { token: 'variable.source.md', foreground: C.str },
      { token: 'strong.md', fontStyle: 'bold' }, { token: 'emphasis.md', fontStyle: 'italic' },
      { token: 'type.makefile', foreground: C.fn }, { token: 'variable.makefile', foreground: C.prop }, { token: 'number.gomod', foreground: C.num },
    ];
    for (const t of SEM_TYPES) {
      for (let m = 0; m < 1 << SEM_MODS.length; m++) {
        const mods = SEM_MODS.filter((_, i) => m & (1 << i));
        let fg = SEM_COLOR[t] || C.code, style = t === 'label' ? 'italic' : '';
        if (t === 'variable' && mods.includes('readonly') && !mods.includes('defaultLibrary')) { fg = C.prop; style = 'italic'; }
        if (mods.includes('defaultLibrary') && (t === 'variable' || t === 'type' || t === 'interface' || t === 'function')) fg = t === 'function' ? C.fn : C.kw;
        if (mods.includes('deprecated')) style = (style + ' strikethrough').trim();
        rules.push({ token: [t, ...mods].join('.'), foreground: fg, fontStyle: style });
      }
    }
    return rules;
  }

  // THEME_COLORS are the editor colours of the cb-dark theme.
  const THEME_COLORS = {
    'editor.background': '#1E1F22', 'editor.foreground': '#BCBEC4', 'editorGutter.background': '#1E1F22',
    'editorLineNumber.foreground': '#6F737A', 'editorLineNumber.activeForeground': '#A1A3AB',
    'editor.lineHighlightBackground': '#26282E', 'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#CED0D6', 'editor.selectionBackground': '#43454A', 'editor.inactiveSelectionBackground': '#43454A8C',
    'editor.selectionHighlightBackground': '#3A3D4166', 'editor.wordHighlightBackground': '#A0AABE29', 'editor.wordHighlightStrongBackground': '#F064642E', 'editor.wordHighlightTextBackground': '#A0AABE29',
    'editor.findMatchBackground': '#2D543F', 'editor.findMatchHighlightBackground': '#2D543F99',
    'editorIndentGuide.background1': '#2F3134', 'editorIndentGuide.activeBackground1': '#43454A', 'editorWhitespace.foreground': '#4B505980',
    'editorInlayHint.background': '#2B2D30', 'editorInlayHint.foreground': '#8C8F94', 'editorInlayHint.parameterBackground': '#2B2D30', 'editorInlayHint.parameterForeground': '#8C8F94',
    'editorInlayHint.typeBackground': '#2B2D30', 'editorInlayHint.typeForeground': '#8C8F94',
    'editorHoverWidget.background': '#2B2D30', 'editorHoverWidget.border': '#393B40', 'editorHoverWidget.foreground': '#DFE1E5', 'editorHoverWidget.statusBarBackground': '#2B2D30',
    'editorWidget.background': '#2B2D30', 'editorWidget.border': '#393B40', 'editorWidget.foreground': '#DFE1E5', 'widget.shadow': '#00000080',
    'editorSuggestWidget.background': '#2B2D30', 'editorSuggestWidget.border': '#393B40', 'editorSuggestWidget.selectedBackground': '#43454A',
    'list.hoverBackground': '#35373B', 'list.activeSelectionBackground': '#43454A', 'list.focusBackground': '#43454A', 'list.inactiveSelectionBackground': '#393B40',
    'input.background': '#1E1F22', 'input.border': '#4E5157', 'inputOption.activeBorder': '#8E9195', 'focusBorder': '#8E9195',
    'scrollbarSlider.background': '#FFFFFF1F', 'scrollbarSlider.hoverBackground': '#FFFFFF33', 'scrollbarSlider.activeBackground': '#FFFFFF40', 'scrollbar.shadow': '#00000000',
    'editorOverviewRuler.border': '#00000000',
    'editorStickyScroll.background': '#1E1F22', 'editorStickyScroll.shadow': '#00000099', 'editorStickyScrollHover.background': '#26282E', 'editorStickyScroll.border': '#2F3134',
    'editorLink.activeForeground': '#DFE1E5', 'editorBracketMatch.background': '#43454A', 'editorBracketMatch.border': '#00000000',
    'peekView.border': '#8E9195', 'peekViewEditor.background': '#1E1F22', 'peekViewResult.background': '#2B2D30', 'peekViewTitle.background': '#2B2D30',
    'peekViewResult.selectionBackground': '#43454A', 'peekViewEditor.matchHighlightBackground': '#2D543F',
    'menu.background': '#2B2D30', 'menu.foreground': '#DFE1E5', 'menu.selectionBackground': '#43454A', 'menu.separatorBackground': '#393B40', 'menu.border': '#393B40',
    'editorError.foreground': '#F75464', 'editorWarning.foreground': '#E0A33D', 'editorInfo.foreground': '#3592C4',
    ...rulerColors('#4E8A4F', '#3F6EA8', '#7C7F86'),
  };

  // rulerColors are the overview ruler's marks of the change bars, by theme colour id (CHANGE_RULER),
  // a reviewed change's faded.
  function rulerColors(add, mod, del) {
    const out = {};
    for (const [kind, c] of Object.entries({ add, mod, del })) { out[CHANGE_RULER[kind]] = c; out[CHANGE_RULER[kind] + 'Reviewed'] = c + '66'; }
    return out;
  }

  // ---- theme: GoLand's Material Darker, Material Theme UI's scheme ("Material Darker.xml"); the default

  // MATERIAL are the scheme's attributes the theme uses: foreground and font style (FONT_TYPE 1 bold,
  // 2 italic; EFFECT_TYPE 3 a strikeout).
  const MATERIAL = {
    TEXT: ['EEFFFF'], DEFAULT_IDENTIFIER: ['EEFFFF'], DEFAULT_KEYWORD: ['C792EA', 'italic'], DEFAULT_STRING: ['C3E88D'], DEFAULT_VALID_STRING_ESCAPE: ['89DDFF'],
    DEFAULT_NUMBER: ['F78C6C'], DEFAULT_LINE_COMMENT: ['616161', 'italic'], DEFAULT_DOC_COMMENT: ['616161', 'italic'], DEFAULT_OPERATION_SIGN: ['89DDFF'],
    DEFAULT_BRACES: ['89DDFF'], DEFAULT_CLASS_NAME: ['FFCB6B'], DEFAULT_INTERFACE_NAME: ['C3E88D', 'italic'], DEFAULT_CONSTANT: ['F78C6C'], DEFAULT_PARAMETER: ['F78C6C'],
    DEFAULT_LOCAL_VARIABLE: ['EEFFFF'], DEFAULT_INSTANCE_FIELD: ['EEFFFF'], DEFAULT_INSTANCE_METHOD: ['82AAFF'], DEFAULT_FUNCTION_DECLARATION: ['82AAFF'],
    DEFAULT_FUNCTION_CALL: ['82AAFF'], DEFAULT_PREDEFINED_SYMBOL: ['82AAFF', 'italic'], DEFAULT_METADATA: ['82AAFF'], DEFAULT_TAG: ['F07178'],
    DEFAULT_ATTRIBUTE: ['FFCB6B', 'italic'], LABEL: ['EEFFFF', 'italic'], TYPE_PARAMETER_NAME_ATTRIBUTES: ['F78C6C'], DEPRECATED_ATTRIBUTES: ['616161', 'strikethrough'],
    GO_KEYWORD: ['C792EA', 'italic'], GO_LINE_COMMENT: ['616161', 'italic'], GO_PACKAGE: ['FFCB6B'], GO_TYPE_REFERENCE: ['C3E88D'], GO_BUILTIN_TYPE_REFERENCE: ['C3E88D'],
    GO_BUILTIN_CONSTANT: ['F78C6C'], GO_BUILTIN_FUNCTION_CALL: ['82AAFF', 'italic'], GO_BUILTIN_VARIABLE: ['C792EA'], GO_FUNCTION_PARAMETER: ['F78C6C'],
    GO_LOCAL_CONSTANT: ['F78C6C'], GO_LOCAL_FUNCTION_CALL: ['82AAFF'], 'JSON.PROPERTY_KEY': ['C792EA'], 'JSON.KEYWORD': ['F78C6C', 'italic'], 'JS.REGEXP': ['C3E88D'],
    YAML_SCALAR_KEY: ['F07178'], YAML_SCALAR_VALUE: ['89DDFF'], MARKDOWN_HEADER_LEVEL_1: ['C3E88D'], MARKDOWN_BOLD: ['F07178', 'bold'], MARKDOWN_ITALIC: ['F07178', 'italic'],
    MARKDOWN_CODE_SPAN: ['C792EA', 'italic'], MARKDOWN_CODE_BLOCK: ['C792EA'], MARKDOWN_LINK_DESTINATION: ['F78C6C'], MARKDOWN_BLOCK_QUOTE: ['82AAFF', 'italic'],
  };
  const GO_TYPES = ['bool', 'byte', 'rune', 'string', 'int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr',
    'float32', 'float64', 'complex64', 'complex128'];

  // MATERIAL_TOKENS give Monaco's tokens (the Monarch grammars', JSON's) the scheme's attributes. A
  // token takes the rule of its longest dotted prefix, so a grammar's own rules follow the common
  // ones. The semantic rules after them take the same names (type, variable): the grammars' types
  // and variables have rules of their own. Go's builtin constants and types are keywords to Monarch:
  // gopls's colours until it answers.
  const MATERIAL_TOKENS = [
    ['', 'TEXT'], ['identifier', 'DEFAULT_IDENTIFIER'], ['delimiter', 'DEFAULT_BRACES'], ['operator', 'DEFAULT_OPERATION_SIGN'], ['operators', 'DEFAULT_OPERATION_SIGN'],
    ['keyword', 'DEFAULT_KEYWORD'], ['string', 'DEFAULT_STRING'], ['string.escape', 'DEFAULT_VALID_STRING_ESCAPE'], ['number', 'DEFAULT_NUMBER'],
    ['comment', 'DEFAULT_LINE_COMMENT'], ['comment.doc', 'DEFAULT_DOC_COMMENT'], ['type.identifier', 'DEFAULT_CLASS_NAME'], ['regexp', 'JS.REGEXP'],
    ['regexp.escape', 'DEFAULT_VALID_STRING_ESCAPE'], ['regexp.escape.control', 'DEFAULT_KEYWORD'], ['annotation', 'DEFAULT_METADATA'],
    ['variable.shell', 'DEFAULT_PARAMETER'], ['variable.dockerfile', 'DEFAULT_PARAMETER'], ['variable.makefile', 'DEFAULT_PARAMETER'],
    ['variable.predefined', 'DEFAULT_PREDEFINED_SYMBOL'], ['predefined', 'DEFAULT_PREDEFINED_SYMBOL'], ['constant', 'DEFAULT_CONSTANT'], ['namespace', 'GO_PACKAGE'],
    ['tag', 'DEFAULT_TAG'], ['metatag', 'DEFAULT_METADATA'], ['attribute.name', 'DEFAULT_ATTRIBUTE'], ['attribute.value', 'DEFAULT_STRING'], ['key', 'JSON.PROPERTY_KEY'],
    ...['true', 'false', 'nil', 'iota'].map(k => [`keyword.${k}.go`, 'GO_BUILTIN_CONSTANT']), ...GO_TYPES.map(k => [`keyword.${k}.go`, 'GO_BUILTIN_TYPE_REFERENCE']),
    ['string.key.json', 'JSON.PROPERTY_KEY'], ['keyword.json', 'JSON.KEYWORD'], ['type.yaml', 'YAML_SCALAR_KEY'], ['string.yaml', 'YAML_SCALAR_VALUE'],
    ['keyword.md', 'MARKDOWN_HEADER_LEVEL_1'], ['strong.md', 'MARKDOWN_BOLD'], ['emphasis.md', 'MARKDOWN_ITALIC'], ['variable.md', 'MARKDOWN_CODE_SPAN'],
    ['variable.source.md', 'MARKDOWN_CODE_BLOCK'], ['string.md', 'MARKDOWN_CODE_BLOCK'], ['string.link.md', 'MARKDOWN_LINK_DESTINATION'], ['comment.md', 'MARKDOWN_BLOCK_QUOTE'],
    ['metatag.shell', 'DEFAULT_LINE_COMMENT'], ['type.makefile', 'DEFAULT_FUNCTION_DECLARATION'],
  ];

  // MATERIAL_SEM styles gopls's token types with the scheme's Go attributes; materialAttr picks the
  // attribute of a type and its modifiers.
  const MATERIAL_SEM = {
    namespace: 'GO_PACKAGE', type: 'GO_TYPE_REFERENCE', class: 'DEFAULT_CLASS_NAME', enum: 'DEFAULT_CLASS_NAME', interface: 'DEFAULT_INTERFACE_NAME', struct: 'DEFAULT_CLASS_NAME',
    typeParameter: 'TYPE_PARAMETER_NAME_ATTRIBUTES', parameter: 'GO_FUNCTION_PARAMETER', variable: 'DEFAULT_LOCAL_VARIABLE', property: 'DEFAULT_INSTANCE_FIELD',
    enumMember: 'DEFAULT_CONSTANT', event: 'DEFAULT_INSTANCE_FIELD', function: 'GO_LOCAL_FUNCTION_CALL', method: 'DEFAULT_INSTANCE_METHOD', macro: 'DEFAULT_FUNCTION_CALL',
    keyword: 'GO_KEYWORD', modifier: 'GO_KEYWORD', comment: 'GO_LINE_COMMENT', string: 'DEFAULT_STRING', number: 'DEFAULT_NUMBER', regexp: 'JS.REGEXP',
    operator: 'DEFAULT_OPERATION_SIGN', label: 'LABEL',
  };
  function materialAttr(type, mods) {
    if (mods.includes('deprecated')) return 'DEPRECATED_ATTRIBUTES';
    if (mods.includes('defaultLibrary')) {
      if (type === 'variable') return mods.includes('readonly') ? 'GO_BUILTIN_CONSTANT' : 'GO_BUILTIN_VARIABLE';
      if (type === 'type' || type === 'interface') return 'GO_BUILTIN_TYPE_REFERENCE';
      if (type === 'function') return 'GO_BUILTIN_FUNCTION_CALL';
    }
    if (type === 'variable' && mods.includes('readonly')) return 'GO_LOCAL_CONSTANT';
    if (type === 'type' && mods.includes('definition')) return 'DEFAULT_CLASS_NAME'; // GoLand's type specification
    return MATERIAL_SEM[type];
  }

  // materialRules are the token rules of the cb-material-darker theme, as themeRules are cb-dark's.
  function materialRules() {
    const rule = (token, attr) => { const [fg, style = ''] = MATERIAL[attr]; return { token, foreground: fg, fontStyle: style }; };
    const rules = MATERIAL_TOKENS.map(([token, attr]) => rule(token, attr));
    for (const t of SEM_TYPES) {
      for (let m = 0; m < 1 << SEM_MODS.length; m++) {
        const mods = SEM_MODS.filter((_, i) => m & (1 << i));
        rules.push(rule([t, ...mods].join('.'), materialAttr(t, mods)));
      }
    }
    return rules;
  }

  // MATERIAL_COLORS are the editor colours of the cb-material-darker theme: the scheme's (TEXT,
  // CARET_COLOR, CARET_ROW_COLOR, LINE_NUMBERS_COLOR, SELECTION_*, IDENTIFIER_UNDER_CARET,
  // TEXT_SEARCH_RESULT, INDENT_GUIDE, MATCHED_BRACE, INLAY_DEFAULT, STICKY_LINES_BACKGROUND,
  // CTRL_CLICKABLE, the change and diff colours), the widgets in app.css's Material Darker palette,
  // and brackets in DEFAULT_BRACES's colour whatever their depth. The line numbers are brighter than
  // the scheme's #424242 (1.6:1), at 3:1 on the editor and its current line (G-22). Two are fainter than the scheme's:
  // the scroll bars' accent, as Monaco's slider and the diff's viewport are always there, and the
  // occurrences of a word, which Monaco marks for any word (keywords too) where gopls has none.
  const MATERIAL_COLORS = {
    'editor.background': '#212121', 'editor.foreground': '#EEFFFF', 'editorGutter.background': '#212121',
    'editorLineNumber.foreground': '#737373', 'editorLineNumber.activeForeground': '#9E9E9E',
    'editor.lineHighlightBackground': '#181818', 'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#FFCC00', 'editor.selectionBackground': '#353535', 'editor.selectionForeground': '#FFFBF7', 'editor.inactiveSelectionBackground': '#35353599',
    'editor.selectionHighlightBackground': '#FFFFFF19', 'editor.wordHighlightBackground': '#FFFFFF40', 'editor.wordHighlightStrongBackground': '#FFFFFF40', 'editor.wordHighlightTextBackground': '#FFFFFF20',
    // ⌘F's hits are the boxed highlight of Find in Files and its landing: a tint with a hairline, the
    // code keeping its colours; the current hit is the stronger box
    'editor.findMatchBackground': '#FFFFFF2C', 'editor.findMatchBorder': '#BDBDBD', 'editor.findMatchHighlightBackground': '#FFFFFF13', 'editor.findMatchHighlightBorder': '#FFFFFF40',
    'editor.findRangeHighlightBackground': '#FFFFFF0D', 'editor.rangeHighlightBackground': '#FFFFFF0D', 'editor.hoverHighlightBackground': '#FFFFFF14',
    'editorIndentGuide.background1': '#424242', 'editorIndentGuide.activeBackground1': '#BDBDBD', 'editorWhitespace.foreground': '#616161', 'editorRuler.foreground': '#424242',
    'editorBracketMatch.background': '#353535', 'editorBracketMatch.border': '#FFCC00',
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [`editorBracketHighlight.foreground${n}`, '#89DDFF'])), 'editorBracketHighlight.unexpectedBracket.foreground': '#FF5370',
    'editorInlayHint.background': '#1A1A1A', 'editorInlayHint.foreground': '#B0BEC5', 'editorInlayHint.parameterBackground': '#1A1A1A', 'editorInlayHint.parameterForeground': '#B0BEC5',
    'editorInlayHint.typeBackground': '#1A1A1A', 'editorInlayHint.typeForeground': '#B0BEC5', 'editorCodeLens.foreground': '#616161', 'editorGhostText.foreground': '#616161',
    'editorHoverWidget.background': '#292929', 'editorHoverWidget.border': '#353535', 'editorHoverWidget.foreground': '#B0BEC5', 'editorHoverWidget.statusBarBackground': '#292929',
    'editorWidget.background': '#292929', 'editorWidget.border': '#353535', 'editorWidget.foreground': '#B0BEC5', 'widget.shadow': '#00000080',
    'editorSuggestWidget.background': '#292929', 'editorSuggestWidget.border': '#353535', 'editorSuggestWidget.selectedBackground': '#404040',
    'editorSuggestWidget.highlightForeground': '#BDBDBD', 'editorSuggestWidget.focusHighlightForeground': '#BDBDBD',
    'list.hoverBackground': '#323232', 'list.activeSelectionBackground': '#404040', 'list.activeSelectionForeground': '#FFFFFF', 'list.focusBackground': '#404040',
    'list.inactiveSelectionBackground': '#323232', 'list.highlightForeground': '#BDBDBD',
    'input.background': '#1A1A1A', 'input.border': '#474747', 'input.foreground': '#EEFFFF', 'inputOption.activeBorder': '#BDBDBD', 'inputOption.activeBackground': '#FFFFFF19', 'focusBorder': '#BDBDBD',
    'scrollbarSlider.background': '#FFFFFF13', 'scrollbarSlider.hoverBackground': '#FFFFFF2C', 'scrollbarSlider.activeBackground': '#FFFFFF4C', 'scrollbar.shadow': '#00000000',
    'editorOverviewRuler.border': '#00000000', 'editorOverviewRuler.wordHighlightForeground': '#FFFFFF50', 'editorOverviewRuler.wordHighlightStrongForeground': '#FFFFFF50',
    'editorOverviewRuler.findMatchForeground': '#FFFFFF50', 'editorOverviewRuler.errorForeground': '#FF5370', 'editorOverviewRuler.warningForeground': '#FFCB6B',
    'editorStickyScroll.background': '#1A1A1A', 'editorStickyScroll.shadow': '#00000099', 'editorStickyScrollHover.background': '#292929', 'editorStickyScroll.border': '#292929',
    'editorLink.activeForeground': '#FFFFFF', 'textLink.foreground': '#E0E0E0', 'textLink.activeForeground': '#FFFFFF', 'textCodeBlock.background': '#1A1A1A', 'textPreformat.foreground': '#C792EA',
    'peekView.border': '#BDBDBD', 'peekViewEditor.background': '#1A1A1A', 'peekViewEditorGutter.background': '#1A1A1A', 'peekViewResult.background': '#292929', 'peekViewTitle.background': '#292929',
    'peekViewResult.selectionBackground': '#404040', 'peekViewEditor.matchHighlightBackground': '#FFFFFF2C', 'peekViewResult.matchHighlightBackground': '#FFFFFF2C',
    'menu.background': '#292929', 'menu.foreground': '#B0BEC5', 'menu.selectionBackground': '#404040', 'menu.selectionForeground': '#FFFFFF', 'menu.separatorBackground': '#353535', 'menu.border': '#353535',
    'diffEditor.insertedLineBackground': '#264B33', 'diffEditor.removedLineBackground': '#41454B', 'diffEditor.insertedTextBackground': '#2E7D4A80', 'diffEditor.removedTextBackground': '#5A606880',
    'editorError.foreground': '#FF5370', 'editorWarning.foreground': '#FFCB6B', 'editorInfo.foreground': '#C3E88D',
    ...rulerColors('#C3E88D', '#FFCB6B', '#F07178'),
  };

  // monacoThemes are the Monaco themes by name, as theme.js names them.
  const monacoThemes = () => ({
    'cb-dark': { base: 'vs-dark', inherit: true, rules: themeRules(), colors: THEME_COLORS },
    'cb-material-darker': { base: 'vs-dark', inherit: true, rules: materialRules(), colors: MATERIAL_COLORS },
  });

  // ---- gopls data

  // remapTokens rewrites gopls semantic tokens (its legend) into the fixed SEM_TYPES/SEM_MODS
  // legend. A token of a type the theme doesn't style is dropped and its deltas carried into the
  // next kept one, so the relative encoding stays exact.
  function remapTokens(data, legend) {
    const typeMap = legend.tokenTypes.map(t => SEM_TYPES.indexOf(t));
    const modMap = legend.tokenModifiers.map(m => SEM_MODS.indexOf(m));
    const out = new Uint32Array(data.length);
    let n = 0, carryLine = 0, carryChar = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
      const dl = data[i], dc = data[i + 1], t = typeMap[data[i + 3]];
      if (t === undefined || t < 0) {
        if (dl) { carryLine += dl; carryChar = dc; } else carryChar += dc;
        continue;
      }
      let mods = 0;
      for (let b = 0; b < modMap.length; b++) if ((data[i + 4] >>> b) & 1 && modMap[b] >= 0) mods |= 1 << modMap[b];
      out[n++] = carryLine + dl;
      out[n++] = dl ? dc : carryChar + dc;
      out[n++] = data[i + 2];
      out[n++] = t;
      out[n++] = mods;
      carryLine = 0; carryChar = 0;
    }
    return out.slice(0, n);
  }

  // tokensFit reports whether relative semantic tokens (five numbers each) lie within a text of
  // lineCount lines, lineLength(l) long for 0-based line l: tokens computed for other text overrun.
  function tokensFit(data, lineCount, lineLength) {
    let line = 0, ch = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
      if (data[i]) { line += data[i]; ch = data[i + 1]; } else ch += data[i + 1];
      if (line >= lineCount || ch + data[i + 2] > lineLength(line)) return false;
    }
    return true;
  }

  // symbolTree turns /api/symbols' flat depth-first list (LSP's 1-based kinds, whole-line ranges)
  // into Monaco DocumentSymbols, which drive sticky scroll and the outline: kind - 1, the range over
  // whole lines, the selection range on the name. lineLength(n) is the length of 1-based line n.
  function symbolTree(list, lineCount, lineLength) {
    const out = [], stack = [], last = Math.max(1, lineCount);
    const col = n => lineLength(n) + 1;
    for (const s of list || []) {
      const start = clamp(s.start, 0, last - 1) + 1, end = clamp(Math.max(s.end, s.start), 0, last - 1) + 1;
      const sel = clamp(s.line, start - 1, end - 1) + 1;
      const name = s.name || '_';
      const sc = clamp(s.char + 1, 1, col(sel)), ec = clamp(sc + name.length, sc, col(sel));
      const ds = {
        name, detail: s.detail || '', kind: Math.max(0, (s.kind || 1) - 1), tags: [], children: [],
        range: { startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: col(end) },
        selectionRange: { startLineNumber: sel, startColumn: sc, endLineNumber: sel, endColumn: ec },
      };
      while (stack.length > (s.depth || 0)) stack.pop();
      (stack.length ? stack[stack.length - 1].children : out).push(ds);
      stack.push(ds);
    }
    return out;
  }

  // locRange is the Monaco range of an /api/definition-style location (0-based line, UTF-16 chars).
  const locRange = l => ({ startLineNumber: l.line + 1, startColumn: l.char + 1, endLineNumber: l.line + 1, endColumn: Math.max(l.char, l.endChar || 0) + 1 });

  // hintSpecs are the inlay hints of /api/hints on 1-based lines start..end: a label ending in ':'
  // names a parameter (padding after it), anything else is a type (padding before it).
  function hintSpecs(list, start, end) {
    const out = [];
    for (const h of list || []) {
      if (h.line + 1 < start || h.line + 1 > end || !h.label) continue;
      const param = /:$/.test(h.label);
      out.push({ lineNumber: h.line + 1, column: h.char + 1, label: h.label, kind: param ? 'parameter' : 'type' });
    }
    return out;
  }

  // formatSteps reads /api/format's answer as steps of Monaco edits, each applying to the text the
  // one before produced: edits (one batch of edits to the request's text) when the answer has them,
  // else gopls's own steps.
  function formatSteps(res) {
    const raw = !res ? [] : Array.isArray(res.edits) ? [res.edits] : Array.isArray(res.steps) ? res.steps : [];
    return raw.filter(s => Array.isArray(s) && s.length).map(step => step.map(e => ({
      range: { startLineNumber: e.range.start.line + 1, startColumn: e.range.start.character + 1, endLineNumber: e.range.end.line + 1, endColumn: e.range.end.character + 1 },
      text: e.newText || '',
    })));
  }

  // ---- diagnostics

  const SEVERITY = { 1: 8, 2: 4, 3: 2, 4: 1 }; // LSP Error, Warning, Information, Hint -> Monaco MarkerSeverity

  // diagMarkers turns gopls's LSP diagnostics into Monaco marker data. code.target and related
  // resources stay strings (a URL, a path); editor.js makes Uris of them.
  function diagMarkers(diags) {
    return (diags || []).filter(d => d && d.range && d.range.start && d.range.end).map(d => {
      const m = {
        severity: SEVERITY[d.severity] || 8, message: String(d.message || ''), source: d.source || 'gopls',
        startLineNumber: d.range.start.line + 1, startColumn: d.range.start.character + 1,
        endLineNumber: d.range.end.line + 1, endColumn: d.range.end.character + 1,
      };
      if (d.code != null && d.code !== '') m.code = d.codeDescription && d.codeDescription.href ? { value: String(d.code), target: d.codeDescription.href } : String(d.code);
      const tags = (d.tags || []).filter(t => t === 1 || t === 2);
      if (tags.length) m.tags = tags;
      const rel = (d.relatedInformation || []).filter(r => r && r.location && r.location.range).map(r => ({
        uri: r.location.uri, message: String(r.message || ''),
        startLineNumber: r.location.range.start.line + 1, startColumn: r.location.range.start.character + 1,
        endLineNumber: r.location.range.end.line + 1, endColumn: r.location.range.end.character + 1,
      }));
      if (rel.length) m.relatedInformation = rel;
      return m;
    });
  }

  // diagApplies tells whether diagnostics gopls published for a file describe what the editor holds:
  // this page's unsaved buffer at that version (client), or the file on disk with that content
  // (hash), or as gopls read it itself (version 0, no hash). Diagnostics gopls computed while it held
  // another page's unsaved buffers (view) may come from those, so the markers shown stay.
  function diagApplies(entry, { dirty, version, hash, client }) {
    if (entry.view && client && entry.view !== client) return false;
    if (dirty) return entry.version > 0 && entry.version === version && (!entry.client || entry.client === client);
    return entry.hash ? entry.hash === hash : !entry.version;
  }

  // diagCounts counts marker data by severity.
  function diagCounts(markers) {
    const c = { errors: 0, warnings: 0, infos: 0, hints: 0 };
    for (const m of markers) c[m.severity === 8 ? 'errors' : m.severity === 4 ? 'warnings' : m.severity === 2 ? 'infos' : 'hints']++;
    return c;
  }

  // ---- reloading a file changed on disk

  // diffLines finds the hunks that turn lines a into lines b, each {a0, a1, b0, b1}: replace
  // a[a0..a1) by b[b0..b1). It trims the common ends, then runs Myers' O(ND) diff; past maxD edits
  // it gives up on precision and returns one hunk.
  function diffLines(a, b, maxD = 1000) {
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let ea = a.length, eb = b.length;
    while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
    if (s === ea && s === eb) return [];
    const N = ea - s, M = eb - s;
    const whole = [{ a0: s, a1: ea, b0: s, b1: eb }];
    if (!N || !M) return whole;
    // V[k] is the furthest x on diagonal k (x - y = k), -1 where no path in the grid reaches it.
    // A step comes down from diagonal k+1 (insert b[y]) or right from k-1 (delete a[x]).
    const max = Math.min(N + M, maxD), off = max + 1;
    const V = new Int32Array(2 * max + 3).fill(-1), trace = [];
    V[off + 1] = 0;
    const step = (get, k) => {
      const r = get(k - 1), dn = get(k + 1);
      const okR = r >= 0 && r + 1 <= N, okD = dn >= 0 && dn - k <= M;
      if (!okR && !okD) return null;
      return okD && (!okR || r < dn) ? { down: true, x: dn } : { down: false, x: r + 1 };
    };
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
      trace.push(V.slice(off - d - 1, off + d + 2));
      for (let k = -d; k <= d; k += 2) {
        const st = step(i => V[off + i], k);
        if (!st) { V[off + k] = -1; continue; }
        let x = st.x, y = x - k;
        while (x < N && y < M && a[s + x] === b[s + y]) { x++; y++; }
        V[off + k] = x;
        if (x >= N && y >= M) { found = d; break; }
      }
    }
    if (found < 0) return whole;
    const edits = [];
    for (let d = found, x = N, y = M; d > 0; d--) {
      const snap = trace[d], k = x - y;
      const st = step(i => snap[i + d + 1], k);
      const pk = st.down ? k + 1 : k - 1, px = st.down ? st.x : st.x - 1;
      edits.push({ ins: st.down, a: px, b: px - pk });
      x = px; y = px - pk;
    }
    edits.reverse();
    const hunks = [];
    let cur = null;
    for (const e of edits) {
      if (!cur || e.a !== cur.a1 || e.b !== cur.b1) hunks.push(cur = { a0: e.a, a1: e.a, b0: e.b, b1: e.b });
      if (e.ins) cur.b1++; else cur.a1++;
    }
    return hunks.map(h => ({ a0: h.a0 + s, a1: h.a1 + s, b0: h.b0 + s, b1: h.b1 + s }));
  }

  // reloadEdits are the Monaco edits (ranges into the old text, applied together) that turn the
  // lines old into the lines next, touching only the hunks diffLines finds, so the caret, folding
  // and decorations elsewhere stay put. eol joins inserted lines.
  function reloadEdits(old, next, eol = '\n') {
    const len = n => old[n - 1].length + 1; // column after the end of 1-based line n
    const out = [];
    for (const h of diffLines(old, next)) {
      const text = next.slice(h.b0, h.b1).join(eol);
      if (h.a1 > h.a0) {
        if (h.b1 > h.b0) out.push({ range: { startLineNumber: h.a0 + 1, startColumn: 1, endLineNumber: h.a1, endColumn: len(h.a1) }, text });
        else if (h.a1 < old.length) out.push({ range: { startLineNumber: h.a0 + 1, startColumn: 1, endLineNumber: h.a1 + 1, endColumn: 1 }, text: '' });
        else if (h.a0 > 0) out.push({ range: { startLineNumber: h.a0, startColumn: len(h.a0), endLineNumber: h.a1, endColumn: len(h.a1) }, text: '' });
        else out.push({ range: { startLineNumber: 1, startColumn: 1, endLineNumber: h.a1, endColumn: len(h.a1) }, text: '' });
      } else if (h.a0 < old.length) out.push({ range: { startLineNumber: h.a0 + 1, startColumn: 1, endLineNumber: h.a0 + 1, endColumn: 1 }, text: text + eol });
      else out.push({ range: { startLineNumber: old.length, startColumn: len(old.length), endLineNumber: old.length, endColumn: len(old.length) }, text: eol + text });
    }
    return out;
  }

  // splitLines splits text the way a Monaco model does: at \r\n, \n and lone \r.
  const splitLines = text => String(text).split(/\r\n|\r|\n/);

  // eolOf is the line break a model of text uses: CRLF when most breaks are, else LF.
  function eolOf(text) {
    const all = (String(text).match(/\r\n|\r|\n/g) || []).length, crlf = (String(text).match(/\r\n/g) || []).length;
    return all && crlf > all / 2 ? '\r\n' : '\n';
  }

  // ---- decorations

  // changeAt is the change whose gutter marker is on the line: an added or changed run covering it,
  // else a deletion drawn there (one above the first line is drawn on it), else null.
  function changeAt(changes, line) {
    return (changes || []).find(c => c.kind !== 'del' && line >= c.start && line <= c.end) ||
      (changes || []).find(c => c.kind === 'del' && Math.max(c.start, 0) === line) || null;
  }

  // changeSpecs are the gutter bars of a changed file (an /api/changes entry): one per run, 0-based
  // lines clipped to the model, reviewed (ok) when its key is in reviewed. A deletion marks the line
  // above it, unless an added or changed run already covers that line.
  function changeSpecs(file, reviewed, lineCount) {
    if (!file || !Array.isArray(file.changes)) return [];
    const last = Math.max(1, lineCount) - 1, covered = new Set(), out = [];
    for (const c of file.changes) if (c.kind !== 'del') for (let i = Math.max(0, c.start); i <= Math.min(c.end, last); i++) covered.add(i);
    for (const c of file.changes) {
      const ok = !!(reviewed && reviewed.has(file.rel + '\n' + c.id));
      if (c.kind === 'del') {
        const line = clamp(c.start, 0, last);
        if (!covered.has(line)) out.push({ start: line, end: line, kind: 'del', top: c.start < 0, ok, id: c.id });
        continue;
      }
      const a = clamp(c.start, 0, last);
      out.push({ start: a, end: clamp(c.end, a, last), kind: c.kind === 'add' ? 'add' : 'mod', top: false, ok, id: c.id });
    }
    return out;
  }

  // mergeRanges sorts 0-based inclusive line ranges and joins the ones that touch or overlap.
  function mergeRanges(rs) {
    const out = [];
    for (const r of [...(rs || [])].sort((x, y) => x[0] - y[0])) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]); else out.push([r[0], r[1]]);
    }
    return out;
  }

  // markSpecs are the highlighted lines of marks (0-based inclusive ranges), clipped to the model.
  function markSpecs(ranges, lineCount) {
    const out = [], last = Math.max(1, lineCount) - 1;
    for (const [a, b] of ranges || []) {
      const s = clamp(Math.min(a, b), 0, last), e = clamp(Math.max(a, b), 0, last);
      for (let i = s; i <= e; i++) out.push({ line: i, first: i === s, last: i === e });
    }
    return out;
  }

  // markClick is a click on line l's number, GitHub style: a click marks the line (again: clears it),
  // Shift+Click extends from the anchor, Ctrl/Cmd+Click adds the line to the marks.
  function markClick(state, l, { shift = false, add = false } = {}) {
    const marks = state && state.marks, anchor = state && state.anchor;
    if (shift && anchor != null) return { marks: [[Math.min(anchor, l), Math.max(anchor, l)]], anchor };
    if (add && marks && marks.length) return { marks: mergeRanges([...marks, [l, l]]), anchor: l };
    const same = marks && marks.length === 1 && marks[0][0] === l && marks[0][1] === l;
    return { marks: same ? null : [[l, l]], anchor: l };
  }

  // tourSpecs are the walkthrough badges of a file: one per line a step starts on, labelled with the
  // step numbers (1-based, comma separated), "other" unless it holds the current step.
  function tourSpecs(steps, path, current) {
    const byLine = new Map();
    (steps || []).forEach((st, i) => {
      if (!st || st.path !== path || !st.ranges || !st.ranges.length) return;
      const l = st.ranges[0][0];
      byLine.set(l, [...(byLine.get(l) || []), i]);
    });
    return [...byLine].sort((x, y) => x[0] - y[0]).map(([line, idx]) => ({
      line, label: idx.map(i => i + 1).join(','), other: !idx.includes(current),
      titles: idx.map(i => `Step ${i + 1}${steps[i].title ? ': ' + steps[i].title : ''}`),
    }));
  }

  // badgeClass is the CSS class that puts a badge label into the glyph margin (decorations carry
  // classes, not text, so each label gets one generated rule).
  const badgeClass = label => 'cb-step-n' + String(label).replace(/[^0-9]/g, '-');

  // ANCHOR_REACH is how far from its line a comment marker looks for its text, unless it says: as far
  // as a review comment follows its text (reviews.go's reviewReach).
  const ANCHOR_REACH = 40;

  // anchorLine is the 0-based line a comment marker about the text anchor (its lines, the last on the
  // marker's line) shows on in lines, its file's text now: at line when anchor ends there, else at the
  // nearest place within reach lines that holds it, exactly and then but for the white space around
  // each line, as a review comment follows its text; -1 when it is nowhere near.
  function anchorLine(lines, line, anchor, reach = ANCHOR_REACH) {
    const want = Array.isArray(anchor) ? anchor : [], n = want.length, start = line - n + 1;
    if (!n) return -1;
    const holds = (s, trim) => s >= 0 && s + n <= lines.length && want.every((w, k) => lines[s + k] === w || (trim && String(lines[s + k]).trim() === String(w).trim()));
    for (const trim of [false, true]) {
      for (let d = 0; d <= reach; d++) {
        if (holds(start + d, trim)) return start + d + n - 1;
        if (d && holds(start - d, trim)) return start - d + n - 1;
      }
    }
    return -1;
  }

  // markerLine is the 0-based line a comment marker ({line, anchor, reach, id}, as CB.decor.comments
  // takes it) shows on in its file's lines: where it shows now while its line and text are as when it
  // was drawn (kept, by id: {line, anchor, at}), as edits since moved it; else where its text is near
  // its line (anchorLine); else, its line and text still the same, where it showed last as an editor
  // left the file (last, by id, alike); else its line.
  function markerLine(m, { lines = [], kept = new Map(), last = new Map() } = {}) {
    const same = k => !!k && k.line === m.line && JSON.stringify(k.anchor || []) === JSON.stringify(m.anchor || []);
    const k = m.id ? kept.get(m.id) : null, l = m.id ? last.get(m.id) : null;
    if (same(k)) return k.at;
    const found = m.anchor && m.anchor.length ? anchorLine(lines, m.line, m.anchor, m.reach) : -1;
    if (found >= 0) return found;
    return same(l) ? l.at : m.line;
  }

  // ---- scrolling, zoom, timing

  // revealTop is the scroll top that shows 0-based lines a..b centered, or a near the top when they
  // are taller than the view; top(n) is the pixel top of 0-based line n, sticky the sticky header.
  function revealTop(a, b, { top, lineHeight, height, sticky = 0 }) {
    const h = (b - a + 1) * lineHeight;
    return Math.max(0, h + sticky < height ? top(a) - (height - h) / 2 : top(a) - sticky - lineHeight);
  }

  // wheelZoom adds a Ctrl/Cmd+wheel delta: a mouse notch is one step, small trackpad deltas add up
  // to one. It returns the new accumulator and the step (+1 bigger, -1 smaller, 0 none yet).
  function wheelZoom(acc, deltaY, deltaMode) {
    const dy = clamp(deltaMode === 1 ? deltaY * 40 : deltaY, -100, 100);
    const sum = Math.abs(dy) >= 50 ? dy : acc + dy;
    if (Math.abs(sum) < 25) return { acc: sum, step: 0 };
    return { acc: 0, step: sum < 0 ? 1 : -1 };
  }

  // syncDelay is how long typing pauses before an unsaved buffer goes to gopls: longer for big files.
  const syncDelay = length => Math.min(1000, 150 + Math.floor(Math.max(0, length - 100000) / 100000) * 50);

  // pickEvictions chooses which idle models to drop, oldest first, so at most max stay: items are
  // {key, used} (a timestamp or counter).
  function pickEvictions(items, max) {
    if (items.length <= max) return [];
    return [...items].sort((x, y) => x.used - y.used).slice(0, items.length - max).map(i => i.key);
  }

  // ---- drafts: unsaved buffers kept on the server, so a crash or a reload loses no edits

  const DRAFT_PAUSE = 1000; // ms typing pauses before the draft is written
  const DRAFT_WAIT = 5000;  // ms at most between an edit and the draft holding it, however long typing goes on

  // draftDelay is how long a draft write waits at now: until typing pauses, but no longer than
  // DRAFT_WAIT after since, the first edit the server's draft lacks.
  const draftDelay = (since, now) => clamp(since + DRAFT_WAIT - now, 0, DRAFT_PAUSE);

  // draftBase is what a file's edits are based on, as a save names it: the hash the file was loaded
  // or saved with, the disk's once Keep Mine answered a conflict, 'new' while the file is gone.
  function draftBase(f) {
    const c = f.conflict;
    if (c && c.kind === 'deleted') return 'new';
    return (c && c.kept && c.hash) || f.hash || 'new';
  }

  // draftRestore decides how a draft ({base, text}) comes back into a model just loaded from disk
  // (GET /api/file's answer, null when the file is gone): 'apply' as unsaved edits while the disk
  // holds what they were made on, 'conflict' when it changed since, 'deleted' when it is gone,
  // 'same' when it holds the draft's text already (nothing to restore), 'skip' when it is no text.
  function draftRestore(draft, disk) {
    if (!disk) return 'deleted';
    if (disk.binary || typeof disk.content !== 'string') return 'skip';
    const bare = s => String(s).replace(/^\uFEFF/, '');
    if (bare(draft.text) === bare(disk.content)) return 'same';
    return draft.base === disk.hash ? 'apply' : 'conflict';
  }

  // draftRecheck is what a page back in the foreground does about a file with unsaved edits, given
  // the draft the server holds now (or none) and the client whose draft the page wrote or restored:
  // 'ok' while it is that one, else 'write'. Another page's draft is never put over this page's
  // unsaved edits; the last writer wins.
  const draftRecheck = (server, client) => (server && server.client === client ? 'ok' : 'write');

  // keepaliveBatch picks the drafts a page going away still sends: keepalive request bodies hold
  // budget bytes in all. items are {key, bytes} in order; it returns the keys that fit.
  function keepaliveBatch(items, budget) {
    const out = [];
    for (const it of items) if (it.bytes <= budget) { out.push(it.key); budget -= it.bytes; }
    return out;
  }

  // caretTarget is what C comments on with nothing selected: the caret's line when it is inside the
  // change's lines on the caret's side, else the whole change (whole: {side, start, end}, reviewutil's
  // changeTarget; line 0 for a caret on the side that lacks the change).
  function caretTarget(whole, side, line) {
    if (!whole) return null;
    return line && whole.side === side && line >= whole.start && line <= whole.end ? { side, start: line, end: line } : whole;
  }

  // revealDelta is how far to scroll (px, down positive) so a box is whole inside a view, both
  // {top, bottom}: its bottom first, never pushing its top out; 0 when it shows already. A box taller
  // than the view keeps its top in.
  function revealDelta(box, view, pad = 8) {
    const below = box.bottom + pad - view.bottom, above = box.top - pad - view.top;
    if (below > 0) return Math.max(0, Math.min(below, above));
    return above < 0 ? above : 0;
  }

  return {
    caretTarget, revealDelta,
    IMAGE_EXT, isImage, sizeText, binaryView, rawURL,
    languageFor, colorLanguage, goplsFile, themeRules, THEME_COLORS, MATERIAL, materialRules, MATERIAL_COLORS, monacoThemes, CHANGE_RULER,
    SEM_TYPES, SEM_MODS, remapTokens, tokensFit, symbolTree, locRange, hintSpecs, formatSteps,
    diagMarkers, diagApplies, diagCounts, diffLines, reloadEdits, splitLines, eolOf, changeAt, changeSpecs, mergeRanges, markSpecs, markClick, tourSpecs,
    badgeClass, ANCHOR_REACH, anchorLine, markerLine, revealTop, wheelZoom, syncDelay, pickEvictions, draftDelay, draftBase, draftRestore, draftRecheck, keepaliveBatch,
  };
})();

if (typeof module !== 'undefined') module.exports = editorutil;
