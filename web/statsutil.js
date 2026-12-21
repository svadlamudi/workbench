'use strict';
// statsutil.js: pure helpers of the Stats tab (stats.js): a tile's line against the period before,
// the labels under its bars, and the list behind a bar. No DOM, so the node tests load it; the
// browser sees it as the global statsutil.
const statsutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const NOUN = { day: 'day', week: 'week', month: '30 days' };
  const THIS = { day: 'today', week: 'this week', month: 'these 30 days' };
  const BEFORE = { day: 'the day before', week: 'the week before', month: 'the 30 days before' };
  const known = (v, cover) => v != null && cover !== 'none';
  const words = (v, cover) => (!known(v, cover) ? 'not recorded' : cover === 'part' ? (+v ? `at least ${v}` : 'partly recorded') : String(v));

  // against is a tile's second line: this period against the one before, with the way it went
  // ({dir: up | down | same | '', text}), the arrow (dir) drawn before text: "↑6 from 1 the week
  // before", the change then where it came from, as Today's card says it, never the one
  // before alone, which read as the size of the change. It never repeats one number as both.
  function against(tile, period) {
    const t = tile || {}, per = THIS[period] ? period : 'week';
    if (!known(t.prev, t.prevCover)) return { dir: '', text: `${BEFORE[per]} is not recorded` };
    if (t.prevCover === 'part' && !+t.prev) return { dir: '', text: `${BEFORE[per]} is only partly recorded` };
    const from = `${words(t.prev, t.prevCover)} ${BEFORE[per]}`;
    if (t.delta == null) return { dir: '', text: from };
    if (t.delta === 0) return { dir: 'same', text: `the same as ${BEFORE[per]}` };
    return { dir: t.delta > 0 ? 'up' : 'down', text: `${Math.abs(t.delta)} from ${from}` };
  }

  // axis are the labels under a tile's bars: where they start and where they end.
  function axis(buckets, period, short) {
    const bs = list(buckets), per = THIS[period] ? period : 'week';
    return bs.length ? { from: short(bs[0].from), to: THIS[per], unit: `a bar per ${NOUN[per]}` } : { from: '', to: '', unit: '' };
  }

  // behind is the list behind one bar of a tile: {title, count, keys, note}. keys are what the
  // history names for it (ticket keys for Shipped, PR refs for the others), each once.
  function behind(tile, index, span) {
    const t = tile || {}, bs = list(t.buckets), i = index == null || index < 0 || index >= bs.length ? bs.length - 1 : index, b = bs[i];
    if (!b) return null;
    const keys = [...new Set(list(b.keys).map(String).filter(Boolean))];
    const count = words(b.value, b.cover);
    const note = !known(b.value, b.cover) ? 'The history does not reach this far back.' : !keys.length && +b.value > 0 ? 'The history keeps the count of these, not their names.' : !keys.length ? 'Nothing in this period.' : '';
    return { index: i, title: `${t.label} · ${span(b)}`, count, keys, note };
  }

  const isTicket = key => /^[A-Za-z][A-Za-z0-9]*-[A-Za-z0-9-]+$/.test(String(key)) && !String(key).includes('#');

  // FEW_BARS: a chart with this many bars or fewer above zero stays short at any window width.
  const FEW_BARS = 3;

  // isEmpty says a history read holds nothing to chart: no day with anything shipped, merged or
  // reviewed (GET /api/today/history's days).
  const MEASURES = ['shipped', 'merged', 'reviews'];
  const isEmpty = history => !list(history && history.days).some(d => d && MEASURES.some(id => +d[id] > 0));

  return { THIS, BEFORE, FEW_BARS, words, against, axis, behind, isTicket, isEmpty };
})();

if (typeof module !== 'undefined') module.exports = statsutil;
