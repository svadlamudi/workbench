'use strict';
// connutil.js: whether the server can be reached, and the words that say it cannot. One place for
// the probe (PROBE_PATH every PROBE_EVERY, down after DOWN_AFTER misses in a row, slow when one goes
// PROBE_TIMEOUT unanswered) and the band's wording (WORDS, SLOW), so every surface that shows it says
// the same thing. app.js runs the one probe (CB.reach); the status bar and Home's band say what it
// found; the panes say the same words in their own block (paneutil.unreachable). No DOM, so the node
// tests load it; the browser sees the global connutil.

const connutil = (() => {
  const PROBE_PATH = '/api/asks', PROBE_EVERY = 15000, DOWN_AFTER = 2, PROBE_TIMEOUT = 8000;
  // The words are the panes' own (paneutil.unreachable with stale): a node test holds the two together.
  const WORDS = { title: "Can't reach Workbench.", detail: 'This is what it last showed.', retry: 'Try again', retryTip: 'Asks the server again now' };
  // SLOW is a server that took the probe and has not answered it (D-help-6).
  const SLOW = { title: 'Workbench is slow to answer.', detail: 'Still waiting.' };
  // SHORT is what a narrow status bar says in the sentence's place, whole (the sentence its tooltip)
  const SHORT = { down: 'Offline', slow: 'Slow to answer' };

  // reach folds one more answer of the server into whether it can be reached: {fails, down, slow}.
  // One miss is a blip; DOWN_AFTER in a row is down; one answer is up again. A probe unanswered for
  // PROBE_TIMEOUT (timedOut) is slow, not a miss: the server took it. Down wins over slow.
  function reach(prev, ok, { timedOut = false } = {}) {
    const was = +(prev && prev.fails) || 0;
    const fails = ok ? 0 : timedOut ? was : was + 1, down = fails >= DOWN_AFTER;
    return { fails, down, slow: !ok && !!timedOut && !down };
  }

  // answered says a response counts as the server answering: any status it chose itself (a 401 or a
  // 404 is still an answer); a 5xx or no response at all is a miss.
  const answered = status => +status > 0 && +status < 500;

  // line is the band's sentence for a state from reach: slow says the server is still at it, else
  // the title and what the page under it is.
  const line = state => (state && state.slow && !state.down ? `${SLOW.title} ${SLOW.detail}` : `${WORDS.title} ${WORDS.detail}`);
  // short is line's short form, for a status bar short of room
  const short = state => (state && state.slow && !state.down ? SHORT.slow : SHORT.down);

  return { PROBE_PATH, PROBE_EVERY, DOWN_AFTER, PROBE_TIMEOUT, WORDS, SLOW, SHORT, reach, answered, line, short };
})();

if (typeof module !== 'undefined') module.exports = connutil;
