//go:build darwin || linux

package github

import (
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// NewReadyEnv is the GitHub write env with T-8 in review, whose ledger entry records PRReadyWorker, and
// the path of T-8's space.
func NewReadyEnv(t *testing.T) (e *jira.TicketEnv, log, ws string) {
	t.Helper()
	e, log = NewGitHubWriteEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "T-8.json"), `{"key": "T-8", "title": "In review", "status": "in-review", "started": "2026-10-05", `+
		`"updated": "2026-10-14T09:00:00Z", "completed": null, "repos": {"worker": {"branch": "me/T-8", "pr": "`+testkit.PRReadyWorker+`", `+
		`"state": "OPEN", "ci": "green"}}, "sessions": {}, "deploy": {}}`)
	return e, log, filepath.Join(e.Spaces, "T-8")
}

// ReadyRow is example/worker#8's row as GitHub has it, in state, a draft or not.
func ReadyRow(state string, draft bool) PRStatus {
	row := PRRowOf(testkit.PRReadyWorker)
	row.Title, row.State, row.Draft = "Serve the export", state, draft
	return row
}

// kept reports whether Workbench keeps a PR's row and its feedback.
func TicketEnvKept(e *jira.TicketEnv, url string) (row, feedback bool) {
	p := PROpsOf(e.Srv)
	p.Statuses.Mu.Lock()
	_, row = p.Statuses.Kept[url]
	p.Statuses.Mu.Unlock()
	p.Feedback.Mu.Lock()
	_, feedback = p.Feedback.Kept[url]
	p.Feedback.Mu.Unlock()
	return row, feedback
}

// PrsReady posts the PRs tab's Ready for review, and returns the route's answer and the gh calls it
// made, gh api's aside.
func PrsReady(e *jira.TicketEnv, t *testing.T, log string, body any) (*httptest.ResponseRecorder, []testkit.StandInCall) {
	t.Helper()
	before := len(testkit.StandInCalls(t, log))
	rec := testkit.Call(t, e.Mux, "POST", "/api/prs/ready", body)
	return rec, testkit.StandInCalls(t, log)[before:]
}

// The two drafts of T-7's workspace in NewReadyAllEnv, in the order the tab sends them.
const (
	ReadyAllWorker = "https://github.com/example/worker/pull/7"
	ReadyAllAPI    = "https://github.com/example/api/pull/12"
)

// NewReadyAllEnv is the GitHub write env with T-7 in review, whose ledger entry records two PRs
// (ReadyAllWorker, ReadyAllAPI), and the path of T-7's space.
func NewReadyAllEnv(t *testing.T) (e *jira.TicketEnv, log, ws string) {
	t.Helper()
	e, log = NewGitHubWriteEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "T-7.json"), `{"key": "T-7", "title": "In review", "status": "in-review", "started": "2026-10-05", `+
		`"updated": "2026-10-14T09:00:00Z", "completed": null, "repos": {`+
		`"worker": {"branch": "me/T-7", "pr": "`+ReadyAllWorker+`", "state": "OPEN", "ci": "green"}, `+
		`"api": {"branch": "me/T-7", "pr": "`+ReadyAllAPI+`", "state": "OPEN", "ci": "green"}}, "sessions": {}, "deploy": {}}`)
	return e, log, filepath.Join(e.Spaces, "T-7")
}

// RowOf is a PR's row as GitHub has it, in state, a draft or not.
func RowOf(url, state string, draft bool) PRStatus {
	row := PRRowOf(url)
	row.Title, row.State, row.Draft = "A change", state, draft
	return row
}

// PrsReadyAll posts the PRs tab's Ready for review for all, and returns the route's answer and the gh
// calls it made, gh api's aside.
func PrsReadyAll(e *jira.TicketEnv, t *testing.T, log string, body any) (*httptest.ResponseRecorder, []testkit.StandInCall) {
	t.Helper()
	before := len(testkit.StandInCalls(t, log))
	rec := testkit.Call(t, e.Mux, "POST", "/api/prs/ready-all", body)
	return rec, testkit.StandInCalls(t, log)[before:]
}
