'use strict';
// wspreview.js: the quick look at a workspace without going to it, as the ⌥Tab switcher shows it
// under the tile picked (wsswitch.js) and any other chooser may: what waits on you or comes next,
// what its agent did last, its changed files and its pull requests with their checks.
// model(item, ctx) reads only what the page already holds (the inventory item, its asks and step,
// the header's activity, the Changes list of the workspace shown, the ticket's PR summary);
// html(model, opts) draws it: the asks once at the left, the files and PRs at the right when there are any. No DOM and no fetch, so the node tests load it; the
// browser sees it as the global wspreview.

const wspreview = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const esc = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const isOpen = a => !!a && (a.state == null || a.state === 'open');
  const FILES = 3, ASKS = 3, PRS = 3;
  const SU = () => (typeof sessutil !== 'undefined' ? sessutil : require('./sessutil.js'));
  const STEP = () => (typeof steputil !== 'undefined' ? steputil : require('./steputil.js'));

  // nextOf is what waits or comes next: {you, title, more}: the first open ask and the titles of
  // the others, else the step's own next, else the chip's words.
  function nextOf(it, chip) {
    const asks = list(it.asks).filter(isOpen), step = it.step || {};
    const you = asks.length > 0 || step.actor === 'you';
    if (asks.length) return { you, title: str(asks[0].title) || STEP().bucketWord('you'), more: asks.slice(1, ASKS).map(a => str(a.title)).filter(Boolean), rest: Math.max(0, asks.length - ASKS) };
    const said = str(step.next) || (chip ? [chip.word, chip.detail].filter(Boolean).join(': ') : '') || str(it.status);
    return { you, title: said, more: [], rest: 0 };
  }

  // linesOf are the agent's last doings, the newest last: [{text, tone}], tone '' | 'cmd' | 'fail'.
  function linesOf(it, activity) {
    const a = activity || {}, out = [];
    const sub = a.subagents || {};
    if (+sub.total > 0) out.push({ text: `${sub.done || 0} of ${sub.total} subagents done`, tone: '' });
    if (a.writing) out.push({ text: `Edit ${str(a.writing)}`, tone: 'cmd' });
    if (a.lastLine) out.push({ text: str(a.lastLine), tone: '' });
    if (a.dead) {
      if (a.exitReason) out.push({ text: str(a.exitReason), tone: 'fail' });
      out.push({ text: a.exitCode == null || a.exitCode === '' ? 'the agent exited' : `the agent exited ${a.exitCode}`, tone: 'fail' });
    }
    return out;
  }

  // filesOf are the changed files: {n, list: [{name, status}], more}. The names are known only for
  // the workspace whose Changes list the page holds (changes); another one tells its count.
  function filesOf(it, changes, max = FILES) {
    const files = list(changes && changes.files);
    const n = files.length || +it.changed || 0;
    return { n, list: files.slice(0, max).map(f => ({ name: str(f.rel || f.path), status: str(f.status).slice(0, 1).toUpperCase() })), more: Math.max(0, n - Math.min(files.length, max)), named: files.length > 0 };
  }

  const prsOf = pr => list(pr && pr.prs).slice(0, PRS).map(p => ({ ref: `${str(p.repo)}${p.number ? '#' + p.number : ''}`, state: str(p.state), ci: str(p.ci) }));

  const SESSION_ASKS = new Set(['waiting', 'turn', 'question', 'poll']);
  const NO_LINES = 'No agent activity yet';

  const AT_PROMPT = 'Waiting for your answer at its prompt';

  // questionOf is what a session waiting at its prompt asks beyond the ask's title, which the chip
  // above says: the ask's detail, else that it waits; '' when none waits. The agent's box says it
  // while the page holds no line of the agent.
  function questionOf(it) {
    const ask = list(it.asks).filter(isOpen).find(a => SESSION_ASKS.has(str(a.kind)));
    return ask ? str(ask.detail) || AT_PROMPT : '';
  }

  // model is what the quick look of item shows. ctx: {chip (chiputil.chipOf), activity (GET
  // /api/sessions/activity's answer, null when not read), changes (the Changes list, only for the
  // workspace shown), pr (dashutil.prSummary), home (homeutil.summary: the Home tab's own look,
  // the bar's numbers, words and order)}. The asks are said once: by the sessions that ask them (rows, D40), else by the open asks
  // when there are several, else by the chip above the look alone (listed tells the chip to be brief).
  function model(item, ctx) {
    const it = item || {}, c = ctx || {};
    if (c.home) {
      const stats = list(c.home.segments).map(x => ({ id: str(x.id), name: str(x.label), tone: str(x.tone), n: +x.n || 0 })).filter(x => x.n > 0 || x.id === 'you');
      return { home: true, stats, line: str(c.home.line), off: str(c.home.off && c.home.off.n ? c.home.off.words : ''), sessions: [], asks: [], lines: [], files: { n: 0, list: [], more: 0, named: false }, prs: [] };
    }
    // the look keeps one height: with pull requests to show, one file is named and the rest counted
    const prs = prsOf(c.pr);
    const rows = list(it.sess && it.sess.rows), open = list(it.asks).filter(isOpen);
    const sessions = rows.length > 1 ? rows : [];
    const asks = !sessions.length && open.length > 1 ? open.slice(0, ASKS + 1).map(a => str(a.title)).filter(Boolean) : [];
    return { home: false, next: nextOf(it, c.chip), lines: linesOf(it, c.activity), question: questionOf(it), sessions, asks, more: Math.max(0, open.length - asks.length), listed: sessions.length > 0 || asks.length > 0,
      files: filesOf(it, c.changes, prs.length ? 1 : FILES), prs: prs.slice(0, 2) };
  }

  const CI_WORD = { green: 'checks pass', red: 'checks failing', running: 'checks running' };

  // html draws the model. At the left the asks, once: the sessions most urgent first, or the open
  // asks, or the agent's last lines (one line when it has none: the question of a session that
  // waits, else NO_LINES). At the right only what is not said yet, the changed files and the pull
  // requests; no column when there are none. Home's look is the workspaces by state.
  // opts: {icon (name, size) => svg}.
  function html(m, { icon = () => '' } = {}) {
    if (!m) return '';
    if (m.home) {
      return `<div class="wp wp-one"><div class="wp-col"><div class="wp-lbl">Workspaces by state</div><div class="wp-stats">`
        + m.stats.map(x => `<div class="wp-stat" data-tone="${esc(x.tone)}"${x.n ? '' : ' data-none'}><b>${x.n}</b><span>${esc(x.name)}</span></div>`).join('') + '</div>'
        + (m.off ? `<div class="wp-off">+ ${esc(m.off)}</div>` : '') + '</div></div>';
    }
    const f = m.files;
    const files = f.n ? `<div><div class="wp-lbl">Changed files · ${f.n}</div>`
      + f.list.map(x => `<div class="wp-f">${icon('diff', 12)}<span class="wp-nm">${esc(x.name)}</span><span class="wp-st">${esc(x.status)}</span></div>`).join('')
      + (!f.named ? `<div class="wp-f wp-dim">${plural(f.n, 'file')} changed against its base</div>` : f.more ? `<div class="wp-f wp-dim">and ${f.more} more</div>` : '')
      + '</div>' : '';
    const prs = m.prs.length ? `<div><div class="wp-lbl">Pull requests · ${m.prs.length}</div>`
      + m.prs.map(p => `<div class="wp-f wp-pr">${icon('pr', 12)}<span class="wp-nm">${esc(p.ref)}</span><span class="wp-dim">${esc(p.state)}</span>${p.ci ? `<span class="wp-ci" data-ci="${esc(p.ci)}">${esc(CI_WORD[p.ci] || p.ci)}</span>` : ''}</div>`).join('') + '</div>' : '';
    const sessions = list(m.sessions), asks = list(m.asks);
    const lines = m.lines.map(l => `<div class="wp-l"${l.tone ? ` data-tone="${l.tone}"` : ''}>${esc(l.text)}</div>`).join('');
    const left = sessions.length ? `<div class="wp-lbl">Sessions · ${sessions.length}</div>${SU().html(sessions, { icon })}`
      : asks.length ? `<div class="wp-lbl">Asks · ${asks.length + m.more}</div><div class="wp-asks">${asks.map(t => `<div class="wp-o"><span class="wp-n"></span><span>${esc(t)}</span></div>`).join('')}${m.more ? `<div class="wp-o wp-dim">and ${m.more} more</div>` : ''}</div>`
        : `<div class="wp-lbl">Agent · last activity</div>` + (lines ? `<div class="wp-term">${lines}</div>` : `<div class="wp-quiet"${m.question ? ' data-you' : ''}>${esc(m.question || NO_LINES)}</div>`);
    const right = files || prs ? `<div class="wp-col">${files}${prs}</div>` : '';
    return `<div class="wp${right ? '' : ' wp-one'}"><div class="wp-col">${left}</div>${right}</div>`;
  }

  return { NO_LINES, model, html, nextOf, questionOf, linesOf, filesOf, prsOf };
})();

if (typeof module !== 'undefined') module.exports = wspreview;
