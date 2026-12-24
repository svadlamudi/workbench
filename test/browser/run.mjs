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
// pieces proposed, moved and made (breakup.html, breakupstub.js and breakupcases.js) and a file's changes split across them (breakuphunks.html on breakupstub.js, and breakuphunkscases.js), and the Rounds tab: its rounds, comments and the changes after each (rounds.html, roundsstub.js and roundscases.js), and the workspace overview's Grid and Tree with the workspace groups in the strip (overview.html, overviewstub.js and overviewcases.js), and the Alt+Tab workspace switcher (wsswitch.html on overviewstub.js, and wsswitchcases.js), and the panes each workspace keeps around its editor (panes.html on overviewstub.js, and panescases.js), and the Changes view's Comments chip (comments.html on roundsstub.js and commentsstub.js, and commentscases.js), and the Env tab (env.html on roundsstub.js and envstub.js, and envcases.js), and the Tree's and the Grid's tabs Work, Reviews and All (wsscopes.html on overviewstub.js and wsscopesstub.js, and wsscopescases.js), and a warm reload, Monaco ready before the editor groups (bootwarm.html on bootstub.js, and bootwarmcases.js), and the activity list's client (activity.html and activitycases.js), and where a server job's Open lands (places.html on stackstub.js and placesstub.js, and placescases.js), each page in a Chrome of its own, with its
// own profile in a temporary folder, removed after, and no debugging port; Chrome dumps the page
// once its virtual time is spent.
// Each page sets the example profile, test/fixtures/profile.json, on web/profile.js before the
// scripts it tests, and marks its <html> data-profile="fixture"; one that does not fails. It prints
// a line per case and exits 1 when one fails, or 2 when no Chrome is found. A page whose Chrome runs
// past CAP (180s; TEST_WEB_CAP_MS) fails alone, with its last console lines, and the run goes on. A
// Chrome that never reaches its page within LAUNCH (60s; TEST_WEB_LAUNCH_MS), stalled in its own
// launch, is stopped and launched once more, and the run says so; a page that was reached is never
// run again, whatever it did after (TEST_WEB_CLOCK: a test's stand-in ends both windows itself). Chrome is $CHROME, else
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

// LAUNCH is how long a Chrome may take to reach its page, its first script telling this run so
// (/reached/<token>): one that has not by then stalled in its own launch (macOS's, before any page:
// it writes nothing), and is launched once more. A page reached is the page's own to pass or fail.
const LAUNCH = +(process.env.TEST_WEB_LAUNCH_MS || 60000);

// CLOCK (TEST_WEB_CLOCK, a test-only knob: a folder) ends a Chrome's launch window and its CAP when it
// says so, not on a timer: a stand-in Chrome appends 'launch' or 'cap' to CLOCK/<its PID>, so that a
// test orders "reached, then the window is over" itself, where a timer raced a loaded machine's start
// of the stand-in (runlaunch.test.js, W118e). LAUNCH and CAP still word what the run says.
const CLOCK = process.env.TEST_WEB_CLOCK || '';

// PRELUDES are the scripts every page loads before its own: frameshim.js (a frame is a 16ms timer, a
// ResizeObserver hears without waiting on one, and animationsEnd() runs animations to their ends:
// FRAMES=real leaves Chrome's own, FRAMES=nohold an animationsEnd() that cannot, to measure), and
// vtprobe.js under VT=1 (the virtual time the page took to write its findings, printed per page), and
// ff.js under FF=1 (the page as on a machine whose every task gap outlasts an animation).
const PRELUDES = [process.env.VT === '1' && 'vtprobe.js', process.env.FF === '1' && 'ff.js', process.env.FRAMES !== 'real' && 'frameshim.js'].filter(Boolean);

// local answers /reached/<token> at once, telling the launch waiting on that token its page was
// reached (REACHED), and /hold/<ms> after that many real milliseconds, at most a second. Chrome draws
// frames only while a page's virtual time stands still, which a fetch on its way does: frameshim.js's
// animationsEnd() keeps one on its way here (window.__frameHold names it), so animations get frames.
const REACHED = new Map();
const local = createServer((req, res) => {
  const [, kind, arg] = req.url.split('/');
  const answer = () => { res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); res.end(); };
  if (kind === 'reached') { const told = REACHED.get(arg); if (told) told(); answer(); return; }
  setTimeout(answer, Math.min(1000, +arg || 0));
});
const LOCAL = await new Promise(ok => local.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${local.address().port}`)));
const HOLD = PRELUDES.includes('frameshim.js') && process.env.FRAMES !== 'nohold' ? `${LOCAL}/hold/` : '';

// staged is the page to load: a copy beside it (so its paths hold) whose first script tells this run
// it was reached (token), then PRELUDES before any other script; the copy is removed once the page
// has run.
function staged(page, token) {
  const html = readFileSync(join(here, page), 'utf8'), at = html.search(/<script\b/), copy = `.pre-${process.pid}-${page.replace(/\.html$/, '.htm')}`;
  const tags = `<script>fetch(${JSON.stringify(`${LOCAL}/reached/${token}`)}, { mode: 'no-cors' }).catch(() => {});</script>\n`
    + (HOLD ? `<script>window.__frameHold = ${JSON.stringify(HOLD)};</script>\n` : '') + PRELUDES.map(f => `<script src="${pathToFileURL(join(here, f)).href}"></script>\n`).join('');
  writeFileSync(join(here, copy), `${html.slice(0, at)}${tags}${html.slice(at)}`);
  return copy;
}

// framed is the page to load for a narrow run: a copy-free frame of it `w` pixels wide in a page of
// its own beside it (headless Chrome draws no window under 500 wide), which takes the page's
// findings and its profile mark from narrow.js's message; removed once the page has run.
function framed(page, w) {
  const frame = `.narrow-${process.pid}-${w}-${page.replace(/\.html?$/, '.htm')}`;
  writeFileSync(join(here, frame), `<!doctype html>\n<html><body style="margin:0">\n<iframe src="${page}" style="display:block;border:0;width:${w}px;height:900px"></iframe>\n<pre id="out">pending</pre>\n`
    + `<script>addEventListener('message', e => { const d = e.data || {}; if (typeof d.narrowOut !== 'string') return; document.getElementById('out').textContent = d.narrowOut; if (d.profile) document.documentElement.dataset.profile = d.profile; });</script>\n</body></html>\n`);
  return frame;
}

// run loads a page in headless Chrome and answers its DOM once its virtual time is spent. Chrome
// writes the DOM into a file, not a pipe: it does not wait on a full pipe, so a page's DOM larger than
// the pipe's 64 KiB came back cut short whenever this process read it late (a loaded machine). Chrome
// leads its own process group, so a page past CAP is stopped with its helpers by Chrome's own PID
// (hung), and the last of what Chrome wrote (tail) says where it was. One whose page has not said
// token's word within LAUNCH is stopped the same way (stalled). A page ends when Chrome exits,
// not when its stderr closes: what Chrome wakes (its crash handler, the system's GoogleUpdater, in a
// session of its own) keeps that stderr open for minutes after Chrome is gone.
function run(bin, page, size, token) {
  const profile = mkdtempSync(join(tmpdir(), 'workbench-web-'));
  const dump = join(profile, 'dom.html');
  const fd = openSync(dump, 'w');
  return new Promise(resolve => {
    let tail = '', hung = false, stalled = false, killer = 0, ended = false, launch = 0;
    const child = spawn(bin, ['--headless=new', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
      '--enable-logging=stderr', `--user-data-dir=${profile}`, `--window-size=${size}`, '--force-prefers-reduced-motion', '--virtual-time-budget=120000',
      '--allow-file-access-from-files', '--dump-dom', pathToFileURL(join(here, page)).href], { stdio: ['ignore', fd, 'pipe'], detached: true });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', d => { tail = (tail + d).slice(-32768); });
    const stop = sig => { try { process.kill(-child.pid, sig); } catch { /* the group is gone */ } };
    const halt = () => { stop('SIGTERM'); killer = setTimeout(() => stop('SIGKILL'), 2000); };
    let reached = false, clock = 0;
    const capOver = () => { hung = true; halt(); };
    const launchOver = () => { if (!hung && !reached) { stalled = true; halt(); } };
    const timer = CLOCK ? 0 : setTimeout(capOver, CAP);
    REACHED.set(token, () => { reached = true; clearTimeout(launch); });
    if (!CLOCK) launch = setTimeout(launchOver, LAUNCH);
    else {
      const told = new Set();
      clock = setInterval(() => {
        let said = [];
        try { said = readFileSync(join(CLOCK, String(child.pid)), 'utf8').split('\n'); } catch { /* nothing said yet */ }
        for (const word of said) if ((word === 'launch' || word === 'cap') && !told.has(word)) { told.add(word); (word === 'launch' ? launchOver : capOver)(); }
      }, 10);
    }
    const end = (status, signal, error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer); clearTimeout(killer); clearTimeout(launch); clearInterval(clock);
      REACHED.delete(token);
      if (hung || stalled) stop('SIGKILL');
      child.stderr.destroy();
      closeSync(fd);
      let dom = '';
      try { dom = readFileSync(dump, 'utf8'); } catch { /* no dump */ }
      litter(profile);
      resolve({ dom, status, signal, hung, stalled, error, pid: child.pid, tail });
    };
    child.on('error', e => end(null, null, e));
    child.on('exit', (status, signal) => end(status, signal));
  });
}

// litter removes a page's Chrome profile. Chrome's helpers can still be writing in it as Chrome
// exits; one not removed yet is removed again once every page has run, and a temp folder left then
// fails nothing.
const LEFT = [];
function litter(dir, last = false) {
  try { rmSync(dir, { recursive: true, force: true }); } catch { if (!last) LEFT.push(dir); }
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
let bad = false, launches = 0;
// A page that loads wide.js runs twice: as it is, then in a 2560 x 1300 window, where its cases
// hold the pane maximized to "no text cut beside free space" (wide.js). One that loads narrow.js
// runs three times: as it is, then in a 412 x 900 and a 380 x 900 frame (framed: a window that
// narrow), where its cases hold "no button cut off, no toast squeezed" (narrow.js).
const RUNS = PAGES.flatMap(page => {
  const html = readFileSync(join(here, page), 'utf8');
  const runs = [[page, '']];
  if (html.includes('browser/wide.js"')) runs.push([page, 'wide']);
  if (html.includes('browser/narrow.js"')) runs.push([page, '412'], [page, '380']);
  return runs;
});
const SIZES = { '': '1280,900', wide: '2560,1300', 412: '1280,900', 380: '1280,900' };
for (const [file, mode] of RUNS) {
  const wide = mode === 'wide', narrow = mode === '412' || mode === '380';
  const page = wide ? `${file} (2560 maximized)` : narrow ? `${file} (${mode} wide)` : file;
  const token = `${process.pid}-${++launches}`, inner = staged(file, token), load = narrow ? framed(inner, mode) : inner;
  // a Chrome that stalled before its page is launched once more, and the run says so
  const launched = async () => {
    const first = await run(bin, load, SIZES[mode], token);
    if (!first.stalled) return first;
    console.log(`relaunch ${page}: Chrome ${first.pid} never reached the page in ${LAUNCH / 1000}s, stopped; launching it once more\n${lastLines(first.tail)}`);
    return { ...(await run(bin, load, SIZES[mode], token)), first: first.pid };
  };
  const { dom, status, signal, hung, stalled, error, pid, tail, first } = await launched().finally(() => { for (const f of new Set([inner, load])) rmSync(join(here, f), { force: true }); });
  if (process.env.VT === '1') { const vt = /<html[^>]*\sdata-vt="(\d+)"/.exec(dom); console.log(`vt ${page} ${vt ? vt[1] : 'none'}`); }
  if (hung || stalled || error) {
    const why = stalled ? `Chrome never reached the page in ${LAUNCH / 1000}s, twice (Chrome ${first} and ${pid} stopped)`
      : hung ? `harness timeout after ${Math.round(CAP / 1000)}s (Chrome ${pid} stopped${first ? `; relaunched after Chrome ${first} stalled` : ''})` : `Chrome did not start: ${error.message}`;
    console.log(`FAIL ${page}: ${why}\n${lastLines(tail)}`);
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
  // a record the activity store would refuse (notifyfake.js's checkCommit: a commit that is no write
  // under /api/, holds a hold, or is over 256 KiB) fails the page, whatever its cases said
  const refused = /<html[^>]*\sdata-refused="([^"]*)"/.exec(dom);
  if (refused) {
    const words = refused[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    console.log(`FAIL ${page}: the activity store would refuse what it sent: ${words}`);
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
  if (narrow && !out.cases.length) { console.log(`test-web: ${page} checked nothing: its cases branch on NARROW`); bad = true; }
  for (const c of out.cases) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.label}${c.ok ? '' : `: got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}`}`);
  if (out.error) console.log(`error: ${out.error}`);
  console.log(`test-web: ${page}: ${out.passed} passed`);
  bad = bad || out.error || out.cases.some(c => !c.ok);
}
local.close();
LEFT.forEach(dir => litter(dir, true));
process.exit(bad ? 1 : 0);
