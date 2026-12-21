package review

import (
	"encoding/json"
	"testing"

	"github.com/svadlamudi/workbench/internal/spaces"
)

const partialReport = `# PROJ-12 QA 4
Run: 4
Verdict: running

## Build and deploy
Environment: sandbox sv-acme1

## Criteria
| ID | Criterion | Verdict | Evidence |
|----|-----------|---------|----------|
| R-01 | Approve as admin shows | PASS | after_approved.png |
| R-02 | Redirect | **PASS** | QA run 4 redirect |
| R-03 | State validated | running | |
| R-04 | Non-admin to the client list | waits for env | needs a real sign-in |
`

func TestQARunOfPartialReport(t *testing.T) {
	got := qaRunOf(spaces.TicketDoc{Name: "PROJ-12-qa-4.md", Round: 4, Markdown: partialReport})
	b, _ := json.Marshal(got)
	if want := `{"run":4,"name":"PROJ-12-qa-4.md","env":"sandbox sv-acme1","live":{"run":4,"checked":2,"total":4}}`; string(b) != want {
		t.Errorf("run %s, want %s", b, want)
	}
}

func TestQARunOfFinishedReportIsNotLive(t *testing.T) {
	done := `# PROJ-12 QA 5
## Criteria
| ID | Verdict |
|---|---|
| R-01 | PASS |
| R-02 | PARTIAL (admin only) |
`
	got := qaRunOf(spaces.TicketDoc{Name: "PROJ-12-qa-5.md", Round: 5, Markdown: done})
	b, _ := json.Marshal(got)
	if want := `{"run":5,"name":"PROJ-12-qa-5.md","env":""}`; string(b) != want {
		t.Errorf("run %s, want %s", b, want)
	}
}
