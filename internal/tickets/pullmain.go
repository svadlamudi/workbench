//go:build darwin || linux

package tickets

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/memo"
	"github.com/svadlamudi/workbench/internal/review"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

const (
	mainBranch         = "main"
	mainRef            = "refs/remotes/origin/main"
	mainReadTimeout    = 20 * time.Second // each read-only git command of a repo
	mainMaxUncommitted = 50               // uncommitted files listed of a repo
)

// Why POST /api/workspace/pull-main sends nothing for the repos as they are (mainConflict).
const (
	conflictUpToDate   = "up-to-date"  // no repo is behind origin/main
	conflictRefused    = "refused"     // a choice does not fit its repo
	conflictAllSkipped = "all-skipped" // every repo is left alone
)

// mainFetchTimeout bounds a repo's fetch of origin main. A variable, so that tests run out of time.
var mainFetchTimeout = time.Minute

// The strategies Pull in offers a repo (mainOffers), as the pull's message names them.
const (
	mainRebase = "rebase" // its commits replayed on origin/main, each conflict fix amended into the commit being replayed
	mainSquash = "squash" // rebased, then its commits squashed into one with the first one's message
	mainMerge  = "merge"  // origin/main merged in, the conflict fixes in the merge commit
	mainUpdate = "update" // a branch with no commit of its own moved to origin/main, its uncommitted work kept, its conflicts resolved
	mainSkip   = "skip"   // left alone
)

// mainStrategies are the strategies in the order a repo's row offers them.
var mainStrategies = []string{mainRebase, mainSquash, mainMerge, mainUpdate, mainSkip}

// What Push when done does after a strategy (mainOffer.Push).
const (
	mainForcePush = "force" // git push --force-with-lease --force-if-includes, after either rebase
	mainPlainPush = "push"  // after a merge
)

// mainRepoNameRe is a repo's name the pull's message can carry, one word of its choices: a repo of
// another name is left alone.
var mainRepoNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

// mainFetchArgs fetch origin's main into refs/remotes/origin/main and nothing else: no tag, no ref
// pruned, no submodule, no FETCH_HEAD, and no maintenance run in the user's clone after.
var mainFetchArgs = []string{"fetch", "--quiet", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-write-fetch-head",
	"--no-auto-maintenance", "origin", "+refs/heads/" + mainBranch + ":" + mainRef}

// mainOps marks a worktree in the middle of an operation, by the file git keeps for it while it runs,
// which Pull in leaves to be finished or aborted first.
var mainOps = []struct{ file, op string }{
	{"rebase-merge", "rebase"}, {"rebase-apply", "rebase"}, {"MERGE_HEAD", "merge"}, {"CHERRY_PICK_HEAD", "cherry-pick"}, {"REVERT_HEAD", "revert"},
}

// mainWaits are the conflicts a pull waits out in the queue: its claude finishes its turn (and its helpers end), gets its
// answer, registers, or its terminal goes quiet.
var mainWaits = []string{"busy", "waiting", tickettool.ReasonHelpers}

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerPullMain) }

// pullMainsBySrv holds each server's Pull in latest main.
var pullMainsBySrv serverpkg.PerServer // *server -> *pullMain

// registerPullMain adds the routes where terminals are allowed: Pull in types into them, and a
// status runs git through the login shell, as the ticket routes run programs. It starts the
// dispatcher of the queued pulls, which stops with Workbench.
func registerPullMain(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	pm := &pullMain{s: s, stop: make(chan struct{}), fetchedAt: map[string]time.Time{}, reads: memo.Memo[mainStatus]{TTL: -1}, queue: map[string]*mainQueued{}, last: map[string]mainLast{}}
	pullMainsBySrv.Store(s, pm)
	mux.HandleFunc("GET /api/workspace/main-status", pm.handle(pm.handleStatus))
	mux.HandleFunc("POST /api/workspace/pull-main", pm.handle(pm.handlePull))
	go pm.dispatch(review.ReviewEvery, pm.stop)
	s.OnStop(func(time.Time) { pm.StopDispatch() })
}

// pullMain serves a server's Pull in latest main.
type pullMain struct {
	s       *serverpkg.Server
	fetches sync.Map // by workspace: a *sync.Mutex its fetches take turns on

	stop     chan struct{} // closed to stop the dispatcher
	stopOnce sync.Once

	mu        sync.Mutex
	fetchedAt map[string]time.Time   // by workspace: when its last fetch that reached origin ended
	reads     memo.Memo[mainStatus]  // by workspace: the reads of fetch=0 out, which the tabs asking meanwhile share
	repos     memo.Memo[mainRepo]    // each repo's read without a fetch, by what it depends on (keptMainRepo)
	queue     map[string]*mainQueued // by workspace: the pull waiting for its ticket's claude
	last      map[string]mainLast    // by workspace: how the last pull to leave its queue left it
}

func (pm *pullMain) StopDispatch() { pm.stopOnce.Do(func() { close(pm.stop) }) }

// MainPick is a pull as the dialog chose it: each repo's choice by name, every repo of the ticket
// named, those the request left out skipped, and the message that says them.
type MainPick struct {
	Prompt string                       `json:"prompt"` // pullMainPrompt's
	Repos  map[string]review.MainChoice `json:"repos"`
}

// mainQueued is a pull held back while its ticket's claude could not take it, which the dispatcher
// types once it can, or Send Now at once.
type mainQueued struct {
	Key string `json:"key"`
	MainPick
	QueuedAt  time.Time                 `json:"queuedAt"`
	Conflict  tickettool.SubmitConflict `json:"conflict"`            // why its last try did not type it
	Attempts  int                       `json:"attempts,omitempty"`  // its tries that failed
	LastError string                    `json:"lastError,omitempty"` // why the last of them failed
	retryAt   time.Time                 // when the dispatcher tries again after a failed try
}

// mainLast is how the last pull to leave a workspace's queue left it: typed, resumed or started in
// its ticket's Claude session, or dropped, and why.
type mainLast struct {
	Prompt    string    `json:"prompt"`
	Delivered string    `json:"delivered,omitempty"` // typed, resumed or started
	Session   string    `json:"session,omitempty"`   // where it went
	Dropped   string    `json:"dropped,omitempty"`   // why it went nowhere: its choices no longer fit the repos or do nothing, or its ticket left the ledger
	At        time.Time `json:"at"`
}

// handle refuses cross-origin requests itself too, as the review routes do: a pull types into the
// terminals.
func (pm *pullMain) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// mainStatus is a ticket workspace's repos against origin/main, as GET /api/workspace/main-status
// answers it.
type mainStatus struct {
	Workspace     string      `json:"workspace"`
	Key           string      `json:"key"`
	Title         string      `json:"title"`
	Session       string      `json:"session"`             // the ticket's Claude session in the terminals; "" for none, when a pull resumes its conversation or starts one
	Fetched       bool        `json:"fetched"`             // origin main was fetched for this answer; else the refs are as the last fetch left them
	FetchedAt     string      `json:"fetchedAt,omitempty"` // when a fetch of Workbench's last reached origin for the workspace, RFC 3339; "" for none since it started
	GranularRepos []string    `json:"granularRepos"`       // granular_repos: the repos whose row starts on merge
	ReposBehind   int         `json:"reposBehind"`         // the repos a pull can move: behind origin/main and not left alone; 0 refuses a pull
	Repos         []mainRepo  `json:"repos"`               // by name
	Queued        *mainQueued `json:"queued,omitempty"`    // the pull waiting for the ticket's claude
	Last          *mainLast   `json:"last,omitempty"`      // how the last pull to leave the queue left it
}

// mainRepo is a repo of the ticket against origin/main, as its worktree has it, and what Pull in
// offers to do with it.
type mainRepo struct {
	Name            string      `json:"name"`                      // the ledger's name of the repo
	Worktree        string      `json:"worktree"`                  // its checkout, as the ledger records it
	Branch          string      `json:"branch"`                    // the branch checked out there; "" when HEAD is detached or the checkout is gone
	Granular        bool        `json:"granular"`                  // granular_repos names it, by origin's repo on GitHub, else by the ledger's name
	Ahead           int         `json:"ahead"`                     // the branch's own commits that origin/main lacks, what a rebase replays: its merges of origin/main left out
	Merges          int         `json:"merges,omitempty"`          // the branch's merges of origin/main, from an earlier pull, which a rebase drops
	Behind          int         `json:"behind"`                    // commits on origin/main that the branch lacks
	OriginMain      string      `json:"originMain,omitempty"`      // origin/main's commit, abbreviated
	Uncommitted     []string    `json:"uncommitted"`               // changed, staged and untracked files, but the space's own; mainMaxUncommitted at most
	UncommittedMore int         `json:"uncommittedMore,omitempty"` // those past them
	Pushed          bool        `json:"pushed"`                    // origin has the branch, as its last push or fetch left its ref, or the ledger records its PR
	PR              string      `json:"pr,omitempty"`              // the ledger's
	PRMerged        bool        `json:"prMerged,omitempty"`        // its PR is merged: the ledger's state says so, or, the PR recorded and not closed, origin/main holds the branch, behind it, and its ref of origin where the clone has one (readMainRepo)
	Offers          []mainOffer `json:"offers"`                    // the strategies Pull in offers it, in mainStrategies' order (mainOffers)
	Default         string      `json:"default"`                   // the strategy its row starts on
	Note            string      `json:"note,omitempty"`            // why the pull leaves it alone
	FetchError      string      `json:"fetchError,omitempty"`      // why its fetch failed: the rest is as the last fetch left origin/main
}

// mainOffer is a strategy Pull in offers a repo, and what Push when done does after it: force, with
// the lease, after either rebase, push after a merge; "" where Push when done is not offered, on a
// branch never pushed and with update or skip.
type mainOffer struct {
	Strategy string `json:"strategy"`
	Push     string `json:"push,omitempty"`
}

// movable reports whether a pull can move the repo's branch: it is behind origin/main and not left
// alone.
func (r mainRepo) movable() bool { return r.Note == "" && r.Behind > 0 }

// acts reports whether a choice offered the repo does anything: a squash; a rebase, merge or update
// while it is behind origin/main; or a push, which the session makes when origin's branch is not the
// branch.
func (r mainRepo) acts(c review.MainChoice) bool {
	return c.Strategy != mainSkip && (c.Push || c.Strategy == mainSquash || r.Behind > 0)
}

// mainConflict is why POST /api/workspace/pull-main sends nothing for the repos as they are, its 409
// besides those of a session that cannot take it (SubmitConflict).
type mainConflict struct {
	Reason string            `json:"error"` // up-to-date, refused or all-skipped
	Detail string            `json:"detail"`
	Repos  map[string]string `json:"repos,omitempty"` // refused: why each choice refused is, by repo
}

// mainPullSent is what POST /api/workspace/pull-main answers once the message went out, or was queued.
type mainPullSent struct {
	OK        bool                       `json:"ok"`
	Key       string                     `json:"key"`
	Prompt    string                     `json:"prompt"`              // the message, naming each repo's choice
	Delivered string                     `json:"delivered,omitempty"` // typed, resumed or started; "" while queued
	Working   bool                       `json:"working,omitempty"`   // typed into a claude at work (Send Now), which runs it once its turn ends
	Session   string                     `json:"session"`             // the tmux session it went to, or waits for
	Output    string                     `json:"output,omitempty"`    // what failed once it was typed: its Enter
	Queued    bool                       `json:"queued,omitempty"`    // held back until the ticket's claude can take it
	QueuedAt  time.Time                  `json:"queuedAt,omitzero"`   // since when
	Conflict  *tickettool.SubmitConflict `json:"conflict,omitempty"`  // why it waits: busy or waiting
}

// pullMainPrompt is the message Pull in types for key's pull, as the pull_main operation says
// (operations.go): its choices are each repo's by name, <repo>=<strategy>, ",push" after it for Push
// when done, sorted.
func pullMainPrompt(cfg *configpkg.Config, key string, repos map[string]review.MainChoice) (string, error) {
	var words []string
	for _, name := range slices.Sorted(maps.Keys(repos)) {
		if !mainRepoNameRe.MatchString(name) {
			continue
		}
		c := repos[name]
		word := name + "=" + c.Strategy
		if c.Push {
			word += ",push"
		}
		words = append(words, word)
	}
	return cfg.PullMainMessage(key, strings.Join(words, " "))
}

// ---- routes

// mainRequest is a request of the routes: its parameters, its workspace and the workspace's ticket.
type mainRequest struct {
	review.ReviewRequest
	ws string
	t  ledger.LedgerTicket
	rv *review.Reviews
	o  *TicketOps
}

// reviews is the server's review routes, whose checks, clock and quiet the pulls share; nil without
// them.
func (pm *pullMain) reviews() *review.Reviews {
	if rv, ok := review.ReviewsBySrv.Load(pm.s); ok {
		return rv.(*review.Reviews)
	}
	return nil
}

// request reads a route's workspace, checked as the review routes check one, and its ticket; else it
// answers: 400 for a workspace of no ticket, a project's or a task or an ask space, as for a bad one.
func (pm *pullMain) request(w http.ResponseWriter, r *http.Request) (mainRequest, bool) {
	rv := pm.reviews()
	if rv == nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the review routes are off"))
		return mainRequest{}, false
	}
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return mainRequest{}, false
	}
	o := TicketOpsOf(rv.S)
	if o == nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
		return mainRequest{}, false
	}
	t, ticket, code, err := rv.TicketOf(ws)
	switch {
	case err != nil:
		httpx.HTTPErr(w, code, err)
		return mainRequest{}, false
	case !ticket:
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("%s is no ticket's workspace: Pull in latest main brings a ticket's repos up to date through its Claude session", ws))
		return mainRequest{}, false
	}
	return mainRequest{ReviewRequest: req, ws: ws, t: t, rv: rv, o: o}, true
}

// handleStatus is GET /api/workspace/main-status?workspace=[&fetch=0]: the workspace's mainStatus,
// after a fetch unless fetch=0, with its queued pull, which goes once its choices no longer fit or do
// nothing. The tabs asking with fetch=0 while a read is out share it; none is kept after, as a queued
// pull goes the moment its repos moved.
func (pm *pullMain) handleStatus(w http.ResponseWriter, r *http.Request) {
	q, ok := pm.request(w, r)
	if !ok {
		return
	}
	fetch, err := boolValueOr(r.Form, "fetch", true)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	var st mainStatus
	if fetch {
		st = pm.status(r.Context(), q, true)
	} else {
		st, _ = pm.reads.Do(q.ws, func() (mainStatus, error) { return pm.status(context.WithoutCancel(r.Context()), q, false), nil })
	}
	pm.dropStale(q.ws, st, q.rv.Now())
	st.Queued, st.Last = pm.Queued(q.ws), pm.LastOf(q.ws)
	httpx.WriteJSON(w, st)
}

// handlePull is POST /api/workspace/pull-main {workspace, repos, now?, cols?, rows?}: the pull of the
// choices in repos, {"<repo>": {strategy, push}}, checked against the repos as the last fetch left
// them, goes to the ticket's Claude session (send), now, Send Now, without waiting for a claude at
// work. It answers mainPullSent, queued while the session cannot take it yet; 400 for repos missing or
// a strategy unknown; 409 mainConflict for choices that do not fit the repos (checkChoices; nothing
// behind drops a queued pull), and as POST /api/tickets/submit says why the session cannot take it:
// external, no-directory, or submitting while a submit or a round of the ticket is being sent; 500
// for a message that cannot be worded, its prompt file broken.
func (pm *pullMain) handlePull(w http.ResponseWriter, r *http.Request) {
	q, ok := pm.request(w, r)
	if !ok {
		return
	}
	if err := badChoices(q.Repos); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !terminal.SessionNameRe.MatchString(q.t.Key + "-claude") {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("%s cannot name a tmux session", q.t.Key))
		return
	}
	st := pm.status(r.Context(), q, false)
	pm.dropStale(q.ws, st, q.rv.Now())
	if c := checkChoices(st, q.Repos); c != nil {
		httpx.WriteJSONCode(w, http.StatusConflict, c)
		return
	}
	pick, err := pickOf(pm.s.Cfg, st, q.Repos)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if held, free := q.o.ClaimSubmit(q.t.Key, "Pull in latest main of "+q.t.Key+" is being sent"); !free {
		httpx.WriteJSONCode(w, http.StatusConflict, tickettool.SubmitConflict{Reason: "submitting", Detail: held})
		return
	}
	defer q.o.ReleaseSubmit(q.t.Key)
	if err := q.o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := terminal.TermSize(strconv.Itoa(q.Cols), strconv.Itoa(q.Rows))
	switch res, conflict, err := pm.send(context.WithoutCancel(r.Context()), q.rv, q.o, q.ws, q.t, pick, !q.Now, cols, rows); {
	case conflict != nil:
		httpx.WriteJSONCode(w, http.StatusConflict, conflict)
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	default:
		httpx.WriteJSON(w, res)
	}
}

// send types a pull's message into the ticket's Claude session as DeliverPrompt reaches it, a new
// conversation when the ticket has none. wait (Pull in and the dispatcher; not Send Now) holds it back
// while the ticket's claude works or has not registered, and passes over a terminal that got input
// through Workbench within the review routes' quiet, so the message never lands in text typed but not
// sent; without it a claude at work takes it too, Claude Code running it once its turn ends. A claude
// waiting for an answer never takes it. One held back is queued (res.Queued) to go once its claude
// can take it, in the place of a pull queued before; one sent leaves the queue, as does the pull
// queued before it. Any other conflict, or an error but a typed message's Enter that failed
// (res.Output), is a failed try of a queued pull, which stays queued.
func (pm *pullMain) send(ctx context.Context, rv *review.Reviews, o *TicketOps, ws string, t ledger.LedgerTicket, pick MainPick, wait bool, cols, rows int) (mainPullSent, *tickettool.SubmitConflict, error) {
	res := mainPullSent{Key: t.Key, Prompt: pick.Prompt}
	var conflict *tickettool.SubmitConflict
	var err error
	if wait {
		conflict, err = rv.TypedLately(o.TicketTool, t.Key)
	}
	if conflict == nil && err == nil {
		res.Session, res.Delivered, res.Working, conflict, err = o.DeliverPrompt(ctx, t, res.Prompt, true, tickettool.SendNow(!wait), cols, rows)
	}
	switch {
	case conflict != nil && slices.Contains(mainWaits, conflict.Reason):
		res.Delivered, res.Queued, res.Conflict, res.Session = "", true, conflict, conflict.Name
		res.QueuedAt = pm.Enqueue(ws, t.Key, pick, *conflict, rv.Now())
		return res, nil, nil
	case conflict != nil:
		pm.failed(ws, conflict.Reason+": "+cmp.Or(conflict.Detail, "the session cannot take it"), rv.Now())
		return res, conflict, nil
	case err != nil && !errors.Is(err, tickettool.ErrNotEntered):
		pm.failed(ws, err.Error(), rv.Now())
		return res, nil, err
	}
	pm.leave(ws, mainLast{Prompt: res.Prompt, Delivered: res.Delivered, Session: res.Session, At: rv.Now()})
	res.OK = err == nil
	if err != nil {
		res.Output = err.Error()
	}
	return res, nil, nil
}

// ---- the choices

// mainOffers are the strategies Pull in offers a repo, and the one its row starts on. A repo left
// alone, its note saying why, has skip alone. A branch with no commit of its own is offered update; one
// with commits of its own rebase, squash once it has two, and merge; skip is always offered. A repo up
// to date, or whose PR is merged, starts on skip; one behind on update, on merge in a repo of
// granular_repos, its granular history never rewritten, or else on rebase. Push when done comes with
// the rebases and the merge of a branch pushed before, never making a branch on origin.
func mainOffers(r mainRepo) ([]mainOffer, string) {
	skip := mainOffer{Strategy: mainSkip}
	if r.Note != "" {
		return []mainOffer{skip}, mainSkip
	}
	offers, def := []mainOffer{{Strategy: mainUpdate}, skip}, mainUpdate
	if r.Ahead > 0 {
		force, plain := "", ""
		if r.Pushed {
			force, plain = mainForcePush, mainPlainPush
		}
		offers, def = []mainOffer{{Strategy: mainRebase, Push: force}}, mainRebase
		if r.Ahead > 1 {
			offers = append(offers, mainOffer{Strategy: mainSquash, Push: force})
		}
		offers = append(offers, mainOffer{Strategy: mainMerge, Push: plain}, skip)
		if r.Granular {
			def = mainMerge
		}
	}
	if r.Behind == 0 || r.PRMerged {
		def = mainSkip
	}
	return offers, def
}

// refusal says why a choice does not fit the repo, "" when it does: a strategy not offered it, or Push
// when done where it is not.
func (r mainRepo) refusal(c review.MainChoice) string {
	i := slices.IndexFunc(r.Offers, func(o mainOffer) bool { return o.Strategy == c.Strategy })
	switch {
	case i < 0:
		return c.Strategy + " is not offered: " + r.unoffered(c.Strategy)
	case !c.Push || r.Offers[i].Push != "":
		return ""
	case c.Strategy == mainUpdate || c.Strategy == mainSkip:
		return "push is not offered with " + c.Strategy
	}
	return "push is not offered: its branch was never pushed"
}

// unoffered says why a strategy is not offered the repo.
func (r mainRepo) unoffered(strategy string) string {
	switch {
	case r.Note != "":
		return r.Note
	case strategy == mainUpdate:
		return "its branch has " + textx.Counted(r.Ahead, "commit") + " of its own"
	case r.Ahead == 0:
		return "its branch has no commit of its own"
	}
	return "its branch has a single commit of its own"
}

// badChoices says what is wrong with a pull's choices as sent, nil when nothing: none sent, or a
// strategy Pull in does not know.
func badChoices(choices map[string]review.MainChoice) error {
	if choices == nil {
		return errors.New(`repos is missing: each repo's choice, {"<repo>": {"strategy": "rebase", "push": true}}`)
	}
	for _, name := range slices.Sorted(maps.Keys(choices)) {
		if s := choices[name].Strategy; !slices.Contains(mainStrategies, s) {
			return fmt.Errorf("%s's strategy %q is none of %s", name, s, strings.Join(mainStrategies, ", "))
		}
	}
	return nil
}

// checkChoices checks a pull's choices, by repo, against the repos as st has them, a repo they do not
// name being skipped: nil when the pull can go; else refused, with why by repo, for a repo not the
// ticket's, a strategy not offered it, or Push when done where it is not; and, when no choice does
// anything (acts), up-to-date while no repo is behind origin/main, else all-skipped.
func checkChoices(st mainStatus, choices map[string]review.MainChoice) *mainConflict {
	repos := reposOf(st.Repos)
	refused, acting := map[string]string{}, false
	for name, c := range choices {
		r, ok := repos[name]
		why := "it is no repo of " + st.Key
		if ok {
			why = r.refusal(c)
		}
		if why != "" {
			refused[name] = why
		} else if r.acts(c) {
			acting = true
		}
	}
	switch {
	case len(refused) > 0:
		var lines []string
		for _, name := range slices.Sorted(maps.Keys(refused)) {
			lines = append(lines, name+": "+refused[name])
		}
		return &mainConflict{Reason: conflictRefused, Detail: strings.Join(lines, "; "), Repos: refused}
	case acting:
		return nil
	case st.ReposBehind == 0:
		return &mainConflict{Reason: conflictUpToDate, Detail: upToDateDetail(st)}
	}
	return &mainConflict{Reason: conflictAllSkipped, Detail: "every repo of " + st.Key + " behind origin/main is skipped: nothing to pull in"}
}

// pickOf is the pull of choices checkChoices took for the repos of st: each repo's choice, skip for
// those it does not name, and the message (pullMainPrompt).
func pickOf(cfg *configpkg.Config, st mainStatus, choices map[string]review.MainChoice) (MainPick, error) {
	repos := map[string]review.MainChoice{}
	for _, r := range st.Repos {
		repos[r.Name] = cmp.Or(choices[r.Name], review.MainChoice{Strategy: mainSkip})
	}
	prompt, err := pullMainPrompt(cfg, st.Key, repos)
	return MainPick{Prompt: prompt, Repos: repos}, err
}

// reposOf indexes repos by name.
func reposOf(repos []mainRepo) map[string]mainRepo {
	out := make(map[string]mainRepo, len(repos))
	for _, r := range repos {
		out[r.Name] = r
	}
	return out
}

// upToDateDetail says why a pull has nothing to do.
func upToDateDetail(st mainStatus) string {
	if len(st.Repos) == 0 {
		return st.Key + "'s ledger entry records no repo"
	}
	return "no repo of " + st.Key + " is behind origin/main as the last fetch left it"
}

// ---- the queue

// Enqueue queues ws's pick of its ticket key, in the place of another pull queued, or notes what the
// same one waits for now, and answers since when it waits.
func (pm *pullMain) Enqueue(ws, key string, pick MainPick, why tickettool.SubmitConflict, now time.Time) time.Time {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	q := pm.queue[ws]
	if q == nil || q.Key != key || q.Prompt != pick.Prompt {
		q = &mainQueued{Key: key, MainPick: pick, QueuedAt: now}
		pm.queue[ws] = q
	}
	q.Conflict = why
	return q.QueuedAt
}

// failed notes a queued pull's try that failed, why, which the dispatcher makes again after
// RetryDelay; with no pull queued for ws it notes nothing.
func (pm *pullMain) failed(ws, why string, now time.Time) {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if q := pm.queue[ws]; q != nil {
		q.Attempts++
		q.LastError = why
		q.retryAt = now.Add(review.RetryDelay(review.ReviewEvery, q.Attempts))
	}
}

// leave takes ws's pull out of its queue, if one is queued, as last says it left.
func (pm *pullMain) leave(ws string, last mainLast) {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if _, ok := pm.queue[ws]; ok {
		delete(pm.queue, ws)
		pm.last[ws] = last
	}
}

// LastOf is a copy of how the last pull to leave ws's queue left it, nil for none.
func (pm *pullMain) LastOf(ws string) *mainLast {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if l, ok := pm.last[ws]; ok {
		return &l
	}
	return nil
}

// dropStale drops ws's queued pull once its choices no longer fit the repos as st has them, or do
// nothing (checkChoices), noting why it left at now, and answers why; "" when it is kept, or none is
// queued.
func (pm *pullMain) dropStale(ws string, st mainStatus, now time.Time) string {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	q := pm.queue[ws]
	if q == nil {
		return ""
	}
	if c := checkChoices(st, q.Repos); c != nil {
		why := c.Reason + ": " + c.Detail
		delete(pm.queue, ws)
		pm.last[ws] = mainLast{Prompt: q.Prompt, Dropped: why, At: now}
		return why
	}
	return ""
}

// Queued is a copy of the pull queued for ws, nil for none.
func (pm *pullMain) Queued(ws string) *mainQueued {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if q := pm.queue[ws]; q != nil {
		c := *q
		return &c
	}
	return nil
}

// dispatch types the queued pulls every interval until stop closes (see dispatchOnce).
func (pm *pullMain) dispatch(every time.Duration, stop <-chan struct{}) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			pm.dispatchOnce(context.Background())
		}
	}
}

// dispatchOnce types each queued pull whose ticket's claude can take it now (send, waiting), one
// workspace after another.
func (pm *pullMain) dispatchOnce(ctx context.Context) {
	pm.mu.Lock()
	wss := slices.Sorted(maps.Keys(pm.queue))
	pm.mu.Unlock()
	rv := pm.reviews()
	if len(wss) == 0 || rv == nil {
		return
	}
	o := TicketOpsOf(rv.S)
	if o == nil || o.Term.Ready() != nil {
		return
	}
	for _, ws := range wss {
		pm.dispatchTo(ctx, rv, o, ws)
	}
}

// dispatchTo types ws's queued pull once its ticket's claude can take it, unless its last try failed
// within RetryDelay or the ticket's submit slot is held. A pull whose ticket the ledger no longer has,
// or whose choices no longer fit the repos as the last fetch left them or do nothing, is dropped. The
// repos are read first and the slot held for the send alone, so that a Send Now seldom finds it taken;
// what is queued is read again under it.
func (pm *pullMain) dispatchTo(ctx context.Context, rv *review.Reviews, o *TicketOps, ws string) {
	q := pm.Queued(ws)
	if q == nil || rv.Now().Before(q.retryAt) {
		return
	}
	t, ticket, _, err := rv.TicketOf(ws)
	switch {
	case err != nil:
		return // the ledger cannot tell now: next time
	case !ticket || t.Key != q.Key || !terminal.SessionNameRe.MatchString(t.Key+"-claude"):
		pm.leave(ws, mainLast{Prompt: q.Prompt, Dropped: "the ledger no longer has " + q.Key, At: rv.Now()})
		slog.Info("dropped a queued Pull in latest main: the ledger no longer has its ticket", "workspace", ws, "key", q.Key)
		return
	}
	if why := pm.dropStale(ws, pm.status(ctx, mainRequest{ws: ws, t: t, o: o}, false), rv.Now()); why != "" {
		slog.Info("dropped a queued Pull in latest main: its choices no longer fit the repos or do nothing", "workspace", ws, "key", t.Key, "why", why)
		return
	}
	if _, free := o.ClaimSubmit(t.Key, "a queued Pull in latest main of "+t.Key+" is being sent"); !free {
		return
	}
	defer o.ReleaseSubmit(t.Key)
	if q = pm.Queued(ws); q == nil {
		return
	}
	switch res, conflict, err := pm.send(ctx, rv, o, ws, t, q.MainPick, true, terminal.DefaultCols, terminal.DefaultRows); {
	case err != nil:
		slog.Warn("cannot send a queued Pull in latest main", "workspace", ws, "error", err)
	case conflict != nil:
		slog.Warn("a queued Pull in latest main cannot reach its session", "workspace", ws, "error", conflict.Reason, "detail", conflict.Detail)
	case res.Output != "":
		slog.Warn("a queued Pull in latest main was typed, but not entered", "workspace", ws, "session", res.Session, "error", res.Output)
	}
}

// ---- status

// status is the workspace's mainStatus, its repos read side by side, each fetched first when fetch:
// the workspace's fetches take turns, as two fetching into a clone at once race for its ref. A fetch
// that reached origin in some repo is the workspace's last fetch.
func (pm *pullMain) status(ctx context.Context, q mainRequest, fetch bool) mainStatus {
	if fetch {
		mu, _ := pm.fetches.LoadOrStore(q.ws, &sync.Mutex{})
		mu.(*sync.Mutex).Lock()
		defer mu.(*sync.Mutex).Unlock()
	}
	rules := pm.rules()
	names := slices.Sorted(maps.Keys(q.t.Repos))
	st := mainStatus{Workspace: q.ws, Key: q.t.Key, Title: q.t.Title, Session: q.o.ClaudeSession(q.t.Key),
		Fetched: fetch, GranularRepos: rules.merge, Repos: make([]mainRepo, len(names))}
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Go(func() {
			if fetch {
				st.Repos[i] = mainRepoOf(ctx, q.o, name, q.t.Repos[name], rules, true)
				return
			}
			st.Repos[i] = pm.keptMainRepo(ctx, q.o, name, q.t.Repos[name], rules)
		})
	}
	wg.Wait()
	pm.mu.Lock()
	if fetch && slices.ContainsFunc(st.Repos, func(r mainRepo) bool { return r.OriginMain != "" && r.FetchError == "" }) {
		pm.fetchedAt[q.ws] = time.Now()
	}
	st.FetchedAt = timex.RFC3339(pm.fetchedAt[q.ws])
	pm.mu.Unlock()
	for _, r := range st.Repos {
		if r.movable() {
			st.ReposBehind++
		}
	}
	return st
}

// mainRules are what the settings tell Pull in of the repos: those whose row starts on merge
// (granular_repos), what a ticket's space adds to a worktree (space_local_files), and why a repo of a
// name the message cannot carry is left alone.
type mainRules struct {
	merge, local []string
	unnamed      string
}

// rules reads mainRules from the settings.
func (pm *pullMain) rules() mainRules {
	cfg := pm.s.Cfg
	return mainRules{merge: cfg.EffectiveGranularRepos(), local: cfg.EffectiveSpaceLocalFiles(), unnamed: "its name cannot go in " + cfg.EffectiveOperations().PullChoices()}
}

// keptMainRepo is mainRepoOf without a fetch, kept by what it depends on: the repo's name, the
// ledger's record of it, the rules, and its worktree's state (mainRepoState). A later read at the same
// state gets the kept repo, or joins the read out for it, for three git processes where a read takes
// ten; a state that moved forgets the repo read at the old one. A worktree git cannot read is read
// each time, and answers why.
func (pm *pullMain) keptMainRepo(ctx context.Context, o *TicketOps, name string, lr ledger.LedgerRepo, rules mainRules) mainRepo {
	state, ok := mainRepoState(ctx, lr.Worktree)
	if !ok {
		return mainRepoOf(ctx, o, name, lr, rules, false)
	}
	of := strings.Join([]string{lr.Worktree, name, lr.Branch, lr.PR, lr.State, strings.Join(rules.merge, ","), strings.Join(rules.local, ","), rules.unnamed}, "\x00") + "\x00"
	pm.repos.Forget(func(k string) bool { return strings.HasPrefix(k, lr.Worktree+"\x00") && k != of+state })
	r, _ := pm.repos.Do(of+state, func() (mainRepo, error) {
		return mainRepoOf(context.WithoutCancel(ctx), o, name, lr, rules, false), nil
	})
	r.Uncommitted, r.Offers = slices.Clone(r.Uncommitted), slices.Clone(r.Offers)
	return r
}

// mainRepoState names the state of the worktree at dir that readMainRepo reads: its top level, the
// files of an operation in progress and its config (origin's address) as they stand, and the repo's
// stamp (git.RepoStamp). ok false when git cannot tell.
func mainRepoState(ctx context.Context, dir string) (string, bool) {
	if dir == "" || !fsx.IsDir(dir) {
		return "", false
	}
	args := []string{"rev-parse", "--path-format=absolute", "--show-toplevel", "--git-path", "config"}
	for _, m := range mainOps {
		args = append(args, "--git-path", m.file)
	}
	out, err := mainGit(ctx, dir, args...)
	if err != nil {
		return "", false
	}
	stamp, err := git.RepoStamp(ctx, dir)
	if err != nil {
		return "", false
	}
	h := sha256.New()
	h.Write([]byte(out))
	for _, p := range strings.Split(strings.TrimSpace(out), "\n")[1:] {
		if fi, err := os.Lstat(p); err == nil {
			fmt.Fprintf(h, "\x00%s\x00%d\x00%d", p, fi.Size(), fi.ModTime().UnixNano())
		}
	}
	h.Write([]byte(stamp))
	return hex.EncodeToString(h.Sum(nil)), true
}

// mainRepoOf is a repo of the ticket as its worktree has it, and what Pull in offers it. Its PR is
// merged where the ledger's state says so, as a refresh reads it from GitHub; a squash or a rebase
// merge leaves the branch's own commits out of origin/main, which the worktree cannot tell. A repo
// whose name the message cannot carry is left alone.
func mainRepoOf(ctx context.Context, o *TicketOps, name string, lr ledger.LedgerRepo, rules mainRules, fetch bool) mainRepo {
	r := mainRepo{Name: name, Worktree: lr.Worktree, PR: lr.PR, PRMerged: lr.State == ledgerPRMerged, Uncommitted: []string{}}
	if mainRepoNameRe.MatchString(name) {
		r.Note = readMainRepo(ctx, o, &r, lr, rules, fetch)
	} else {
		r.Note = rules.unnamed
	}
	r.Offers, r.Default = mainOffers(r)
	return r
}

// readMainRepo fills r in from its worktree and the ledger's lr, fetching origin main into it first
// when fetch, and answers why the pull leaves it alone, "" when it does not: its checkout is gone or
// in the middle of an operation, its HEAD detached, on main or on another branch than the ledger's, or
// origin/main unknown there. A PR the ledger records, and not as closed, is merged too once the
// branch, behind origin/main, has nothing origin/main lacks, neither a commit nor a merge (HEAD an
// ancestor of origin/main), and origin/main holds its ref of origin, the PR's head as the last push or
// fetch left it, where the clone has one: as after a merge commit, though no refresh read that yet. A
// branch started again from origin/main has nothing of its own either, but its PR's head stays out of
// origin/main.
func readMainRepo(ctx context.Context, o *TicketOps, r *mainRepo, lr ledger.LedgerRepo, rules mainRules, fetch bool) string {
	dir := r.Worktree
	switch {
	case dir == "":
		return "the ledger records no worktree"
	case !fsx.IsDir(dir):
		return fsx.TildePath(dir) + " is gone"
	}
	if top, err := mainGit(ctx, dir, "rev-parse", "--show-toplevel"); err != nil || !sameDir(strings.TrimSpace(top), dir) {
		return fsx.TildePath(dir) + " is no git checkout"
	}
	r.Granular = isGranular(ctx, dir, r.Name, rules.merge)
	if op := inProgress(ctx, dir); op != "" {
		return "a " + op + " is in progress"
	}
	branch, err := mainGit(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return "its HEAD is detached"
	}
	r.Branch = strings.TrimSpace(branch)
	switch {
	case r.Branch == mainBranch:
		return "on " + mainBranch
	case lr.Branch != "" && r.Branch != lr.Branch:
		return "on " + r.Branch + ", not " + lr.Branch
	}
	if fetch {
		r.FetchError = fetchMain(ctx, o, dir)
	}
	base, err := mainGit(ctx, dir, "rev-parse", "--verify", "--quiet", "--short", mainRef+"^{commit}")
	if err != nil {
		return "it has no origin/" + mainBranch
	}
	r.OriginMain = strings.TrimSpace(base)
	counts, err := mainGit(ctx, dir, "rev-list", "--left-right", "--count", "HEAD..."+mainRef)
	if err == nil {
		_, err = fmt.Sscan(counts, &r.Ahead, &r.Behind)
	}
	if err == nil {
		counts, err = mainGit(ctx, dir, "rev-list", "--count", "--merges", mainRef+"..HEAD")
	}
	if err == nil {
		_, err = fmt.Sscan(counts, &r.Merges)
		r.Ahead -= r.Merges
	}
	if err != nil {
		return "git cannot compare it with origin/" + mainBranch + ": " + err.Error()
	}
	ref := "refs/remotes/origin/" + r.Branch
	_, err = mainGit(ctx, dir, "rev-parse", "--verify", "--quiet", ref)
	hasRef := err == nil
	r.Pushed = hasRef || r.PR != ""
	r.PRMerged = r.PRMerged || r.PR != "" && lr.State != ledgerPRClosed && r.Behind > 0 && r.Ahead == 0 && r.Merges == 0 &&
		(!hasRef || mainHolds(ctx, dir, ref))
	status, err := mainGit(ctx, dir, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--no-renames")
	if err != nil {
		return "git cannot read its uncommitted files: " + err.Error()
	}
	r.Uncommitted, r.UncommittedMore = uncommittedFiles(status, rules.local)
	return ""
}

// fetchMain fetches origin's main into a worktree's refs/remotes/origin/main (mainFetchArgs), through
// the ticket routes' login shell as the ask spaces fetch, so that git finds the user's credentials,
// never prompting, its hooks off, within mainFetchTimeout. It answers why it failed, "" when it did
// not.
func fetchMain(ctx context.Context, o *TicketOps, dir string) string {
	timeout := mainFetchTimeout
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var stderr bytes.Buffer
	cmd := o.Command(ctx, append([]string{"git", "-c", git.GitNoHooks, "-C", dir}, mainFetchArgs...)...)
	cmd.Env = append(slices.Clone(cmd.Env), "GIT_TERMINAL_PROMPT=0")
	cmd.Stderr = &stderr
	err := cmd.Run()
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "timed out after " + timeout.String()
	case err != nil:
		return fetchFailure(stderr.String(), err)
	}
	return ""
}

// fetchFailure is why a fetch failed: the first line git wrote on stderr, which names the cause (the
// repository not found, ssh refused, …), the lines after it being advice, else what err says.
func fetchFailure(stderr string, err error) string {
	for line := range strings.SplitSeq(stderr, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return textx.TextSnippet(strings.TrimPrefix(line, "fatal: "))
		}
	}
	return textx.TextSnippet(err.Error())
}

// mainGit runs a read-only git command in dir as the tools run git (GitTool: hooks off, no optional
// locks, so that a status never writes the index of a checkout someone works in), within
// mainReadTimeout, and answers what it printed.
func mainGit(ctx context.Context, dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, mainReadTimeout)
	defer cancel()
	out, err := git.GitTool(ctx, dir, nil, args...)
	return string(out), err
}

// mainHolds reports whether origin/main holds ref's commit in the worktree dir, as an ancestor; a git
// that fails says it does not.
func mainHolds(ctx context.Context, dir, ref string) bool {
	_, err := mainGit(ctx, dir, "merge-base", "--is-ancestor", ref, mainRef)
	return err == nil
}

// sameDir reports whether two paths name one directory.
func sameDir(a, b string) bool {
	fa, errA := os.Stat(a)
	fb, errB := os.Stat(b)
	return errA == nil && errB == nil && os.SameFile(fa, fb)
}

// isGranular reports whether granular_repos names a repo: by its origin's repo on GitHub, else by the
// ledger's name.
func isGranular(ctx context.Context, dir, name string, granular []string) bool {
	if remote, err := mainGit(ctx, dir, "config", "--get", "remote.origin.url"); err == nil {
		if slug, err := keys.RepoSlug(strings.TrimSpace(remote)); err == nil {
			name = path.Base(slug)
		}
	}
	return slices.ContainsFunc(granular, func(s string) bool { return strings.EqualFold(s, name) })
}

// inProgress names the operation a worktree is in the middle of (mainOps), "" for none.
func inProgress(ctx context.Context, dir string) string {
	args := []string{"rev-parse", "--path-format=absolute"}
	for _, m := range mainOps {
		args = append(args, "--git-path", m.file)
	}
	out, err := mainGit(ctx, dir, args...)
	if err != nil {
		return ""
	}
	for i, p := range strings.Split(strings.TrimSpace(out), "\n") {
		if _, err := os.Lstat(p); err == nil && i < len(mainOps) {
			return mainOps[i].op
		}
	}
	return ""
}

// uncommittedFiles lists a repo's uncommitted work from its `git status --porcelain=v1 -z --no-renames`:
// the files changed, staged and untracked (a folder of untracked files as the folder), sorted, but
// those a ticket's space adds (spaceLocal of local); mainMaxUncommitted at most, more counting the rest.
func uncommittedFiles(status string, local []string) (files []string, more int) {
	files = []string{}
	for entry := range strings.SplitSeq(status, "\x00") {
		if len(entry) < 4 || spaceLocal(entry[3:], local) {
			continue
		}
		files = append(files, entry[3:])
	}
	slices.Sort(files)
	if len(files) > mainMaxUncommitted {
		more, files = len(files)-mainMaxUncommitted, files[:mainMaxUncommitted]
	}
	return files, more
}

// spaceLocal reports whether a worktree's file, from its root with slashes, is one a ticket's space
// adds, as space_local_files names them in local: one of them exactly, or within one ending in "/", a
// folder.
func spaceLocal(file string, local []string) bool {
	file = strings.TrimSuffix(file, "/")
	return slices.ContainsFunc(local, func(l string) bool {
		if dir, ok := strings.CutSuffix(l, "/"); ok {
			return file == dir || strings.HasPrefix(file, dir+"/")
		}
		return file == l
	})
}
