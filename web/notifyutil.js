'use strict';
// notifyutil.js: the pure part of CB.notify (notify.js). The bar shows the records of the activity
// store (design/activity/CONTRACT.md) that still count: each hold held, each undo inside its until,
// and this tab's own passing pills. No DOM, so the node tests load it; the browser sees it as the
// global notifyutil.

const notifyutil = (() => {
  // What a kind lives for, the same for every call site: a call site never picks a duration.
  const LIFE = { hold: 5000, undo: 5000, result: 5000, end: 5000, say: 2500, fail: 0, said: 1500 };
  const BAR_MAX = 3; // pills shown at once; the rest are "N more", which opens the bell
  const PAUSE_CAP = 30000; // ms of pause in all per hold

  // counting: a record that shows on the bar in every tab while it counts
  const counting = (r, now) => !!r && ((r.kind === 'hold' && r.state === 'held')
    || (r.kind === 'undo' && r.state === 'done' && !!(r.can && r.can.undo) && (r.until || 0) > now));

  // leftOf is the ms a counting record has left: a paused hold keeps hold.left, the rest until - now
  function leftOf(r, now) {
    if (r.kind === 'hold' && r.hold && r.hold.paused) return Math.max(0, r.hold.left || 0);
    return Math.max(0, (r.until || 0) - now);
  }

  // ring is the countdown's look: the part of the ring left (1 full, 0 empty) and its second
  function ring(r, now) {
    const left = leftOf(r, now), total = LIFE[r.kind] || LIFE.hold;
    return { left: Math.max(0, Math.min(1, left / total)), secs: Math.max(0, Math.ceil(left / 1000)), paused: !!(r.hold && r.hold.paused) };
  }

  // bar is what the bar shows: the counting records (newest first, as CB.activity.all() answers) and
  // this tab's pills (oldest first), oldest first, the newest BAR_MAX of them and how many more;
  // nothing while the bell's list is open (its Pending rows are the Undo there)
  function bar({ records = [], pills = [], now = 0, bellOpen = false } = {}) {
    if (bellOpen) return { shown: [], more: 0 };
    const all = [...records.slice().reverse().filter(r => counting(r, now)).map(r => ({ id: r.id, kind: r.kind, record: r, at: r.at || 0 })),
      ...pills.map(p => ({ id: p.id, kind: p.kind, pill: p, at: p.at || 0 }))];
    const ids = new Set(), list = [];
    for (const x of all.sort((a, b) => a.at - b.at)) if (!ids.has(x.id)) { ids.add(x.id); list.push(x); }
    return { shown: list.slice(-BAR_MAX), more: Math.max(0, list.length - BAR_MAX) };
  }

  // newestUndoable is what ⌘Z takes back: the newest hold held or undo inside its until, the tab's
  // own Undo pills (a view setting) among them
  function newestUndoable({ records = [], pills = [], now = 0 } = {}) {
    const all = [...records.filter(r => counting(r, now)).map(r => ({ id: r.id, at: r.at || 0, record: r })),
      ...pills.filter(p => p.kind === 'undo' && typeof p.undo === 'function' && (p.until || 0) > now).map(p => ({ id: p.id, at: p.at || 0, pill: p }))];
    return all.sort((a, b) => b.at - a.at)[0] || null;
  }

  // pillFor is the pill a record that ended gets in a tab, or null: none for one watched (seen), done
  // by Workbench itself (auto), taken back (undone), standing for an ask, or poured into a job
  function pillFor(r) {
    if (!r || r.seen || r.auto || r.ask || r.state === 'undone' || (r.hold && (r.hold.into || r.hold.keep === false))) return null;
    if (r.state === 'failed') return { kind: 'fail', id: 'end-' + r.id, record: r, text: r.text, also: r.also || '', key: r.key || '', go: r.go && r.go.label ? r.go : null, action: r.can && r.can.retry ? (r.kind === 'hold' ? 'Send again' : 'Retry') : '' };
    if (r.state === 'done' || r.state === 'stopped') return { kind: 'end', id: 'end-' + r.id, record: r, text: r.text, also: r.also || '', key: r.key || '', action: r.go && r.go.label ? r.go.label : '' };
    return null;
  }

  // noteOnly is a failure that can neither run again nor go anywhere (a note such as "Could not
  // copy…"): the bell lists it ready for you, not pinned in Failed (bellutil.pinned, the same rule
  // turned round), so its pill's ✕ is the owner reading it, and it is seen
  const noteOnly = r => !!r && r.state === 'failed' && !(r.can && r.can.retry) && !(r.go && (r.go.label || r.go.view));

  // typing says whether ⌘Z belongs to where the keys go: an editor, a field or a terminal
  function typing(el) {
    if (!el || !el.closest) return false;
    if (el.closest('.monaco-editor, .xterm, [data-term], .term-host')) return true;
    const t = (el.tagName || '').toLowerCase();
    if (t === 'textarea' || t === 'select' || el.isContentEditable) return true;
    if (t !== 'input') return false;
    return !/^(button|checkbox|radio|range|color|file|submit|reset|image)$/i.test(el.type || 'text');
  }

  // keyLead is the key a pill leads with: none when its words name it already, whole (PROJ-1 is
  // not named by "PROJ-12")
  const keyLead = (key, text) => {
    if (!key) return '';
    const named = new RegExp(`(^|[^\\w-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
    return named.test(String(text == null ? '' : text)) ? '' : key;
  };

  // spoken is what a screen reader hears once as a pill comes: the key, the words, and for a timed
  // one how long and the key that undoes it
  function spoken({ kind, key = '', text = '', secs = 0, undoKey = 'Command Z' }) {
    const lead = (keyLead(key, text) ? key + ': ' : '') + text;
    if ((kind === 'hold' || kind === 'undo') && secs) return `${lead}, in ${secs} seconds. Undo: ${undoKey}`;
    if (kind === 'hold' || kind === 'undo') return `${lead}. Undo: ${undoKey}`;
    return lead;
  }

  // failed says whether words handed to toast() say something did not work (a caller passing an
  // error's message): those are a fail, which stays, not a passing word
  const FAILED = /^(Cannot |Can't |Could not |Couldn't |Failed |Invalid |Error)| failed\b/;
  const failed = text => FAILED.test(String(text == null ? '' : text));

  // pauseLeft is the ms of pause a hold still has, of PAUSE_CAP in all
  const pauseLeft = used => Math.max(0, PAUSE_CAP - (used || 0));

  return { LIFE, BAR_MAX, PAUSE_CAP, counting, leftOf, ring, bar, newestUndoable, pillFor, noteOnly, keyLead, typing, spoken, failed, pauseLeft };
})();

if (typeof module !== 'undefined') module.exports = notifyutil;
