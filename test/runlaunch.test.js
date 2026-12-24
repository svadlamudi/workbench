// test/browser/run.mjs tells a Chrome that stalled in its own launch, before reaching its page, from
// a page that loaded and hung: a page's first script tells the run it was reached, and a Chrome whose
// page has not within TEST_WEB_LAUNCH_MS is stopped and launched once more, the run saying so. A page
// that was reached is never run again, and a second stall fails the page. A stand-in Chrome counts its
// launches and, per launch, stalls (writes nothing, reaches nothing), reaches the page and hangs, or
// writes the page's findings and exits. Where a case's launch reaches its page, the stand-in itself
// ends the launch window and the CAP once it has reached (run.mjs's TEST_WEB_CLOCK), in that order:
// on a timer, a loaded machine's start of the stand-in outlasted the 1.5s window and the run rightly
// relaunched it (W118e). The case of two stalls keeps the timers: nothing it does races them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RUN = path.join(__dirname, 'browser', 'run.mjs');
const DOM = '<html data-profile="fixture"><body><pre id="out">{"cases":[{"ok":true,"label":"the stand-in page"}],"passed":"1 of 1"}</pre></body></html>';

// standIn is a Chrome whose launch n (from 1) does acts[n - 1]: 'stall', 'hang' (reach the page,
// then never end) or 'pass'; reaching is the staged page's own fetch, none on a page without one;
// each launch's PID is kept in the count file, one a line; under TEST_WEB_CLOCK a stall ends its
// launch window at once, and a hang ends its launch window, then its CAP, once it has reached
function standIn(dir, acts) {
  const file = path.join(dir, 'chrome'), count = path.join(dir, 'launches');
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(count)}, process.pid + '\\n');
const n = fs.readFileSync(${JSON.stringify(count)}, 'utf8').trim().split('\\n').length;
const act = ${JSON.stringify(acts)}[n - 1] || 'pass';
const page = new URL(process.argv[process.argv.length - 1]);
const word = /fetch\\("([^"]+\\/reached\\/[^"]+)"/.exec(fs.readFileSync(page, 'utf8')), reach = () => (word ? fetch(word[1]) : Promise.resolve());
const never = () => setTimeout(() => process.exit(0), 20000);
const say = word => process.env.TEST_WEB_CLOCK && fs.appendFileSync(require('path').join(process.env.TEST_WEB_CLOCK, String(process.pid)), word + '\\n');
if (act === 'stall') { say('launch'); never(); }
else if (act === 'hang') reach().then(() => { say('launch'); say('cap'); never(); });
else reach().then(() => { process.stdout.write(${JSON.stringify(DOM + '\n')}); process.exit(0); });
`, { mode: 0o755 });
  return { file, launches: () => (fs.existsSync(count) ? fs.readFileSync(count, 'utf8').trim().split('\n').map(Number) : []) };
}

const cases = [
  { name: 'a Chrome that stalls before its page is launched once more, says so, and the page passes', acts: ['stall', 'pass'],
    want: (r, pids) => [r.status, pids.length, new RegExp(`^relaunch netsched\\.html: Chrome ${pids[0]} never reached the page in 1\\.5s, stopped; launching it once more$`, 'm').test(r.stdout), /test-web: netsched\.html: 1 of 1 passed/.test(r.stdout)],
    is: [0, 2, true, true], clock: true },
  { name: 'a Chrome that stalls twice fails the page, naming both', acts: ['stall', 'stall'],
    want: (r, pids) => [r.status, pids.length, r.stdout.includes(`FAIL netsched.html: Chrome never reached the page in 1.5s, twice (Chrome ${pids[0]} and ${pids[1]} stopped)`), /passed/.test(r.stdout)],
    is: [1, 2, true, false] },
  { name: 'a page that was reached and hung is a harness timeout, never run again', acts: ['hang'], cap: 4000,
    want: (r, pids) => [r.status, pids.length, r.stdout.includes(`FAIL netsched.html: harness timeout after 4s (Chrome ${pids[0]} stopped)`), /relaunch/.test(r.stdout)],
    is: [1, 1, true, false], clock: true },
];

for (const c of cases) {
  test(c.name, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchstall-'));
    const chrome = standIn(dir, c.acts), clock = path.join(dir, 'clock');
    fs.mkdirSync(clock);
    let r = {};
    try {
      r = spawnSync(process.execPath, [RUN], { env: { ...process.env, CHROME: chrome.file, PAGES: 'netsched.html', TEST_WEB_LAUNCH_MS: '1500', TEST_WEB_CAP_MS: String(c.cap || 15000), ...(c.clock ? { TEST_WEB_CLOCK: clock } : {}) }, encoding: 'utf8', timeout: 30000 });
      assert.deepStrictEqual(c.want(r, chrome.launches()), c.is, r.stdout + r.stderr);
    } finally {
      for (const pid of chrome.launches()) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      if (r.pid) fs.rmSync(path.join(__dirname, 'browser', `.pre-${r.pid}-netsched.htm`), { force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
