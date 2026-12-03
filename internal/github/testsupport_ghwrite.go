//go:build darwin || linux

package github

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// NewGitHubWriteEnv is a ticket env whose gh is StandInGHWrites, logging to gh-writes.log, whose inbox
// holds acme/api#188, asked of you by alice, and whose history acme/web#255, merged: with the
// ledger's example/worker#9, of T-9 in review, the origins of its main clones, example/web,
// example/api and example/infra, and that of ticket_cwd, example/tools, the repos Workbench knows. It
// waits for the inbox's fetches before the env goes.
func NewGitHubWriteEnv(t *testing.T) (*jira.TicketEnv, string) {
	t.Helper()
	e := NewTicketEnv(t)
	log := filepath.Join(e.Root, "gh-writes.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "gh"), testkit.StandInGHWrites, "@LOG@", log, "@TMP@", e.Root)
	e.Srv.Cfg.TicketCwd = filepath.Join(e.Root, "cwd")
	testkit.CloneAt(t, e.Srv.Cfg.TicketCwd, "https://github.com/example/tools.git")
	e.O.SrcDir = filepath.Join(e.Root, "clones")
	for repo, origin := range map[string]string{"web": "git@github.com:example/web.git", "api": "https://github.com/example/api.git", "infra": "git@github.com:example/infra.git"} {
		testkit.CloneAt(t, filepath.Join(e.O.SrcDir, repo), origin)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "T-9.json"), `{"key": "T-9", "title": "In review", "status": "in-review", "started": "2026-10-05", `+
		`"updated": "2026-10-14T09:00:00Z", "completed": null, "repos": {"worker": {"branch": "me/T-9", "pr": "https://github.com/example/worker/pull/9", `+
		`"state": "OPEN", "ci": "green"}}, "sessions": {}, "deploy": {}}`)
	ib := HistoryInboxOf(e.Srv)
	ib.LoadOnce.Do(ib.loadCache)
	p := InboxEmpty()
	p.Login, p.FetchedAt = "me", timex.RFC3339(time.Now())
	p.Requested = []InboxRow{{URL: testkit.KnownInboxPR, Repo: "acme/api", Number: 188, Author: "alice", Reasons: []inboxReason{}}}
	ib.Mu.Lock()
	ib.Held, ib.ok = &p, true
	ib.Mu.Unlock()
	HistoryBySrv.Store(e.Srv, testkit.HeldPRs{testkit.KnownHistoryPR})
	t.Cleanup(func() { HistoryBySrv.Delete(e.Srv) })
	t.Cleanup(func() {
		if !testkit.Eventually(30*time.Second, func() bool { ib.Mu.Lock(); defer ib.Mu.Unlock(); return ib.Running == nil }) {
			t.Error("the inbox's fetch did not end")
		}
	})
	return e, log
}

// keepRow has Workbench hold a PR's row as GET /api/prs read it, as though GitHub had just answered.
func TicketEnvKeepRow(e *jira.TicketEnv, row PRStatus) {
	p := PROpsOf(e.Srv)
	p.Statuses.Mu.Lock()
	defer p.Statuses.Mu.Unlock()
	p.Statuses.Kept[row.URL] = PRKept[PRStatus]{At: time.Now(), V: row}
}
