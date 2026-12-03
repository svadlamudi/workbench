//go:build darwin || linux

package github

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

type GHReviewEnv struct {
	*jira.TicketEnv
	Log, Space string           `json:"-"`
	Reads      *testkit.GHReads `json:"-"`
}

// NewGHReviewEnv is a ticket env with ABC-12's review space (RvSpaceMarker) whose gh is
// StandInGHReviews, logging to gh-writes.log, and whose PR routes read GitHub from reads: each PR's
// head as the space took it, acme/svc#175's files. It waits for the inbox's fetches before it goes.
func NewGHReviewEnv(t *testing.T) *GHReviewEnv {
	t.Helper()
	e := &GHReviewEnv{TicketEnv: NewTicketEnv(t)}
	e.Log = filepath.Join(e.Root, "gh-writes.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "gh"), testkit.StandInGHReviews, "@LOG@", e.Log, "@TMP@", e.Root)
	e.Space = filepath.Join(e.Spaces, "review-abc-12")
	for _, dir := range []string{"svc-175", "svc-178", "web-9"} {
		if err := os.MkdirAll(filepath.Join(e.Space, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	testkit.WriteFile(t, filepath.Join(e.Space, spaces.AskspaceMarker), testkit.RvSpaceMarker)
	e.Reads = &testkit.GHReads{Answers: map[string]string{
		"api repos/acme/svc/pulls/175":                               testkit.PRHeadAnswer("aaaa1750000", "open"),
		"api repos/acme/svc/pulls/178":                               testkit.PRHeadAnswer("aaaa1780000", "open"),
		"api repos/acme/web/pulls/9":                                 testkit.PRHeadAnswer("aaaa0090000", "open"),
		"api --paginate repos/acme/svc/pulls/175/files?per_page=100": testkit.RvSvc175Files,
		"api --paginate repos/acme/svc/pulls/178/files?per_page=100": `[{"filename": "a.go", "patch": "@@ -1,4 +1,5 @@\n a\n+b\n c\n d\n e"}]`,
		"api --paginate repos/acme/web/pulls/9/files?per_page=100":   `[{"filename": "b.go", "patch": "@@ -1,2 +1,3 @@\n a\n+b\n c"}]`,
	}}
	PROpsOf(e.Srv).Run = e.Reads.Run
	for _, u := range []string{testkit.RvSvc175, testkit.RvSvc178, testkit.RvWeb9} {
		row := PRRowOf(u)
		row.Title, row.State, row.Author = "PR", "OPEN", "alice"
		TicketEnvKeepRow(e.TicketEnv, row)
	}
	if rv, ok := server.ReviewsOf(e.Srv).(interface{ StopDispatch() }); ok {
		rv.StopDispatch()
	}
	ib := HistoryInboxOf(e.Srv)
	t.Cleanup(func() {
		if !testkit.Eventually(30*time.Second, func() bool { ib.Mu.Lock(); defer ib.Mu.Unlock(); return ib.Running == nil }) {
			t.Error("the inbox's fetch did not end")
		}
	})
	return e
}
