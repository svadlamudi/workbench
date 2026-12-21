//go:build darwin || linux

package tickets

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

// standInTrack plays the ticket CLI for Track on board, logging and refusing overlaps as
// StandInTicket does, and keeping what it records of a ticket under .track-<KEY>, from which it
// writes the ticket's ledger entry: start records the ticket in status research unless .fail-start
// exists, repo records a PR and its branch unless a .fail-repo-<REPO> names the repo, and set
// changes the status unless .fail-set exists.
const standInTrack = `#!/bin/sh
dir=@DIR@ log=@LOG@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
save() {
	repos=$(cat "$dir/.track-$1"/repo-* 2>/dev/null | paste -s -d , -)
	printf '{"key": "%s", "status": "%s", "repos": {%s}, "sessions": {}}\n' "$1" "$(cat "$dir/.track-$1/status")" "$repos" > "$dir/$1.json"
}
case "$1" in
start)
	if [ -e "$dir/.fail-start" ]; then echo "ticket: cannot write $dir/$2.json" >&2; exit 1; fi
	if [ ! -f "$dir/$2.json" ]; then mkdir -p "$dir/.track-$2" && echo research > "$dir/.track-$2/status" && save "$2"; fi
	echo "$2: research" ;;
repo)
	if [ -e "$dir/.fail-repo-$3" ]; then echo "ticket: cannot record $3" >&2; exit 1; fi
	printf '"%s": {"pr": "%s", "branch": "%s"}\n' "$3" "$5" "$7" > "$dir/.track-$2/repo-$3" && save "$2"
	echo "$2: {\"pr\":\"$5\"}" ;;
set)
	if [ -e "$dir/.fail-set" ]; then echo 'ticket: the ledger is locked' >&2; exit 1; fi
	echo "$4" > "$dir/.track-$2/status" && save "$2"
	echo "$2: $3=$4" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`

// trackNow is the clock of the Track on board tests.
var trackNow = time.Date(2026, 10, 19, 15, 0, 0, 0, time.UTC)

// trackEnv is a ticket env for POST /api/tickets/track: standInTrack as the ticket CLI, StandInTwg
// as twg with the To Do lane fetched, a fake gh where the PR drawer runs it, the PR inbox on the
// env's clock, and a config file whose directory keeps the journal.
type trackEnv struct {
	*jira.TicketEnv
	twgLog string
	gh     *testkit.InboxFake
	ib     *github.InboxOps
}

func newTrackEnv(t *testing.T) *trackEnv {
	t.Helper()
	e, twgLog := jira.NewExampleJiraEnv(t)
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, standInTrack, "@DIR@", e.Tickets, "@LOG@", e.CLILog)
	clock := func() time.Time { return trackNow }
	e.O.Now, jira.JiraOpsOf(e.Srv).Now = clock, clock
	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.Path = filepath.Join(e.Root, "cfg", "config.json") })
	gh := &testkit.InboxFake{Answers: map[string]testkit.InboxAnswer{}}
	github.PROpsOf(e.Srv).Run = gh.Run
	ib, _ := github.InboxBySrv.Load(e.Srv)
	ib.(*github.InboxOps).Now = clock
	if err := jira.JiraOpsOf(e.Srv).FetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	return &trackEnv{TicketEnv: e, twgLog: twgLog, gh: gh, ib: ib.(*github.InboxOps)}
}

// inbox has the PR inbox hold mine, your open PRs as it fetched them age ago, of found the search
// found.
func (e *trackEnv) inbox(age time.Duration, found int, mine ...github.InboxRow) {
	e.ib.LoadOnce.Do(func() {})
	e.ib.Mu.Lock()
	defer e.ib.Mu.Unlock()
	e.ib.Held = &github.InboxPayload{FetchedAt: timex.RFC3339(trackNow.Add(-age)), Mine: mine, Total: github.InboxCounts{Mine: found}}
}

// search has the fake gh answer the search for key's PRs with nodes, a JSON list.
func (e *trackEnv) search(key, nodes string) {
	e.gh.Mu.Lock()
	defer e.gh.Mu.Unlock()
	e.gh.Answers[strings.Join(trackSearchArgs(key), "\x00")] = testkit.InboxAnswer{Stdout: `{"data":{"search":{"nodes":` + nodes + `}}}`}
}

func (e *trackEnv) postTrack(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "POST", "/api/tickets/track", body)
}

// track posts a track of key, asking for status when one is given, and decodes its answer.
func (e *trackEnv) track(t *testing.T, key, status string) trackResult {
	t.Helper()
	body := map[string]any{"key": key}
	if status != "" {
		body["status"] = status
	}
	rec := e.postTrack(t, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("track %s: %d %s", key, rec.Code, rec.Body)
	}
	return testkit.Decode[trackResult](t, rec)
}

func (e *trackEnv) cliCalls(t *testing.T) []string {
	return testkit.Joined(testkit.Invocations(t, e.CLILog))
}

// journal is the lines the journal holds, as written.
func (e *trackEnv) journal(t *testing.T) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.Root, "cfg", journalpkg.JournalDirName, trackNow.Format("2006-01")+".jsonl"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.Fields(string(data))
}

// merging has StandInTwg put key's issue in the workflow's merged status (<merged>-<KEY>), and answers
// the status.
func (e *trackEnv) merging(t *testing.T, key string) string {
	t.Helper()
	merged := e.Srv.Cfg.EffectiveJiraWorkflow().Merged
	testkit.WriteFile(t, filepath.Join(e.Root, strings.ToLower(strings.Join(strings.Fields(merged), "-"))+"-"+key), "")
	return merged
}

// onLane reports whether the To Do lane fetched last lists key, the ledger and the board aside.
func (e *trackEnv) onLane(key string) bool {
	return slices.Contains(jira.TodoKeys(jira.JiraOpsOf(e.Srv).TodoWithout(nil)), key)
}

// cacheIssue has the drawer's cache hold an issue, as GET /api/jira/issue read it just now.
func (e *trackEnv) cacheIssue(key string) {
	jira.JiraOpsOf(e.Srv).Mu.Lock()
	defer jira.JiraOpsOf(e.Srv).Mu.Unlock()
	jira.JiraOpsOf(e.Srv).Issues[key] = jira.CachedIssue{At: trackNow, Issue: &jira.JiraIssue{Key: key}}
}

func (e *trackEnv) issueCached(key string) bool {
	jira.JiraOpsOf(e.Srv).Mu.Lock()
	defer jira.JiraOpsOf(e.Srv).Mu.Unlock()
	_, ok := jira.JiraOpsOf(e.Srv).Issues[key]
	return ok
}

func trackLine(key string) string {
	return `{"at":"2026-10-19T15:00:00Z","kind":"ticket","key":"` + key + `","to":"tracked"}`
}

func trackReadCall(key string) string {
	return "jira workitem get " + key + " --fields " + trackFields + " -o json"
}

// pull is the address of a PR of acme's repo.
func pull(repo, n string) string { return "https://github.com/acme/" + repo + "/pull/" + n }

// recordedStep is the step of `ticket repo` recording a PR of key in repo, on its branch when known.
func recordedStep(key, repo, n, branch string) writes.CLIStep {
	cmd := "ticket repo " + key + " " + repo + " --pr " + pull(repo, n)
	if branch != "" {
		cmd += " --branch " + branch
	}
	return writes.CLIStep{Cmd: cmd, Output: key + `: {"pr":"` + pull(repo, n) + `"}`}
}

// A Jira issue in review goes on the board with the open PRs of yours the inbox holds that name its
// key, as a whole token in any case, one a repo: started, each PR recorded with its branch, then
// pr-open, as one of them is a draft. GitHub is not asked. The journal tells it was tracked, the
// issue as read is forgotten, and the next poll shows its card while neither Open nor the
// untracked work lists it.
func TestTicketsTrackFromInbox(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	if todo, untracked := ticketEnvLanes(e.TicketEnv, t); !slices.Contains(jira.TodoKeys(todo), "DEMO-12") || !slices.Equal(untrackedKeys(untracked), []string{"DEMO-12", "DEMO-10"}) {
		t.Fatalf("before: todo %v, untracked %v", jira.TodoKeys(todo), untrackedKeys(untracked))
	}
	e.cacheIssue("DEMO-12")
	read := len(testkit.Invocations(t, e.twgLog))
	e.inbox(time.Minute, 6,
		github.InboxRow{URL: pull("web", "41"), Repo: "acme/web", Title: "Fix the button", Branch: "me/DEMO-12"},
		github.InboxRow{URL: pull("api", "7"), Repo: "acme/api", Title: "[demo-12] the api half", Branch: "me/api-fix", Draft: true},
		github.InboxRow{URL: pull("web", "40"), Repo: "acme/web", Title: "An older try at DEMO-12", Branch: "me/DEMO-12-old"},
		github.InboxRow{URL: pull("docs", "3"), Repo: "acme/docs", Title: "Document DEMO-12"}, // cached before rows kept a branch
		github.InboxRow{URL: pull("worker", "9"), Repo: "acme/worker", Title: "DEMO-123: another ticket", Branch: "me/DEMO-123"},
		github.InboxRow{URL: pull("media", "2"), Repo: "acme/media", Title: "XDEMO-12 tidy", Branch: "me/DEMO-120"},
	)

	rec := e.postTrack(t, map[string]any{"key": "DEMO-12"})
	want := trackResult{OK: true, Key: "DEMO-12", Status: keys.StatusPROpen, OnBoard: true, PRs: []trackedPR{
		{URL: pull("api", "7"), Repo: "api", Draft: true},
		{URL: pull("docs", "3"), Repo: "docs"},
		{URL: pull("web", "41"), Repo: "web"},
	}, Steps: []writes.CLIStep{
		{Cmd: "ticket start DEMO-12 --title 'Fix the button'", Output: "DEMO-12: research"},
		recordedStep("DEMO-12", "api", "7", "me/api-fix"),
		recordedStep("DEMO-12", "docs", "3", ""),
		recordedStep("DEMO-12", "web", "41", "me/DEMO-12"),
		{Cmd: "ticket set DEMO-12 status pr-open", Output: "DEMO-12: status=pr-open"},
	}}
	if got := testkit.Decode[trackResult](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Fatalf("track: %d %+v\nwant %+v", rec.Code, got, want)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.twgLog))[read:]; !slices.Equal(calls, []string{trackReadCall("DEMO-12")}) || e.gh.Count() != 0 {
		t.Errorf("twg calls %q, gh calls %d", calls, e.gh.Count())
	}
	if lines := e.journal(t); !slices.Equal(lines, []string{trackLine("DEMO-12")}) {
		t.Errorf("journal %q", lines)
	}
	if e.issueCached("DEMO-12") || e.onLane("DEMO-12") {
		t.Errorf("kept: the issue as read %v, on the To Do lane %v", e.issueCached("DEMO-12"), e.onLane("DEMO-12"))
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets["DEMO-12"] == nil || tickets["DEMO-12"].Status != keys.StatusPROpen || tickets["DEMO-12"].Column != "in-review" {
		t.Errorf("DEMO-12's card: %+v", tickets["DEMO-12"])
	}
	if todo, untracked := ticketEnvLanes(e.TicketEnv, t); slices.Contains(jira.TodoKeys(todo), "DEMO-12") || !slices.Equal(untrackedKeys(untracked), []string{"DEMO-10"}) {
		t.Errorf("after: todo %v, untracked %v", jira.TodoKeys(todo), untrackedKeys(untracked))
	}
	if held, free := e.O.ClaimSubmit("DEMO-12", "a submit"); !free {
		t.Errorf("the run kept DEMO-12's submit slot: %s", held)
	}
}

// With nothing fresh in the inbox, a page of it missing some of your PRs, or nothing there naming
// the key, one search on GitHub looks for its PRs; of those it finds, only the ones whose title or
// head branch names the key count, a search finding a key in a body or comment too. A draft puts
// the ticket in pr-open, as `ticket board --refresh` does, though another is ready for review.
func TestTicketsTrackSearchesGitHub(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Root, "review-DEMO-11"), "")
	web50 := `{"url": "` + pull("web", "50") + `", "title": "Add the widget", "isDraft": true, "headRefName": "me/demo-11", "repository": {"name": "web"}}`
	e.search("DEMO-11", `[`+web50+`,
		{"url": "`+pull("web", "49")+`", "title": "Tidy the store", "isDraft": false, "headRefName": "me/store", "repository": {"name": "web"}},
		{"url": "`+pull("api", "8")+`", "title": "DEMO-110: next", "isDraft": false, "headRefName": "me/DEMO-110", "repository": {"name": "api"}},
		{}]`)
	for _, tc := range []struct {
		name  string
		age   time.Duration
		found int
		mine  []github.InboxRow
	}{
		{"stale", github.InboxTTL, 1, []github.InboxRow{{URL: pull("docs", "4"), Repo: "acme/docs", Title: "DEMO-11 docs", Branch: "me/DEMO-11"}}},
		{"a page short", time.Minute, 11, []github.InboxRow{{URL: pull("docs", "4"), Repo: "acme/docs", Title: "DEMO-11 docs", Branch: "me/DEMO-11"}}},
		{"none naming it", time.Minute, 1, []github.InboxRow{{URL: pull("docs", "5"), Repo: "acme/docs", Title: "Other work", Branch: "me/other"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_ = os.Remove(filepath.Join(e.Tickets, "DEMO-11.json"))
			_ = os.RemoveAll(filepath.Join(e.Tickets, ".track-DEMO-11"))
			_ = os.Remove(e.CLILog)
			searched := e.gh.Count()
			e.inbox(tc.age, tc.found, tc.mine...)
			rec := e.postTrack(t, map[string]any{"key": "DEMO-11"})
			want := trackResult{OK: true, Key: "DEMO-11", Status: keys.StatusPROpen, OnBoard: true, PRs: []trackedPR{{URL: pull("web", "50"), Repo: "web", Draft: true}},
				Steps: []writes.CLIStep{
					{Cmd: "ticket start DEMO-11 --title 'Add the widget'", Output: "DEMO-11: research"},
					recordedStep("DEMO-11", "web", "50", "me/demo-11"),
					{Cmd: "ticket set DEMO-11 status pr-open", Output: "DEMO-11: status=pr-open"},
				}}
			if got := testkit.Decode[trackResult](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
				t.Errorf("track: %d %+v\nwant %+v", rec.Code, got, want)
			}
			if n := e.gh.Count() - searched; n != 1 {
				t.Errorf("%d searches on GitHub", n)
			}
		})
	}

	e.search("DEMO-13", `[{"url": "`+pull("web", "60")+`", "title": "Write the docs (DEMO-13)", "isDraft": false, "headRefName": "me/docs", "repository": {"name": "web"}},
		{"url": "`+pull("api", "61")+`", "title": "Docs, the api part", "isDraft": true, "headRefName": "me/DEMO-13", "repository": {"name": "api"}}]`)
	if got := e.track(t, "DEMO-13", ""); !got.OK || got.Status != keys.StatusPROpen || len(got.PRs) != 2 {
		t.Errorf("a draft and a PR ready for review: %+v", got)
	}
}

// A PR of yours is the ticket's by its head branch, else by its title while the branch names no
// ticket: one the ledger records for another ticket is not, nor one on another ticket's branch, a
// no-ticket item's among them, nor one whose title names another key first. In a repo, a PR on the
// ticket's branch outranks one that names it in its title only, though that one was updated later.
// The search on GitHub goes by the same rules.
func TestTicketsTrackLeavesOtherTicketsPRs(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	followUp := `{"key": "DEMO-13", "status": "in-review", "repos": {"web": {"pr": "` + pull("web", "77") + `", "branch": "me/DEMO-13"}}}`
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-13.json"), followUp)
	e.inbox(time.Minute, 6,
		github.InboxRow{URL: pull("web", "77"), Repo: "acme/web", Title: "DEMO-13: follow-up to DEMO-12", Branch: "me/DEMO-13"},
		github.InboxRow{URL: pull("web", "80"), Repo: "acme/web", Title: "Fix the export, as DEMO-12 asks", Branch: "me/export"},
		github.InboxRow{URL: pull("worker", "5"), Repo: "acme/worker", Title: "DEMO-14 and DEMO-12 together", Branch: "me/together"},
		github.InboxRow{URL: pull("api", "12"), Repo: "acme/api", Title: "Retry the DEMO-12 export", Branch: "me/nt-retry-export"},
		github.InboxRow{URL: pull("web", "41"), Repo: "acme/web", Title: "DEMO-12: fix the export", Branch: "me/DEMO-12", Draft: true},
		github.InboxRow{URL: pull("docs", "3"), Repo: "acme/docs", Title: "[demo-12] the docs", Branch: "me/docs"},
	)
	want := trackResult{OK: true, Key: "DEMO-12", Status: keys.StatusPROpen, OnBoard: true, PRs: []trackedPR{
		{URL: pull("docs", "3"), Repo: "docs"},
		{URL: pull("web", "41"), Repo: "web", Draft: true},
	}, Steps: []writes.CLIStep{
		{Cmd: "ticket start DEMO-12 --title 'Fix the button'", Output: "DEMO-12: research"},
		recordedStep("DEMO-12", "docs", "3", "me/docs"),
		recordedStep("DEMO-12", "web", "41", "me/DEMO-12"),
		{Cmd: "ticket set DEMO-12 status pr-open", Output: "DEMO-12: status=pr-open"},
	}}
	if got := e.track(t, "DEMO-12", ""); !reflect.DeepEqual(got, want) {
		t.Errorf("track: %+v\nwant %+v", got, want)
	}
	if data, err := os.ReadFile(filepath.Join(e.Tickets, "DEMO-13.json")); err != nil || string(data) != followUp {
		t.Errorf("DEMO-13's entry: %s, %v", data, err)
	}

	e.inbox(github.InboxTTL, 0)
	e.search("DEMO-11", `[{"url": "`+pull("web", "77")+`", "title": "DEMO-11: and the follow-up", "isDraft": false, "headRefName": "me/DEMO-11", "repository": {"name": "web"}},
		{"url": "`+pull("api", "90")+`", "title": "DEMO-11 follow-up", "isDraft": false, "headRefName": "me/DEMO-14", "repository": {"name": "api"}},
		{"url": "`+pull("api", "91")+`", "title": "The api half", "isDraft": false, "headRefName": "me/DEMO-11", "repository": {"name": "api"}}]`)
	if got := e.track(t, "DEMO-11", ""); !got.OK || got.Status != keys.StatusInReview || !reflect.DeepEqual(got.PRs, []trackedPR{{URL: pull("api", "91"), Repo: "api"}}) {
		t.Errorf("found by the search: %+v", got)
	}
}

// An issue with no open PR of yours goes on the board in the status asked for, the lane it was
// dropped on, else in implementing. With open PRs the status they give wins over the one asked for,
// as `ticket board --refresh` would move it there: in-review once every one is ready for review.
func TestTicketsTrackStatus(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	e.inbox(time.Minute, 1, github.InboxRow{URL: pull("web", "41"), Repo: "acme/web", Title: "Fix the button", Branch: "me/DEMO-12"})
	e.search("DEMO-11", `[]`)
	e.search("DEMO-13", `[]`)
	got := e.track(t, "DEMO-11", "")
	wantSteps := []writes.CLIStep{
		{Cmd: "ticket start DEMO-11 --title 'Add the widget'", Output: "DEMO-11: research"},
		{Cmd: "ticket set DEMO-11 status implementing", Output: "DEMO-11: status=implementing"},
	}
	if !got.OK || got.Status != keys.StatusImplementing || len(got.PRs) != 0 || !reflect.DeepEqual(got.Steps, wantSteps) {
		t.Errorf("no PR: %+v", got)
	}
	if got := e.track(t, "DEMO-13", keys.StatusInReview); !got.OK || got.Status != keys.StatusInReview || len(got.PRs) != 0 {
		t.Errorf("in-review asked, with no PR: %+v", got)
	}
	got = e.track(t, "DEMO-12", keys.StatusAwaitingReview)
	if !got.OK || got.Status != keys.StatusInReview || len(got.PRs) != 1 || got.Steps[len(got.Steps)-1].Cmd != "ticket set DEMO-12 status in-review" {
		t.Errorf("awaiting-review asked, with a PR ready for review: %+v", got)
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets["DEMO-11"].Status != keys.StatusImplementing || tickets["DEMO-13"].Column != "in-review" || tickets["DEMO-12"].Column != "in-review" {
		t.Errorf("cards: DEMO-11 %+v, DEMO-13 %+v, DEMO-12 %+v", tickets["DEMO-11"], tickets["DEMO-13"], tickets["DEMO-12"])
	}
}

// What cannot be tracked is refused before anything changes, and before Jira or GitHub is asked
// what a refusal does not need: a key that is no Jira key or a status it may not take (400), a
// ticket the ledger has that is no track left unfinished, being past research or having a session,
// a worktree or a space (409 tracked), an issue Jira has done or in the workflow's merged status (409
// done), an issue twg cannot read or PRs gh cannot look up (502).
func TestTicketsTrackRefusals(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-13.json"), `{"key": "DEMO-13", "status": "implementing"}`)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-15.json"), `{"key": "DEMO-15", "status": "research", "sessions": {"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa": {}}}`)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-16.json"), `{"key": "DEMO-16", "status": "research", "repos": {"web": {"worktree": "/tmp/DEMO-16/web"}}}`)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-17.json"), `{"key": "DEMO-17", "status": "research"}`)
	if err := os.MkdirAll(filepath.Join(e.Spaces, "DEMO-17"), 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "done-DEMO-11"), "")
	merged := e.merging(t, "DEMO-14")
	e.inbox(github.InboxTTL, 0)
	read := len(testkit.Invocations(t, e.twgLog))
	for _, tc := range []struct {
		body  map[string]any
		code  int
		error string // the 409's error, else what the answer says
		reads []string
	}{
		{map[string]any{"key": "nt-fix-login"}, http.StatusBadRequest, "nt-fix-login has no Jira issue to track", nil},
		{map[string]any{"key": "demo-12"}, http.StatusBadRequest, `"demo-12" is not a Jira key`, nil},
		{map[string]any{"key": ""}, http.StatusBadRequest, `"" is not a Jira key`, nil},
		{map[string]any{"key": "DEMO-12", "status": keys.StatusResearch}, http.StatusBadRequest, `bad status "research"`, nil},
		{map[string]any{"key": "DEMO-12", "status": keys.StatusMerged}, http.StatusBadRequest, `bad status "merged"`, nil},
		{map[string]any{"key": "DEMO-13"}, http.StatusConflict, trackTracked, nil},
		{map[string]any{"key": "DEMO-15"}, http.StatusConflict, trackTracked, nil},
		{map[string]any{"key": "DEMO-16"}, http.StatusConflict, trackTracked, nil},
		{map[string]any{"key": "DEMO-17"}, http.StatusConflict, trackTracked, nil},
		{map[string]any{"key": "DEMO-11"}, http.StatusConflict, trackDone, []string{trackReadCall("DEMO-11")}},
		{map[string]any{"key": "DEMO-14"}, http.StatusConflict, trackDone, []string{trackReadCall("DEMO-14")}},
		{map[string]any{"key": "DEMO-99"}, http.StatusBadGateway, "Issue DEMO-99 does not exist", []string{trackReadCall("DEMO-99")}},
		{map[string]any{"key": "DEMO-12"}, http.StatusBadGateway, "cannot look up the PRs of DEMO-12: the fake knows no such call", []string{trackReadCall("DEMO-12")}},
	} {
		rec := e.postTrack(t, tc.body)
		got := rec.Body.String()
		if tc.code == http.StatusConflict {
			got = testkit.Decode[TodoRefusal](t, rec).Reason
		}
		if rec.Code != tc.code || !strings.Contains(got, tc.error) {
			t.Errorf("%v: %d %s, want %d %q", tc.body, rec.Code, rec.Body, tc.code, tc.error)
		}
		calls := testkit.Joined(testkit.Invocations(t, e.twgLog))
		if reads := calls[read:]; !slices.Equal(reads, tc.reads) {
			t.Errorf("%v: twg calls %q, want %q", tc.body, reads, tc.reads)
		}
		read = len(calls)
	}
	refusal := testkit.Decode[TodoRefusal](t, e.postTrack(t, map[string]any{"key": "DEMO-14"}))
	if refusal.Detail != "DEMO-14 is "+merged+" in Jira" {
		t.Errorf("in the merged status: %+v", refusal)
	}
	if refusal := testkit.Decode[TodoRefusal](t, e.postTrack(t, map[string]any{"key": "DEMO-13"})); refusal.Detail != "DEMO-13 is on the board already" {
		t.Errorf("tracked: %+v", refusal)
	}
	if calls := e.cliCalls(t); len(calls) != 0 {
		t.Errorf("ticket calls: %q", calls)
	}
}

// An epic is refused, its children being the work, and stays where it is. An issue Jira has done or
// in the merged status since the To Do lane was fetched is refused too, and leaves the lane and the
// untracked work at once, the issue as read forgotten and the lane fetched again soon.
func TestTicketsTrackRefusesEpicsAndFinishedWork(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Root, "epic-DEMO-12"), "")
	rec := e.postTrack(t, map[string]any{"key": "DEMO-12"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict || got != (TodoRefusal{Reason: trackEpic, Detail: "DEMO-12 is an epic: track its children"}) {
		t.Errorf("an epic: %d %s", rec.Code, rec.Body)
	}
	if !e.onLane("DEMO-12") || len(jira.JiraOpsOf(e.Srv).Kick) != 0 {
		t.Errorf("the epic: on the To Do lane %v, %d kicks", e.onLane("DEMO-12"), len(jira.JiraOpsOf(e.Srv).Kick))
	}

	if err := os.Remove(filepath.Join(e.Root, "epic-DEMO-12")); err != nil {
		t.Fatal(err)
	}
	merged := e.merging(t, "DEMO-12")
	e.cacheIssue("DEMO-12")
	rec = e.postTrack(t, map[string]any{"key": "DEMO-12"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict || got != (TodoRefusal{Reason: trackDone, Detail: "DEMO-12 is " + merged + " in Jira"}) {
		t.Errorf("in the merged status: %d %s", rec.Code, rec.Body)
	}
	if todo, untracked := ticketEnvLanes(e.TicketEnv, t); slices.Contains(jira.TodoKeys(todo), "DEMO-12") || slices.Contains(untrackedKeys(untracked), "DEMO-12") {
		t.Errorf("after the refusal: todo %v, untracked %v", jira.TodoKeys(todo), untrackedKeys(untracked))
	}
	if e.issueCached("DEMO-12") || len(jira.JiraOpsOf(e.Srv).Kick) != 1 {
		t.Errorf("the issue as read kept %v, %d kicks", e.issueCached("DEMO-12"), len(jira.JiraOpsOf(e.Srv).Kick))
	}
	if calls := e.cliCalls(t); len(calls) != 0 {
		t.Errorf("ticket calls: %q", calls)
	}
}

// The steps stop at the first that fails. Once `ticket start` recorded the ticket it is on the board,
// as the answer says, which the journal tells and Open no longer shows; a start that fails leaves it
// all as it was. Tracking it again takes up where the run stopped: no start, the PRs the ledger
// records left as they are, then the status.
func TestTicketsTrackStopsAtTheStepThatFails(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	e.inbox(time.Minute, 2,
		github.InboxRow{URL: pull("web", "41"), Repo: "acme/web", Title: "Fix the button", Branch: "me/DEMO-12"},
		github.InboxRow{URL: pull("worker", "7"), Repo: "acme/worker", Title: "DEMO-12 worker", Branch: "me/DEMO-12"},
	)
	testkit.WriteFile(t, filepath.Join(e.Tickets, ".fail-repo-worker"), "")
	got := e.track(t, "DEMO-12", "")
	second := recordedStep("DEMO-12", "worker", "7", "me/DEMO-12")
	wantSteps := []writes.CLIStep{
		{Cmd: "ticket start DEMO-12 --title 'Fix the button'", Output: "DEMO-12: research"},
		recordedStep("DEMO-12", "web", "41", "me/DEMO-12"),
		{Cmd: second.Cmd, ExitCode: 1, Output: "ticket: cannot record worker"},
	}
	if got.OK || !got.OnBoard || got.Status != keys.StatusInReview || len(got.PRs) != 2 || !reflect.DeepEqual(got.Steps, wantSteps) {
		t.Errorf("a repo that fails: %+v", got)
	}
	if lines := e.journal(t); !slices.Equal(lines, []string{trackLine("DEMO-12")}) || e.onLane("DEMO-12") {
		t.Errorf("journal %q, on the To Do lane %v", lines, e.onLane("DEMO-12"))
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets["DEMO-12"] == nil || tickets["DEMO-12"].Status != keys.StatusResearch {
		t.Errorf("DEMO-12's card: %+v", tickets["DEMO-12"])
	}

	if err := os.Remove(filepath.Join(e.Tickets, ".fail-repo-worker")); err != nil {
		t.Fatal(err)
	}
	got = e.track(t, "DEMO-12", "")
	wantSteps = []writes.CLIStep{second, {Cmd: "ticket set DEMO-12 status in-review", Output: "DEMO-12: status=in-review"}}
	if !got.OK || !got.OnBoard || got.Status != keys.StatusInReview || !reflect.DeepEqual(got.Steps, wantSteps) {
		t.Errorf("tracked again: %+v", got)
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets["DEMO-12"] == nil || tickets["DEMO-12"].Status != keys.StatusInReview || len(tickets["DEMO-12"].Repos) != 2 {
		t.Errorf("DEMO-12's card once tracked again: %+v", tickets["DEMO-12"])
	}

	testkit.WriteFile(t, filepath.Join(e.Tickets, ".fail-set"), "")
	e.search("DEMO-11", `[{"url": "`+pull("web", "50")+`", "title": "DEMO-11: the widget", "isDraft": true, "headRefName": "me/DEMO-11", "repository": {"name": "web"}}]`)
	if got := e.track(t, "DEMO-11", ""); got.OK || !got.OnBoard || len(got.Steps) != 3 || got.Steps[2].ExitCode != 1 {
		t.Errorf("a status that fails: %+v", got)
	}
	if err := os.Remove(filepath.Join(e.Tickets, ".fail-set")); err != nil {
		t.Fatal(err)
	}
	if got := e.track(t, "DEMO-11", ""); !got.OK || !reflect.DeepEqual(got.Steps, []writes.CLIStep{{Cmd: "ticket set DEMO-11 status pr-open", Output: "DEMO-11: status=pr-open"}}) {
		t.Errorf("tracked again once its PR was recorded: %+v", got)
	}

	testkit.WriteFile(t, filepath.Join(e.Tickets, ".fail-start"), "")
	e.search("DEMO-13", `[]`)
	got = e.track(t, "DEMO-13", "")
	if got.OK || got.OnBoard || len(got.Steps) != 1 || got.Steps[0].ExitCode != 1 || !strings.Contains(got.Steps[0].Output, "cannot write") {
		t.Errorf("a start that fails: %+v", got)
	}
	if lines := e.journal(t); !slices.Equal(lines, []string{trackLine("DEMO-12"), trackLine("DEMO-11")}) || !e.onLane("DEMO-13") {
		t.Errorf("after a start that failed: journal %q, on the To Do lane %v", lines, e.onLane("DEMO-13"))
	}
}

// A run holds the ticket's submit slot: it is refused while another holds it, as a conversation of
// the ticket moving into its workspace does, having changed nothing.
func TestTicketsTrackHoldsTheSubmitSlot(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	e.search("DEMO-12", `[]`)
	e.inbox(github.InboxTTL, 0)
	if held, free := e.O.ClaimSubmit("DEMO-12", "a conversation of DEMO-12 is being moved into its workspace"); !free {
		t.Fatalf("held: %s", held)
	}
	rec := e.postTrack(t, map[string]any{"key": "DEMO-12"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict ||
		got != (TodoRefusal{Reason: todoSubmitting, Detail: "a conversation of DEMO-12 is being moved into its workspace"}) {
		t.Errorf("while the slot is held: %d %s", rec.Code, rec.Body)
	}
	if calls := e.cliCalls(t); len(calls) != 0 {
		t.Errorf("ticket calls: %q", calls)
	}
	e.O.ReleaseSubmit("DEMO-12")
	if got := e.track(t, "DEMO-12", ""); !got.OK {
		t.Errorf("once the slot is free: %+v", got)
	}
}

// A PR's title or head branch names a key as a whole token, in any case.
func TestKeyToken(t *testing.T) {
	t.Parallel()
	names := github.KeyToken("PROJ-90")
	for s, want := range map[string]bool{
		"PROJ-90: fix the chip": true,
		"me/PROJ-90":            true,
		"fix (proj-90)":         true,
		"me/proj-90_retry":      true,
		"PROJ-9001: another":    false,
		"me/PROJ-9001":          false,
		"XPROJ-90":              false,
		"PROJ-9000":             false,
		"Fix the chip":          false,
		"":                      false,
	} {
		if got := names(s); got != want {
			t.Errorf("%q: %v", s, got)
		}
	}
}

// A PR of yours is a ticket's by its head branch, else by its title while its branch names no
// ticket and its title no other key first, never while the ledger records it for another ticket.
func TestTrackMatcher(t *testing.T) {
	t.Parallel()
	match := trackMatcher("PROJ-1031", map[string]string{strings.ToLower(pull("web", "77")): "PROJ-1036", pull("web", "41"): "PROJ-1031"})
	for _, tc := range []struct {
		url, title, branch string
		want               trackMatch
	}{
		{pull("web", "41"), "Fix the export", "me/PROJ-1031", matchBranch},
		{pull("web", "42"), "PROJ-1036: also PROJ-1031", "me/proj-1031-retry", matchBranch},
		{pull("web", "43"), "PROJ-1031: fix the export", "me/export", matchTitle},
		{pull("web", "44"), "Fix the export (proj-1031)", "", matchTitle},
		{pull("Web", "77"), "PROJ-1031 too", "me/PROJ-1031", matchNone},
		{pull("web", "45"), "PROJ-1036: follow-up to PROJ-1031", "me/export", matchNone},
		{pull("web", "46"), "PROJ-1031: follow-up", "me/PROJ-1036", matchNone},
		{pull("web", "47"), "PROJ-1031: a no-ticket item's", "me/nt-export-retry", matchNone},
		{pull("web", "48"), "Fix the export", "me/export", matchNone},
	} {
		if got := match(tc.url, tc.title, tc.branch); got != tc.want {
			t.Errorf("%s %q on %q: %v, want %v", tc.url, tc.title, tc.branch, got, tc.want)
		}
	}
}

// With GitHub off, Track looks for no PR, in the inbox or on GitHub: the ticket takes the status asked
// for.
func TestTicketsTrackWithoutGitHub(t *testing.T) {
	t.Parallel()
	e := newTrackEnv(t)
	e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true}
	e.inbox(time.Minute, 1, github.InboxRow{URL: pull("web", "41"), Repo: "acme/web", Title: "Fix the button", Branch: "me/DEMO-12"})
	if got := e.track(t, "DEMO-12", keys.StatusVerifying); !got.OK || got.Status != keys.StatusVerifying || len(got.PRs) != 0 || e.gh.Count() != 0 {
		t.Errorf("track: %+v, gh calls %d", got, e.gh.Count())
	}
}
