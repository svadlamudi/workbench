//go:build darwin || linux

package review

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// partialTerminals is terminals on a private tmux server of these tests.
func (e *ReviewEnv) partialTerminals(t *testing.T) (*terminal.TmuxCtl, string) {
	t.Helper()
	return e.terminalsOn(t, terminal.StartReviewTmux(t, fmt.Sprintf("cbt-partial-%d%03d", os.Getpid(), testkit.PartialSockets.Add(1))))
}

// Clock gives the reviews and the ticket routes a clock the test moves.
func (e *ReviewEnv) Clock() *testkit.ReviewClock {
	c := &testkit.ReviewClock{At: time.Now().UTC().Truncate(time.Second)}
	e.Rv.Now, e.O.Now = c.Now, c.Now
	return c
}

// Listener starts a claude session whose program appends each line typed into it to the file it
// returns, registered in Claude's registry with status.
func (e *ReviewEnv) Listener(t *testing.T, tc *terminal.TmuxCtl, name, ticket, workspace, status string) (pid int, typed string) {
	t.Helper()
	typed = filepath.Join(e.Root, name+".typed")
	if pid = e.Session(t, tc, name, ticket, workspace, "/bin/sh", "-c", `while IFS= read -r line; do printf '%s\n' "$line" >> "$0"; done`, typed); pid <= 0 {
		t.Fatalf("%s has no process", name)
	}
	e.Register(t, pid, status)
	return pid, typed
}

// workerRepo gives DEMO-7's workspace a second repo, worker, whose branch changed api.go and store.go,
// and web a new file, extra.go.
func (e *ReviewEnv) workerRepo(t *testing.T) {
	t.Helper()
	repo := filepath.Join(e.WS, "worker")
	testkit.WriteFile(t, filepath.Join(repo, "api.go"), "package worker\n\nfunc API() {}\n")
	testkit.WriteFile(t, filepath.Join(repo, "store.go"), "package worker\n\nfunc Store() {}\n")
	testkit.Git(t, repo, "init", "-q", "-b", "main")
	testkit.Git(t, repo, "add", "-A")
	testkit.Git(t, repo, "commit", "-q", "-m", "base")
	testkit.Git(t, repo, "checkout", "-q", "-b", "me/DEMO-7")
	testkit.WriteFile(t, filepath.Join(repo, "api.go"), "package worker\n\nfunc API() { serve() }\n")
	testkit.WriteFile(t, filepath.Join(repo, "store.go"), "package worker\n\nfunc Store() { keep() }\n")
	testkit.WriteFile(t, filepath.Join(e.WS, "web", "extra.go"), "package main\n")
}

func RoundOf(t *testing.T, v ReviewView, n int) ReviewRound {
	t.Helper()
	for _, r := range v.Rounds {
		if r.N == n {
			return r
		}
	}
	t.Fatalf("no round %d in %+v", n, v.Rounds)
	return ReviewRound{}
}

func (e *ReviewEnv) deliver(t *testing.T, body map[string]any) (int, github.ReviewSent) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/deliver", body)
	if rec.Code != http.StatusOK && rec.Code != http.StatusConflict {
		t.Fatalf("deliver %v: %d %s", body, rec.Code, rec.Body)
	}
	return rec.Code, testkit.Decode[github.ReviewSent](t, rec)
}
