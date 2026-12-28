'use strict';
// restartapart.js: the checks restart.html (1440 x 900) and restartnarrow.html (820, 412 and 380 wide)
// share on a dialog holding the rows of restartstub.js's SHARED, ALIKE and STALE (w129b, w129b2):
//   rows that share a key read apart as they show, cut or not; a row's number (#2) shows beside its key
//   only where its key's titles, cut, would read alike (PROJ-40's, cut everywhere but 820)
//   the turn that stopped 5 days before the restart (stoppedAt): idle, its state line, list age and
//   the agent's side in its own words, no carry on, the carry tick's count leaving it out
//   the job's foot naming a shared key's row as it reads apart, starting and in the failure sentence
//   (w130b) a row's name cut carries its whole words in its tooltip, a can't row's reason under them;
//   one shown whole has none; the preview's head shows a long name whole, wrapped where a word ends
// RSAPART(AT, m, {check, until}) runs them on the open dialog m; the job is the last of them.
window.RSAPART = async (AT, m, { check, until }) => {
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const shown = el => (el && el.getClientRects().length ? WORDCUT.shown(el) || text(el) : '');
  const rowsOf = k => $all('.rs-li', m).filter(el => text($1('.rs-key', el)) === k);
  const reads = k => rowsOf(k).map(el => [$1('.rs-key', el), $1('.rs-no', el), $1('.rs-ttl', el)].map(shown).filter(Boolean).join(' '));
  const nos = k => rowsOf(k).map(el => shown($1('.rs-no', el)));
  const prev = () => $1('.rs-prev', m), note = () => text($1('.wm-fnote', m)) || '';

  const p25 = reads('PROJ-25'), rv = reads('review-proj-30'), p40 = reads('PROJ-40');
  check(`${AT}: rows that share a key read apart as they show, review-proj-30's by #1 and #2: ${JSON.stringify([...p25, ...rv, ...p40])}`,
    [new Set(p25).size, new Set(rv).size, new Set(p40).size, nos('review-proj-30')], [3, 2, 3, ['#1', '#2']]);
  const whole = innerWidth >= 640 && innerWidth < 900;
  check(`${AT}: a row's number shows beside its key only where its key's titles, cut, would read alike: PROJ-40's ${whole ? 'whole, no number' : 'cut alike, #1 #3 #2 in the list order'}; PROJ-25's read apart, no number`,
    [rowsOf('PROJ-40').map(el => !!WORDCUT.shown($1('.rs-ttl', el))), nos('PROJ-40'), nos('PROJ-25')],
    [[!whole, !whole, !whole], whole ? ['', '', ''] : ['#1', '#3', '#2'], ['', '', '']]);
  check(`${AT}: rows that share a key: no word is cut inside`, WORDCUT.mid(m), []);

  await longNames();

  $1('.rs-ttl', rowsOf('PROJ-46')[0]).click();
  await until(() => text($1('h3 .rs-key', prev())) === 'PROJ-46', 3000, 'PROJ-46 is previewed');
  const metaOf = label => { const all = $all('.rs-meta > *', prev()).map(text), i = all.indexOf(label); return i < 0 ? null : all[i + 1]; };
  const cut = $all('.rs-li', $1('#rs-gh-cut', m).closest('.rs-g')).length;
  check(`${AT}: the turn that stopped 5 days before the restart is idle, in its own words: not cut off, no carry on, the carry tick's count leaves it out`,
    [rowsOf('PROJ-46')[0].closest('.rs-g').querySelector('.rs-gh').dataset.g, text($1('.rs-p-state', prev())), $all('.rs-say', prev()).map(el => [text($1('.h', el)), text($1('p', el))].join(' ')), metaOf('After Resume'), text($1('[data-n="carry"]', m))],
    ['idle', 'Idle · its last turn stopped 5d ago without a reply',
      ['You 5d ago Rerun the sync and tell me what failed', 'Agent no reply written This turn stopped 5d ago without a reply, before the restart.'],
      'It waits for your next prompt', `Tell the ${cut} cut off mid-turn to carry on`]);
  check(`${AT}: w129b3: the stale row's list age is its turn's (stoppedAt), as its state line has it, and its preview says nothing of being cut off`,
    [text($1('.rs-ago', rowsOf('PROJ-46')[0])), /\bcut\b/i.test($all('.rs-say', prev()).map(text).join(' '))], ['5d', false]);

  // (w130b) wordclip has fitted every row first: a row's name is cut when wordclip cut it or CSS did
  async function longNames() {
    const LONG = 'scratch-invoices-export-cursor-paging-migration', CANT = 'scratch-ledger-nightly-sync-retry-backoff-rework';
    await until(() => wordclip.settled(m), 3000, 'the rows are fitted');
    const cut = el => !!el.dataset.wclip || el.scrollWidth > el.clientWidth + 0.5, tip = el => el.getAttribute('title') || '';
    const wrong = $all('.rs-li', m).flatMap(li => $all('.rs-key, .rs-ttl', li).map(el => [el, cut(el) ? [el.textContent, li.title].filter(Boolean).join('\n') : '']))
      .filter(([el, want]) => tip(el) !== want).map(([el, want]) => `${el.textContent}: ${JSON.stringify(tip(el))} for ${JSON.stringify(want)}`);
    const long = $1('.rs-key', rowsOf(LONG)[0]), cant = rowsOf(CANT)[0], wide = innerWidth >= 640 && innerWidth < 900;
    check(`${AT}: w130b: a row's name cut carries its whole words in its tooltip, a can't row's reason under them; one shown whole has none: the long name ${wide ? 'whole' : 'cut'}`,
      [wrong, cut(long), tip(long), tip($1('.rs-key', cant)).split('\n')[0], tip($1('.rs-key', cant)).split('\n')[1] === cant.title && /\S/.test(cant.title)],
      [[], !wide, wide ? '' : LONG, wide ? '' : CANT, !wide]);
    $1('.rs-ttl', rowsOf(LONG)[0]).click();
    await until(() => text($1('h3 .rs-key', prev())) === LONG, 3000, 'the long name is previewed');
    const h3 = $1('h3', prev()), key = $1('.rs-key', h3), box = el => el.getBoundingClientRect();
    check(`${AT}: w130b: the preview's head shows the long name whole, wrapped where a word ends${innerWidth < 640 ? '' : ' or on one line'}, inside the preview`,
      [key.textContent, key.scrollWidth <= key.clientWidth + 0.5, box(key).right <= box(h3).right + 0.5, box(h3).right <= box(prev()).right + 0.5, WORDCUT.mid(h3), getComputedStyle(key).textOverflow],
      [LONG, true, true, true, [], 'clip']);
  }

  const go = $1('.wm-ft .btn.ok', m);
  await until(() => !go.hasAttribute('data-guarded'), 3000, 'the guard ends');
  $1('[data-all="0"]', m).click();
  const doc = rowsOf('PROJ-25')[1], rv1 = rowsOf('review-proj-30')[0];
  $1('[data-tick]', doc).click();
  $1('[data-tick]', rv1).click();
  RS.outcome = { [rv1.dataset.id]: { error: 'no-directory' } };
  go.click();
  await until(() => /^Resuming/.test(note()), 5000, 'the job starts');
  const starting = note();
  RS.play();
  await until(() => /did not/.test(note()), 5000, 'the job ends failed');
  check(`${AT}: the job's foot names a shared key's row as it reads apart, starting and in the failure sentence`, [starting, note()],
    ['Resuming 1 of 2 · PROJ-25 “Document the cursor in the API guide” is starting', '1 resumed. review-proj-30 #1 did not: its directory is gone. It stays stopped in Home.']);
};
