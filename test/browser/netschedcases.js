'use strict';
// netschedcases.js: the browser tests of the request scheduler (web/netsched.js), run in netsched.html
// (run.mjs). With six slow reads held by the server, a switch's read still goes at once; identical
// reads make one request; a switch stops the reads of the workspace left, freeing their slots, and
// sends them again once it shows again; a caller's own abort leaves the others theirs; and of two
// tabs only the leader polls, the other taking its answers, hidden or not (one hidden while it waits
// on the leader holds when the wait runs out), and taking the lead once the leader hides. The tabs'
// windows are paced (netsched.html): a message between tabs lands in about the time it takes in a
// browser, not after run.mjs's clock has run on. Writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  if (TAB) return; // a tab of the two-tab case: netsched.html polls
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  const click = () => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  const switchTo = (path, pid, key) => document.dispatchEvent(new CustomEvent('cb:workspace', { detail: { path, pid, ...(key ? { key } : {}) } }));
  const sentOf = url => NET.sent.filter(r => r.url === url);
  const quiet = () => sleep(1600); // past the last input: reads are no longer the user's
  const drain = async () => { while (NET.out().length) { NET.out().forEach(r => NET.answer(r)); await sleep(10); } };

  const told = [];
  document.addEventListener('cb:net-sent', e => told.push(e.detail.path));
  async function slots() {
    await quiet();
    told.length = 0;
    const polls = ['/api/dashboard', '/api/asks', '/api/stat'].map(u => fetch(u));
    const reads = ['/api/tree?project=key-1', '/api/status?project=key-1', '/api/branches?project=key-1'].map(u => fetch(u));
    await sleep(10);
    check('six slow reads asked without input: two go, four wait, four slots left', [NET.out().length, CB_NET().queued], [2, 4]);
    const six = ['/api/dashboard', '/api/asks', '/api/stat', '/api/tree', '/api/status', '/api/branches'], out = NET.out().map(r => r.path);
    check('each read sent tells cb:net-sent its path; CB.net.waits is true of each one still waiting unsent',
      [told.slice().sort(), six.map(p => window.CB.net.waits(p) === !out.includes(p))], [out.slice().sort(), six.map(() => true)]);
    click();
    const t0 = performance.now();
    const critical = fetch('/api/changes?project=key-2&base=');
    const sent = sentOf('/api/changes?project=key-2&base=')[0];
    check('a switch\'s read goes at once beside them (within 50 ms), not behind them', [!!sent, sent && sent.at - t0 < 50], [true, true]);
    const more = ['/api/prs/workspace?workspace=%2Fws%2FKEY-2', '/api/sessions?workspace=%2Fws%2FKEY-2', '/api/tickets/docs?key=KEY-2'].map(u => fetch(u));
    await sleep(10);
    check('at most 4 go at once: the interactive ones first', [NET.out().length, NET.out().map(r => r.path).filter(p => p !== '/api/dashboard' && p !== '/api/asks' && p !== '/api/tree').length], [4, 2]);
    await drain();
    const all = await Promise.all([...polls, ...reads, critical, ...more].map(p => p.then(r => r.json())));
    check('each one goes once and is answered', [all.length, NET.sent.length, CB_NET().queued, CB_NET().inflight], [10, 10, 0, 0]);
    check('once all are sent, each told cb:net-sent once and none waits', [told.length, six.some(p => window.CB.net.waits(p))], [10, false]);
  }

  // longPoll: gopls's diagnostics long poll (it waits up to 20 s for news) holds no slot (perf r35): it
  // goes at once, is never counted nor queued, and four reads still go beside it
  async function longPoll() {
    await quiet();
    const url = '/api/diagnostics?project=key-3&since=0&wait=20';
    const poll = fetch(url);
    await sleep(10);
    const reads = ['/api/tree?project=key-3', '/api/status?project=key-3', '/api/branches?project=key-3', '/api/changes?project=key-3&base='].map(u => { click(); return fetch(u); });
    await sleep(10);
    check('the diagnostics long poll goes at once and holds no slot: four reads still go beside it, none waits',
      [sentOf(url).length, CB_NET().inflight, CB_NET().queued], [1, 4, 0]);
    await drain(); await poll; await Promise.all(reads);
  }

  // held: for SWITCH_QUIET_MS after a switch the dashboard's poll waits, even asked right after its
  // click (so 'visible', not background), while a pane's poll of the same class goes (perf r35)
  async function held() {
    switchTo('/ws/KEY-4', 'key-4');
    await sleep(netschedutil.SWITCH_QUIET_MS + 100);
    const t0 = performance.now();
    click(); switchTo('/ws/KEY-5', 'key-5');
    const dash = fetch('/api/dashboard?days=7'), drafts = fetch('/api/drafts?held=1');
    await sleep(10);
    check('just after a switch the dashboard poll waits and a pane\'s poll goes', [sentOf('/api/dashboard?days=7').length, sentOf('/api/drafts?held=1').length], [0, 1]);
    await sleep(netschedutil.SWITCH_QUIET_MS);
    check('the dashboard poll goes once the switch\'s quiet ends', sentOf('/api/dashboard?days=7').length, 1);
    const t1 = performance.now();
    check('the switch recorder\'s waitMax leaves out what the quiet held on purpose, and heldMax tells it',
      [window.CB.net.waitMax(t0, t1) < 100, window.CB.net.heldMax(t0, t1) >= netschedutil.SWITCH_QUIET_MS - 100], [true, true]);
    await drain(); await dash; await drafts;
  }

  // firstReads (w130c2): a switch with no click or key just before it (a job's Open landing): the
  // first read of each of the workspace's polls, which its panes wait on, goes as it is asked, not
  // held by the switch's quiet: its ticket's plans, artifacts and merge (by its key), its sessions,
  // envs and reviews (by its path) and its drafts (by its project). A second read of one within the
  // quiet, and a read of the workspace left, still wait for the quiet to end. Each count is taken in
  // the task that asked, before any timer or answer could send it.
  async function firstReads() {
    switchTo('/ws/KEY-8', 'key-8', 'KEY-8');
    await sleep(netschedutil.SWITCH_QUIET_MS + 100);
    await quiet();
    const ws = encodeURIComponent('/ws/KEY-9'), left = '/api/sessions?workspace=' + encodeURIComponent('/ws/KEY-8');
    const kinds = [['plans', '/api/tickets/plans?key=KEY-9'], ['artifacts', '/api/artifacts?key=KEY-9'], ['merge', '/api/tickets/merge?key=KEY-9'],
      ['sessions', '/api/sessions?workspace=' + ws], ['envs', '/api/envs?workspace=' + ws], ['reviews', '/api/reviews?workspace=' + ws], ['drafts', '/api/drafts?project=key-9']];
    const t0 = performance.now(), asks = [];
    switchTo('/ws/KEY-9', 'key-9', 'KEY-9');
    for (const [kind, url] of kinds) {
      asks.push(fetch(url));
      check(`w130c2: ${kind}: the workspace's first read after a switch with no input goes as it is asked, not held`, [sentOf(url).length, window.CB.net.waits(new URL(url, location.href).pathname)], [1, false]);
      const out = NET.out().filter(r => r.url === url);
      out.forEach(r => NET.answer(r));
      if (out.length) await asks[asks.length - 1];
    }
    const again = kinds.map(([, url]) => { asks.push(fetch(url)); return [sentOf(url).length, window.CB.net.waits(new URL(url, location.href).pathname)]; });
    check('w130c2: a second read of each within the quiet is a poll again: held, unsent', again, kinds.map(() => [1, true]));
    asks.push(fetch(left));
    check('w130c2: a read of the workspace left is no first read: held, unsent', sentOf(left).length, 0);
    check('w130c2: all asked within the switch\'s quiet', performance.now() - t0 < netschedutil.SWITCH_QUIET_MS, true);
    // every read answered as it goes once the quiet ends: not a drain after a sleep, which can come
    // before the quiet's own timer (it can fire a little early, see early) and find nothing sent yet
    let answered = 0;
    asks.forEach(p => p.then(() => answered++, () => answered++));
    await waitFor(() => { NET.out().forEach(r => NET.answer(r)); return answered === asks.length; }, 8000, 'every read asked sent and answered once the quiet ends');
  }

  // early: a timer can fire a little before performance.now says its time is up; a read the switch's
  // quiet held still goes, not left queued until some other request pumps (it had stalled this page
  // now and then at load 35+, r36)
  async function early() {
    const url = '/api/dashboard?days=9', set = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => set(fn, ms === netschedutil.SWITCH_QUIET_MS ? ms - 5 : ms, ...args);
    let dash;
    try {
      switchTo('/ws/KEY-6', 'key-6');
      await sleep(netschedutil.SWITCH_QUIET_MS + 100);
      click(); switchTo('/ws/KEY-7', 'key-7');
      dash = fetch(url);
      await sleep(netschedutil.SWITCH_QUIET_MS + 100);
    } finally { window.setTimeout = set; }
    check('a read the switch\'s quiet held goes when it is over, though the quiet\'s timer fired a little early', sentOf(url).length, 1);
    if (sentOf(url).length) { await drain(); await dash; }
  }

  async function joins() {
    await quiet();
    const before = NET.sent.length;
    const three = [0, 1, 2].map(() => fetch('/api/tree?project=key-7'));
    await sleep(10);
    check('three identical reads out at once make one request', NET.sent.length - before, 1);
    NET.answer(sentOf('/api/tree?project=key-7')[0], { tree: ['a.go'] });
    const bodies = await Promise.all(three.map(p => p.then(r => r.json())));
    check('and each caller reads its own copy of the answer', bodies, [{ tree: ['a.go'] }, { tree: ['a.go'] }, { tree: ['a.go'] }]);
    const a = fetch('/api/tree?project=key-8', { method: 'POST', body: '{}' }), b = fetch('/api/tree?project=key-8', { method: 'POST', body: '{}' });
    await sleep(10);
    check('two writes are two requests', sentOf('/api/tree?project=key-8').length, 2);
    await drain(); await a; await b;
  }

  async function parked() {
    switchTo('/ws/KEY-1', 'key-1');
    await quiet();
    let got = [];
    const slow = ['/api/reviews/rounds/changes?workspace=%2Fws%2FKEY-1', '/api/changes?project=key-1&base='];
    slow.forEach(u => fetch(u).then(r => r.json()).then(j => got.push(j.url), err => got.push('error ' + err.name)));
    const other = fetch('/api/dashboard?view=board');
    await sleep(10);
    check('two slow reads of KEY-1 hold the two slots a pane may use; a third read waits', [NET.out().map(r => r.url), !!sentOf('/api/dashboard?view=board').length], [slow, false]);
    click(); switchTo('/ws/KEY-2', 'key-2');
    await sleep(10);
    check('switching to KEY-2 stops them (freeing their slots), and their callers hear nothing yet; the waiting poll waits out the switch\'s quiet (perf r35)',
      [slow.map(u => sentOf(u)[0].aborted), !!sentOf('/api/dashboard?view=board').length, got.slice(), CB_NET().parked], [[true, true], false, [], 2]);
    await sleep(netschedutil.SWITCH_QUIET_MS + 100);
    check('then it goes', !!sentOf('/api/dashboard?view=board').length, true);
    await drain(); await other;
    click(); switchTo('/ws/KEY-1', 'key-1');
    await sleep(10);
    check('back on KEY-1 they are sent again at once', slow.map(u => sentOf(u).length), [2, 2]);
    await drain();
    await waitFor(() => got.length === 2);
    check('and their callers get the answers', got.sort(), slow.slice().sort());
    // left for good: sent again after PARK_MS, in the background
    got = [];
    await quiet();
    fetch('/api/changes?project=key-1&base=x').then(r => r.json()).then(j => got.push(j.url));
    await sleep(10);
    switchTo('/ws/KEY-3', 'key-3');
    await sleep(netschedutil.PARK_MS + 500);
    check('a read of a workspace left for good goes again after PARK_MS', sentOf('/api/changes?project=key-1&base=x').length, 2);
    await drain();
    await waitFor(() => got.length === 1);
    check('and its caller gets the answer', got, ['/api/changes?project=key-1&base=x']);
  }

  async function aborted() {
    await quiet();
    const c1 = new AbortController(), c2 = new AbortController();
    const one = fetch('/api/tree?project=key-9', { signal: c1.signal }).then(() => 'answered', err => err.name);
    const two = fetch('/api/tree?project=key-9', { signal: c2.signal }).then(r => r.json()).then(j => j.ok, err => err.name);
    await sleep(10);
    c1.abort();
    check('a caller that aborts hears AbortError; the read goes on for the other', [await one, sentOf('/api/tree?project=key-9')[0].aborted], ['AbortError', false]);
    NET.answer(sentOf('/api/tree?project=key-9')[0]);
    check('which gets the answer', await two, true);
    const c3 = new AbortController();
    const three = fetch('/api/tree?project=key-10', { signal: c3.signal }).then(() => 'answered', err => err.name);
    await sleep(10);
    c3.abort();
    check('the last caller aborting stops the request', [await three, sentOf('/api/tree?project=key-10')[0].aborted, CB_NET().inflight], ['AbortError', true, 0]);
  }

  // asked: a caller's own class, fetch(url, { sched }), orders it; fetch's own priority still goes
  // through to the browser
  async function asked() {
    await quiet();
    const polls = ['/api/dashboard', '/api/asks'].map(u => fetch(u));
    const late = fetch('/api/reviews/rounds/changes?ws=%2Fws%2FKEY-1&from=1&to=2', { sched: 'background' });
    const pane = fetch('/api/tree?project=key-1&dir=');
    await sleep(10);
    NET.answer(NET.out()[0]);
    await sleep(10);
    check('a read asked as background waits behind a pane\'s read asked after it', NET.out().map(r => r.path), ['/api/asks', '/api/tree']);
    await drain();
    const asking = fetch('/api/branches?project=key-1', { priority: 'low' }).then(() => 'answered', err => err.name);
    await sleep(10);
    await drain();
    const low = await asking;
    check('both answered, and fetch\'s own priority reaches the browser unharmed', [(await Promise.all([...polls, late, pane])).length, low], [4, 'answered']);
  }

  async function tabs() {
    TICK();
    // this page leads no more once hidden: the two tabs below take it between them
    setHidden(true);
    await paced(1200);
    const frame = name => new Promise(r => { const f = document.createElement('iframe'); f.style.cssText = pin(); f.src = 'netsched.html?tab=' + name; f.onload = () => r(f.contentWindow); document.body.appendChild(f); FRAMES.push(f); });
    const [a, b] = [await frame('a'), await frame('b')];
    // each check reads a window after the tabs settled: here a message between tabs takes real time
    // while run.mjs's virtual clock runs on, so how many polls slip by while one is on its way is not
    // what is checked, only what the tabs do once it landed
    await paced(4000);
    // a window of 4s with one leader: a tab whose timers a loaded machine held back past its lease hands
    // the lead over inside one now and then (both ask, once), so a window with a handover is read again
    const lately = (r, r0) => r.got.slice(r0.got.length);
    let lead, lead0, follow, follow0;
    for (let n = 0; n < 3; n++) {
      const a0 = a.report(), b0 = b.report();
      await paced(4000);
      const ra = a.report(), rb = b.report();
      [lead, lead0, follow, follow0] = ra.sent - a0.sent >= rb.sent - b0.sent ? [ra, a0, rb, b0] : [rb, b0, ra, a0];
      if (follow.sent === follow0.sent && lately(follow, follow0).every(t => t === lead.tab)) break;
    }
    check('of two tabs polling the dashboard, only the leader asks the server; the other gets the leader\'s answers',
      [lead.sent - lead0.sent > 4, follow.sent - follow0.sent, lately(follow, follow0).length > 4, lately(follow, follow0).every(t => t === lead.tab)], [true, 0, true, true]);
    const [lw, fw] = lead.tab === 'a' ? [a, b] : [b, a];
    // a follower that hides while its poll waits on the leader's next answer holds it once the wait
    // runs out (FOLLOW_MS), as a hidden tab's poll does, rather than asking for itself: the leader
    // stops answering, the last answer goes stale, the follower's next poll waits, and it hides
    lw.NET.auto.delete('/api/dashboard');
    await paced(netschedutil.FRESH_MS + 1000);
    const w0 = fw.report();
    fw.setHidden(true);
    await paced(netschedutil.FOLLOW_MS + 1500);
    const w1 = fw.report();
    lw.NET.auto.add('/api/dashboard');
    lw.NET.out().filter(r => r.path === '/api/dashboard').forEach(r => lw.NET.answer(r, { n: ++lw.NET.seq, from: lead.tab }));
    await paced(1500);
    check('a follower hidden while its poll waits on the leader asks nothing when the wait runs out, and takes the leader\'s next answer',
      [w1.sent - w0.sent, fw.report().got.length > w1.got.length], [0, true]);
    fw.setHidden(false);
    await paced(1500);
    fw.setHidden(true);
    await paced(1000);
    const f1 = fw.report();
    await paced(3000);
    // what it asked, and of that what it asked as the leader (a lease it took), and whether answers came
    check('a hidden follower still asks nothing, and still gets the answers', [fw.report().sent - f1.sent, fw.report().led - f1.led, fw.report().got.length > f1.got.length], [0, 0, true]);
    fw.setHidden(false);
    lw.setHidden(true);
    await paced(2000);
    const l2 = lw.report(), f2 = fw.report();
    await paced(4000);
    check('once the leader hides the shown tab leads: it asks, and the hidden one stops asking and gets its answers',
      [fw.report().sent > f2.sent, lw.report().sent - l2.sent, lately(lw.report(), l2).length > 2 && lately(lw.report(), l2).every(t => t === fw.report().tab)], [true, 0, true]);
    // a read that is no shared poll is the tab's own: a shown follower sends it at once, and a hidden
    // tab keeps it until it shows (its panes' reads take none of the host's connections meanwhile)
    const url = '/api/reviews/rounds/changes?ws=%2Fws%2FKEY-1&from=1&to=2', f0 = fw.performance.now();
    fw.fetch(url, { sched: 'background' });
    await waitFor(() => fw.NET.sent.some(r => r.url === url), 2000);
    const fr = fw.NET.sent.find(x => x.url === url);
    check('a shown follower\'s own background read (not a shared poll) goes at once, not waiting on the leader', [!!fr, fr && fr.at - f0 < 200], [true, true]);
    if (fr) fw.NET.answer(fr);
    const own = lw.fetch(url).then(r => r.json());
    await paced(1500);
    const held = lw.NET.sent.filter(r => r.url === url).length;
    lw.setHidden(false);
    await waitFor(() => lw.NET.sent.some(r => r.url === url), 2000);
    lw.NET.sent.filter(r => r.url === url && !r.done).forEach(r => lw.NET.answer(r));
    check('a hidden tab\'s pane read waits until the tab shows, then goes and is answered', [held, lw.NET.sent.filter(r => r.url === url).length, (await own).ok], [0, 1, true]);
  }

  // lagging: two shown tabs that each read only their own lease both lead; they still beat once a
  // second each, and do not answer each other's beats for ever
  async function lagging() {
    FRAMES.splice(0).forEach(f => f.remove());
    await sleep(1500);
    const frame = name => new Promise(r => { const f = document.createElement('iframe'); f.style.cssText = pin(); f.src = `netsched.html?tab=${name}&lag=1`; f.onload = () => r(f.contentWindow); document.body.appendChild(f); FRAMES.push(f); });
    await frame('c'); await frame('d');
    await sleep(2500);
    const ear = new BroadcastChannel('workbench-net');
    let beats = 0;
    const leading = new Set();
    ear.onmessage = ev => { if (ev.data && ev.data.t === 'beat') { beats++; if (ev.data.leader) leading.add(ev.data.id); } };
    // over 8s at least, and up to 30s of the virtual clock for both to be heard leading: a beat crosses
    // to this page in real time, which a loaded machine stretches while the clock runs on (at load 100
    // a tab was heard 15 times in 8s where it beats 24). The bound stays 3 beats a second a tab, where
    // answering each other's beats runs to hundreds.
    const t0 = performance.now();
    await waitFor(() => leading.size >= 2 && performance.now() - t0 >= 8000, 30000);
    const secs = (performance.now() - t0) / 1000;
    ear.close();
    const ok = [beats <= 6 * secs, leading.size >= 2];
    check('two tabs whose storage lags each beat about once a second, not in answer to each other',
      ok.every(Boolean) ? ok : [...ok, { beats, secs: Math.round(secs * 10) / 10, leading: leading.size }], [true, true]);
    FRAMES.splice(0).forEach(f => f.remove());
  }

  const CB_NET = () => window.CB.net.stats();
  const FRAMES = [];
  // PIN keeps a tab's frame in the viewport, beside the others, not under them: Chrome runs the
  // timers of frames out of view or covered late
  let pinned = 0;
  const pin = () => `position: fixed; top: 0; left: ${(pinned++ % 8) * 48}px; width: 40px; height: 40px; border: 0;`;
  window.CB = window.CB || {};
  document.dispatchEvent(new Event('DOMContentLoaded'));
  // a phase that never ends (a page kept busy) leaves this case failing in what was written last
  const ran = { label: 'every phase ran to its end', ok: false, got: 'slots', want: 'all' };
  OUT.cases.push(ran);
  try {
    for (const phase of [slots, longPoll, joins, parked, held, firstReads, early, aborted, asked, tabs, lagging]) {
      OUT.phase = ran.got = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
    Object.assign(ran, { ok: true, got: 'all' });
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  write();
})();
