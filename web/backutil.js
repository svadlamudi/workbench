// backutil is the pure part of the way back from a top view to the workspace it was opened over
// (shell.js), and back again: the name it goes by and which keys take it.
const backutil = (() => {
  // backLabel names the workspace to return to: its ticket key, else its name, else its folder.
  function backLabel(item, path) {
    const name = item && (item.key || item.name);
    return String(name || String(path || '').replace(/\/+$/, '').split('/').pop() || 'the workspace');
  }

  // backTarget says where the way back leads from what shows now: from a top view to the workspace
  // left for it, from a workspace to the top view it was opened from (unless that workspace is the
  // one the view was opened over, which is a plain return), else nowhere.
  // A workspace an action in another one opened (origin {from, to}: a group split off a stack lands in
  // its new workspace) leads back to that one, before any view.
  function backTarget({ tab = '', workspace = '', left = '', from = null, origin = null } = {}) {
    if (tab) return left ? { kind: 'workspace', path: left } : null;
    if (workspace && origin && origin.to === workspace && origin.from && origin.from !== workspace) return { kind: 'workspace', path: origin.from, opened: true };
    if (!workspace || !from || !from.id || workspace === from.left) return null;
    return { kind: 'view', id: from.id };
  }

  // lastWorkspace is the workspace a page that loads on a top view leads back to: the first of the
  // ones shown, most recent first (recent), that is still open (open: their paths); '' when none is.
  function lastWorkspace(recent, open) {
    const live = new Set(open || []);
    return (recent || []).find(id => live.has(id)) || '';
  }

  // viewAfterReturn is what a view remembers once a workspace opened from it returned to it: the
  // workspace just left is where Back leads now (the one the rail marks), not the one the view was
  // first opened over; byReturn tells a later opening of that workspace from the view still offers
  // the way back to the view.
  function viewAfterReturn(from, justLeft) {
    return justLeft ? { left: justLeft, byReturn: true } : { left: (from && from.left) || '', byReturn: false };
  }

  // popAction says what the browser's Back or Forward does on landing at a history entry (state)
  // while target is where the way back leads: 'back' takes the way back; 'skip' steps over the
  // workspace's own entry, reached from the files opened after it, so that one press leaves the last
  // place in the workspace for the view; '' leaves it to the editor's own history.
  function popAction(target, state) {
    if (!target || target.opened) return '';
    const st = state || {};
    if (target.kind === 'view' && st.from) return 'skip';
    return !!st.view === (target.kind === 'view') ? 'back' : '';
  }

  // historyStep is how the browser's history follows a toggle the Back button or ⌘[ made (to: 'view'
  // or 'workspace'; state: the entry it stands on): 'from' or 'view' names the entry to push (a
  // workspace reached from a view's entry, a view reached from a workspace's), 'back' steps onto the
  // view's own entry, which lies just under the workspace opened from it, and '' leaves it be.
  function historyStep(to, state) {
    const st = state || {};
    if (to === 'workspace') return st.view ? 'from' : '';
    if (to === 'view') return st.from ? 'back' : st.view ? '' : 'view';
    return '';
  }

  // scrollPath names an element by its place under root (or its nearest id), so that a view drawn
  // again finds the element that stands where a scrolled one stood.
  function scrollPath(el, root) {
    const parts = [];
    for (let n = el; n && n !== root && n.parentElement; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + n.id.replace(/([^\w-])/g, '\\$1')); return parts.join(' > '); }
      parts.unshift(`${n.localName}:nth-child(${[...n.parentElement.children].indexOf(n) + 1})`);
    }
    return parts.length ? ':scope > ' + parts.join(' > ') : '';
  }

  // backKey reports whether a key press goes back: ⌘[ (Ctrl+[) anywhere but under an open dialog or
  // menu ('bracket'); Esc on a top view ('escape') once nothing took it first: not in a field, under
  // a dialog or menu, or while the view closes something of its own with it. In a workspace Esc
  // closes what is open and leaves you where you are.
  function backKey(e, { overlay = false, inField = false, view = false } = {}) {
    if (!e || overlay || e.defaultPrevented) return '';
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.code === 'BracketLeft' || e.key === '[')) return 'bracket';
    if (e.key === 'Escape' && view && !inField && !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return 'escape';
    return '';
  }

  return { backLabel, backKey, backTarget, lastWorkspace, viewAfterReturn, popAction, historyStep, scrollPath };
})();

if (typeof module !== 'undefined') module.exports = backutil;
