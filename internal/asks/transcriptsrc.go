package asks

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/transcript"
)

// transcriptAsks reads the questions live claude sessions wait on: an AskUserQuestion or ExitPlanMode
// call without an answer at the end of the session's transcript. Only sessions the registry says wait
// are read, and a transcript only again once it changed.
type transcriptAsks struct {
	mu     sync.Mutex
	reg    terminal.ClaudeRegistry
	idx    transcript.TranscriptIndex
	parsed map[string]parsedAsk
}

type parsedAsk struct {
	size int64
	mod  time.Time
	ask  *transcript.PendingAsk
}

var transcriptSources serverpkg.PerServer // *serverpkg.Server -> *transcriptAsks

func init() {
	Sources = append(Sources, func(s *serverpkg.Server) []Ask {
		ta, _ := transcriptSources.LoadOrStore(s, &transcriptAsks{parsed: map[string]parsedAsk{}})
		return ta.(*transcriptAsks).list(s)
	})
}

func (ta *transcriptAsks) list(s *serverpkg.Server) []Ask {
	cfg := s.Cfg
	if cfg.EffectiveClaudeSessionsDir() == "" {
		return nil
	}
	ta.mu.Lock()
	defer ta.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	procs := ta.reg.Live(ctx, cfg.EffectiveClaudeSessionsDir(), time.Now())
	waiting := []ledger.ClaudeProc{}
	for _, p := range procs {
		if p.Status == "waiting" && p.SessionID != "" {
			waiting = append(waiting, p)
		}
	}
	if len(waiting) == 0 {
		return nil
	}
	ta.idx.Refresh(cfg.EffectiveClaudeProjectsDir())
	out := []Ask{}
	seen := map[string]bool{}
	for _, p := range waiting {
		path := ta.idx.ByID[p.SessionID]
		pa := ta.pending(path)
		if pa == nil {
			continue
		}
		seen[path] = true
		ws := workspaceOf(s, p.CWD)
		out = append(out, AskOfPending(pa, p.SessionID, ws, keyOfWorkspace(s, ws), tmuxSession(p.Tmux)))
	}
	for path := range ta.parsed {
		if !seen[path] {
			delete(ta.parsed, path)
		}
	}
	return out
}

func (ta *transcriptAsks) pending(path string) *transcript.PendingAsk {
	if path == "" {
		return nil
	}
	fi, err := os.Stat(path)
	if err != nil {
		return nil
	}
	if c, ok := ta.parsed[path]; ok && c.size == fi.Size() && c.mod.Equal(fi.ModTime()) {
		return c.ask
	}
	pa, err := transcript.PendingAskOf(path)
	if err != nil {
		return nil
	}
	ta.parsed[path] = parsedAsk{size: fi.Size(), mod: fi.ModTime(), ask: pa}
	return pa
}

// AskOfPending is the ask of a session's pending question: AskUserQuestion's questions, each with
// its options, or ExitPlanMode's plan to approve. Its answer goes to the picker on the session's
// screen.
func AskOfPending(pa *transcript.PendingAsk, sessionID, workspace, key, session string) Ask {
	a := Ask{ID: "transcript:" + sessionID + ":" + pa.ToolUseID, Workspace: workspace, Key: key, Since: pa.At, State: StateOpen,
		Session: session, Delivery: "picker", AskedBy: "agent"}
	if pa.Tool == "ExitPlanMode" {
		a.Kind, a.Title = "gate", "Approve the plan?"
		a.Explainer = pa.Plan
		a.Options = []Option{{Label: "Yes, start", Detail: "the agent implements the plan", Recommended: true}, {Label: "Keep planning", Detail: "tell the agent what to change"}}
		return a
	}
	a.Kind = "question"
	for i, q := range pa.Questions {
		qq := Question{ID: strconv.Itoa(i + 1), Text: q.Question}
		for _, o := range q.Options {
			qq.Options = append(qq.Options, Option{Label: o.Label, Detail: o.Description})
		}
		a.Questions = append(a.Questions, qq)
	}
	switch len(a.Questions) {
	case 0:
		a.Title = "The agent asks a question"
	case 1:
		a.Title, a.Options, a.Questions = a.Questions[0].Text, a.Questions[0].Options, nil
	default:
		a.Kind, a.Title = "decision", fmt.Sprintf("%d decisions: %s", len(a.Questions), a.Questions[0].Text)
	}
	return a
}

// tmuxSession is the session of a registry entry's tmux field, "<session>:@<window>.%<pane>".
func tmuxSession(field string) string {
	name, _, _ := strings.Cut(field, ":")
	return name
}

// workspaceOf is the workspace a session's cwd is in: the ticket or ask space under the spaces dir,
// or the project folder holding it; the cwd itself when none does.
func workspaceOf(s *serverpkg.Server, cwd string) string {
	if cwd == "" {
		return ""
	}
	spacesDir := filepath.Clean(s.Cfg.EffectiveSpacesDir())
	for dir := filepath.Clean(cwd); ; dir = filepath.Dir(dir) {
		if filepath.Dir(dir) == spacesDir {
			return dir
		}
		if p, _ := s.ProjectAt(dir); p != nil {
			return dir
		}
		if dir == filepath.Dir(dir) {
			return filepath.Clean(cwd)
		}
	}
}

func keyOfWorkspace(s *serverpkg.Server, ws string) string {
	key := filepath.Base(ws)
	if filepath.Dir(ws) == filepath.Clean(s.Cfg.EffectiveSpacesDir()) && spaces.ArtifactKey(key) {
		return key
	}
	return ""
}
