package tickets

import (
	"context"
	"net/url"
	"reflect"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// Whatever moves a worktree, or the ledger's record of it, the next main status without a fetch says
// of the repo what a read with nothing kept says; a worktree that stands is kept, one entry for it.
func TestMainStatusKeptGoWhenTheRepoMoves(t *testing.T) {
	cases := []struct {
		name string
		move func(t *testing.T, m *mainEnv, wt string)
	}{
		{"a commit", func(t *testing.T, m *mainEnv, wt string) { mainCommits(t, wt, "work.txt", "more", 1) }},
		{"an edit", func(t *testing.T, m *mainEnv, wt string) { testkit.WriteFile(t, wt+"/README.md", "# edited\n") }},
		{"an untracked file", func(t *testing.T, m *mainEnv, wt string) { testkit.WriteFile(t, wt+"/notes.md", "notes\n") }},
		{"origin/main moved by a fetch", func(t *testing.T, m *mainEnv, wt string) {
			m.moveMain(t, "web", "main.txt", 2)
			testkit.Git(t, wt, "fetch", "-q", "origin")
		}},
		{"a merge in progress", func(t *testing.T, m *mainEnv, wt string) {
			testkit.WriteFile(t, gitPathOf(t, wt, "MERGE_HEAD"), gitRun(t, wt, "rev-parse", "HEAD")+"\n")
		}},
		{"origin now a granular repo", func(t *testing.T, m *mainEnv, wt string) {
			testkit.Git(t, wt, "remote", "set-url", "origin", "https://github.com/acme/api.git")
		}},
		{"the branch pushed", func(t *testing.T, m *mainEnv, wt string) { pushBranch(t, wt) }},
		{"the ledger records a PR", func(t *testing.T, m *mainEnv, wt string) {
			r := m.repos["web"]
			r.PR = "https://github.com/acme/web/pull/255"
			m.repos["web"] = r
			m.writeLedger(t)
		}},
	}
	quiet := url.Values{"fetch": {"0"}}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := newMainEnv(t)
			wt := m.repo(t, "web", "web")
			mainCommits(t, wt, "work.txt", "web work", 1)
			m.writeLedger(t)
			before := m.status(t, quiet).Repos[0]
			if again := m.status(t, quiet).Repos[0]; !reflect.DeepEqual(again, before) || m.pm.repos.Len() != 1 {
				t.Fatalf("a second read with nothing moved: %+v, %d kept; want %+v, 1 kept", again, m.pm.repos.Len(), before)
			}
			c.move(t, m, wt)
			got := m.status(t, quiet).Repos[0]
			want := mainRepoOf(context.Background(), TicketOpsOf(m.Srv), "web", m.repos["web"], m.pm.rules(), false)
			if !reflect.DeepEqual(got, want) {
				t.Errorf("after the move:\n%+v\nwant, as read with nothing kept:\n%+v", got, want)
			}
			if reflect.DeepEqual(got, before) {
				t.Errorf("the move changed nothing the status says: %+v", got)
			}
			if n := m.pm.repos.Len(); n != 1 {
				t.Errorf("%d reads of the worktree kept, want the last alone", n)
			}
		})
	}
}
