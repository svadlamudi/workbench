package tickets

import (
	"cmp"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/svadlamudi/workbench/internal/asks"
	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/fsx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/transcript"
)

// restartview.go: the dashboard's restart (resume after a restart, PLAN.md 2.1): the sessions a
// restart of the Mac stopped, each read off its transcript as the dialog shows it. Every value is a
// stamp, never an age, so a poll with nothing new keeps the payload's ETag.

// Restart row kinds: what a stopped session was doing when the restart ended it.
const (
	RestartCut  = "cut"  // in the middle of a turn
	RestartWait = "wait" // waiting on you
	RestartIdle = "idle" // its turn had ended
	RestartCant = "cant" // claude --resume cannot continue it
)

// Restart row states.
const (
	RestartStopped = "stopped"
	RestartResumed = "resumed"
)

// restartCarryPrompt is what "carry on" tells a session cut off mid-turn (PLAN.md 2.3).
const restartCarryPrompt = terminal.CarryOnPrompt

// restartCutWindow is how close to the session's end its turn's last entry must be for a turn left
// without its reply or a tool's result to read as cut off. It is the rule a team member is taken for
// working by (transcript.TeamStale): a live turn's longest silence is one foreground Bash call at its
// 10-minute cap, and this is twice that. Past it the turn had stopped before the restart (a crash, a
// resume that sent nothing), and carry on would replay a stale prompt.
const restartCutWindow = transcript.TeamStale

// restartStale is the doing of a row whose turn stopped without a reply long before its session
// ended; its stoppedAt says when.
const restartStale = "last turn stopped without a reply"

// restartTracker is what the dashboard and the batch resume use of terminal.Restart (PLAN.md 1.6).
type restartTracker interface {
	Record() *terminal.RestartRecord
	Answer(boot int64, answer string) error
	SetJob(boot int64, id string) error
	Resumed(id, name, how string)
}

// restartTrackerOf is the server's tracker; nil where the terminals are off.
func restartTrackerOf(s *serverpkg.Server) restartTracker {
	if r := terminal.RestartOf(s); r != nil {
		return r
	}
	return nil
}

// RestartView is the dashboard's restart: null with no record, or when every row is resumed.
type RestartView struct {
	Boot        int64        `json:"boot"`
	At          string       `json:"at"`
	Answered    string       `json:"answered"`
	Answer      string       `json:"answer"`
	Job         string       `json:"job"`
	Ended       int          `json:"ended"`
	CarryPrompt string       `json:"carryPrompt"`
	Sessions    []RestartRow `json:"sessions"`
}

// RestartRow is one session of the record, settled ones too.
type RestartRow struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Ticket     string `json:"ticket"`
	Key        string `json:"key"`
	Title      string `json:"title"`
	Role       string `json:"role"`
	Workspace  string `json:"workspace"`
	Home       bool   `json:"home"`
	State      string `json:"state"`
	ResumedAs  string `json:"resumedAs"`
	How        string `json:"how"` // how a resumed row was settled: "replaced" is a fresh session of its ticket, not its conversation
	Kind       string `json:"kind"`
	Doing      string `json:"doing"`
	LastActive string `json:"lastActive"`
	Prompt     string `json:"prompt"`
	PromptAt   string `json:"promptAt"`
	Reply      string `json:"reply"`
	ReplyAt    string `json:"replyAt"`
	CutAt      string `json:"cutAt"`
	Dir        string `json:"dir"`
	DirShown   string `json:"dirShown"`
	Resume     string `json:"resume"`
	Cant       string `json:"cant"`
	CantWhy    string `json:"cantWhy"`
	CanStart   bool   `json:"canStart"`
	StoppedAt  string `json:"stoppedAt"` // of a turn that stopped without a reply long before the restart: its last entry
	Label      string `json:"label"`     // tells it from the other rows of its key: their conversations' titles, else their tmux names
}

// restartView builds the payload's restart. What it reads off a transcript beyond its summary (the
// conversation's directory, the open question) is kept by the file's size and time; the directory's
// stat runs on every build, so one that goes or comes back shows within a poll.
type restartView struct {
	tracker  func() restartTracker
	openAsks func() []asks.Ask
	tilde    func(string) string
	dirs     map[string]fileMemo[string]
	pending  map[string]fileMemo[*transcript.PendingAsk]
}

type fileMemo[T any] struct {
	size int64
	mod  time.Time
	val  T
}

func newRestartView(s *serverpkg.Server) restartView {
	return restartView{
		tracker:  func() restartTracker { return restartTrackerOf(s) },
		openAsks: asks.StoreOf(s).List,
		tilde: func(path string) string {
			if o := tickettool.TicketToolOf(s); o != nil {
				return o.Tilde(path)
			}
			return fsx.TildePath(path)
		},
	}
}

// restartBuild is one build's reading of the record.
type restartBuild struct {
	v        *restartView
	tr       *transcript.Transcripts
	tickets  map[string]*boardpkg.DashTicket
	asks     []asks.Ask
	asksRead bool
	dirs     map[string]fileMemo[string]
	pending  map[string]fileMemo[*transcript.PendingAsk]
}

// of is the restart of a build whose tickets are set, between the transcripts' Begin and End.
func (v *restartView) of(b *DashBuild, tickets []*boardpkg.DashTicket) *RestartView {
	var tr restartTracker
	if v.tracker != nil {
		tr = v.tracker()
	}
	var rec *terminal.RestartRecord
	if tr != nil {
		rec = tr.Record()
	}
	if rec == nil || !anyStopped(rec.Sessions) {
		v.dirs, v.pending = nil, nil
		return nil
	}
	rb := v.build(&b.transcripts, tickets)
	out := &RestartView{Boot: rec.Boot, At: rec.At, Answered: rec.Answered, Answer: rec.Answer, Job: rec.Job,
		Ended: len(rec.Sessions), CarryPrompt: restartCarryPrompt, Sessions: make([]RestartRow, 0, len(rec.Sessions))}
	for _, s := range rec.Sessions {
		out.Sessions = append(out.Sessions, rb.row(s))
	}
	rb.label(out.Sessions)
	v.dirs, v.pending = rb.dirs, rb.pending
	return out
}

// label tells apart the rows that share a key, settled ones too: by their own conversations' titles
// when each has one and no two are the same, else by their tmux sessions' names, which the record
// keeps one row each of. A key's rows are all told the one way; a row alone in its key has none.
func (rb *restartBuild) label(rows []RestartRow) {
	byKey := map[string][]int{}
	for i, r := range rows {
		byKey[r.Key] = append(byKey[r.Key], i)
	}
	for _, at := range byKey {
		if len(at) < 2 {
			continue
		}
		titles := make([]string, len(at))
		for j, i := range at {
			if ti := rb.tr.Info(rb.tr.Path(rows[i].ID)); ti != nil {
				titles[j] = ti.Title
			}
		}
		named := slices.Contains(titles, "") || len(slices.Compact(slices.Sorted(slices.Values(titles)))) < len(titles)
		for j, i := range at {
			rows[i].Label = titles[j]
			if named {
				rows[i].Label = rows[i].Name
			}
		}
	}
}

// build is one reading of the record off tr, a build's transcripts.
func (v *restartView) build(tr *transcript.Transcripts, tickets []*boardpkg.DashTicket) *restartBuild {
	rb := &restartBuild{v: v, tr: tr, tickets: map[string]*boardpkg.DashTicket{},
		dirs: map[string]fileMemo[string]{}, pending: map[string]fileMemo[*transcript.PendingAsk]{}}
	for _, t := range tickets {
		rb.tickets[t.Key] = t
	}
	return rb
}

func anyStopped(rows []terminal.RestartSession) bool {
	for _, s := range rows {
		if s.Resumed == "" {
			return true
		}
	}
	return false
}

func (rb *restartBuild) row(s terminal.RestartSession) RestartRow {
	r := RestartRow{ID: s.ID, Name: s.Name, Ticket: s.Ticket, Key: restartKey(s), Role: s.Role, Workspace: s.Workspace,
		State: RestartStopped, ResumedAs: s.ResumedAs, How: s.How, Resume: "claude --resume " + s.ID}
	if s.Resumed != "" {
		r.State = RestartResumed
	}
	t := rb.tickets[s.Ticket]
	if r.Home = t != nil && s.Role == terminal.TicketRole; r.Home {
		r.Title = t.Title
	}
	ti, convDir := rb.transcript(s.ID)
	last := timex.ParseRFC3339(s.Seen)
	if ti != nil {
		last = LaterOf(last, ti.Mtime)
		r.Prompt, r.PromptAt, r.CutAt = textx.WordSnippet(ti.LastPrompt, textx.SnippetLen), ti.PromptAt, ti.MTime
		r.Title = cmp.Or(r.Title, ti.Title)
	}
	r.Dir = cmp.Or(convDir, s.Cwd)
	r.LastActive = timex.RFC3339(last)
	r.DirShown = rb.v.tilde(r.Dir)
	r.Kind, r.Doing, r.Reply, r.ReplyAt = rb.reading(s, ti, convDir)
	if r.Doing == restartStale {
		r.StoppedAt = ti.TurnAt
	}
	if r.Kind == RestartCant {
		r.Cant, r.CantWhy = rb.cant(ti, r.Dir)
		r.CanStart = t != nil && (r.Cant == terminal.NoConversation || t.Space.Exists)
	}
	return r
}

// transcript is the summary of conversation id's transcript, nil for none, and the directory it
// names ("" for none).
func (rb *restartBuild) transcript(id string) (*boardpkg.TranscriptInfo, string) {
	ti := rb.tr.Info(rb.tr.Path(id))
	if ti == nil {
		return nil, ""
	}
	return ti, rb.conversationDir(ti.Path)
}

// kind is what the row's session was doing as its transcript reads now: the batch resume's own
// reading, never the page's.
func (rb *restartBuild) kind(s terminal.RestartSession) string {
	ti, convDir := rb.transcript(s.ID)
	kind, _, _, _ := rb.reading(s, ti, convDir)
	return kind
}

// restartKey names a row: its ticket, else its workspace's folder, else its tmux session.
func restartKey(s terminal.RestartSession) string {
	if s.Ticket != "" {
		return s.Ticket
	}
	if s.Workspace != "" {
		return filepath.Base(s.Workspace)
	}
	return s.Name
}

// reading is a row's kind, the words of what it was doing, and the agent's last words with their
// time, first match wins (PLAN.md 2.1). A conversation claude cannot resume is cant before anything
// its turn says, by the checks ResumeConversation makes: no transcript, or the directory the
// transcript names (convDir) gone.
func (rb *restartBuild) reading(s terminal.RestartSession, ti *boardpkg.TranscriptInfo, convDir string) (kind, doing, reply, replyAt string) {
	if ti == nil || convDir != "" && !fsx.IsDir(convDir) {
		return RestartCant, "", "", ""
	}
	if (ti.Turn == transcript.TurnTool || ti.Turn == transcript.TurnResponding) && staleTurn(s, ti) {
		return RestartIdle, restartStale, "", ""
	}
	ended := cmp.Or(ti.LastMessage, ti.LastText)
	switch ti.Turn {
	case transcript.TurnTool:
		return RestartCut, "running " + cmp.Or(ti.PendingTool, "a tool"), "", ""
	case transcript.TurnResponding:
		return RestartCut, "writing its reply", "", ""
	case transcript.TurnAsking:
		return rb.asking(ti)
	case transcript.TurnInterrupted:
		return RestartIdle, "interrupted by you", "", ""
	case transcript.TurnEnded:
		if leftRunning(ti) != "" {
			return RestartCut, textx.CountNoun(ti.PendingWorkflows+ti.PendingAgents+ti.PendingTeammates, "helper") + " running", ended, ti.TurnAt
		}
		if rb.askStored(s) {
			return RestartWait, "turn ended", ended, ti.TurnAt
		}
	}
	return RestartIdle, "turn ended", ended, ti.TurnAt
}

// staleTurn says a turn left without its reply or a tool's result had stopped long before the
// session ended: its last entry (TurnAt, which the metadata Claude appends now and then never moves,
// unlike the file's time) is over restartCutWindow before the last sample that saw its claude
// running (seen). A row with either time unknown reads as its turn says.
func staleTurn(s terminal.RestartSession, ti *boardpkg.TranscriptInfo) bool {
	end, at := timex.ParseRFC3339(s.Seen), timex.ParseRFC3339(ti.TurnAt)
	return !end.IsZero() && !at.IsZero() && end.Sub(at) > restartCutWindow
}

// asking is a row whose turn waits on a question or a plan: the question as Needs you words it.
func (rb *restartBuild) asking(ti *boardpkg.TranscriptInfo) (kind, doing, reply, replyAt string) {
	pa := rb.pendingAsk(ti.Path)
	if pa == nil {
		return RestartWait, "asked a question", "", ""
	}
	at := cmp.Or(timex.RFC3339(timex.ParseRFC3339(pa.At)), pa.At)
	switch {
	case pa.Tool == "ExitPlanMode":
		return RestartWait, "plan waits for approval", asks.AskOfPending(pa, "", "", "", "").Title, at
	case len(pa.Questions) > 1:
		return RestartWait, "asked a question", fmt.Sprintf("%s (and %d more)", pa.Questions[0].Question, len(pa.Questions)-1), at
	}
	return RestartWait, "asked a question", asks.AskOfPending(pa, "", "", "", "").Title, at
}

// askStored says the asks store holds an open ask of the row's ticket or workspace. Only the store:
// it is files on disk, which the restart left; the other sources read live processes.
func (rb *restartBuild) askStored(s terminal.RestartSession) bool {
	if !rb.asksRead {
		rb.asksRead = true
		if rb.v.openAsks != nil {
			rb.asks = rb.v.openAsks()
		}
	}
	for _, a := range rb.asks {
		if a.State == asks.StateOpen && (s.Ticket != "" && a.Key == s.Ticket || s.Workspace != "" && a.Workspace == s.Workspace) {
			return true
		}
	}
	return false
}

func (rb *restartBuild) cant(ti *boardpkg.TranscriptInfo, dir string) (reason, why string) {
	refusal := &terminal.ResumeRefusal{Reason: terminal.NoConversation}
	if ti != nil {
		refusal = &terminal.ResumeRefusal{Reason: terminal.NoDirectory, Dir: dir}
	}
	return refusal.Reason, refusal.Error()
}

func (rb *restartBuild) conversationDir(path string) string {
	return memoByFile(rb.v.dirs, rb.dirs, path, terminal.ConversationDir)
}

func (rb *restartBuild) pendingAsk(path string) *transcript.PendingAsk {
	return memoByFile(rb.v.pending, rb.pending, path, func(p string) *transcript.PendingAsk {
		pa, err := transcript.PendingAskOf(p)
		if err != nil {
			return nil
		}
		return pa
	})
}

// memoByFile is read(path), kept in was while the file's size and time stay, and carried into now,
// which keeps only what this build asked for.
func memoByFile[T any](was, now map[string]fileMemo[T], path string, read func(string) T) T {
	if m, ok := now[path]; ok {
		return m.val
	}
	fi, err := os.Stat(path)
	if err != nil {
		return read(path)
	}
	if m, ok := was[path]; ok && m.size == fi.Size() && m.mod.Equal(fi.ModTime()) {
		now[path] = m
		return m.val
	}
	m := fileMemo[T]{size: fi.Size(), mod: fi.ModTime(), val: read(path)}
	now[path] = m
	return m.val
}
