'use strict';
// findutil.js: the pure parts of the Find pane (findinfiles.js): a result line cut around its match
// so the match shows at any width (cutAround, lineHTML), the meta line's words (meta), which options
// are not the default and so keep the options line open (nonDefault), the scopes as filter chips
// (scopeChips), the likely causes of a search that found nothing, each one a click that undoes it
// (causes), and what a failed search says (failure). No DOM, so the node tests load it; the browser
// sees the global findutil.

const findutil = (() => {
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DEFAULTS = { case: false, word: false, regex: false, mask: '', scope: 'project' };
  const LEAD = 12; // characters kept before a match that would otherwise fall off the line

  const merged = ranges => (Array.isArray(ranges) ? ranges : []).filter(r => Array.isArray(r) && r[1] > r[0]).map(([s, e]) => [s, e]).sort((a, b) => a[0] - b[0])
    .reduce((out, r) => { const last = out[out.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push(r); return out; }, []);

  // cutAround fits a result line into room characters: its indentation goes, and when its first match
  // would end past the room the line starts LEAD characters before the match (fewer when the match is
  // long), under a leading "…". It answers {text, ranges, cut}: the text to show, the matches in it,
  // and whether the start was cut. The tail is the row's own ellipsis.
  function cutAround(text, ranges, room = 80) {
    let t = str(text).replace(/\t/g, ' ');
    const lead = t.length - t.trimStart().length;
    t = t.slice(lead).trimEnd();
    let rs = merged(ranges).map(([s, e]) => [s - lead, e - lead]).filter(([, e]) => e > 0).map(([s, e]) => [Math.max(0, s), Math.min(e, t.length)]).filter(([s, e]) => e > s);
    const cols = Math.max(8, Math.floor(+room) || 0), first = rs[0];
    if (!first || first[1] <= cols) return { text: t, ranges: rs, cut: false };
    const len = first[1] - first[0], before = Math.max(1, Math.min(LEAD, cols - 1 - len));
    const start = Math.max(0, first[0] - before);
    if (!start) return { text: t, ranges: rs, cut: false };
    rs = rs.map(([s, e]) => [s - start + 1, e - start + 1]).filter(([, e]) => e > 1).map(([s, e]) => [Math.max(1, s), e]);
    return { text: '…' + t.slice(start), ranges: rs, cut: true };
  }

  // lineHTML is a result line's text as HTML, cut around its match, the matches in <mark>.
  function lineHTML(text, ranges, room = 80, max = 400) {
    const c = cutAround(text, ranges, room), t = c.text.slice(0, max);
    let html = '', at = 0;
    for (const [s, e] of c.ranges) { if (s >= t.length) break; html += esc(t.slice(at, s)) + '<mark>' + esc(t.slice(s, Math.min(e, t.length))) + '</mark>'; at = Math.min(e, t.length); }
    return html + esc(t.slice(at));
  }

  // room is how many characters of the code font fit in a line width px wide, after its gutter.
  const room = (width, { gutter = 64, char = 6.62 } = {}) => Math.max(8, Math.floor((Math.max(0, +width || 0) - gutter) / char));

  // meta is the line above the results: the count at the left ("100 matches in 16 files", "100+ …"
  // when the search stopped at its cap), the time at the right, and a note for a capped or timed-out
  // search.
  function meta({ hits = 0, files = 0, ms = null, truncated = false, timedOut = false, busy = false, query = '' } = {}) {
    if (busy) return { left: 'Searching…', right: '', note: '' };
    if (!query) return { left: '', right: '', note: '' };
    const left = hits ? `${hits}${truncated ? '+' : ''} match${hits === 1 && !truncated ? '' : 'es'} in ${files} file${files === 1 ? '' : 's'}` : 'No matches';
    const right = [timedOut ? 'timed out' : truncated ? 'capped' : '', ms != null ? `${ms} ms` : ''].filter(Boolean).join(' · ');
    const note = timedOut ? 'The search ran out of time: these are the matches found so far. A mask or a folder narrows it.' : truncated ? 'The search stopped at its cap: these are the first matches. A mask or a folder narrows it.' : '';
    return { left, right, note };
  }

  // nonDefault names the options of the options line that are not the default: they keep it open.
  function nonDefault(opts) {
    const o = { ...DEFAULTS, ...(opts || {}) }, out = [];
    if (str(o.mask).trim()) out.push('mask');
    if (o.scope !== 'project') out.push('scope');
    return out;
  }
  const optionsShown = (opts, pressed) => !!pressed || nonDefault(opts).length > 0;

  // scopeChips are the scopes as filter chips: Project always, the active file's repository and
  // folder when the pane has them (base), the picked one pressed.
  function scopeChips(opts, base) {
    const b = base || {}, scope = (opts && opts.scope) || 'project';
    const on = (scope === 'repo' && b.repo) || (scope === 'dir' && b.dir) ? scope : 'project';
    return [{ id: 'project', label: 'Project', tip: 'Every file of the project', on: on === 'project' },
      { id: 'repo', label: 'Repository', tip: b.repo ? `Only ${b.repo}/, the repository of the file in the editor` : 'The repository of the file in the editor: none is open', on: on === 'repo', disabled: !b.repo },
      { id: 'dir', label: 'Folder', tip: b.dir ? `Only ${b.dir}/, the folder of the file in the editor` : 'The folder of the file in the editor: none is open', on: on === 'dir', disabled: !b.dir }];
  }

  // causes are the likely reasons a search found nothing, at most three, the likeliest first: each
  // {id, why, fix} is a line that says why and what a click on it does.
  function causes(opts, base) {
    const o = { ...DEFAULTS, ...(opts || {}) }, b = base || {}, mask = str(o.mask).trim(), out = [];
    if (o.regex) out.push({ id: 'regex', why: 'Regex is on', fix: 'turn it off' });
    const dir = o.scope === 'dir' ? b.dir : o.scope === 'repo' ? b.repo : '';
    if (dir) out.push({ id: 'scope', why: `Only ${dir}/`, fix: 'search the project' });
    if (mask) out.push({ id: 'mask', why: /!\S*test/i.test(mask) ? 'The mask leaves out tests' : `The mask is ${mask}`, fix: 'clear it' });
    if (o.case) out.push({ id: 'case', why: 'Match case is on', fix: 'turn it off' });
    if (o.word) out.push({ id: 'word', why: 'Whole words only', fix: 'turn it off' });
    return out.slice(0, 3);
  }

  // fixed is opts after the click on a cause.
  function fixed(opts, id) {
    const o = { ...opts };
    if (id === 'regex' || id === 'case' || id === 'word') o[id] = false;
    else if (id === 'scope') o.scope = 'project';
    else if (id === 'mask') o.mask = '';
    return o;
  }

  // failure is what a search that could not run says: in words, the cause apart, and the one fix.
  function failure(message, opts) {
    const why = str(message).trim(), regex = !!(opts && opts.regex);
    return regex ? { title: 'The regular expression does not parse', why, fix: { id: 'regex', label: 'Turn regex off' } } : { title: 'The search could not run', why, fix: { id: 'again', label: 'Try again' } };
  }

  // fileCount is a file row's count: its matches (a line may hold several).
  const fileCount = items => (Array.isArray(items) ? items : []).reduce((n, it) => n + Math.max(1, ((it.m || it).ranges || []).length), 0);

  // summaryLine is the pane's collapsed line (pa-scale, D43): "100 matches", "100+ matches" when the
  // search was cut short, "No matches", '' with no query.
  function summaryLine({ hits = 0, truncated = false, timedOut = false, query = '' } = {}) {
    if (!query) return '';
    const n = Math.max(0, +hits || 0);
    return n ? `${n.toLocaleString()}${truncated || timedOut ? '+' : ''} match${n === 1 ? '' : 'es'}` : 'No matches';
  }

  // stepLine words the hit stepper at the meta line's right: "hit 3 of 100", the picked line's first
  // hit among all of them (perLine: the hits on each result line, in order; sel: the picked line);
  // "100+" when the search was cut short; '' with no hits.
  function stepLine(perLine, sel, { more = false } = {}) {
    const ns = (Array.isArray(perLine) ? perLine : []).map(n => Math.max(1, +n || 0)), total = ns.reduce((a, n) => a + n, 0);
    if (!total) return '';
    const at = Math.max(0, Math.min(ns.length - 1, +sel || 0));
    return `hit ${(ns.slice(0, at).reduce((a, n) => a + n, 0) + 1).toLocaleString()} of ${total.toLocaleString()}${more ? '+' : ''}`;
  }

  return { DEFAULTS, esc, cutAround, lineHTML, room, meta, nonDefault, optionsShown, scopeChips, causes, fixed, failure, fileCount, summaryLine, stepLine };
})();

if (typeof module !== 'undefined') module.exports = findutil;
