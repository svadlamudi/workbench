//go:build darwin || linux

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Rounds covering part of a review, and the queue that sends rounds once the agent can take them.

// partialSockets numbers the private tmux servers of these tests, cbt-partial-<pid><n>.
var partialSockets atomic.Int32

// partialTerminals is terminals on a private tmux server of these tests.
func (e *reviewEnv) partialTerminals(t *testing.T) (*tmuxCtl, string) {
	t.Helper()
	return e.terminalsOn(t, startReviewTmux(t, fmt.Sprintf("cbt-partial-%d%03d", os.Getpid(), partialSockets.Add(1))))
}

// reviewClock is the time of the reviews and the ticket routes, moved by the test.
type reviewClock struct {
	mu sync.Mutex
	at time.Time
}

func (c *reviewClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *reviewClock) add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(d)
}

// clock gives the reviews and the ticket routes a clock the test moves.
func (e *reviewEnv) clock() *reviewClock {
	c := &reviewClock{at: time.Now().UTC().Truncate(time.Second)}
	e.rv.now, e.o.now = c.now, c.now
	return c
}

// listener starts a claude session whose program appends each line typed into it to the file it
// returns, registered in Claude's registry with status.
func (e *reviewEnv) listener(t *testing.T, tc *tmuxCtl, name, ticket, workspace, status string) (pid int, typed string) {
	t.Helper()
	typed = filepath.Join(e.root, name+".typed")
	if pid = e.session(t, tc, name, ticket, workspace, "/bin/sh", "-c", `while IFS= read -r line; do printf '%s\n' "$line" >> "$0"; done`, typed); pid <= 0 {
		t.Fatalf("%s has no process", name)
	}
	e.register(t, pid, status)
	return pid, typed
}

// typedLines waits until n lines were typed into a listener, and returns them.
func typedLines(t *testing.T, path string, n int) []string {
	t.Helper()
	var lines []string
	if !eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(path)
		lines = strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
		return len(data) > 0 && len(lines) >= n
	}) {
		t.Fatalf("%s was typed %q, want %d lines", filepath.Base(path), lines, n)
	}
	return lines
}

// workerRepo gives DEMO-7's workspace a second repo, worker, whose branch changed api.go and store.go,
// and web a new file, extra.go.
func (e *reviewEnv) workerRepo(t *testing.T) {
	t.Helper()
	repo := filepath.Join(e.ws, "worker")
	writeFile(t, filepath.Join(repo, "api.go"), "package worker\n\nfunc API() {}\n")
	writeFile(t, filepath.Join(repo, "store.go"), "package worker\n\nfunc Store() {}\n")
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", "base")
	git(t, repo, "checkout", "-q", "-b", "me/DEMO-7")
	writeFile(t, filepath.Join(repo, "api.go"), "package worker\n\nfunc API() { serve() }\n")
	writeFile(t, filepath.Join(repo, "store.go"), "package worker\n\nfunc Store() { keep() }\n")
	writeFile(t, filepath.Join(e.ws, "web", "extra.go"), "package main\n")
}

func roundOf(t *testing.T, v reviewView, n int) reviewRound {
	t.Helper()
	for _, r := range v.Rounds {
		if r.N == n {
			return r
		}
	}
	t.Fatalf("no round %d in %+v", n, v.Rounds)
	return reviewRound{}
}

func (e *reviewEnv) deliver(t *testing.T, body map[string]any) (int, reviewSent) {
	t.Helper()
	rec := call(t, e.mux, "POST", "/api/reviews/deliver", body)
	if rec.Code != http.StatusOK && rec.Code != http.StatusConflict {
		t.Fatalf("deliver %v: %d %s", body, rec.Code, rec.Body)
	}
	return rec.Code, decode[reviewSent](t, rec)
}

// A round covering a repo sends its drafts and the comments of its files still open, leaving the
// other drafts for a later round, and tells the agent what the reviewer is still reviewing.
func TestReviewScopedRounds(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	web := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	worker := e.comment(t, map[string]any{"workspace": e.ws, "file": "worker/api.go", "side": "new", "start": 3, "end": 3, "body": "Serve what?"})
	e.save(t, "demo-7", filepath.Join(e.ws, "web", "main.go"), reviewNewGo+"// reviewed\n")
	e.save(t, "demo-7", filepath.Join(e.ws, "worker", "store.go"), "package worker\n\nfunc Store() { keep(); flush() }\n")

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "Web first.", "scope": map[string]any{"repos": []string{"web"}}})
	path := filepath.Join(e.docs, "DEMO-7-feedback-1.md")
	want := "DEMO-7 review feedback, round 1 (covers web): read " + path + " and address every comment (research, implement, QA as /ticket does), " +
		"keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section answering each comment and set the ticket awaiting-review again; " +
		"the reviewer is still reviewing worker (2 files): leave those files alone unless a fix here needs them, and say so in the hand-off."
	if !res.OK || res.Round != 1 || res.Delivered != submitTyped || res.Queued || res.Prompt != want || res.Status != "implementing" {
		t.Fatalf("round 1 = %+v\nwant the prompt %q", res, want)
	}
	if got := typedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q", got[0])
	}
	md := readText(t, path)
	for _, s := range []string{"This round covers: web (2 files).\n", "Web first.", "### web/main.go:6-6\n", "Log once.",
		"## Reviewer edits\n\nThe reviewer changed these files directly: keep those edits.\n\n- web/main.go\n\n## Still being reviewed\n",
		"leave them alone unless a fix for this round needs them, and say so if one does.\n\n- worker/api.go\n- worker/store.go\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("round 1's feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "Serve what?") {
		t.Errorf("round 1's feedback has worker's comment:\n%s", md)
	}
	v := e.get(t, e.ws)
	if c := commentOf(t, v, web.ID); c.Status != reviewSubmitted || c.Round != 1 {
		t.Errorf("web's comment after round 1: %+v", c)
	}
	if c := commentOf(t, v, worker.ID); c.Status != reviewDraft || c.Round != 0 {
		t.Errorf("worker's comment stays a draft: %+v", c)
	}
	if !slices.Equal(v.Edited, []string{"worker/store.go"}) {
		t.Errorf("the edits left for a later round: %q", v.Edited)
	}
	if r := roundOf(t, v, 1); !reflect.DeepEqual(r.Scope, &reviewScope{Repos: []string{"web"}}) || r.Prompt != want || !slices.Equal(r.Comments, []string{web.ID}) {
		t.Errorf("round 1 = %+v", r)
	}

	// Worker covered too, nothing is left being reviewed. (A submit waits for the terminal to be quiet
	// after round 1 was typed into it.)
	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "scope": map[string]any{"repos": []string{"worker"}}})
	path = filepath.Join(e.docs, "DEMO-7-feedback-2.md")
	want = "DEMO-7 review feedback, round 2 (covers worker): read " + path + " and address every comment (research, implement, QA as /ticket does), " +
		"keep the reviewer's own edits, then update the hand-off with a \"Review round 2\" section answering each comment and set the ticket awaiting-review again."
	if !res.OK || res.Round != 2 || res.Delivered != submitTyped || res.Prompt != want {
		t.Fatalf("round 2 = %+v", res)
	}
	if got := typedLines(t, typed, 2); got[1] != want {
		t.Errorf("claude got %q", got[1])
	}
	md = readText(t, path)
	for _, s := range []string{"This round covers: worker (2 files).\n", "Serve what?", "- worker/store.go\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("round 2's feedback lacks %q:\n%s", s, md)
		}
	}
	for _, s := range []string{"Log once.", "Still being reviewed"} {
		if strings.Contains(md, s) {
			t.Errorf("round 2's feedback has %q:\n%s", s, md)
		}
	}

	// Web's comment still open goes again with web's next round, worker's does not.
	more := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "And here."})
	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "scope": map[string]any{"repos": []string{"web"}}})
	if !res.OK || res.Round != 3 || !strings.HasPrefix(res.Prompt, "DEMO-7 review feedback, round 3 (covers web): read ") || strings.Contains(res.Prompt, "still reviewing") {
		t.Fatalf("round 3 = %+v", res)
	}
	md = readText(t, filepath.Join(e.docs, "DEMO-7-feedback-3.md"))
	for _, s := range []string{"### web/main.go:6-6\n\n_Still open from round 1._\n", "Log once.", "### web/main.go:7-7\n", "And here."} {
		if !strings.Contains(md, s) {
			t.Errorf("round 3's feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "Serve what?") {
		t.Errorf("round 3's feedback has worker's comment:\n%s", md)
	}
	if r := roundOf(t, e.get(t, e.ws), 3); !slices.Equal(r.Comments, []string{web.ID, more.ID}) {
		t.Errorf("round 3 sent %q", r.Comments)
	}
	if calls := joined(invocations(t, e.cliLog)); len(calls) != 6 || calls[5] != "set DEMO-7 next address review round 3" {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Picked files scope a round as a repo does; within a scope, a round needs a comment or a summary.
func TestReviewScopedFilesAndRefusals(t *testing.T) {
	e := newReviewEnv(t)
	e.workerRepo(t)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "worker/api.go", "side": "new", "start": 3, "end": 3, "body": "Serve what?"})
	for _, tc := range []struct {
		name  string
		scope map[string]any
		body  map[string]any
	}{
		{"a repo out of the workspace", map[string]any{"repos": []string{"../x"}}, nil},
		{"a repo not clean", map[string]any{"repos": []string{"worker/./x"}}, nil},
		{"a file out of the workspace", map[string]any{"files": []string{"../../etc/passwd"}}, nil},
		{"too many", map[string]any{"repos": make([]string, reviewMaxScope+1)}, nil},
		{"nothing to send for these files", map[string]any{"files": []string{"web/extra.go"}}, nil},
		{"updates on a round asking for changes", map[string]any{"repos": []string{"worker"}}, map[string]any{"updates": map[string]string{"worker": "amend"}}},
	} {
		body := map[string]any{"workspace": e.ws, "verdict": "changes", "scope": tc.scope}
		for k, v := range tc.body {
			body[k] = v
		}
		if rec := call(t, e.mux, "POST", "/api/reviews/submit", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}
	if v := e.get(t, e.ws); len(v.Rounds) != 0 {
		t.Fatalf("a refused round was recorded: %+v", v.Rounds)
	}

	_, record := e.partialTerminals(t)
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "Looks fine.",
		"scope": map[string]any{"files": []string{"web/extra.go", filepath.Join(e.ws, "web", "extra.go"), "web/main.go"}}})
	if !strings.HasPrefix(res.Prompt, "DEMO-7 review feedback, round 1 (covers web/extra.go and web/main.go): read ") ||
		!strings.Contains(res.Prompt, "the reviewer is still reviewing worker (2 files): ") {
		t.Errorf("round 1's prompt: %q", res.Prompt)
	}
	v := e.get(t, e.ws)
	if r := roundOf(t, v, 1); !reflect.DeepEqual(r.Scope, &reviewScope{Files: []string{"web/extra.go", "web/main.go"}}) || len(r.Comments) != 0 {
		t.Errorf("round 1 = %+v", r)
	}
	if md := readText(t, filepath.Join(e.docs, "DEMO-7-feedback-1.md")); !strings.Contains(md, "This round covers: web/extra.go and web/main.go.\n") ||
		strings.Contains(md, "Serve what?") {
		t.Errorf("round 1's feedback:\n%s", md)
	}
	var args []byte
	if !eventually(5*time.Second, func() bool { args, _ = os.ReadFile(record); return len(args) > 0 }) || !strings.HasPrefix(string(args), "--session-id\n") {
		t.Errorf("a ticket without a conversation gets one: %q", args)
	}
}

func TestReviewFeedbackMarkdownScoped(t *testing.T) {
	doc := feedbackDoc{Round: 3, Title: "DEMO-7", Workspace: "/home/me/code/spaces/DEMO-7", Covers: "web (4 files) and api/handler.go",
		Summary: "The web part.",
		Open: []reviewComment{
			{File: "web/main.go", Side: sideNew, Start: 3, End: 3, Anchor: "func main() {", Body: "Name it run.", Round: 3},
			{File: "web/web/app.js", Side: sideNew, Start: 10, End: 10, Anchor: "const x = 1;", Body: "Why a constant?", Round: 1},
		},
		Edited: []string{"web/main.go"},
		Rest:   []string{"worker/api.go", "worker/store.go", "api/main.go"},
	}
	if got, want := feedbackMarkdown(doc), readText(t, filepath.Join("testdata", "reviews", "feedback-scoped.md")); got != want {
		t.Errorf("feedback:\n%s\nwant:\n%s", got, want)
	}
	many := make([]string, reviewMaxRest+3)
	for i := range many {
		many[i] = fmt.Sprintf("big/f%03d.go", i)
	}
	got := feedbackMarkdown(feedbackDoc{Round: 1, Title: "proj", Workspace: "/p", Summary: "Big.", Covers: "the workspace root", Rest: many})
	if !strings.Contains(got, "- big/f199.go\n- … and 3 more files\n") || strings.Contains(got, "big/f200.go") {
		t.Errorf("a long list of files still being reviewed:\n%s", got[len(got)-200:])
	}
}

func TestReviewScopeHelpers(t *testing.T) {
	set := &changeSet{repos: []string{"", "web", "worker", "worker/vendor/x"},
		files: map[string]string{"worker/api.go": "worker", "worker/vendor/x/y.go": "worker/vendor/x", "web/main.go": "web", "notes.md": ""}}
	for file, want := range map[string]string{"worker/api.go": "worker", "worker/new.go": "worker", "worker/vendor/x/z.go": "worker/vendor/x", "web2/a.go": "",
		"notes.md": "", "README": ""} {
		if got := set.repoOf(file); got != want {
			t.Errorf("repoOf(%s) = %q, want %q", file, got, want)
		}
	}
	if (*changeSet)(nil).repoOf("worker/api.go") != "" {
		t.Error("a nil set knows of no repo")
	}
	sc := &reviewScope{Repos: []string{"worker"}, Files: []string{"notes.md"}}
	for file, want := range map[string]bool{"worker/api.go": true, "worker/vendor/x/y.go": false, "notes.md": true, "web/main.go": false} {
		if got := sc.covers(file, set.repoOf); got != want {
			t.Errorf("covers(%s) = %v", file, got)
		}
	}
	if !(*reviewScope)(nil).covers("anything", set.repoOf) || !sameScope(nil, nil) || sameScope(nil, sc) || !sameScope(sc, &reviewScope{Repos: []string{"worker"}, Files: []string{"notes.md"}}) {
		t.Error("nil covers everything, and scopes with the same lists are the same")
	}
	if got := coverage(sc, set, false); got != "worker (1 file) and notes.md" {
		t.Errorf("coverage = %q", got)
	}
	if got := coverage(&reviewScope{Repos: []string{"", "web"}, Files: []string{"a", "b", "c", "d"}}, set, true); got != "the workspace root, web and 4 more files" {
		t.Errorf("brief coverage = %q", got)
	}
	if got := coverage(&reviewScope{Files: []string{"a", "b", "c", "d"}}, nil, true); got != "4 files" {
		t.Errorf("brief coverage of files = %q", got)
	}
	if got := byRepo([]string{"worker/a.go", "worker/b.go", "web/main.go", "top.md"}, set); got != "the workspace root (1 file), web (1 file) and worker (2 files)" {
		t.Errorf("byRepo = %q", got)
	}
	if got := andList(nil) + "|" + andList([]string{"a"}) + "|" + andList([]string{"a", "b", "c"}); got != "|a|a, b and c" {
		t.Errorf("andList: %q", got)
	}

	// What is left being reviewed: the changed files no round with a scope covered since the last
	// round without one.
	r := &review{Rounds: []reviewRound{
		{N: 1, Verdict: verdictChanges, Scope: &reviewScope{Repos: []string{"web"}}},
		{N: 2, Verdict: verdictChanges},
		{N: 3, Verdict: verdictChanges, Scope: &reviewScope{Files: []string{"notes.md"}}},
	}}
	if got := r.rest(&reviewScope{Repos: []string{"worker"}}, set); !slices.Equal(got, []string{"web/main.go", "worker/vendor/x/y.go"}) {
		t.Errorf("rest = %q", got)
	}
	if got := r.rest(nil, set); got != nil {
		t.Errorf("a round without a scope leaves nothing: %q", got)
	}
	if got := (&review{}).rest(sc, nil); got != nil {
		t.Errorf("outside a project nothing is known: %q", got)
	}

	ws := t.TempDir()
	if got, err := scopeOf(ws, &reviewScope{Repos: []string{"b", "a", "b", ""}, Files: []string{"x/y.go", filepath.Join(ws, "x", "y.go")}}); err != nil ||
		!reflect.DeepEqual(got, &reviewScope{Repos: []string{"", "a", "b"}, Files: []string{"x/y.go"}}) {
		t.Errorf("scopeOf = %+v, %v", got, err)
	}
	if got, err := scopeOf(ws, &reviewScope{}); got != nil || err != nil {
		t.Errorf("an empty scope is none: %+v %v", got, err)
	}
	for _, bad := range []*reviewScope{{Repos: []string{"/abs"}}, {Repos: []string{"a/../b"}}, {Repos: []string{"a\nb"}}, {Files: []string{"."}}} {
		if _, err := scopeOf(ws, bad); err == nil {
			t.Errorf("scopeOf(%+v) took it", bad)
		}
	}
	for attempts, want := range map[int]time.Duration{1: 10 * time.Second, 2: 20 * time.Second, 4: 80 * time.Second, 7: reviewMaxRetry, 40: reviewMaxRetry} {
		if got := retryDelay(10*time.Second, attempts); got != want {
			t.Errorf("retryDelay after %d = %s, want %s", attempts, got, want)
		}
	}
	if got := roundsWord([]int{3}) + "|" + roundsWord([]int{3, 4, 5}); got != "round 3|rounds 3, 4 and 5" {
		t.Errorf("roundsWord: %q", got)
	}
}

// Rounds the agent cannot take wait in the queue and go to it in order, one at a time, once its
// claude is idle and nobody typed into its terminal for a while.
func TestReviewQueuedRoundsGoInOrder(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "First."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Session != "DEMO-7-claude" || res.Round != 1 || res.Delivered != deliveredNone {
		t.Fatalf("round 1 to a busy claude: %+v", res)
	}
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Second."})
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if res.OK || !res.Queued || res.Round != 2 || !slices.Equal(res.Ahead, []int{1}) || res.Conflict == nil || res.Conflict.Reason != "queued" ||
		res.Conflict.Detail != "round 1 goes first" || res.Session != "DEMO-7-claude" {
		t.Fatalf("round 2 behind round 1: %+v", res)
	}
	if md := readText(t, filepath.Join(e.docs, "DEMO-7-feedback-2.md")); strings.Contains(md, "First.") || !strings.Contains(md, "Second.") {
		t.Errorf("round 2 repeats the comment queued with round 1:\n%s", md)
	}
	queuedAt := clock.now()
	v := e.get(t, e.ws)
	for _, n := range []int{1, 2} {
		if r := roundOf(t, v, n); r.Delivered != "" || !r.QueuedAt.Equal(queuedAt) || r.Attempts != 0 || r.LastError != "" {
			t.Errorf("round %d queued: %+v", n, r)
		}
	}
	if s := e.rv.summary(e.ws); s == nil || !slices.Equal(s.Queued, []int{1, 2}) || s.QueueError != "" {
		t.Errorf("summary = %+v", s)
	}
	board := decode[struct {
		Tickets []*dashTicket `json:"tickets"`
	}](t, call(t, e.mux, "GET", "/api/dashboard?days=3650", nil))
	for _, tk := range board.Tickets {
		if tk.Key == "DEMO-7" && (tk.Review == nil || !slices.Equal(tk.Review.Queued, []int{1, 2})) {
			t.Errorf("the card's review: %+v", tk.Review)
		}
	}

	ctx := context.Background()
	stillQueued := func(what string, ns ...int) {
		t.Helper()
		v := e.get(t, e.ws)
		for _, n := range ns {
			if r := roundOf(t, v, n); r.Delivered != "" || r.QueuedAt.IsZero() {
				t.Fatalf("%s: round %d went out: %+v", what, n, r)
			}
		}
	}
	e.rv.dispatchOnce(ctx)
	stillQueued("claude busy", 1, 2)
	e.register(t, pid, claudeWaiting)
	e.rv.dispatchOnce(ctx)
	stillQueued("claude waiting for an answer", 1, 2)
	e.register(t, pid, claudeIdle)
	inputLogOf(e.srv).note("DEMO-7-claude", clock.now().Add(-10*time.Second))
	e.rv.dispatchOnce(ctx)
	stillQueued("typed into 10s ago", 1, 2)
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Fatalf("the ticket changed although nothing was sent: %q", joined(calls))
	}

	clock.add(21 * time.Second)
	e.rv.dispatchOnce(ctx)
	v = e.get(t, e.ws)
	if r := roundOf(t, v, 1); r.Delivered != submitTyped || !r.DeliveredAt.Equal(clock.now()) {
		t.Fatalf("round 1 after 30s without input: %+v", r)
	}
	if got := typedLines(t, typed, 1); got[0] != roundOf(t, v, 1).Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 1"}) {
		t.Errorf("ticket calls: %q", calls)
	}

	// Round 1 was typed just now: round 2 waits its turn even with the registry still idle.
	e.rv.dispatchOnce(ctx)
	stillQueued("right after round 1", 2)
	clock.add(31 * time.Second)
	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 2); r.Delivered != submitTyped {
		t.Fatalf("round 2 later: %+v", r)
	}
	if got := typedLines(t, typed, 2); len(got) != 2 || !strings.Contains(got[1], "DEMO-7-feedback-2.md") {
		t.Errorf("claude got %q", got)
	}
	if calls := joined(invocations(t, e.cliLog)); len(calls) != 4 || calls[3] != "set DEMO-7 next address review round 2" {
		t.Errorf("ticket calls: %q", calls)
	}
	if s := e.rv.summary(e.ws); s == nil || len(s.Queued) != 0 {
		t.Errorf("summary = %+v", s)
	}
	e.rv.dispatchOnce(ctx)
	if wss := e.rv.queuedWorkspaces(); len(wss) != 0 {
		t.Errorf("still looked at: %q", wss)
	}
}

// A claude that has not registered yet is starting: the round waits for it.
func TestReviewQueuesForAStartingClaude(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	typed := filepath.Join(e.root, "starting.typed")
	pid := e.session(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "/bin/sh", "-c", `while IFS= read -r line; do printf '%s\n' "$line" >> "$0"; done`, typed)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Conflict.Detail != "claude in DEMO-7-claude has not registered yet" {
		t.Fatalf("a claude starting: %+v", res)
	}
	e.register(t, pid, claudeIdle)
	e.rv.dispatchOnce(context.Background())
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// The dispatcher resumes a ticket's exited claude but never starts a conversation, and leaves a
// claude running outside Workbench alone; a round failing to go out is tried less and less often.
func TestReviewDispatcherResumesButNeverStarts(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, record := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued {
		t.Fatalf("queued: %+v", res)
	}
	mustTmux(t, tc, "kill-session", "-t", targetSession("DEMO-7-claude"))

	ctx := context.Background()
	e.rv.dispatchOnce(ctx)
	r := roundOf(t, e.get(t, e.ws), 1)
	if r.Delivered != "" || r.QueuedAt.IsZero() || r.Attempts != 1 || !strings.HasPrefix(r.LastError, "no-session: ") {
		t.Fatalf("no conversation to resume: %+v", r)
	}
	if _, err := os.Stat(record); !os.IsNotExist(err) {
		t.Fatalf("claude started: %v", err)
	}
	if s := e.rv.summary(e.ws); s == nil || s.QueueError != r.LastError {
		t.Errorf("summary = %+v", s)
	}
	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 1); r.Attempts != 1 {
		t.Errorf("tried again at once: %+v", r)
	}
	clock.add(e.rv.every)
	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 1); r.Attempts != 2 {
		t.Errorf("tried again after the wait: %+v", r)
	}

	// Its claude exited, with a conversation to resume: the round goes out as the resumed prompt.
	conv := filepath.Join(e.root, "conv")
	writeFile(t, filepath.Join(e.srv.cfg.ClaudeProjectsDir, "-conv", reviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+reviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	e.session(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "/bin/sh", "-c", "exit 0")
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-7-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}
	clock.add(retryDelay(e.rv.every, 2))
	e.rv.dispatchOnce(ctx)
	r = roundOf(t, e.get(t, e.ws), 1)
	if r.Delivered != submitResumed {
		t.Fatalf("an exited claude: %+v", r)
	}
	var args []string
	if !eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(record)
		args = strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
		return len(data) > 0
	}) {
		t.Fatal("claude did not resume")
	}
	if !slices.Equal(args, []string{"--resume", reviewConv, "-n", "DEMO-7-claude", "--settings", inProcessTeammates, r.Prompt}) {
		t.Errorf("claude ran with %q", args)
	}
}

func TestReviewDispatcherLeavesAnOutsideClaudeAlone(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	_, record := e.partialTerminals(t)
	pid, start := startSleeper(t)
	writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: reviewConv, ProcStart: start, Kind: "interactive", Status: claudeIdle, CWD: e.ws})
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "external" || !strings.Contains(res.Conflict.Detail, fmt.Sprintf("pid %d", pid)) ||
		!strings.Contains(res.Prompt, "DEMO-7-feedback-1.md") {
		t.Fatalf("a claude outside Workbench: %+v", res)
	}
	if r := roundOf(t, e.get(t, e.ws), 1); r.Attempts != 1 || !strings.HasPrefix(r.LastError, "external: claude (pid ") {
		t.Errorf("round 1 = %+v", r)
	}
	clock.add(time.Hour)
	e.rv.dispatchOnce(context.Background())
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != "" || r.QueuedAt.IsZero() || r.Attempts != 2 {
		t.Errorf("after the dispatcher looked: %+v", r)
	}
	if _, err := os.Stat(record); !os.IsNotExist(err) {
		t.Errorf("claude started: %v", err)
	}
}

// A submit right after someone typed into the ticket's terminal queues the round rather than typing it
// into text not sent yet; the dispatcher sends it once the terminal is quiet.
func TestReviewSubmitWaitsForQuiet(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	inputLogOf(e.srv).note("DEMO-7-claude", clock.now().Add(-5*time.Second))
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || !strings.Contains(res.Conflict.Detail, "got input") || res.Session != "DEMO-7-claude" {
		t.Fatalf("a submit right after typing: %+v", res)
	}
	if data, _ := os.ReadFile(typed); len(data) != 0 {
		t.Fatalf("claude got %q while its terminal was being typed into", data)
	}
	clock.add(31 * time.Second)
	e.rv.dispatchOnce(context.Background())
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != submitTyped {
		t.Fatalf("round 1 once the terminal was quiet: %+v", r)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// Opening the ticket's terminal is no typing: xterm.js answers the queries tmux sends an attaching
// client, and a submit right after that types the round into claude at once.
func TestReviewSubmitRightAfterAttaching(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	mux := http.NewServeMux()
	e.o.term.routes(mux)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	origin := http.Header{"Origin": {"http://" + e.srv.cfg.Listen}}
	c, resp := dialWSTest(t, srv.Listener.Addr().String(), "/api/terminal/ws?name=DEMO-7-claude&cols=80&rows=24", origin)
	if c == nil {
		t.Fatalf("attach: %s", resp.Status)
	}
	for _, reply := range xtermAttachReplies {
		_ = c.input(reply)
	}
	// The bridge applies a resize after the frames before it: once tmux has the size, they were heard.
	_ = c.control(map[string]any{"type": "resize", "cols": 90, "rows": 30})
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-7-claude"), "#{window_width}x#{window_height}") == "90x30"
	}) {
		t.Fatal("the resize after the answers did not reach tmux")
	}
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if !res.OK || res.Queued || res.Conflict != nil || res.Delivered != submitTyped || res.Session != "DEMO-7-claude" {
		t.Fatalf("a submit right after attaching: %+v", res)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// Send Now sends the oldest queued round at once, however lately someone typed into the terminal,
// but not into a claude at work whose screen shows neither its turn nor its prompt.
func TestReviewSendNow(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	if code, res := e.deliver(t, map[string]any{"workspace": e.ws}); code != http.StatusConflict || res.Conflict != nil {
		t.Errorf("nothing queued: %d %+v", code, res)
	}
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})

	if code, res := e.deliver(t, map[string]any{"workspace": e.ws}); code != http.StatusOK || res.OK || !res.Queued || res.Conflict == nil ||
		res.Conflict.Reason != "busy" || res.Conflict.Detail != "claude is busy, and its terminal shows neither its turn nor its prompt" || res.Round != 1 {
		t.Errorf("Send Now to a busy claude with a blank screen: %d %+v", code, res)
	}
	e.register(t, pid, claudeIdle)
	inputLogOf(e.srv).note("DEMO-7-claude", clock.now())
	code, res := e.deliver(t, map[string]any{"workspace": e.ws, "round": 1, "cols": 100, "rows": 30})
	if code != http.StatusOK || !res.OK || res.Delivered != submitTyped || res.Round != 1 || res.Session != "DEMO-7-claude" || res.Status != "implementing" || res.Queued {
		t.Fatalf("Send Now: %d %+v", code, res)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	rec := call(t, e.mux, "POST", "/api/reviews/deliver", map[string]any{"workspace": e.ws, "round": 1})
	if got := decode[map[string]any](t, rec); rec.Code != http.StatusConflict || got["error"] != "not-queued" || got["detail"] != "round 1 is not queued" {
		t.Errorf("Send Now of a round sent: %d %v", rec.Code, got)
	}
	if rec := call(t, e.mux, "POST", "/api/reviews/deliver", map[string]any{"workspace": e.root}); rec.Code != http.StatusBadRequest {
		t.Errorf("Send Now in no workspace: %d %s", rec.Code, rec.Body)
	}
}

// Approving while a round has not reached the agent asks first; forced, the queued rounds come off
// the queue.
func TestReviewApproveWithQueuedRounds(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	draft := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"})
	if res.OK || res.Conflict == nil || res.Conflict.Reason != "undelivered" || res.Conflict.Detail != "round 1 has not reached the agent yet" ||
		!slices.Equal(res.Pending, []int{1}) || res.Round != 2 || res.Delivered != deliveredNone {
		t.Fatalf("approving with round 1 queued: %+v", res)
	}
	if v := e.get(t, e.ws); len(v.Rounds) != 1 || commentOf(t, v, draft.ID).Status != reviewSubmitted {
		t.Errorf("an approval held back was recorded: %+v", v)
	}

	e.register(t, pid, claudeIdle)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "force": true})
	if !res.OK || res.Delivered != submitTyped || res.Status != "pr-open" || res.Round != 2 {
		t.Fatalf("approving anyway: %+v", res)
	}
	if got := typedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
	v := e.get(t, e.ws)
	if r := roundOf(t, v, 1); r.Delivered != "" || !r.QueuedAt.IsZero() {
		t.Errorf("round 1 after the approval: %+v", r)
	}
	if r := roundOf(t, v, 2); r.Verdict != verdictApproved || r.Delivered != submitTyped || commentOf(t, v, draft.ID).Status != reviewResolved {
		t.Errorf("the approval: %+v", v)
	}
	e.rv.dispatchOnce(context.Background())
	time.Sleep(200 * time.Millisecond)
	if got := typedLines(t, typed, 1); len(got) != 1 {
		t.Errorf("a dropped round went out after the approval: %q", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Outside a ticket, a round waits for a claude terminal of the workspace that is busy, and is left
// to paste once the workspace has none.
func TestReviewQueueWithoutATicket(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "proj-claude-1", "", e.proj, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why first?"})
	res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Session != "proj-claude-1" {
		t.Fatalf("a busy claude terminal: %+v", res)
	}
	e.register(t, pid, claudeIdle)
	e.rv.dispatchOnce(context.Background())
	if r := roundOf(t, e.get(t, e.proj), 1); r.Delivered != submitTyped {
		t.Fatalf("round 1 once the terminal is idle: %+v", r)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}

	e.register(t, pid, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 4, "end": 4, "body": "And second?"})
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"}); !res.Queued || res.Round != 2 {
		t.Fatalf("round 2: %+v", res)
	}
	mustTmux(t, tc, "kill-session", "-t", targetSession("proj-claude-1"))
	clock.add(time.Minute)
	e.rv.dispatchOnce(context.Background())
	if r := roundOf(t, e.get(t, e.proj), 2); r.Delivered != "" || !r.QueuedAt.IsZero() {
		t.Errorf("round 2 with no claude terminal left: %+v", r)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket CLI ran for a workspace of no ticket: %q", joined(calls))
	}
}

// The dispatcher started with the routes sends a queued round by itself.
func TestReviewDispatcherRuns(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	e.register(t, pid, claudeIdle)
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		e.rv.dispatch(20*time.Millisecond, stop)
	}()
	t.Cleanup(func() {
		close(stop)
		<-done
	})
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if !eventually(5*time.Second, func() bool { return len(invocations(t, e.cliLog)) == 2 }) {
		t.Errorf("ticket calls: %q", joined(invocations(t, e.cliLog)))
	}
}

// Rounds queued before Workbench stopped are found in the review files as it starts again.
func TestReviewQueueSurvivesARestart(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Kept, not queued."})
	e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	writeFile(t, filepath.Join(e.rv.dir, strings.Repeat("0", 64)+".json"), "{")
	if got := newReviews(e.srv).queuedWorkspaces(); !slices.Equal(got, []string{e.ws}) {
		t.Errorf("queued after a restart: %q", got)
	}
}

func TestInputLog(t *testing.T) {
	l, at := &inputLog{last: map[string]time.Time{}}, time.Now()
	l.note("a", at)
	l.note("a", at.Add(-time.Second))
	if got := l.at("a"); !got.Equal(at) {
		t.Errorf("an older note replaced a newer one: %v", got)
	}
	if !l.at("b").IsZero() {
		t.Error("a session never noted")
	}
	l.note("b", at.Add(inputKept+time.Second))
	if !l.at("a").IsZero() || l.at("b").IsZero() {
		t.Errorf("a session quiet for %s is forgotten: %v", inputKept, l.last)
	}
	if inputLogOf(serverWith(&config{})) == inputLogOf(serverWith(&config{})) {
		t.Error("servers share an input log")
	}
	s := serverWith(&config{})
	if inputLogOf(s) != inputLogOf(s) {
		t.Error("a server has two input logs")
	}
}
