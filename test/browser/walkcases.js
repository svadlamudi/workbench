'use strict';
// walkcases.js: the browser tests of the Walkthrough tab following a run another started, run in
// walkthrough.html (run.mjs): the tab opened on a workspace whose walkthrough Workbench itself is
// writing follows that run as its own, says so when Workbench restarts and loses it, and once
// Workbench writes it again follows that run too and shows the walkthrough it wrote, with nothing
// left of the lost run. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const status = () => $('#wtStatus').textContent.replace(/\s+/g, ' ').trim();
  const says = re => re.test(status());

  // ---- Workbench writes the walkthrough itself: the tab follows the run as its own
  async function follows() {
    await until(() => says(/Collecting the changes/));
    check('the tab follows the run Workbench started, as its own', [says(/Generating a walkthrough of WT-1/), says(/Collecting the changes/)], [true, true]);
  }

  // ---- Workbench restarts mid-run: the run is gone
  async function lost() {
    restart();
    await until(() => says(/Couldn't generate/));
    check('a run Workbench lost as it restarted is said to be gone', [says(/Couldn't generate the walkthrough/), says(/The run is gone/)], [true, true]);
  }

  // ---- Workbench writes it again: the next look follows that run, and shows what it wrote
  async function again() {
    SERVER.running = 'r-again';
    dispatchEvent(new Event('focus'));
    await until(() => LOADED.length === 1 && !$('#wtStatus .wt-run'));
    check('the run Workbench began again is followed to the walkthrough it wrote, opened', LOADED, ['enc-WT-1']);
    check('the tab shows that walkthrough, nothing of the lost run: no error, Try Again or its log',
      [says(/Greeting in app/), says(/Couldn't generate/), says(/The run is gone/), says(/Try Again/), says(/What the run did/)], [true, false, false, false, false]);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [follows, lost, again]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error, and toasted nothing', [ERRORS, TOASTS], [[], []]);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
