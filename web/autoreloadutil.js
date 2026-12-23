'use strict';
// autoreloadutil.js: the pure half of autoreload.js, which reloads a page left open across a deploy.
// Every answer of the server tells its build (X-WB-Build; server.BuildID); a page that sees another
// than the one it booted with runs stale code, and reloads itself once it is quiet: nothing open,
// held or typed that a reload would lose or cut short. No prompt, no toast: the boot puts the user
// back where they were.
const autoreloadutil = (() => {
  const HEADER = 'X-WB-Build';
  const TIMING = 'wb-build';      // Server-Timing's entry with the build the page booted with
  const QUIET_MS = 2000;          // since the last key, pointer or wheel: the drafts' own delays are shorter
  const CHECK_MS = 1000;          // how often a stale page looks for its quiet moment
  const TRIED = 'cb.autoreload.for'; // sessionStorage: the build this tab last reloaded for
  const FOCUS = 'cb.autoreload.focus'; // sessionStorage: what had the focus as the page reloaded
  const RESTORE_MS = 10000;       // after the boot, how long the focus waits for its place to come back
  const SETTLE_MS = 2000;         // once back, how long the boot's own focus calls are kept off it

  // bootOf is the build a page booted with, from its navigation entry's Server-Timing; '' when the
  // server did not tell it (a page not served by Workbench, a browser without serverTiming).
  function bootOf(nav) {
    const t = ((nav && nav.serverTiming) || []).find(e => e && e.name === TIMING);
    return (t && t.description) || '';
  }

  // BLOCKS words what keeps a stale page from reloading, in the order blockers tells them.
  const BLOCKS = {
    dialog: 'a dialog or a menu is open',
    held: 'a pointer is held or something is dragged',
    field: 'the text field with the focus holds text not sent',
    unsent: 'a text field holds text not sent',
    unsaved: 'a file has edits its draft does not hold yet',
    input: 'the last key, pointer or wheel was too recent',
  };

  // blockers are why a page is not quiet now, [] when it is: s is what autoreload.js read of it,
  // {dialog, held, field, unsent, unsaved (booleans), sinceInput (ms)}.
  function blockers(s) {
    const out = [];
    for (const k of ['dialog', 'held', 'field', 'unsent', 'unsaved']) if (s[k]) out.push(k);
    if (!(s.sinceInput >= QUIET_MS)) out.push('input');
    return out;
  }

  // seen is a page's state once an answer told build id: {boot, target}. The first id a page sees
  // is its boot when its load did not tell one; an id other than the boot is the target to reload
  // for; the boot's own id clears the target (a deploy rolled back).
  function seen(st, id) {
    if (!id) return st;
    if (!st.boot) return { boot: id, target: '' };
    if (id === st.boot) return { boot: st.boot, target: '' };
    return { boot: st.boot, target: id };
  }

  // reload says whether a page reloads now: stale, quiet, and not reloaded for the same build
  // already (tried), which would loop on a page the reload did not renew.
  const reload = (st, why, tried) => !!st.target && st.target !== st.boot && !why.length && tried !== st.target;

  // STABLE are the data attributes that name an element across a reload (a rail avatar's path, a
  // tab's name), and KNOWN the classes of the one such element of their kind (the Agent composer)
  const STABLE = ['path', 'rail', 'tab', 'view', 'name', 'key', 'p', 'id'];
  const KNOWN = ['ag-input'];
  const quote = v => `"${String(v).replace(/["\\]/g, '\\$&')}"`;

  // selectorOf finds an element again after a reload, from {tag, id, cls, data, scope (the id of its
  // nearest ancestor with one)}: by its id, a known class, else its stable data attributes inside its
  // scope; '' for one nothing names
  function selectorOf({ tag = '', id = '', cls = [], data = {}, scope = '' }) {
    if (id) return '#' + id;
    const known = KNOWN.find(c => cls.includes(c));
    if (known) return '.' + known;
    const keys = STABLE.filter(k => data[k] != null && data[k] !== '');
    if (!keys.length) return '';
    const attrs = keys.map(k => `[data-${k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}=${quote(data[k])}]`).join('');
    return `${scope ? '#' + scope + ' ' : ''}${tag.toLowerCase()}${attrs}`;
  }

  return { HEADER, TIMING, QUIET_MS, CHECK_MS, TRIED, FOCUS, RESTORE_MS, SETTLE_MS, BLOCKS, bootOf, blockers, seen, reload, selectorOf };
})();

if (typeof module !== 'undefined') module.exports = autoreloadutil;
