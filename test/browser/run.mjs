// run.mjs runs the browser tests in headless Chrome, which has the Range, TreeWalker and layout that
// node's minidom lacks: the comments on documents, the PRs tab's head and Ready for review
// (harness.html and cases.js), the Agent tab's writes to Jira and GitHub (agent.html and
// agentcases.js), the Walkthrough tab following a run another started (walkthrough.html and
// walkcases.js), the Board's header at a laptop's widths and a wide screen's (board.html and
// boardcases.js), the move of a ticket in review to merged with its Clean Up, and the ticket tool's
// writes a board without one leaves out (clean.html and cleancases.js), the Board's Clean up of every
// finished ticket that keeps a workspace (cleanup.html and cleanupcases.js), the Review row of New Ticket
// Session and Start Ticket Session (newsession.html and newsessioncases.js), the whole app's boot on a
// reload of a page left on the Dashboard (boot.html, bootstub.js and bootcases.js), sideways swipes:
// the page taking none past a pane's end, the Board's sections and a Monaco diff still scrolling
// sideways (swipe.html and swipecases.js), the confirmation dialog every question before an action
// asks in (confirm.html and confirmcases.js), the Terminal tab's Close dialog (terminal.html and
// terminalcases.js), the ⌘K palette's keys, from the page, an editor and a terminal, its drilling,
// arguments, its one gesture one run, its live region and its phone width (palette.html and
// palettecases.js), its IDE and places: the editor's actions, the files, a line, the symbols, the
// workspaces and the terminals (paletteide.html and paletteidecases.js), its tickets, Jira, asks and
// hand-offs on the real Board (palettework.html and paletteworkcases.js), and F1 on the real Monaco:
// Monaco's own keys in its list, the Compare dialog keeping F1 (paletteeditor.html and
// paletteeditorcases.js), the Queue view's Park and Resume (queue.html and queuecases.js), the
// Board's Review mode: its lanes, cards, spaces, folds, menu and its bar's search and filters
// (reviewboard.html and reviewboardcases.js), and Reword… of a draft review comment and Reword
// Reviewer Drafts… (reword.html and rewordcases.js), a ticket's space switched between the groups of
// its stack (stacks.html, stackstub.js and stackscases.js) and a reload left on one of the groups
// (stacksboot.html and stacksbootcases.js), and Break Up Changes: where it is offered, its dialog's
// pieces proposed, moved and made (breakup.html, breakupstub.js and breakupcases.js), and the Rounds tab: its rounds, comments and the changes after each (rounds.html, roundsstub.js and roundscases.js), and the workspace overview's Grid and Tree with the workspace groups in the strip (overview.html, overviewstub.js and overviewcases.js), and the Alt+Tab workspace switcher (wsswitch.html on overviewstub.js, and wsswitchcases.js), and the panes each workspace keeps around its editor (panes.html on overviewstub.js, and panescases.js), and the Changes view's Comments chip (comments.html on roundsstub.js and commentsstub.js, and commentscases.js), and the Env tab (env.html on roundsstub.js and envstub.js, and envcases.js), and the Tree's and the Grid's tabs Work, Reviews and All (wsscopes.html on overviewstub.js and wsscopesstub.js, and wsscopescases.js), each page in a Chrome of its own, with its
// own profile in a temporary folder, removed after, and no debugging port; Chrome dumps the page
// once its virtual time is spent.
// Each page sets the example profile, test/fixtures/profile.json, on web/profile.js before the
// scripts it tests, and marks its <html> data-profile="fixture"; one that does not fails. It prints
// a line per case and exits 1 when one fails, or 2 when no Chrome is found. Chrome is $CHROME, else
// macOS's, else google-chrome or chromium on PATH. Usage: node test/browser/run.mjs, or make
// test-web.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGES = ['harness.html', 'agent.html', 'walkthrough.html', 'board.html', 'clean.html', 'cleanup.html', 'newsession.html', 'boot.html', 'swipe.html', 'confirm.html', 'terminal.html', 'palette.html', 'paletteide.html', 'palettework.html', 'paletteeditor.html', 'queue.html', 'reviewboard.html', 'reword.html', 'stacks.html', 'stacksboot.html', 'breakup.html', 'rounds.html', 'overview.html', 'wsswitch.html', 'panes.html', 'wsscopes.html', 'comments.html', 'env.html'];

// chrome is the Chrome to run: $CHROME, macOS's, or one on PATH; '' for none.
function chrome() {
  if (process.env.CHROME) return process.env.CHROME;
  if (existsSync(MAC_CHROME)) return MAC_CHROME;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return '';
}

const unescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// run loads a page in headless Chrome and answers its DOM once its virtual time is spent.
function run(bin, page) {
  const profile = mkdtempSync(join(tmpdir(), 'workbench-web-'));
  try {
    const r = spawnSync(bin, ['--headless=new', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
      `--user-data-dir=${profile}`, '--window-size=1280,900', '--virtual-time-budget=120000', '--allow-file-access-from-files', '--dump-dom',
      pathToFileURL(join(here, page)).href], { encoding: 'utf8', timeout: 180000, maxBuffer: 64 << 20 });
    if (r.error) throw r.error;
    return r.stdout || '';
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

const bin = chrome();
if (!bin) {
  console.log('test-web: no Chrome found, skipped');
  process.exit(2);
}
let bad = false;
for (const page of PAGES) {
  const dom = run(bin, page);
  if (!/<html[^>]*\sdata-profile="fixture"/.test(dom)) {
    console.log(`test-web: ${page} ran without the profile fixture: it loads web/profile.js and sets test/fixtures/profile.json first`);
    bad = true;
  }
  const m = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom);
  let out;
  try { out = JSON.parse(unescape(m ? m[1] : '')); } catch {
    console.log(`test-web: ${page} wrote no findings:`, m ? unescape(m[1]).slice(0, 400) : dom.slice(0, 400));
    bad = true;
    continue;
  }
  for (const c of out.cases) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.label}${c.ok ? '' : `: got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}`}`);
  if (out.error) console.log(`error: ${out.error}`);
  console.log(`test-web: ${page}: ${out.passed} passed`);
  bad = bad || out.error || out.cases.some(c => !c.ok);
}
process.exit(bad ? 1 : 0);
