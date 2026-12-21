'use strict';
// needsutil.js: pure helpers of CB.asks (asks.js) and of Home's open row (home.js): the decisions of
// an ask, the one message a batch of answers goes as (worded as the server's internal/asks
// MessageOf), the asks no longer needed, and the server's asks mapped onto the inventory's
// workspaces. No DOM, so the node tests load it; the browser sees it as the global needsutil.

const needsutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const isOpen = a => !!a && (a.state == null || a.state === 'open');

  // decisionsOf is an ask's decisions: its questions, or itself as one; the recommended option picked.
  function decisionsOf(ask) {
    const a = ask || {};
    const qs = list(a.questions).length ? a.questions : [{ id: '1', text: str(a.title), options: list(a.options) }];
    return qs.map((q, i) => {
      const opts = list(q.options);
      const rec = opts.findIndex(o => o && o.recommended);
      return { i, id: str(q.id) || String(i + 1), text: str(q.text), options: opts, pick: rec < 0 ? 0 : rec };
    });
  }

  // message is the one message answering asks: the user's own words, or the options picked, several
  // as "Decisions: 1) … 2) …"; choices run over every decision of every ask, in order.
  function message(asks, choices, text = '') {
    const own = str(text).trim();
    const as = list(asks);
    if (own) return as.length === 1 && str(as[0].title) ? `Re: ${as[0].title}\n${own}` : own;
    const picks = [];
    let at = 0;
    for (const a of as) {
      for (const d of decisionsOf(a)) {
        const i = at < list(choices).length ? choices[at] : 0;
        at++;
        const o = d.options[i];
        if (o) picks.push([d.text, str(o.label)]);
      }
    }
    if (!picks.length) return '';
    if (picks.length === 1) return `Answer to “${picks[0][0]}”: ${picks[0][1]}`;
    return 'Decisions: ' + picks.map(([q, l], i) => `${i + 1}) ${q}: ${l}`).join(' ');
  }

  const obsolete = asks => list(asks).filter(a => a && a.state === 'obsolete');

  // workspaceOf maps a path the server named (a session's cwd, a workspace) onto the inventory's
  // workspace holding it: the same path, else the deepest one it is under.
  function workspaceOf(path, paths) {
    const p = str(path);
    if (!p) return '';
    let best = '';
    for (const w of list(paths)) if ((p === w || p.startsWith(w + '/')) && w.length > best.length) best = w;
    return best || p;
  }

  // fromServer is the server's asks as the inventory takes them: workspaces mapped, and a transcript
  // ask's session its session id, as the derived ask of the same session names it (so it replaces
  // it), the tmux session kept as tmux.
  function fromServer(asks, paths) {
    return list(asks).filter(Boolean).map(a => {
      const m = /^transcript:([^:]+):/.exec(str(a.id));
      return { ...a, workspace: workspaceOf(a.workspace, paths), tmux: str(a.session), session: m ? m[1] : str(a.session), source: 'asks' };
    });
  }

  return { decisionsOf, message, obsolete, workspaceOf, fromServer, isOpen };
})();

if (typeof module !== 'undefined') module.exports = needsutil;
