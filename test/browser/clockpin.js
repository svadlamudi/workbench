'use strict';
// clockpin.js: a page whose cases read the calendar (a weekday's name, today, yesterday) loads this
// before any other script. Its clock starts at PIN, a fixed local time (Saturday 2026-12-19 12:00, the
// same weekday and date in every time zone), and runs on from there at the real pace, so no case
// depends on the day or hour it runs (w133a, w133f). The page keeps that one clock through its reloads
// (its offset is kept in sessionStorage). Date() and new Date() read it, Date.now() too; a date given in
// full is as it was. A case may still move Date.now for a while and put it back.
(() => {
  const Real = Date, real = Real.now.bind(Real), PIN = new Real(2026, 11, 19, 12, 0, 0).getTime(), KEY = 'clockpin.offset';
  const kept = sessionStorage.getItem(KEY), off = kept === null ? PIN - real() : +kept;
  sessionStorage.setItem(KEY, String(off));
  const now = () => real() + off;
  function Pinned(...a) {
    if (!new.target) return new Real(now()).toString();
    return a.length ? new Real(...a) : new Real(now());
  }
  Pinned.prototype = Real.prototype;
  Object.assign(Pinned, { now, parse: Real.parse, UTC: Real.UTC });
  window.Date = Pinned;
  window.CLOCK_PIN = PIN;
})();
