//go:build darwin || linux

package jira

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// NewJiraEnv is a ticket env whose twg is the stand-in, playing the env's Jira settings, and whose To
// Do lane is fetched only when a test asks.
func NewJiraEnv(t *testing.T) (e *TicketEnv, twgLog string) {
	t.Helper()
	return jiraEnv(t, NewTicketEnv(t))
}

// NewExampleJiraEnv is NewJiraEnv with the example profile's Jira settings (exampleJira).
func NewExampleJiraEnv(t *testing.T) (e *TicketEnv, twgLog string) {
	t.Helper()
	e = NewTicketEnv(t)
	e.exampleJira()
	return jiraEnv(t, e)
}

// jiraEnv has e's twg be the stand-in playing e's Jira settings, its To Do lane fetched only when a test
// asks.
func jiraEnv(t *testing.T, e *TicketEnv) (*TicketEnv, string) {
	t.Helper()
	data, err := filepath.Abs(filepath.Join("testdata", "jira"))
	if err != nil {
		t.Fatal(err)
	}
	w, twgLog := e.Srv.Cfg.EffectiveJiraWorkflow(), filepath.Join(e.Root, "twg.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), testkit.StandInTwg, "@DATA@", data, "@LOG@", twgLog, "@TMP@", e.Root, "@REVIEW@", w.Review, "@MERGED@", w.Merged,
		"@MERGEDFILE@", strings.ToLower(strings.Join(strings.Fields(w.Merged), "-")), "@TEAMFIELD@", cmp.Or(e.Srv.Cfg.EffectiveJiraFields().Team, testkit.ExampleTeamField))
	e.Srv.Cfg.TwgCLI = "twg"
	JiraOpsOf(e.Srv).AutoFetch = false
	return e, twgLog
}

// exampleJira gives the env the example profile's Jira settings (SetExampleJira).
func (e *TicketEnv) exampleJira() { config.SetExampleJira(e.Srv.Cfg) }

// WithTerminals points the ticket routes at a private tmux server, with a stand-in for claude as
// the ticket_command.
func (e *TicketEnv) WithTerminals(t *testing.T) (tc *terminal.TmuxCtl, record string) {
	t.Helper()
	tc = terminal.StartTestTmux(t)
	e.O.Term = &terminal.Terminals{S: e.Srv, Tmux: tc, Shell: testkit.TestShell(t), Host: "test-host"}
	e.Srv.Cfg.TicketCommand, record = testkit.FakeClaude(t, "")
	e.Srv.Cfg.TicketCwd = e.Root
	return tc, record
}

func TodoKeys(todo *JiraTodo) []string {
	var keys []string
	for _, i := range todo.Issues {
		keys = append(keys, i.Key)
	}
	return keys
}

// startJira posts POST /api/jira/start and returns its answer and the twg calls it made.
func (e *TicketEnv) startJira(t *testing.T, twgLog string, body map[string]any) (*httptest.ResponseRecorder, []string) {
	t.Helper()
	return e.jiraCall(t, twgLog, "POST", "/api/jira/start", body)
}

// jiraCall makes a request of the Jira routes, a non-nil body going as JSON, and returns its answer
// and the twg calls it made.
func (e *TicketEnv) jiraCall(t *testing.T, twgLog, method, target string, body any) (*httptest.ResponseRecorder, []string) {
	t.Helper()
	before := len(testkit.Invocations(t, twgLog))
	rec := testkit.Call(t, e.Mux, method, target, body)
	return rec, testkit.Joined(testkit.Invocations(t, twgLog)[before:])
}

// readTree has the board hold a hierarchy read from Jira: the places of keys, and of each epic of
// epics its children.
func (e *TicketEnv) readTree(keys []string, epics map[string][]string) {
	tree := &JiraTree{Checked: timex.RFC3339(time.Now()), Nodes: map[string]*JiraNode{}, Epics: map[string]*jiraEpic{}}
	for _, key := range keys {
		tree.Nodes[key] = &JiraNode{Key: key, Read: true}
	}
	for epic, children := range epics {
		e := &jiraEpic{Children: []EpicChild{}}
		for _, key := range children {
			e.Children = append(e.Children, EpicChild{Key: key})
		}
		tree.Epics[epic] = e
	}
	JiraOpsOf(e.Srv).Mu.Lock()
	JiraOpsOf(e.Srv).tree = tree
	JiraOpsOf(e.Srv).Mu.Unlock()
}

const keychainCall = securityCLI + " find-generic-password -s " + testkit.RESTItem + " -a " + testkit.RESTEmail + " -w"

// withJiraREST sets jira_rest up for the env: RESTSite, whatever host it is asked by, answered by
// answer, and a Keychain whose RESTItem holds RESTToken for RESTEmail. It returns the site and the
// security commands run.
func (e *TicketEnv) withJiraREST(t *testing.T, answer http.HandlerFunc) (*testkit.JiraSite, *[]string) {
	t.Helper()
	site := &testkit.JiraSite{}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		user, password, _ := r.BasicAuth()
		site.Mu.Lock()
		site.Calls = append(site.Calls, testkit.SiteCall{Method: r.Method, Host: r.Host, Path: r.URL.Path, User: user, Password: password, Type: r.Header.Get("Content-Type"), Body: string(body)})
		site.Mu.Unlock()
		r.Body = io.NopCloser(bytes.NewReader(body))
		answer(w, r)
	}))
	t.Cleanup(srv.Close)
	tr := srv.Client().Transport.(*http.Transport).Clone()
	tr.TLSClientConfig.ServerName = "example.com" // the name httptest's certificate is for
	tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}
	t.Cleanup(tr.CloseIdleConnections)
	ran := &[]string{}
	e.Srv.Cfg.JiraREST = &config.JiraRESTConfig{Site: testkit.RESTSite, Email: testkit.RESTEmail, Keychain: testkit.RESTItem}
	JiraOpsOf(e.Srv).rest.transport = tr
	JiraOpsOf(e.Srv).rest.run = testkit.FakeSecurity(map[string]string{keychainCall: testkit.RESTToken}, ran)
	return site, ran
}

// moves answers Move issues to board as Jira does a move that went through: 204, its issues out of
// StandInTwg's backlog.
func (e *TicketEnv) moves(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Issues []string `json:"issues"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	for _, key := range req.Issues {
		_ = os.Remove(filepath.Join(e.Root, "backlog-"+key))
	}
	w.WriteHeader(http.StatusNoContent)
}
