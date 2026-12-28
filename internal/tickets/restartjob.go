//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/transcript"
)

// restartjob.go: the batch resume of the sessions a restart stopped (resume after a restart, PLAN.md
// 2.2) and the answer to its dialog (2.4). POST /api/restart/resume {boot, ids, carry, cols, rows}
// answers 202 {job} and resumes the conversations one at a time, in the order sent, each a part of
// the job keyed by its conversation id. It is one job per server (Join "restart"): a second tab's
// POST gets the running one back. Nothing stops it; Retry runs the parts not done again. POST
// /api/restart/answer {boot, answer: "not-now"} stamps the dialog answered.

const restartJobName = "sessions.resume"

// Batch resume part errors, besides the refusals of claude --resume (terminal.NoConversation,
// terminal.NoDirectory).
const (
	restartLive  = "live"  // a session runs on the conversation already
	restartBusy  = "busy"  // the ticket's submit slot is held
	restartError = "error" // anything else
)

// Why a Retry of a batch resume cannot run.
const (
	restartNoRetryStale   = "another restart happened since"
	restartNoRetryRefused = "nothing left that a retry can resume"
)

// restartStarter resumes a conversation in a new session and names it; a *terminal.OnConversation
// names the session on it already, a *terminal.ResumeRefusal says why claude cannot resume it.
type restartStarter func(c terminal.Resume, cols, rows int) (name string, err error)

// restartOps is what the batch resume needs of a server.
type restartOps struct {
	jobs    *activity.Jobs
	tracker restartTracker
	ready   func() error                                    // tmux can start sessions
	claim   func(key, what string) (held string, free bool) // the ticket's submit slot
	release func(key string)
	knows   func(key string) bool // the ledger has the ticket
	start   restartStarter
	reader  func() *restartBuild // reads rows' kinds off their transcripts as they are now
}

// restartOpsBySrv keeps each server's restartOps once made.
var restartOpsBySrv serverpkg.PerServer

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerRestartRoutes)
}

// registerRestartRoutes adds the routes where the terminals are; what they run is looked up at the
// first request, once the ticket routes and the tracker are there.
func registerRestartRoutes(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	ops := func() *restartOps { return restartOpsOf(s) }
	activity.JobsOf(s).Kind(restartJobName, restartKind(ops))
	mux.HandleFunc("POST /api/restart/resume", restartRoute(ops, (*restartOps).handleResume))
	mux.HandleFunc("POST /api/restart/answer", restartRoute(ops, (*restartOps).handleAnswer))
}

func restartRoute(ops func() *restartOps, h func(*restartOps, http.ResponseWriter, *http.Request)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		o := ops()
		if o == nil {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the terminals are off"))
			return
		}
		h(o, w, r)
	}
}

// restartOpsOf is the server's restartOps, nil without the ticket routes or the tracker.
func restartOpsOf(s *serverpkg.Server) *restartOps {
	if o, ok := restartOpsBySrv.Load(s); ok {
		return o.(*restartOps)
	}
	o, tr := TicketOpsOf(s), restartTrackerOf(s)
	if o == nil || tr == nil {
		return nil
	}
	view := newRestartView(s)
	ops := &restartOps{jobs: activity.JobsOf(s), tracker: tr, ready: func() error { return o.Term.Ready() }, claim: o.ClaimSubmit, release: o.ReleaseSubmit,
		knows: func(key string) bool { _, _, err := o.LedgerEntry(key); return err == nil },
		start: terminalStarter(o),
		reader: func() *restartBuild {
			var tr transcript.Transcripts
			tr.Begin(s.Cfg.EffectiveClaudeProjectsDir())
			return view.build(&tr, nil)
		},
	}
	got, _ := restartOpsBySrv.LoadOrStore(s, ops)
	return got.(*restartOps)
}

// terminalStarter resumes through the ticket routes' terminals, one at a time.
func terminalStarter(o *TicketOps) restartStarter {
	return func(c terminal.Resume, cols, rows int) (string, error) {
		tm := o.Term
		tm.Mu.Lock()
		defer tm.Mu.Unlock()
		res, _, err := tm.ResumeConversation(c, cols, rows)
		return res.Name, err
	}
}

func restartKind(ops func() *restartOps) activity.JobKind {
	return activity.JobKind{
		Again: func(_ *http.Request, r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
			o := ops()
			if o == nil {
				return nil, errors.New("the terminals are off")
			}
			return o.again(r, kept)
		},
		NoRetry: func(r activity.Record) string {
			o := ops()
			if o == nil {
				return ""
			}
			return o.noRetry(r)
		},
		Holds: func(activity.Record, *activity.Request) (string, []string) { return "restart", nil },
	}
}

// restartRequest is POST /api/restart/resume's body, kept for Retry.
type restartRequest struct {
	Boot  int64    `json:"boot"`
	IDs   []string `json:"ids"`
	Carry bool     `json:"carry"`
	Cols  int      `json:"cols"`
	Rows  int      `json:"rows"`
}

// restartOutcome is one conversation's end, in the job's result.
type restartOutcome struct {
	ID      string `json:"id"`
	Key     string `json:"key"`
	State   string `json:"state"`
	Name    string `json:"name"`
	Error   string `json:"error"`
	Carried bool   `json:"carried"`
	text    string // its part's words
}

// restartResult is the job's result: its restart, and how each conversation ended.
type restartResult struct {
	Boot    int64            `json:"boot"`
	Results []restartOutcome `json:"results"`
}

func (o *restartOps) handleResume(w http.ResponseWriter, r *http.Request) {
	var in restartRequest
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if len(in.IDs) == 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the conversations to resume in ids"))
		return
	}
	for _, id := range in.IDs {
		if !terminal.UUIDRe.MatchString(id) {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id))
			return
		}
	}
	rec := o.tracker.Record()
	if rec == nil || rec.Boot != in.Boot {
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]string{"error": "stale"})
		return
	}
	if !o.anyResumable(rec, in.IDs) {
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]string{"error": "nothing"})
		return
	}
	if err := o.ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	in.Cols, in.Rows = terminal.TermSize(fmt.Sprint(in.Cols), fmt.Sprint(in.Rows))
	body, _ := json.Marshal(in)
	parts := make([]activity.Part, len(in.IDs))
	for i, id := range in.IDs {
		parts[i] = activity.Part{Key: id, Text: rowKeyOf(rec, id), State: partQueued}
	}
	job, _, err := o.jobs.Start(activity.Spec{
		Name: restartJobName, Text: restartText(parts), Join: "restart", Of: len(parts), Parts: parts,
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/restart/resume", Body: body},
		Place:   &activity.Place{View: "home", Ref: "restart"}, Go: &activity.Go{Label: "Open", View: "home"},
		Usually: time.Duration(len(parts)) * 3 * time.Second,
	}, o.run(in, nil))
	if err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	_ = o.tracker.Answer(in.Boot, "resume")
	_ = o.tracker.SetJob(in.Boot, job.ID)
	httpx.WriteJSONCode(w, http.StatusAccepted, map[string]any{"job": job})
}

// anyResumable says one of ids names a row of rec still stopped that claude can resume.
func (o *restartOps) anyResumable(rec *terminal.RestartRecord, ids []string) bool {
	rb := o.reader()
	for _, s := range rec.Sessions {
		if s.Resumed == "" && slices.Contains(ids, s.ID) && rb.kind(s) != RestartCant {
			return true
		}
	}
	return false
}

func rowOf(rec *terminal.RestartRecord, id string) (terminal.RestartSession, bool) {
	if rec != nil {
		for _, s := range rec.Sessions {
			if s.ID == id {
				return s, true
			}
		}
	}
	return terminal.RestartSession{}, false
}

// rowKeyOf is the key a part shows: its row's (restartKey), else the conversation id.
func rowKeyOf(rec *terminal.RestartRecord, id string) string {
	if s, ok := rowOf(rec, id); ok {
		return restartKey(s)
	}
	return id
}

func restartText(parts []activity.Part) string {
	if len(parts) == 1 {
		return "Resuming " + parts[0].Text
	}
	return fmt.Sprintf("Resuming %d sessions", len(parts))
}

// run resumes in.IDs one at a time; for Retry, before are the record's parts: those done stay as
// they were, the rest run again.
func (o *restartOps) run(in restartRequest, before []activity.Part) activity.RunFunc {
	return func(_ context.Context, j *activity.Run) (activity.Result, error) {
		rec := o.tracker.Record()
		parts := slices.Clone(before)
		if parts == nil {
			for _, id := range in.IDs {
				parts = append(parts, activity.Part{Key: id})
			}
		}
		outcomes := make([]restartOutcome, len(parts))
		done := 0
		for i, p := range parts {
			if p.State == partDone {
				outcomes[i] = restartOutcome{ID: p.Key, Key: rowKeyOf(rec, p.Key), State: partDone, text: p.Text}
				done++
				continue
			}
			parts[i] = activity.Part{Key: p.Key, Text: rowKeyOf(rec, p.Key), State: partQueued}
		}
		j.Count(done, len(parts))
		j.Parts(parts)
		rb := o.reader()
		for i, p := range parts {
			if p.State == partDone {
				continue
			}
			j.Step("Resuming " + p.Text)
			parts[i] = activity.Part{Key: p.Key, Text: "Starting…", State: partRunning}
			j.Parts(parts)
			outcomes[i] = o.resumeOne(p.Key, in, rb)
			parts[i] = outcomes[i].part()
			if outcomes[i].State == partDone {
				done++
			}
			j.Count(done, len(parts))
			j.Parts(parts)
		}
		return restartEnd(in.Boot, outcomes)
	}
}

// resumeOne resumes one row and says how it ended (PLAN.md 2.2, steps 2 to 7).
func (o *restartOps) resumeOne(id string, in restartRequest, rb *restartBuild) restartOutcome {
	rec := o.tracker.Record()
	row, known := rowOf(rec, id)
	out := restartOutcome{ID: id, Key: rowKeyOf(rec, id), State: partFailed}
	switch {
	case !known:
		out.Error, out.text = restartError, "Not one of this restart's sessions"
		return out
	case row.Resumed != "":
		out.State, out.Name, out.text = partDone, row.ResumedAs, "Already resumed"
		return out
	}
	if row.Ticket != "" && o.knows(row.Ticket) {
		if held, free := o.claim(row.Ticket, row.Ticket+"'s agent is being resumed"); !free {
			out.Error, out.text = restartBusy, held
			return out
		}
		defer o.release(row.Ticket)
	}
	prompt := ""
	if in.Carry && rb.kind(row) == RestartCut {
		prompt = restartCarryPrompt
	}
	name, err := o.start(terminal.Resume{ID: id, Cwd: row.Cwd, Ticket: row.Ticket, Role: row.Role, Workspace: row.Workspace, Prompt: prompt}, in.Cols, in.Rows)
	var on *terminal.OnConversation
	var refusal *terminal.ResumeRefusal
	switch {
	case err == nil:
		out.State, out.Name, out.Carried, out.text = partDone, name, prompt != "", "Resumed in "+name
		if out.Carried {
			out.text += ", told to carry on"
		}
	case errors.As(err, &on):
		out.State, out.Name, out.Error, out.text = partDone, on.Name, restartLive, "Already running in "+on.Name
	case errors.As(err, &refusal) && refusal.Reason == terminal.NoDirectory:
		out.Error, out.text = terminal.NoDirectory, "Its directory is gone: "+refusal.Dir
	case errors.As(err, &refusal):
		out.Error, out.text = terminal.NoConversation, "No conversation to resume"
	default:
		out.Error, out.text = restartError, err.Error()
	}
	if out.State == partDone {
		o.tracker.Resumed(id, out.Name, "job")
	}
	return out
}

func (out restartOutcome) part() activity.Part {
	return activity.Part{Key: out.ID, Text: out.text, State: out.State, Error: out.Error}
}

// restartEnd is how the job ends: done when every part is, else failed, saying how many were resumed
// and the first that was not.
func restartEnd(boot int64, outcomes []restartOutcome) (activity.Result, error) {
	payload, _ := json.Marshal(restartResult{Boot: boot, Results: outcomes})
	res := activity.Result{Result: payload}
	var resumed, carried int
	var failed []restartOutcome
	for _, out := range outcomes {
		switch {
		case out.State != partDone:
			failed = append(failed, out)
		case out.Carried:
			carried++
			resumed++
		default:
			resumed++
		}
	}
	if len(failed) == 0 {
		res.Text = fmt.Sprintf("Resumed %s", textx.CountNoun(resumed, "session"))
		if carried > 0 {
			res.Also = fmt.Sprintf("%d told to carry on", carried)
		}
		return res, nil
	}
	res.Text = fmt.Sprintf("%d of %d resumed", resumed, len(outcomes))
	res.Also = failed[0].Key + ": " + failed[0].text
	if len(failed) > 1 {
		res.Also += fmt.Sprintf(" and %d more", len(failed)-1)
	}
	return res, fmt.Errorf("%d not resumed", len(failed))
}

// again is Retry: the parts not done run again, with the kept carry, unless another restart
// happened since.
func (o *restartOps) again(r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in restartRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, fmt.Errorf("its request cannot be read again: %w", err)
	}
	if rec := o.tracker.Record(); rec == nil || rec.Boot != in.Boot {
		return nil, errors.New(restartNoRetryStale)
	}
	var before []activity.Part
	if r.Job != nil {
		before = r.Job.Parts
	}
	return o.run(in, before), nil
}

// noRetry is why a batch resume that ended cannot run again: another restart since (by the boot its
// result keeps), or every part not done refused by claude --resume.
func (o *restartOps) noRetry(r activity.Record) string {
	if r.Job == nil {
		return ""
	}
	var res restartResult
	if json.Unmarshal(r.Job.Result, &res) == nil && res.Boot != 0 {
		if rec := o.tracker.Record(); rec == nil || rec.Boot != res.Boot {
			return restartNoRetryStale
		}
	}
	refused := 0
	for _, p := range r.Job.Parts {
		switch {
		case p.State == partDone:
		case p.Error == terminal.NoConversation || p.Error == terminal.NoDirectory:
			refused++
		default:
			return ""
		}
	}
	if refused > 0 {
		return restartNoRetryRefused
	}
	return ""
}

// restartAnswer is POST /api/restart/answer's body.
type restartAnswer struct {
	Boot   int64  `json:"boot"`
	Answer string `json:"answer"`
}

// handleAnswer is the dialog's Not now, in any tab: the restart is answered once, the first answer
// kept.
func (o *restartOps) handleAnswer(w http.ResponseWriter, r *http.Request) {
	var in restartAnswer
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if in.Answer != "not-now" {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("answer %q: only not-now is answered here", in.Answer))
		return
	}
	if err := o.tracker.Answer(in.Boot, in.Answer); errors.Is(err, terminal.ErrStaleRestart) {
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]string{"error": "stale"})
		return
	} else if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}
