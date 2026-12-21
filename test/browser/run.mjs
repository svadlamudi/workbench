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
// (reviewboard.html and reviewboardcases.js), the Review mode kept across a boot with GitHub off
// (reviewboot.html and reviewbootcases.js), and Reword… of a draft review comment and Reword
// Reviewer Drafts… (reword.html and rewordcases.js), a ticket's space switched between the groups of
// its stack (stacks.html, stackstub.js and stackscases.js) and a reload left on one of the groups
// (stacksboot.html and stacksbootcases.js), and Break Up Changes: where it is offered, its dialog's
// pieces proposed, moved and made (breakup.html, breakupstub.js and breakupcases.js), and the Rounds tab: its rounds, comments and the changes after each (rounds.html, roundsstub.js and roundscases.js), and the workspace overview's Grid and Tree with the workspace groups in the strip (overview.html, overviewstub.js and overviewcases.js), and the Alt+Tab workspace switcher (wsswitch.html on overviewstub.js, and wsswitchcases.js), and the panes each workspace keeps around its editor (panes.html on overviewstub.js, and panescases.js), and the Changes view's Comments chip (comments.html on roundsstub.js and commentsstub.js, and commentscases.js), and the Env tab (env.html on roundsstub.js and envstub.js, and envcases.js), and the Tree's and the Grid's tabs Work, Reviews and All (wsscopes.html on overviewstub.js and wsscopesstub.js, and wsscopescases.js), each page in a Chrome of its own, with its
// own profile in a temporary folder, removed after, and no debugging port; Chrome dumps the page
// once its virtual time is spent.
// Each page sets the example profile, test/fixtures/profile.json, on web/profile.js before the
// scripts it tests, and marks its <html> data-profile="fixture"; one that does not fails. It prints
// a line per case and exits 1 when one fails, or 2 when no Chrome is found. A page whose Chrome runs
// past CAP (180s; TEST_WEB_CAP_MS) fails alone, with its last console lines, and the run goes on. Chrome is $CHROME, else
// macOS's, else google-chrome or chromium on PATH. Usage: node test/browser/run.mjs, or make
// test-web.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ONLY = (process.env.PAGES || '').split(',').filter(Boolean);
const PAGES = readdirSync(here).filter(f => f.endsWith('.html') && (!ONLY.length || ONLY.includes(f))).sort();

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

// CAP is how long one page's Chrome may run in real time (TEST_WEB_CAP_MS, a test-only knob): a page
// past it is a failure of that page, and the run goes on to the next.
const CAP = +(process.env.TEST_WEB_CAP_MS || 180000);

// PRELUDES are the scripts every page loads before its own: frameshim.js (a frame is a 16ms timer, a
// ResizeObserver hears without waiting on one, and animationsEnd() runs animations to their ends:
// FRAMES=real leaves Chrome's own, FRAMES=nohold an animationsEnd() that cannot, to measure), and
// vtprobe.js under VT=1 (the virtual time the page took to write its findings, printed per page), and
// ff.js under FF=1 (the page as on a machine whose every task gap outlasts an animation).
const PRELUDES = [process.env.VT === '1' && 'vtprobe.js', process.env.FF === '1' && 'ff.js', process.env.FRAMES !== 'real' && 'frameshim.js'].filter(Boolean);

// hold answers /hold/<ms> after that many real milliseconds, at most a second. Chrome draws frames only
// while a page's virtual time stands still, which a fetch on its way does: frameshim.js's
// animationsEnd() keeps one on its way here (window.__frameHold names it), so animations get frames.
const hold = createServer((req, res) => setTimeout(() => { res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); res.end(); }, Math.min(1000, +req.url.split('/').pop() || 0)));
const HOLD = PRELUDES.includes('frameshim.js') && process.env.FRAMES !== 'nohold'
  ? await new Promise(ok => hold.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${hold.address().port}/hold/`))) : '';

// staged is the page to load: itself, or with PRELUDES a copy beside it (so its paths hold) with
// them loaded before any other script; the copy is removed once the page has run.
function staged(page) {
  if (!PRELUDES.length) return page;
  const html = readFileSync(join(here, page), 'utf8'), at = html.search(/<script\b/), copy = `.pre-${process.pid}-${page.replace(/\.html$/, '.htm')}`;
  const tags = (HOLD ? `<script>window.__frameHold = ${JSON.stringify(HOLD)};</script>\n` : '') + PRELUDES.map(f => `<script src="${pathToFileURL(join(here, f)).href}"></script>\n`).join('');
  writeFileSync(join(here, copy), `${html.slice(0, at)}${tags}${html.slice(at)}`);
  return copy;
}

// run loads a page in headless Chrome and answers its DOM once its virtual time is spent. Chrome
// writes the DOM into a file, not a pipe: it does not wait on a full pipe, so a page's DOM larger than
// the pipe's 64 KiB came back cut short whenever this process read it late (a loaded machine). Chrome
// leads its own process group, so a page past CAP is stopped with its helpers by Chrome's own PID
// (hung), and the last of what Chrome wrote (tail) says where it was.
function run(bin, page, wide = false) {
  const profile = mkdtempSync(join(tmpdir(), 'workbench-web-'));
  const dump = join(profile, 'dom.html');
  const fd = openSync(dump, 'w');
  return new Promise(resolve => {
    let tail = '', hung = false, killer = 0, ended = false;
    const child = spawn(bin, ['--headless=new', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
      '--enable-logging=stderr', `--user-data-dir=${profile}`, `--window-size=${wide ? '2560,1300' : '1280,900'}`, '--force-prefers-reduced-motion', '--virtual-time-budget=120000',
      '--allow-file-access-from-files', '--dump-dom', pathToFileURL(join(here, page)).href], { stdio: ['ignore', fd, 'pipe'], detached: true });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', d => { tail = (tail + d).slice(-32768); });
    const stop = sig => { try { process.kill(-child.pid, sig); } catch { /* the group is gone */ } };
    const timer = setTimeout(() => { hung = true; stop('SIGTERM'); killer = setTimeout(() => stop('SIGKILL'), 2000); }, CAP);
    const end = (status, signal, error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer); clearTimeout(killer);
      if (hung) stop('SIGKILL');
      closeSync(fd);
      let dom = '';
      try { dom = readFileSync(dump, 'utf8'); } catch { /* no dump */ }
      rmSync(profile, { recursive: true, force: true });
      resolve({ dom, status, signal, hung, error, pid: child.pid, tail });
    };
    child.on('error', e => end(null, null, e));
    child.on('close', (status, signal) => end(status, signal));
  });
}

// lastLines is the end of what a page that never came back wrote: its console's last lines
// (--enable-logging), else the last of Chrome's own.
function lastLines(s, n = 5) {
  const all = s.trim().split('\n').filter(Boolean), said = all.filter(l => /:CONSOLE\(\d+\)\]|:CONSOLE:/.test(l));
  return (said.length ? said : all).slice(-n).map(l => `  | ${l.slice(0, 300)}`).join('\n') || '  | (Chrome wrote nothing)';
}

const bin = chrome();
if (!bin) {
  console.log('test-web: no Chrome found, skipped');
  process.exit(2);
}
let bad = false;
// A page that loads wide.js runs twice: as it is, then in a 2560 x 1300 window, where its cases
// hold the pane maximized to "no text cut beside free space" (wide.js).
const RUNS = PAGES.flatMap(page => (readFileSync(join(here, page), 'utf8').includes('browser/wide.js"') ? [[page, false], [page, true]] : [[page, false]]));
for (const [file, wide] of RUNS) {
  const page = wide ? `${file} (2560 maximized)` : file;
  const load = staged(file);
  const { dom, status, signal, hung, error, pid, tail } = await run(bin, load, wide).finally(() => { if (load !== file) rmSync(join(here, load), { force: true }); });
  if (process.env.VT === '1') { const vt = /<html[^>]*\sdata-vt="(\d+)"/.exec(dom); console.log(`vt ${page} ${vt ? vt[1] : 'none'}`); }
  if (hung || error) {
    console.log(`FAIL ${page}: ${hung ? `harness timeout after ${Math.round(CAP / 1000)}s (Chrome ${pid} stopped)` : `Chrome did not start: ${error.message}`}\n${lastLines(tail)}`);
    console.log(`test-web: ${page}: wrote no findings`);
    bad = true;
    continue;
  }
  // a DOM that did not come back whole says so, rather than what is missing from it (Chrome's exit
  // status says nothing: some pages end it 2 with their DOM whole)
  const cut = /<\/html>\s*$/.test(dom) ? '' : `the DOM ends after ${dom.length} bytes, without </html> (Chrome exited ${signal || status})`;
  if (cut) {
    console.log(`test-web: ${page} wrote no findings: ${cut}`);
    bad = true;
    continue;
  }
  if (!/<html[^>]*\sdata-profile="fixture"/.test(dom)) {
    console.log(`test-web: ${page} ran without the profile fixture: it loads web/profile.js and sets test/fixtures/profile.json first`);
    bad = true;
  }
  const m = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom);
  let out;
  try { out = JSON.parse(unescape(m ? m[1] : '')); } catch {
    // the cases never wrote (#out still pending: the page's own error is in its DOM) or wrote no JSON
    console.log(`test-web: ${page} wrote no findings: ${m ? `#out says ${JSON.stringify(unescape(m[1]).slice(0, 400))}` : 'the page has no <pre id="out">'}`);
    bad = true;
    continue;
  }
  if (wide && !out.cases.length) { console.log(`test-web: ${page} checked nothing: its cases branch on WIDE and call wide.cut`); bad = true; }
  for (const c of out.cases) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.label}${c.ok ? '' : `: got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}`}`);
  if (out.error) console.log(`error: ${out.error}`);
  console.log(`test-web: ${page}: ${out.passed} passed`);
  bad = bad || out.error || out.cases.some(c => !c.ok);
}
hold.close();
process.exit(bad ? 1 : 0);
