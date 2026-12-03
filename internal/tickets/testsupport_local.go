//go:build darwin || linux

package tickets

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// localEnv is a ticket env for POST /api/sessions/local: a docs_dir, a private tmux server and a
// stand-in for claude as the ticket_command, recording its runs in record. Its ticket operation
// (/ticket) and brief_ref are the example profile's.
type localEnv struct {
	*jira.TicketEnv
	tc              *terminal.TmuxCtl
	DocsDir, Record string `json:"-"`
}

func NewLocalEnv(t *testing.T) *localEnv {
	t.Helper()
	e := jira.NewTicketEnv(t)
	tc, record := e.WithTerminals(t)
	cfg := e.Srv.Cfg
	cfg.DocsDir, cfg.BriefRef = filepath.Join(e.Root, "docs"), "notes/{key}-brief.md"
	cfg.Operations = &config.OperationsConfig{Ticket: config.OpValue{Text: "/ticket"}}
	if err := os.MkdirAll(cfg.DocsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	return &localEnv{TicketEnv: e, tc: tc, DocsDir: cfg.DocsDir, Record: record}
}

func (e *localEnv) post(t *testing.T, body any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "POST", "/api/sessions/local", body)
}

// item posts body and wants 200 with an item.
func (e *localEnv) item(t *testing.T, body any) LocalItem {
	t.Helper()
	rec := e.post(t, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[LocalItem](t, rec)
}
