'use strict';
// commentsperfstub.js: a long review over roundsstub.js's server, for commentsperf.html (perf #7):
// ACME-12's space with 500 comments on 60 files. Rounds 1 to 39 are answered, each with 5 comments,
// 3 resolved and 2 answered and left open; round 40, sent and answered too, holds 300 comments
// open; 5 drafts are being written. LONG_IDS are round 40's comments in the order the Open tab
// lists them (by file, then line).
(() => {
  const now = Date.now(), iso = t => new Date(t).toISOString(), hour = 3600e3;
  const fileOf = i => `svc/pkg${String(i % 12).padStart(2, '0')}/handler_${String(i % 60).padStart(2, '0')}.go`;
  const comment = (id, i, extra) => ({ id, file: fileOf(i), side: 'new', start: 1 + (i % 90), end: 1 + (i % 90), anchor: `// line ${1 + (i % 90)}`,
    body: `Comment ${id}: check the retry budget here`, status: 'submitted', created: iso(now - 50 * hour), updated: iso(now - 50 * hour), ...extra });
  const comments = [], rounds = [];
  let i = 0;
  for (let n = 1; n <= 40; n++) {
    const ids = [], size = n === 40 ? 300 : 5;
    for (let k = 0; k < size; k++, i++) {
      const id = `r${n}c${k}`, resolved = n < 40 && k < 3;
      ids.push(id);
      comments.push(comment(id, i, { round: n, status: resolved ? 'resolved' : 'submitted', resolution: n < 40 ? { did: `Done in round ${n}.` } : undefined }));
    }
    rounds.push({ n, verdict: 'changes', submitted: iso(now - (45 - n) * hour), comments: ids, feedback: '', delivered: 'typed', deliveredAt: iso(now - (45 - n) * hour + 60e3),
      outcome: { text: `Round ${n} answered.`, at: iso(now - (45 - n) * hour + 1800e3) } });
  }
  for (let k = 0; k < 5; k++, i++) comments.push(comment(`d${k}`, i, { status: 'draft', round: 0 }));
  window.REVIEW = { workspace: ROUNDS.SPACE, key: 'ACME-12', round: 41, edited: [], committed: [], comments, rounds };
  const byPlace = (a, b) => a.file.localeCompare(b.file) || a.start - b.start || a.id.localeCompare(b.id);
  window.LONG_IDS = comments.filter(c => c.round === 40).sort(byPlace).map(c => c.id);
})();
