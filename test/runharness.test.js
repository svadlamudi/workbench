// test/browser/run.mjs ends a page when Chrome exits, not when Chrome's stderr closes: what Chrome
// wakes (its crash handler, the system's GoogleUpdater) can hold that stderr open for minutes after
// Chrome is gone, and a run waiting on it hung past its own cap. Ending at the exit, Chrome's helpers
// can still be writing in its profile: a profile that cannot be removed fails nothing. A stand-in
// Chrome writes a page's findings and exits, leaving the case's mess behind.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RUN = path.join(__dirname, 'browser', 'run.mjs');
const DOM = '<html data-profile="fixture"><body><pre id="out">{"cases":[{"ok":true,"label":"the stand-in page"}],"passed":"1 of 1"}</pre></body></html>';

// each case's mess is shell run by the stand-in before it exits; $P is its --user-data-dir
const cases = [
  { name: 'a page ends when Chrome exits, though what it woke still holds its stderr', mess: left => `(sleep 60 >/dev/null) &\necho $! > '${left}'` },
  { name: 'a profile that cannot be removed fails nothing', mess: left => `mkdir "$P/held" && touch "$P/held/f" && chmod 500 "$P/held"\necho "$P" > '${left}.dir'` },
];

for (const c of cases) {
  test(c.name, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runharness-'));
    const left = path.join(dir, 'left');
    const chrome = path.join(dir, 'chrome');
    fs.writeFileSync(chrome, `#!/bin/sh\nfor a; do case "$a" in --user-data-dir=*) P="\${a#--user-data-dir=}";; esac; done\n${c.mess(left)}\nprintf '%s\\n' '${DOM}'\nexit 0\n`, { mode: 0o755 });
    let r = {};
    try {
      const t0 = Date.now();
      r = spawnSync(process.execPath, [RUN], { env: { ...process.env, CHROME: chrome, PAGES: 'netsched.html' }, encoding: 'utf8', timeout: 20000 });
      assert.deepStrictEqual([r.status, /test-web: netsched\.html: 1 of 1 passed/.test(r.stdout), Date.now() - t0 < 20000], [0, true, true], r.stdout + r.stderr);
    } finally {
      const pid = fs.existsSync(left) ? +fs.readFileSync(left, 'utf8') : 0;
      if (pid > 0) try { process.kill(pid); } catch { /* gone */ }
      const profile = fs.existsSync(`${left}.dir`) ? fs.readFileSync(`${left}.dir`, 'utf8').trim() : '';
      if (profile && fs.existsSync(profile)) { fs.chmodSync(path.join(profile, 'held'), 0o700); fs.rmSync(profile, { recursive: true, force: true }); }
      // a run stopped at the timeout leaves the page's staged copy behind
      if (r.pid) fs.rmSync(path.join(__dirname, 'browser', `.pre-${r.pid}-netsched.htm`), { force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
