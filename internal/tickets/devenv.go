//go:build darwin || linux

package tickets

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

// devenv.go: the routes of the Dashboard's Queue view of the dev env's lock (dev_env), registered
// with the ticket routes, each running the ticket tool under the CLI lock and answering as the ticket
// routes do, {ok, output}:
//   - POST /api/devenv/revoke {key, to} runs the tool's `lock revoke KEY --to TO`, the user's override:
//     the lock goes from its holder to the first waiter, and the holder queues again at the back (the
//     default), at the front (next after the new holder) or at a place counted after the hand-over,
//     which the tool keeps for a while for its session to wait again. Once it went through, the route
//     records it in the journal and tells the ticket's Claude sessions in the terminals to stop using
//     the dev env and to wait for the lock again in the window it was taken in (revokeText), typed as
//     Send Now types a review round: into a claude at work too, never into one waiting for an answer.
//     The notice goes to the ticket's own sessions, else to its other claude sessions there
//     (noticePanes); told to more than one, or to no own session, it says only the one that was using
//     the dev env acts on it. A session that cannot take the notice now gets it queued; a claude on
//     the ticket outside the terminals is the user's to tell. The answer adds notice, how it went
//     (noticeReport). To none, for a holder whose session is gone, the holder leaves the queue
//     instead: nobody is told, and the ticket's queued notices are dropped. To parked, the holder
//     waits again parked (below), which its notice says (parkedRevokeText).
//   - POST /api/devenv/queue/move {key, pos} runs `queue move KEY POS`.
//   - POST /api/devenv/queue/remove {key} runs `queue remove KEY`. Once it went through, the ticket's
//     queued notices are dropped, as its session is to wait no more, and the answer adds dropped, the
//     sessions they were for.
//   - POST /api/devenv/queue/park {key} runs `queue park KEY`: the waiter is held apart from the line,
//     never handed the lock nor dropped as dead, until the user resumes it; a ticket the lock was being
//     handed to passes it on first. POST /api/devenv/queue/resume {key, to} runs `queue resume KEY
//     --to TO`: back in line, at the back (the default), the front or a place. Once either went
//     through for a ticket that was in line, or parked, the ticket's sessions are told as a revoke's
//     are, to keep their wait running and never to requeue, remove or resume the ticket themselves
//     (parkText), or that it is back in line (resumeText), and the answer adds notice. A revoke's
//     notice still queued for them when the ticket is resumed gives way to the revoke as a session in
//     line hears it (revokeText), as they have yet to stop using the dev env.
//
// None needs a ledger entry, as the tool's commands do not: an archived ticket can still hold the lock
// or wait for it. Without a dev env each answers 503 naming the setting to set, and the dispatcher
// idles: it starts with the routes all the same, so that a dev env that appears while Workbench runs
// (one the ticket plugin's config gives, say) is dispatched with no restart.
//
// The dispatcher, started with the routes, reads the lock every noticeEvery. A lock that ran out, or a
// hand-over that lapsed, while a ticket waits that was not passed over, has the tool pass it on
// (`queue settle`, passOn), as a waiter's poll would: one whose wait is not running, kept only by its
// ticket's session, polls no more. A lock the tool handed over while its waiter's wait was not running
// (idle: its ticket keeps its place by a live Claude session, which has 15 minutes to take it up) has
// that ticket's sessions told, once per hand-over, that the lock is theirs and to take it up with the
// rejoin command (dev_env.rejoin_cmd, nudgeText), delivered as a revoke's notice is, but waiting, from
// its first try, for a terminal someone typed into lately; a nudge no session in the terminals could
// take is kept, saying why, for the Queue view to show, and one tried while the terminals could not
// be listed is tried again at the next look. The dispatcher then tries the queued notices again until
// each is typed, or dropped once it no longer applies (moot): a revoke's once its ticket took the lock
// up again (a lock only handed to it is not enough: its session has yet to hear), a nudge's once its
// hand-over was taken up, ran out or went on; either once the user took the ticket out of the queue,
// or once its session ended. A notice that told no session, or whose typing failed, is dropped too
// once it no longer applies, so that it no longer has the user tell a session. They live in memory,
// and GET /api/dashboard lists them, with those settled within noticeShown, among the dev env's. A park's
// is moot once its ticket is in line again or out of the queue, a resume's once its ticket holds the
// lock, is parked again or left the queue.

const (
	noticeEvery = 5 * time.Second  // how often the dispatcher reads the lock and tries the queued notices again
	noticeShown = 15 * time.Minute // how long GET /api/dashboard lists a notice once it settled
	// passOnRetry is how long the dispatcher leaves a lock it had the tool pass on before asking again,
	// should it still read as run out: the tool found nothing to pass on, or failed.
	passOnRetry = time.Minute
)

// The kinds of notice about the dev env's lock: the user took the lock from the ticket (revoke), the
// ticket tool handed it to the ticket while its wait was not running (nudge), the user parked the
// ticket in the queue (park) or put it back in line (resume).
const (
	noticeRevoke = "revoke"
	noticeNudge  = "nudge"
	noticePark   = "park"
	noticeResume = "resume"
)

// The states of a notice for a session: queued until it can take it, then delivered, failed (typing
// it failed) or dropped (it no longer applies); a nudge none in the terminals could take is none. A
// revoke's noticeReport is delivered, queued, or none when no session could be told.
const (
	noticeQueued    = "queued"
	noticeDelivered = "delivered"
	noticeFailed    = "failed"
	noticeDropped   = "dropped"
	noticeNone      = "none"
)

// devEnvNudges has a server's dispatcher read the lock, have the tool pass on one that ran out and nudge
// its idle hand-overs. The tests turn it off, so that the servers they build never read nor change the
// user's ledger, nor type into the user's terminals; the tests of the nudge turn it on for their own
// servers.
var devEnvNudges = true

// Where `lock revoke` queues the holder again: at the back by default, parked apart from the line, or
// for a holder whose session is gone nowhere, as nothing of it is left to wait again.
const (
	revokeToBack   = "back"
	revokeToNone   = "none"
	revokeToParked = "parked"
)

var (
	// revokeToRe is the places `lock revoke --to` takes: the back, the front, a place from 1, parked,
	// or none.
	revokeToRe = regexp.MustCompile(`^(back|front|none|parked|[1-9][0-9]{0,5})$`)
	// resumeToRe is the places `queue resume --to` takes: the back, the front or a place from 1.
	resumeToRe = regexp.MustCompile(`^(back|front|[1-9][0-9]{0,5})$`)
	// queuePosRe is the places `queue move` takes, from 1; one past the end is the back.
	queuePosRe = regexp.MustCompile(`^[1-9][0-9]{0,5}$`)
)

// errDevEnvOff answers the routes of the dev env's lock while there is none.
var errDevEnvOff = errors.New("the dev env is off: set dev_env.name (docs/configuration.md#dev_env)")

// revokeText is what the ticket's Claude sessions are told once the user took the dev env's lock from
// it, by the window it held the lock in (reason): stop using the dev env, wait for the lock again in
// that window, as the ticket tool named tool does, then redo the window's work. When it may reach a
// session that was not using the dev env (conditional), it says only the one that was acts on it.
func revokeText(env *config.DevEnvConfig, tool, key, reason string, conditional bool) string {
	w := env.Window(reason)
	text := "The user took the " + env.Name + " lock from " + key + ". " + env.Say(w.Stop, key) + " Wait for the lock again in the background " +
		"(`" + env.WaitCommand(tool, key, w.Reason) + "`), then " + env.Say(w.Redo, key)
	if conditional {
		text += " Only the session of " + key + " that was using " + env.Name + " does this; any other carries on, and does not wait for the lock."
	}
	return text
}

// parkedRevokeText is revokeText for a holder the user parked as they took the lock from it: stop using
// the dev env, and wait for the lock again, as the holder has no wait running, parked (parkedWait),
// redoing the window's work once the lock is the ticket's again.
func parkedRevokeText(env *config.DevEnvConfig, tool, key, reason string, conditional bool) string {
	w := env.Window(reason)
	text := "The user took the " + env.Name + " lock from " + key + " and parked " + key + " in its queue, apart from the line. " + env.Say(w.Stop, key) +
		parkedWait(env, tool, key, w, "Wait for the lock again", env.Say(w.Redo, key))
	if conditional {
		text += " Only the session of " + key + " that was using " + env.Name + " does this; any other carries on, and does not wait for the lock."
	}
	return text
}

// parkText is what the ticket's Claude sessions are told once the user parked the ticket, a waiter of the
// dev env's lock for a window (reason), in its queue: it keeps its wait running, parked (parkedWait),
// and goes on in that window once the lock is its own. When it may reach a session that is not the one
// waiting for the lock (conditional), it says only that one acts on it.
func parkText(env *config.DevEnvConfig, tool, key, reason string, conditional bool) string {
	w := env.Window(reason)
	text := "The user parked " + key + " in the " + env.Name + " queue, apart from the line." + parkedWait(env, tool, key, w, "Keep its wait for the lock running", env.Say(w.GoOn, key))
	if conditional {
		text += " Only the session of " + key + " that waits for the " + env.Name + " lock does this; any other carries on."
	}
	return text
}

// parkedWait is how the session of a parked ticket waits, after a sentence: wait, the words that have
// its wait for the lock (window w's) run, in the background, started again whenever it ends, as the
// ticket gets no turn until the user resumes it, while it does what needs no dev env, and never
// requeues, removes or resumes the ticket itself; once the lock is the ticket's, then.
func parkedWait(env *config.DevEnvConfig, tool, key string, w config.DevEnvWindow, wait, then string) string {
	return " " + wait + " in the background (`" + env.WaitCommand(tool, key, w.Reason) + "`), starting the wait again whenever it ends: " + key +
		" gets no turn until the user resumes it. Carry on meanwhile with work that does not need " + env.Name + "; do not requeue, remove or resume " +
		key + " yourself. Once the lock is " + key + "'s, " + then
}

// resumeText is what the ticket's Claude sessions are told once the user put the parked ticket back in
// line in the dev env's queue, a waiter for a window (reason): it gets the lock in its turn, its wait
// running on, and goes on in that window once the lock is its own. When it may reach a session that is
// not the one waiting for the lock (conditional), it says only that one acts on it.
func resumeText(env *config.DevEnvConfig, tool, key, reason string, conditional bool) string {
	w := env.Window(reason)
	text := "The user resumed " + key + " in the " + env.Name + " queue: it is back in line, and gets the lock in its turn. Keep its wait for the lock running " +
		"in the background (`" + env.WaitCommand(tool, key, w.Reason) + "`), starting it again if it ended, and once the lock is " + key + "'s, " + env.Say(w.GoOn, key)
	if conditional {
		text += " Only the session of " + key + " that waits for the " + env.Name + " lock does this; any other carries on."
	}
	return text
}

// nudgeText is what the ticket's Claude sessions are told once the dev env's lock was handed to it while
// its wait was not running (lock, an idle hand-over): the lock is the ticket's since then, in UTC as the
// lock says it, to confirm with the rejoin command within the minutes the hand-over lasts, then to go
// on in the window it waited for (the lock's reason). When it may reach a session that is not the one
// waiting for the lock (conditional), it says only that one acts on it.
func nudgeText(env *config.DevEnvConfig, tool string, lock *ledgerpkg.DevEnvLock, conditional bool) string {
	key, since := lock.Ticket, timex.ParseRFC3339(lock.Since)
	granted := ""
	if !since.IsZero() {
		granted = " (granted " + since.UTC().Format("15:04") + " UTC)"
	}
	window := timex.ParseRFC3339(lock.Expires).Sub(since).Round(time.Minute)
	if since.IsZero() || window < time.Minute {
		window = server.LockGrantIdle
	}
	text := "The " + env.Name + " lock is " + key + "'s now" + granted + ". Confirm it with `" + env.RejoinCommand(tool, key) + "` within " +
		textx.CountNoun(int(window/time.Minute), "minute") + " and " + env.Say(env.Window(lock.Reason).GoOn, key)
	if conditional {
		text += " Only the session of " + key + " that waits for the " + env.Name + " lock does this; any other carries on."
	}
	return text
}

// devEnvOps runs the Queue view's commands for the ticket routes, and keeps the notices about the lock.
type devEnvOps struct {
	o      *TicketOps
	quiet  time.Duration // how long a terminal goes without input before a queued notice is typed into it
	nudges bool          // the dispatcher nudges idle hand-overs (devEnvNudges)

	stop        chan struct{} // closed to stop the dispatcher
	stopOnce    sync.Once
	dispatching bool // the routes started the dispatcher

	mu       sync.Mutex
	notices  []ledgerpkg.DevEnvNotice // the queued ones, then the settled ones kept for noticeShown, by when they were made
	nudged   string                   // the idle hand-over nudged last, ticket@since: once per hand-over
	passedOn string                   // the lock run out the tool was last asked to pass on, ticket@since@expires
	passedAt time.Time                // when it was asked
	passErr  string                   // what the tool said when it last failed to, logged once
	looked   time.Time                // the dispatcher's last look, by the wall clock
}

func newDevEnvOps(o *TicketOps) *devEnvOps {
	return &devEnvOps{o: o, quiet: review.ReviewQuiet, nudges: devEnvNudges, stop: make(chan struct{})}
}

// routes registers the routes, and starts the dispatcher, which stops with the server and idles while
// there is no dev env.
func (q *devEnvOps) routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/devenv/revoke", q.o.Handle(q.o.NeedsTool(q.needsEnv(q.handleRevoke))))
	mux.HandleFunc("POST /api/devenv/queue/move", q.o.Handle(q.o.NeedsTool(q.needsEnv(q.handleMove))))
	mux.HandleFunc("POST /api/devenv/queue/remove", q.o.Handle(q.o.NeedsTool(q.needsEnv(q.handleRemove))))
	mux.HandleFunc("POST /api/devenv/queue/park", q.o.Handle(q.o.NeedsTool(q.needsEnv(q.handlePark))))
	mux.HandleFunc("POST /api/devenv/queue/resume", q.o.Handle(q.o.NeedsTool(q.needsEnv(q.handleResume))))
	q.dispatching = true
	go q.dispatch(noticeEvery, q.stop)
	q.o.S.OnStop(func(time.Time) { q.StopDispatch() })
}

// needsEnv answers 503 for a route of the dev env's lock while there is none.
func (q *devEnvOps) needsEnv(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if q.o.S.Cfg.EffectiveDevEnv() == nil {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, errDevEnvOff)
			return
		}
		h(w, r)
	}
}

func (q *devEnvOps) StopDispatch() { q.stopOnce.Do(func() { close(q.stop) }) }

// devEnvRevoked is what POST /api/devenv/revoke, /queue/park and /queue/resume answer: how the tool's
// command went, and once it went through, how its notice reached the ticket's sessions.
type devEnvRevoked struct {
	OK     bool          `json:"ok"`
	Output string        `json:"output"`
	Notice *noticeReport `json:"notice,omitempty"`
}

// noticeReport is how a revoke's notice went: delivered once every session in the terminals it went
// to took it, queued while one waits to, else none; outside when a claude on the ticket runs outside
// the terminals, which the user is to tell whatever the state; detail says, session by session, how it
// went and why it waits or could not go, and of the claude outside; text is the notice, for the user
// to give a session that could not be told.
type noticeReport struct {
	State    string                   `json:"state"`
	Outside  bool                     `json:"outside"`
	Detail   string                   `json:"detail"`
	Text     string                   `json:"text"`
	Sessions []ledgerpkg.DevEnvNotice `json:"sessions"`

	unreached string // who of the ticket could not be told, and why: a claude outside the terminals, or none in them
	unlisted  bool   // the terminals could not be listed, so that no session was tried
}

func (q *devEnvOps) handleRevoke(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key, to := v.Get("key"), cmp.Or(v.Get("to"), revokeToBack)
	switch {
	case !keys.TicketKeyRe.MatchString(key):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	case !revokeToRe.MatchString(to):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad to %q: back, front, parked, none or a place from 1", to))
		return
	}
	env := q.o.S.Cfg.EffectiveDevEnv()
	reason := q.lockReason(env.Name, key)
	st, ok := q.o.RunLocked(w, r, "lock", "revoke", key, "--to", to)
	if !ok {
		return
	}
	res := devEnvRevoked{OK: st.OK(), Output: st.Output}
	switch {
	case !st.OK():
	case to == revokeToNone:
		q.revoked(key)
		q.drop(key, "", "dropped, as the user took the "+env.Name+" lock from "+key+", whose session is gone")
	default:
		q.revoked(key)
		q.drop(key, noticeNudge, "dropped, as the user took the "+env.Name+" lock from "+key)
		say := revokeText
		if to == revokeToParked {
			q.drop(key, noticeResume, "dropped, as the user parked "+key+" in the "+env.Name+" queue")
			say = parkedRevokeText
		}
		n := q.notify(context.WithoutCancel(r.Context()), noticeRevoke, key, timex.RFC3339(q.o.Now()), false, func(conditional bool) string {
			return say(env, q.o.S.Cfg.ToolName(), key, reason, conditional)
		})
		res.Notice = &n
	}
	httpx.WriteJSON(w, res)
}

// lockReason is why the ticket holds the lock of the dev env named env, the window it took it for; ""
// while it holds none.
func (q *devEnvOps) lockReason(env, key string) string {
	var l ledgerpkg.Ledger
	if s := l.DevEnv(q.o.S.Cfg.EffectiveTicketsDir(), env, q.o.Now(), nil); s != nil && s.Lock != nil && s.Lock.Ticket == key {
		return s.Lock.Reason
	}
	return ""
}

func (q *devEnvOps) handleMove(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key, pos := v.Get("key"), v.Get("pos")
	switch {
	case !keys.TicketKeyRe.MatchString(key):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	case !queuePosRe.MatchString(pos):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad pos %q: a place from 1", pos))
		return
	}
	if st, ok := q.o.RunLocked(w, r, "queue", "move", key, pos); ok {
		httpx.WriteJSON(w, cliAnswer(st))
	}
}

func (q *devEnvOps) handleRemove(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key := v.Get("key")
	if !keys.TicketKeyRe.MatchString(key) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	st, ok := q.o.RunLocked(w, r, "queue", "remove", key)
	if !ok {
		return
	}
	res := cliAnswer(st)
	if st.OK() {
		if sessions := q.drop(key, "", "dropped, as the user took "+key+" out of the "+q.o.S.Cfg.EffectiveDevEnv().Name+" queue"); len(sessions) > 0 {
			res["dropped"] = sessions
		}
	}
	httpx.WriteJSON(w, res)
}

// handlePark parks a waiter, or the ticket the lock is being handed to, and tells its sessions to keep
// their wait running, parked (parkText), unless it was parked already.
func (q *devEnvOps) handlePark(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key := v.Get("key")
	if !keys.TicketKeyRe.MatchString(key) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	}
	env := q.o.S.Cfg.EffectiveDevEnv()
	reason, parked := q.waitOf(env.Name, key)
	st, ok := q.o.RunLocked(w, r, "queue", "park", key)
	if !ok {
		return
	}
	res := devEnvRevoked{OK: st.OK(), Output: st.Output}
	if st.OK() && parked == "" {
		why := "dropped, as the user parked " + key + " in the " + env.Name + " queue"
		q.drop(key, noticeResume, why)
		q.drop(key, noticeNudge, why)
		n := q.notify(context.WithoutCancel(r.Context()), noticePark, key, timex.RFC3339(q.o.Now()), false, func(conditional bool) string {
			return parkText(env, q.o.S.Cfg.ToolName(), key, reason, conditional)
		})
		res.Notice = &n
	}
	httpx.WriteJSON(w, res)
}

// handleResume puts a parked waiter back in line where to says, and tells its sessions it is (resumeText);
// one that was not parked is left as it is, its sessions told nothing. A revoke's notice still queued for
// them, as of Park… on the holder, which they have yet to hear and which would tell them they are parked,
// is dropped, and they are told the revoke as a session in line hears it (revokeText) instead: to stop
// using the dev env and wait for the lock again.
func (q *devEnvOps) handleResume(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key, to := v.Get("key"), cmp.Or(v.Get("to"), revokeToBack)
	switch {
	case !keys.TicketKeyRe.MatchString(key):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
		return
	case !resumeToRe.MatchString(to):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad to %q: back, front or a place from 1", to))
		return
	}
	env := q.o.S.Cfg.EffectiveDevEnv()
	reason, parked := q.waitOf(env.Name, key)
	st, ok := q.o.RunLocked(w, r, "queue", "resume", key, "--to", to)
	if !ok {
		return
	}
	res := devEnvRevoked{OK: st.OK(), Output: st.Output}
	if st.OK() && parked != "" {
		why := "dropped, as the user resumed " + key + " in the " + env.Name + " queue"
		q.drop(key, noticePark, why)
		kind, say := noticeResume, resumeText
		if len(q.drop(key, noticeRevoke, why+": its session hears of the revoke in line instead")) > 0 {
			kind, say = noticeRevoke, revokeText
		}
		n := q.notify(context.WithoutCancel(r.Context()), kind, key, timex.RFC3339(q.o.Now()), false, func(conditional bool) string {
			return say(env, q.o.S.Cfg.ToolName(), key, reason, conditional)
		})
		res.Notice = &n
	}
	httpx.WriteJSON(w, res)
}

// waitOf is why the ticket waits for the lock of the dev env named env, the window it waits for (the
// lock's reason while the lock is being handed to it), and since when it is parked; "" for either it
// lacks.
func (q *devEnvOps) waitOf(env, key string) (reason, parked string) {
	s := q.read(env)
	if s == nil {
		return "", ""
	}
	if i := slices.IndexFunc(s.Queue, func(w ledgerpkg.DevEnvWaiter) bool { return w.Ticket == key }); i >= 0 {
		return s.Queue[i].Reason, s.Queue[i].Parked
	}
	if s.Lock != nil && s.Lock.Ticket == key {
		return s.Lock.Reason, ""
	}
	return "", ""
}

// revoked records in the journal that the user took the lock from the ticket: the watcher sees a
// release and the ticket joining the queue again, as a release followed by a new wait would look.
func (q *devEnvOps) revoked(key string) {
	line := journal.JournalLine{At: timex.RFC3339(q.o.Now()), Kind: journal.JournalKindLock, Key: journal.JournalStr(key), To: JournalRevoked}
	if err := journal.JournalAppend(journal.JournalDir(q.o.S.Cfg), line); err != nil {
		slog.Warn("cannot write to the journal", "ticket", key, "error", err)
	}
}

// notify tells the ticket's Claude sessions in the terminals a notice of a kind about the dev env's lock
// (see tell), worded by text, which says only the session it concerns acts on it when it may reach
// others (conditional): its own sessions, those working the ticket, which take the lock, else its
// other claude sessions there (noticePanes). Each that cannot take the notice now gets it queued.
// A claude on the ticket outside the terminals is the user's to tell. at is when what it tells of
// happened: the revoke, or the hand-over; background, that nobody asked for it just now (a nudge).
func (q *devEnvOps) notify(ctx context.Context, kind, key, at string, background bool, text func(conditional bool) string) noticeReport {
	o := q.o
	rep := noticeReport{State: noticeNone, Text: text(false), Sessions: []ledgerpkg.DevEnvNotice{}}
	if err := o.Term.Ready(); err != nil {
		rep.Detail = "nothing could be typed, as the terminals are off: " + err.Error()
		rep.unreached = rep.Detail
		return rep
	}
	panes, err := o.Panes()
	if err != nil {
		rep.Detail = "cannot list the terminals: " + err.Error()
		rep.unreached, rep.unlisted = rep.Detail, true
		return rep
	}
	t, _, err := o.LedgerEntry(key)
	if err != nil { // archived: the sessions registered to it still name it
		t = ledgerpkg.LedgerTicket{Key: key}
	}
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
	targets, own := noticePanes(panes, key, o.ConversationsOf(t), procs, reg.Parent)
	outside := o.OutsideClaude(procs, panes, t, reg.Parent)
	rep.Outside = outside != nil
	told := len(targets)
	if rep.Outside {
		told++
	}
	rep.Text = text(told > 1 || !own && len(targets) > 0)
	var parts []string
	for _, pane := range targets {
		n := ledgerpkg.DevEnvNotice{Kind: kind, Ticket: key, Session: pane.Session, At: at, Text: rep.Text}
		q.tell(&n, pane, procs, reg.Parent, background)
		q.keep(n)
		rep.Sessions = append(rep.Sessions, n)
		who := n.Session
		if !own {
			who += ", a claude on " + key + " but not its ticket session"
		}
		parts = append(parts, who+": "+n.Detail)
	}
	switch {
	case outside != nil:
		rep.unreached = fmt.Sprintf("claude (pid %d) runs %s outside Workbench's terminals, in %s: tell it yourself", outside.PID, key, o.Tilde(outside.CWD))
	case len(targets) == 0:
		rep.unreached = key + " has no live Claude session in Workbench's terminals to tell"
	}
	if rep.unreached != "" {
		parts = append(parts, rep.unreached)
	}
	rep.Detail = strings.Join(parts, "; ")
	some := func(state string) bool {
		return slices.ContainsFunc(rep.Sessions, func(n ledgerpkg.DevEnvNotice) bool { return n.State == state })
	}
	switch {
	case some(noticeQueued):
		rep.State = noticeQueued
	case some(noticeDelivered) && !some(noticeFailed):
		rep.State = noticeDelivered
	}
	return rep
}

// noticePanes are the live Claude panes a notice goes to, a revoke's or a nudge's, the active pane of
// each session: the ticket's own sessions in the terminals (OwnsTicket), else, as Send Now falls back
// to them (TicketPane), its other claude sessions there, tagged with its key, or tagged with no ticket
// and on a conversation registered to it (ids), any of which may have taken the lock. own says which
// they are.
func noticePanes(panes []board.TmuxPane, key string, ids map[string]bool, procs []ledgerpkg.ClaudeProc, parent func(int) int) (out []*board.TmuxPane, own bool) {
	var others []*board.TmuxPane
	for _, p := range tickettool.PanesBySession(panes) {
		if p.Dead || terminal.PaneAgent(p) != keys.SessionClaude {
			continue
		}
		proc := tickettool.PaneProc(procs, p, parent)
		switch {
		case terminal.OwnsTicket(key, p.Session, p.Kind, p.Role, p.Ticket):
			out = append(out, p)
		case p.Ticket == key || p.Ticket == "" && (ids[p.ClaudeSession] || proc != nil && ids[proc.SessionID]):
			others = append(others, p)
		}
	}
	if len(out) > 0 {
		return out, true
	}
	return others, false
}

// tell types the notice into a pane's claude as Send Now types a round (promptable): into one at work
// too, which Claude Code runs once its turn ends, but never into one waiting for an answer, one that
// has not registered or one whose screen shows neither its turn nor its prompt, nor while another
// prompt goes to the ticket's session (a submit or a review round holds its submit slot): then the
// notice is queued. Typed in the background (a nudge, or a notice tried again), it also waits for a
// terminal someone typed into within q.quiet, so that it never lands in text typed but not sent; a
// revoke's first try follows the user's click in the Queue view.
func (q *devEnvOps) tell(n *ledgerpkg.DevEnvNotice, pane *board.TmuxPane, procs []ledgerpkg.ClaudeProc, parent func(int) int, background bool) {
	o := q.o
	n.Updated = timex.RFC3339(o.Now())
	held, free := o.ClaimSubmit(n.Ticket, "the "+o.S.Cfg.EffectiveDevEnv().Name+" notice of "+n.Ticket+" is being typed")
	if !free {
		n.State, n.Detail = noticeQueued, "queued while "+held
		return
	}
	defer o.ReleaseSubmit(n.Ticket)
	if at := terminal.InputLogOf(o.S).At(pane.Session); background && !at.IsZero() && o.Now().Sub(at) < q.quiet {
		n.State, n.Detail = noticeQueued, fmt.Sprintf("queued, as it got input %s ago", max(o.Now().Sub(at), 0).Round(time.Second))
		return
	}
	working, conflict := o.Promptable(tickettool.PaneProc(procs, pane, parent), pane, tickettool.PassBusy)
	switch {
	case conflict != nil && conflict.Reason == "waiting":
		n.State, n.Detail = noticeQueued, "queued while it waits for an answer ("+conflict.Detail+")"
		return
	case conflict != nil:
		n.State, n.Detail = noticeQueued, "queued: "+conflict.Detail
		return
	}
	switch err := o.TypePrompt(pane.Session, n.Text); {
	case errors.Is(err, tickettool.ErrNotEntered):
		n.State, n.Detail = noticeFailed, "typed, but its Enter failed: press Enter in its terminal"
	case err != nil:
		n.State, n.Detail = noticeFailed, "cannot type into it: "+err.Error()
	case working:
		n.State, n.Detail = noticeDelivered, "typed while it works: Claude Code runs it once its turn ends"
	default:
		n.State, n.Detail = noticeDelivered, "typed into its idle claude"
	}
}

// keep keeps a notice in place of the one of its kind kept for its ticket's session (a revoke's
// before, a nudge of the hand-over before), forgetting those settled over noticeShown ago.
func (q *devEnvOps) keep(n ledgerpkg.DevEnvNotice) {
	q.mu.Lock()
	defer q.mu.Unlock()
	cutoff := q.o.Now().Add(-noticeShown)
	q.notices = slices.DeleteFunc(q.notices, func(x ledgerpkg.DevEnvNotice) bool {
		return x.Kind == n.Kind && x.Ticket == n.Ticket && x.Session == n.Session || x.State != noticeQueued && timex.ParseRFC3339(x.Updated).Before(cutoff)
	})
	q.notices = append(q.notices, n)
}

// list is the notices queued and those settled within noticeShown, in the order they were made.
func (q *devEnvOps) list() []ledgerpkg.DevEnvNotice {
	q.mu.Lock()
	defer q.mu.Unlock()
	cutoff := q.o.Now().Add(-noticeShown)
	out := []ledgerpkg.DevEnvNotice{}
	for _, n := range q.notices {
		if n.State == noticeQueued || !timex.ParseRFC3339(n.Updated).Before(cutoff) {
			out = append(out, n)
		}
	}
	return out
}

// queued is the notices queued.
func (q *devEnvOps) queued() []ledgerpkg.DevEnvNotice {
	q.mu.Lock()
	defer q.mu.Unlock()
	return slices.DeleteFunc(slices.Clone(q.notices), func(n ledgerpkg.DevEnvNotice) bool { return n.State != noticeQueued })
}

// dispatch reads the lock and tries the queued notices again every interval until stop closes (see
// dispatchOnce).
func (q *devEnvOps) dispatch(every time.Duration, stop <-chan struct{}) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			q.dispatchOnce(context.Background())
		}
	}
}

// dispatchOnce has a lock run out passed on (passOn) and nudges the ticket of an idle hand-over
// (nudge), both with q.nudges; drops the notices that told no session or failed once they no longer
// apply (dropMoot); then tries each queued notice again, as tell types it: dropped once it no longer
// applies by the lock as it is now (moot), or once its session ended. A notice made again meanwhile,
// by another revoke or hand-over, stays as it is. With nothing to pass on, nudge or look at, it reads
// nothing. The first look after a gap of over LockQueueGrace passes nothing on, as the ticket tool's
// waiter just woken drops nobody: the machine was most likely asleep, the waiters suspended along with
// the dispatcher and yet to poll, which the tool would take for dead.
func (q *devEnvOps) dispatchOnce(ctx context.Context) {
	q.o.S.Mu.Lock()
	view := q.o.S.Cfg.DevEnvView() // the Settings page writes the config under the server's lock
	q.o.S.Mu.Unlock()
	cfg := view.EffectiveDevEnv()
	if cfg == nil || !q.nudges && !q.open() {
		return
	}
	o, env := q.o, cfg.Name
	q.mu.Lock()
	now := o.Now().Round(0)
	woke := !q.looked.IsZero() && now.Sub(q.looked) > ledgerpkg.LockQueueGrace
	q.looked = now
	q.mu.Unlock()
	devEnv := q.read(env)
	if q.nudges && !woke && q.passOn(ctx, env, devEnv) {
		devEnv = q.read(env)
	}
	var lock *ledgerpkg.DevEnvLock
	if devEnv != nil {
		lock = devEnv.Lock
	}
	if q.nudges {
		q.nudge(ctx, lock)
	}
	q.dropMoot(devEnv, env)
	queued := q.queued()
	if len(queued) == 0 {
		return
	}
	panes, err := o.Panes()
	if err != nil {
		return
	}
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
	for _, n := range queued {
		was := n
		pane := sessionPane(panes, n.Session)
		if why := moot(n, devEnv, env); why != "" {
			n.State, n.Detail, n.Updated = noticeDropped, why, timex.RFC3339(o.Now())
		} else if pane == nil || pane.Dead || terminal.PaneAgent(pane) != keys.SessionClaude {
			n.State, n.Detail, n.Updated = noticeDropped, "dropped, as its session ended", timex.RFC3339(o.Now())
		} else {
			q.tell(&n, pane, procs, reg.Parent, true)
		}
		q.settle(was, n)
	}
}

// moot is why a notice, queued or the user's to give a session, no longer applies by the lock of the
// dev env named env and its queue as they are now (s), "" while it does. A revoke's is moot once its
// ticket took the lock up again, which its session then holds rightly; a lock only handed to the
// ticket in its turn keeps it going, as its session has yet to hear of the revoke, and the notice's
// wait is what takes that lock up. A nudge's is moot once its hand-over was taken up, ran out, or
// ended: the lock went on, or went free. A park's is moot once its ticket is no longer parked: back in
// line, or out of the queue; a resume's once its ticket took the lock up, was parked again, or is
// neither in the queue nor handed the lock.
func moot(n ledgerpkg.DevEnvNotice, s *ledgerpkg.DevEnvState, env string) string {
	var lock *ledgerpkg.DevEnvLock
	if s != nil {
		lock = s.Lock
	}
	holds := lock != nil && lock.Ticket == n.Ticket
	switch n.Kind {
	case noticePark:
		if s.Parked(n.Ticket) == "" {
			return "dropped, as " + n.Ticket + " is no longer parked in the " + env + " queue"
		}
		return ""
	case noticeResume:
		waits := s != nil && slices.ContainsFunc(s.Queue, func(w ledgerpkg.DevEnvWaiter) bool { return w.Ticket == n.Ticket })
		switch {
		case holds && lock.Hold() == ledgerpkg.LockActive:
			return "dropped, as " + n.Ticket + " holds the " + env + " lock"
		case s.Parked(n.Ticket) != "":
			return "dropped, as " + n.Ticket + " is parked in the " + env + " queue again"
		case !waits && !holds:
			return "dropped, as " + n.Ticket + " is no longer in the " + env + " queue"
		}
		return ""
	case noticeNudge:
	default:
		if holds && lock.Hold() == ledgerpkg.LockActive {
			return "dropped, as " + n.Ticket + " holds the " + env + " lock again"
		}
		return ""
	}
	switch {
	case lock == nil || lock.Ticket != n.Ticket || lock.Since != n.At:
		return "dropped, as the hand-over to " + n.Ticket + " ended"
	case !lock.Granted:
		return "dropped, as " + n.Ticket + " took the " + env + " lock up"
	case lock.State != ledgerpkg.LockActive:
		return "dropped, as the hand-over to " + n.Ticket + " ran out"
	}
	return ""
}

// read is the lock of the dev env named env and its queue as the ticket tool left them, with no Claude
// session known to keep a waiter alive.
func (q *devEnvOps) read(env string) *ledgerpkg.DevEnvState {
	var l ledgerpkg.Ledger
	return l.DevEnv(q.o.S.Cfg.EffectiveTicketsDir(), env, q.o.Now(), nil)
}

// passOn has the ticket tool pass on a lock that ran out, or a hand-over that lapsed, while a ticket
// neither passed over nor parked waits for it (`queue settle`), as that waiter's poll would: one whose wait
// is not running, kept only by its ticket's session, polls no more. The tool judges which waiters live.
// It asks once per lock, again only after passOnRetry, waiting at most noticeEvery for another command
// of the tool to end; true once the tool ran. A failure is logged once, naming the dev env, env.
func (q *devEnvOps) passOn(ctx context.Context, env string, devEnv *ledgerpkg.DevEnvState) bool {
	if devEnv == nil || devEnv.Lock == nil || devEnv.Lock.State != ledgerpkg.LockExpired ||
		!slices.ContainsFunc(devEnv.Queue, func(w ledgerpkg.DevEnvWaiter) bool {
			return w.Ticket != devEnv.Lock.Ticket && w.Passed == "" && w.Parked == ""
		}) {
		return false
	}
	o := q.o
	lock := devEnv.Lock.Ticket + "@" + devEnv.Lock.Since + "@" + devEnv.Lock.Expires
	q.mu.Lock()
	asked := q.passedOn == lock && o.Now().Sub(q.passedAt) < passOnRetry
	q.mu.Unlock()
	if asked {
		return false
	}
	wait, cancel := context.WithTimeout(ctx, noticeEvery)
	defer cancel()
	if o.LockCLI(wait) != nil {
		return false
	}
	st := o.RunCLI(context.WithoutCancel(ctx), "queue", "settle")
	o.UnlockCLI()
	failure := ""
	if !st.OK() {
		failure = st.Output
	}
	q.mu.Lock()
	q.passedOn, q.passedAt = lock, o.Now()
	report := failure != "" && failure != q.passErr
	q.passErr = failure
	q.mu.Unlock()
	if report {
		slog.Warn("cannot pass the "+env+" lock on", "cmd", st.Cmd, "output", failure)
	}
	return true
}

// nudge tells the ticket of an idle hand-over (lock: handed over while its wait was not running) that
// the lock is its own, once per hand-over, as notify tells a revoke, but in the background: never into
// a terminal someone typed into lately. Who of the ticket could not be told, a claude outside the
// terminals or none in them, is kept as a nudge of no session, settled, saying so, with the text for
// the user to give it; with the terminals not listed, the next look tries again.
func (q *devEnvOps) nudge(ctx context.Context, lock *ledgerpkg.DevEnvLock) {
	if lock == nil || !lock.IdleGrant() {
		return
	}
	grant := lock.Ticket + "@" + lock.Since
	q.mu.Lock()
	done := q.nudged == grant
	q.nudged = grant
	q.mu.Unlock()
	if done {
		return
	}
	env := q.o.S.Cfg.EffectiveDevEnv()
	rep := q.notify(ctx, noticeNudge, lock.Ticket, lock.Since, true, func(conditional bool) string {
		return nudgeText(env, q.o.S.Cfg.ToolName(), lock, conditional)
	})
	switch {
	case rep.unlisted:
		q.mu.Lock()
		if q.nudged == grant {
			q.nudged = ""
		}
		q.mu.Unlock()
	case rep.unreached != "":
		q.keep(ledgerpkg.DevEnvNotice{Kind: noticeNudge, Ticket: lock.Ticket, State: noticeNone, Detail: rep.unreached, At: lock.Since,
			Updated: timex.RFC3339(q.o.Now()), Text: rep.Text})
	}
}

// unsettled reports a notice that told no session (none) or whose typing failed: the user is to tell
// its session, until it no longer applies.
func unsettled(n ledgerpkg.DevEnvNotice) bool {
	return n.State == noticeNone || n.State == noticeFailed
}

// open reports notices the dispatcher looks at: those queued, and those still listed that the user is
// to give a session (unsettled), which it drops once they no longer apply.
func (q *devEnvOps) open() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	cutoff := q.o.Now().Add(-noticeShown)
	return slices.ContainsFunc(q.notices, func(n ledgerpkg.DevEnvNotice) bool {
		return n.State == noticeQueued || unsettled(n) && !timex.ParseRFC3339(n.Updated).Before(cutoff)
	})
}

// dropMoot drops the notices the user is to give a session (unsettled) once they no longer apply by the
// lock of the dev env named env and its queue as they are now (s, moot), so that none has the user tell
// a session of a hand-over that ended, a revoke of a lock its ticket took up again, or a park or a
// resume undone since.
func (q *devEnvOps) dropMoot(s *ledgerpkg.DevEnvState, env string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for i, n := range q.notices {
		if !unsettled(n) {
			continue
		}
		if why := moot(n, s, env); why != "" {
			q.notices[i].State, q.notices[i].Detail, q.notices[i].Updated = noticeDropped, why, timex.RFC3339(q.o.Now())
		}
	}
}

// drop drops the ticket's queued notices of a kind ("" for any), saying why, and reports the sessions
// they were for.
func (q *devEnvOps) drop(key, kind, why string) []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	var sessions []string
	for i, n := range q.notices {
		if n.Ticket == key && n.State == noticeQueued && (kind == "" || n.Kind == kind) {
			q.notices[i].State, q.notices[i].Detail, q.notices[i].Updated = noticeDropped, why, timex.RFC3339(q.o.Now())
			sessions = append(sessions, n.Session)
		}
	}
	return sessions
}

// settle puts what became of a queued notice in its place, unless a revoke made it again meanwhile.
func (q *devEnvOps) settle(was, now ledgerpkg.DevEnvNotice) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if i := slices.Index(q.notices, was); i >= 0 {
		q.notices[i] = now
	}
}

// sessionPane is the active pane of the tmux session named name; nil when it is gone.
func sessionPane(panes []board.TmuxPane, name string) *board.TmuxPane {
	for _, p := range tickettool.PanesBySession(panes) {
		if p.Session == name {
			return p
		}
	}
	return nil
}

const JournalRevoked = "revoked" // the user took the lock from its holder
