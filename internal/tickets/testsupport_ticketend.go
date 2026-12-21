//go:build darwin || linux

package tickets

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// EndEnv is a close-out env (NewCloseOutEnv) whose server keeps its state in a config dir, <root>/cfg,
// as the installed one does, with a dev env named dev. Its ticket tool takes the lock's commands too,
// and its clean removes the ticket's space and drops its session registrations, as the ticket tool's
// does. PROJ-1 and PROJ-2 are done, each keeping its space, a project of the server.
type EndEnv struct {
	*jira.TicketEnv
	Tc     *terminal.TmuxCtl         `json:"-"`
	Cfg    string                    `json:"-"`
	Rv     *review.Reviews           `json:"-"`
	Drafts *server.Drafts            `json:"-"`
	Wt     *walkthrough.Walkthroughs `json:"-"`
	Pm     *pullMain                 `json:"-"`
	Sb     *terminal.SessionBoard    `json:"-"`
}

func NewEndEnv(t *testing.T) *EndEnv {
	t.Helper()
	e, tc := jira.NewCloseOutEnv(t)
	script := strings.Replace(testkit.StandInCloseOut, `	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, `	grep -l -x "$2" "$dir"/sessions/* 2>/dev/null | xargs rm -f
	rm -rf "${spaces:?}/${2:?}"
	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, 1)
	script = strings.Replace(script, "dir=@DIR@ log=@LOG@\n", "dir=@DIR@ log=@LOG@ spaces=@SPACES@\n", 1)
	script = strings.Replace(script, `*) echo "ticket: unknown command $1" >&2; exit 1 ;;`, testkit.StandInEndCases, 1)
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, script, "@DIR@", e.Tickets, "@LOG@", e.CLILog, "@SPACES@", e.Spaces)
	cfg := filepath.Join(e.Root, "cfg")
	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.Path = filepath.Join(cfg, "config.json") })
	e.Srv.Cfg.DevEnv = &config.DevEnvConfig{Name: "dev"}
	x := &EndEnv{TicketEnv: e, Tc: tc, Cfg: cfg}
	rv, _ := review.ReviewsBySrv.Load(e.Srv)
	x.Rv = rv.(*review.Reviews)
	x.Rv.Dir = filepath.Join(cfg, "reviews")
	x.Drafts = &server.Drafts{S: e.Srv, Store: server.NewDraftStore(filepath.Join(cfg, "drafts"))}
	server.DraftsBySrv.Store(e.Srv, x.Drafts)
	t.Cleanup(func() { server.DraftsBySrv.Delete(e.Srv) })
	terminal.NamesBySrv.Store(e.Srv, &terminal.NameCounts{Path: filepath.Join(cfg, terminal.SessionNamesFile)})
	sb, _ := terminal.SessionBoards.Load(e.Srv)
	x.Sb = sb.(*terminal.SessionBoard)
	x.Sb.Path = filepath.Join(cfg, terminal.SessionBoardFile)
	wt, _ := walkthrough.WalksBySrv.Load(e.Srv)
	x.Wt = wt.(*walkthrough.Walkthroughs)
	x.Wt.Auto = &walkthrough.WalkAuto{Wt: x.Wt, State: walkthrough.WalkAutoState{Queue: []string{}, Tried: map[string]string{}}}
	pm, _ := pullMainsBySrv.Load(e.Srv)
	x.Pm = pm.(*pullMain)
	for _, key := range []string{"PROJ-1", "PROJ-2"} {
		e.Ticket(t, key, "done", "Done", "done")
		space := x.Space(key)
		testkit.WriteFile(t, filepath.Join(space, "web", "main.go"), "package main\n")
		e.Srv.Mu.Lock()
		e.Srv.Projects[strings.ToLower(key)] = &server.Project{Cfg: &config.ProjectConfig{ID: strings.ToLower(key), Name: key, Path: space}, Srv: e.Srv}
		e.Srv.Mu.Unlock()
	}
	return x
}

func (x *EndEnv) Space(key string) string { return filepath.Join(x.Spaces, key) }

// WalkJob runs a generation of the walkthrough of ticket key's workspace, returning its context, done
// once the job was stopped.
func (x *EndEnv) WalkJob(t *testing.T, key string) context.Context {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	id := strings.ToLower(key)
	x.Wt.Mu.Lock()
	x.Wt.Running[id+"\x00"+walkthrough.WalkGenerate] = &agentrun.WalkJob{ID: "gen-" + id, Kind: walkthrough.WalkGenerate, Project: id, Cancel: cancel, Changed: make(chan struct{})}
	x.Wt.Mu.Unlock()
	return ctx
}

// DevLock has ticket holder hold the dev env's lock, and waiter wait for it.
func (x *EndEnv) DevLock(t *testing.T, holder, waiter string) {
	t.Helper()
	now := time.Now().UTC()
	testkit.WriteFile(t, filepath.Join(x.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket": %q, "reason": "deploy + test", "since": %q, "expires": %q}`,
		holder, timex.RFC3339(now), timex.RFC3339(now.Add(time.Hour))))
	testkit.WriteFile(t, filepath.Join(x.Tickets, "dev.queue"), fmt.Sprintf(`[{"ticket": %q, "reason": "deploy + test", "since": %q, "seen": %q}]`, waiter, timex.RFC3339(now), timex.RFC3339(now)))
}
