//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/asks"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/testkit"
)

const (
	webPR   = "https://github.com/acme/web/pull/7"
	apiPR   = "https://github.com/acme/api/pull/41"
	docsPR  = "https://github.com/acme/docs/pull/3"
	mergeKy = "PROJ-12"
)

// fakeGH is GitHub as a map: the rows each PR reads as in turn (the last one stays), gh's refusal of
// a merge by PR, and merges held until their gate closes. It logs every read and merge in order.
type fakeGH struct {
	mu     sync.Mutex
	reads  map[string][]github.PRStatus
	refuse map[string]string
	gates  map[string]chan struct{}
	log    []string
}

func newFakeGH(reads map[string][]github.PRStatus) *fakeGH {
	return &fakeGH{reads: reads, refuse: map[string]string{}, gates: map[string]chan struct{}{}}
}

func (f *fakeGH) Read(_ context.Context, url string) github.PRStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.log = append(f.log, "read "+url)
	q := f.reads[url]
	if len(q) == 0 {
		return github.PRStatus{URL: url, Error: "no such PR"}
	}
	if len(q) > 1 {
		f.reads[url] = q[1:]
	}
	return q[0]
}

func (f *fakeGH) Merge(ctx context.Context, _, url, _ string) error {
	f.mu.Lock()
	f.log = append(f.log, "merge "+url)
	gate := f.gates[url]
	f.mu.Unlock()
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if msg := f.refuse[url]; msg != "" {
		return errors.New(msg)
	}
	f.reads[url] = []github.PRStatus{row(url, "MERGED", "green")}
	return nil
}

func (f *fakeGH) Merged(url string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.log = append(f.log, "merged "+url)
}

func (f *fakeGH) merges() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, l := range f.log {
		if u, ok := strings.CutPrefix(l, "merge "); ok {
			out = append(out, u)
		}
	}
	return out
}

func (f *fakeGH) entries() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.log)
}

func row(url, state, checks string) github.PRStatus {
	r := github.PRRowOf(url)
	r.State, r.Checks, r.ReviewDecision, r.Mergeable = state, checks, "APPROVED", "MERGEABLE"
	return r
}

func open(url string) github.PRStatus { return row(url, "OPEN", "green") }

func rows(rs ...github.PRStatus) []github.PRStatus { return rs }

// testRuns are merge runs over gh in dir, whose ticket PROJ-12 has the three PRs, polling at once.
func testRuns(t *testing.T, dir string, gh mergeGitHub) *mergeRuns {
	t.Helper()
	m := newMergeRuns(dir, gh)
	m.prsOf = func(key string) ([]string, int, error) {
		if key != mergeKy {
			return nil, http.StatusNotFound, errors.New("unknown ticket " + key)
		}
		return []string{apiPR, docsPR, webPR}, 0, nil
	}
	instant := make(chan time.Time)
	close(instant)
	m.after = func(time.Duration) <-chan time.Time { return instant }
	t.Cleanup(func() { m.stop(time.Now().Add(5 * time.Second)) })
	return m
}

func until(t *testing.T, what string, cond func() bool) {
	t.Helper()
	if !testkit.Eventually(10*time.Second, cond) {
		t.Fatalf("never: %s", what)
	}
}

func settled(m *mergeRuns) func() bool {
	return func() bool {
		r, ok := m.get(mergeKy)
		return ok && !r.Running && (r.Done || r.Failed != nil || r.Paused)
	}
}

func states(r MergeRun) []string {
	var out []string
	for _, s := range r.Steps {
		out = append(out, s.State)
	}
	return out
}

// The run merges in the order given, not the ledger's, and reads each next PR only once the one
// before is merged; a PR whose CI runs waits, and is merged once its CI is green.
func TestMergeRunOrderWaitsForCI(t *testing.T) {
	t.Parallel()
	gh := newFakeGH(map[string][]github.PRStatus{
		webPR: rows(open(webPR)),
		apiPR: rows(row(apiPR, "OPEN", "running"), row(apiPR, "OPEN", "running"), open(apiPR)),
	})
	m := testRuns(t, t.TempDir(), gh)
	if _, err := m.start(mergeKy, []string{webPR, apiPR}, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "the run ends", settled(m))
	r, _ := m.get(mergeKy)
	if !r.Done || r.Current != "" || r.Method != "squash" || !slices.Equal(states(r), []string{"merged", "merged"}) {
		t.Fatalf("run: %+v", r)
	}
	if got := gh.merges(); !slices.Equal(got, []string{webPR, apiPR}) {
		t.Errorf("merged %v", got)
	}
	log := gh.entries()
	firstAPI := slices.Index(log, "read "+apiPR)
	if firstAPI < slices.Index(log, "merge "+webPR) {
		t.Errorf("read api before web merged: %v", log)
	}
	reads := 0
	for _, l := range log[:slices.Index(log, "merge "+apiPR)] {
		if l == "read "+apiPR {
			reads++
		}
	}
	if reads != 3 {
		t.Errorf("api merged after %d reads, want 3 (running, running, green): %v", reads, log)
	}
}

// Each PR GitHub reports merged is told (Merged) once, after the read that saw it merged, so that the
// PR inbox reads GitHub again then and drops its "Merge …" ask (C5); a PR the run stopped at is not.
func TestMergeRunTellsEachMergedPR(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		api  []github.PRStatus
		want []string
	}{
		{"both merge", rows(open(apiPR)), []string{webPR, apiPR}},
		{"api's CI fails", rows(withFailing(row(apiPR, "OPEN", "red"), "test")), []string{webPR}},
	} {
		gh := newFakeGH(map[string][]github.PRStatus{webPR: rows(open(webPR)), apiPR: tc.api})
		m := testRuns(t, t.TempDir(), gh)
		if _, err := m.start(mergeKy, []string{webPR, apiPR}, ""); err != nil {
			t.Fatal(err)
		}
		until(t, tc.name+": the run ends", settled(m))
		log := gh.entries()
		var told []string
		for i, l := range log {
			if u, ok := strings.CutPrefix(l, "merged "); ok {
				told = append(told, u)
				if before := slices.Index(log, "merge "+u); before < 0 || before > i || log[i-1] != "read "+u {
					t.Errorf("%s: %s told merged before its merge and the read that saw it: %v", tc.name, u, log)
				}
			}
		}
		if !slices.Equal(told, tc.want) {
			t.Errorf("%s: told merged %v, want %v", tc.name, told, tc.want)
		}
	}
}

// CI failing on a PR stops the run there: nothing after it merges, and an ask offers to send the
// failure to the agent or retry. Retry goes again from that PR, once, and the ask is gone.
func TestMergeRunStopsOnFailureAndRetries(t *testing.T) {
	t.Parallel()
	gh := newFakeGH(map[string][]github.PRStatus{
		webPR:  rows(open(webPR)),
		apiPR:  rows(withFailing(row(apiPR, "OPEN", "red"), "test"), open(apiPR)),
		docsPR: rows(open(docsPR)),
	})
	m := testRuns(t, t.TempDir(), gh)
	if _, err := m.start(mergeKy, []string{webPR, apiPR, docsPR}, "rebase"); err != nil {
		t.Fatal(err)
	}
	until(t, "the run stops", settled(m))
	r, _ := m.get(mergeKy)
	if r.Done || r.Failed == nil || r.Failed.URL != apiPR || r.Failed.Reason != "CI failed on acme/api#41 (test)" || r.Current != apiPR ||
		!slices.Equal(states(r), []string{"merged", "failed", "pending"}) {
		t.Fatalf("run: %+v", r)
	}
	if got := gh.merges(); !slices.Equal(got, []string{webPR}) {
		t.Errorf("merged %v", got)
	}
	got := m.asks()
	if len(got) != 1 {
		t.Fatalf("asks: %+v", got)
	}
	a := got[0]
	if a.ID != "merge:PROJ-12" || a.Kind != "blocked" || a.Title != "Merge stopped: CI failed on acme/api#41 (test)" || a.Ref != apiPR || a.Key != mergeKy ||
		a.State != "open" || len(a.Options) != 2 || a.Options[0].Label != "Send to the agent" || !a.Options[0].Recommended || a.Options[1].Label != "Retry" {
		t.Errorf("ask: %+v", a)
	}

	if _, err := m.retry(mergeKy); err != nil {
		t.Fatal(err)
	}
	until(t, "the retried run ends", settled(m))
	r, _ = m.get(mergeKy)
	if !r.Done || r.Failed != nil {
		t.Fatalf("after retry: %+v", r)
	}
	if got := gh.merges(); !slices.Equal(got, []string{webPR, apiPR, docsPR}) {
		t.Errorf("merged %v", got)
	}
	if got := m.asks(); len(got) != 0 {
		t.Errorf("asks after retry: %+v", got)
	}
}

func withFailing(r github.PRStatus, names ...string) github.PRStatus {
	data := `{"failing":[`
	for i, n := range names {
		if i > 0 {
			data += ","
		}
		data += `{"name":"` + n + `"}`
	}
	var parsed github.PRStatus
	if err := json.Unmarshal([]byte(data+`]}`), &parsed); err != nil {
		panic(err)
	}
	r.Failing = parsed.Failing
	return r
}

// gh refusing the merge stops the run with gh's words.
func TestMergeRunStopsWhenGitHubRefuses(t *testing.T) {
	t.Parallel()
	gh := newFakeGH(map[string][]github.PRStatus{webPR: rows(open(webPR))})
	gh.refuse[webPR] = "GraphQL: Base branch was modified.\nReview and try the merge again."
	m := testRuns(t, t.TempDir(), gh)
	if _, err := m.start(mergeKy, []string{webPR}, "merge"); err != nil {
		t.Fatal(err)
	}
	until(t, "the run stops", settled(m))
	r, _ := m.get(mergeKy)
	if r.Failed == nil || r.Failed.Reason != "GitHub refused to merge acme/web#7: GraphQL: Base branch was modified. Review and try the merge again" {
		t.Errorf("run: %+v", r.Failed)
	}
}

// Pause while a PR merges lets that merge finish and stops before the next; off resumes it.
func TestMergeRunPauseAfterCurrent(t *testing.T) {
	t.Parallel()
	gh := newFakeGH(map[string][]github.PRStatus{webPR: rows(open(webPR)), apiPR: rows(open(apiPR))})
	gate := make(chan struct{})
	gh.gates[webPR] = gate
	m := testRuns(t, t.TempDir(), gh)
	if _, err := m.start(mergeKy, []string{webPR, apiPR}, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "web is merging", func() bool { return len(gh.merges()) == 1 })
	if r, err := m.pause(mergeKy, true); err != nil || !r.Paused || r.Steps[0].State != MergeStepMerging {
		t.Fatalf("pause: %+v %v", r, err)
	}
	close(gate)
	until(t, "the run pauses", settled(m))
	r, _ := m.get(mergeKy)
	if !r.Paused || r.Done || !slices.Equal(states(r), []string{"merged", "pending"}) || r.Steps[1].Detail != "paused" {
		t.Fatalf("paused run: %+v", r)
	}
	if got := gh.merges(); !slices.Equal(got, []string{webPR}) {
		t.Errorf("merged while paused: %v", got)
	}
	if _, err := m.pause(mergeKy, false); err != nil {
		t.Fatal(err)
	}
	until(t, "the resumed run ends", settled(m))
	if r, _ := m.get(mergeKy); !r.Done || !slices.Equal(gh.merges(), []string{webPR, apiPR}) {
		t.Errorf("resumed: %+v %v", r, gh.merges())
	}
}

// The run is kept on disk: a new server takes an unfinished run up paused (A-02), merging nothing on
// its own; Resume merge goes on where it was, merging nothing twice. A paused one stays paused as the
// user left it. A step stopped mid-merge reads GitHub again first.
func TestMergeRunPausesAfterRestart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	first := newFakeGH(map[string][]github.PRStatus{webPR: rows(open(webPR)), apiPR: rows(row(apiPR, "OPEN", "running"))})
	m := testRuns(t, dir, first)
	if _, err := m.start(mergeKy, []string{webPR, apiPR}, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "api waits for CI", func() bool {
		r, _ := m.get(mergeKy)
		return r.Steps[1].State == MergeStepWaitingCI
	})
	m.stop(time.Now().Add(5 * time.Second))
	if _, err := os.Stat(filepath.Join(dir, mergeKy+".merge")); err != nil {
		t.Fatalf("not kept beside the ledger: %v", err)
	}

	second := newFakeGH(map[string][]github.PRStatus{webPR: rows(row(webPR, "MERGED", "green")), apiPR: rows(open(apiPR))})
	again := testRuns(t, dir, second)
	again.pauseCutOff()
	if r, _ := again.get(mergeKy); r.Running || !r.Paused || r.PausedBy != MergePausedByRestart || len(second.merges()) != 0 {
		t.Fatalf("a run cut off by a restart came back other than paused by it: %+v %v", r, second.merges())
	}
	if r, err := again.pause(mergeKy, false); err != nil || r.Paused || r.PausedBy != "" {
		t.Fatalf("Resume merge: %+v %v", r, err)
	}
	until(t, "the resumed run ends", settled(again))
	if r, _ := again.get(mergeKy); !r.Done {
		t.Errorf("resumed: %+v", r)
	}
	if got := second.merges(); !slices.Equal(got, []string{apiPR}) {
		t.Errorf("after restart merged %v", got)
	}

	paused := testRuns(t, t.TempDir(), newFakeGH(nil))
	paused.mu.Lock()
	paused.runs[mergeKy] = &MergeRun{Key: mergeKy, Method: "squash", Order: []string{webPR}, Paused: true, Steps: []MergeRunStep{{URL: webPR, State: MergeStepPending}}}
	paused.save(paused.runs[mergeKy])
	paused.mu.Unlock()
	reloaded := testRuns(t, paused.dir, newFakeGH(nil))
	reloaded.pauseCutOff()
	if r, _ := reloaded.get(mergeKy); r.Running || !r.Paused || r.PausedBy != "" {
		t.Errorf("a run the user paused: %+v", r)
	}

	midDir := t.TempDir()
	mid := testRuns(t, midDir, newFakeGH(nil))
	mid.mu.Lock()
	mid.runs[mergeKy] = &MergeRun{Key: mergeKy, Method: "squash", Order: []string{webPR}, Steps: []MergeRunStep{{URL: webPR, State: MergeStepMerging}}}
	mid.save(mid.runs[mergeKy])
	mid.mu.Unlock()
	merged := newFakeGH(map[string][]github.PRStatus{webPR: rows(row(webPR, "MERGED", "green"))})
	after := testRuns(t, midDir, merged)
	after.pauseCutOff()
	if r, _ := after.get(mergeKy); !r.Paused || r.Running {
		t.Fatalf("a run cut off mid-merge: %+v", r)
	}
	if _, err := after.pause(mergeKy, false); err != nil {
		t.Fatal(err)
	}
	until(t, "the mid-merge run ends", settled(after))
	if r, _ := after.get(mergeKy); !r.Done || len(merged.merges()) != 0 {
		t.Errorf("a merge GitHub had made was made again: %+v %v", r, merged.merges())
	}
}

// What a run makes of each PR it reads.
func TestMergeVerdict(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	with := func(f func(*github.PRStatus)) github.PRStatus { r := open(apiPR); f(&r); return r }
	asked := MergeRunStep{URL: apiPR, State: MergeStepMerging, Asked: now.Add(-time.Minute).Format(time.RFC3339)}
	stale := MergeRunStep{URL: apiPR, State: MergeStepMerging, Asked: now.Add(-time.Hour).Format(time.RFC3339)}
	pending := MergeRunStep{URL: apiPR, State: MergeStepPending}
	for name, c := range map[string]struct {
		step   MergeRunStep
		pr     github.PRStatus
		act    mergeAct
		detail string
	}{
		"green":             {pending, open(apiPR), mergeActMerge, ""},
		"no checks":         {pending, row(apiPR, "OPEN", "none"), mergeActMerge, ""},
		"running":           {pending, row(apiPR, "OPEN", "running"), mergeActWait, "CI running"},
		"no report":         {pending, row(apiPR, "OPEN", ""), mergeActWait, "waiting for CI to report"},
		"unread":            {pending, github.PRStatus{URL: apiPR, Error: "gh: timeout"}, mergeActWait, "could not read it from GitHub: gh: timeout"},
		"merged":            {pending, row(apiPR, "MERGED", "green"), mergeActMerged, ""},
		"closed":            {pending, row(apiPR, "CLOSED", "green"), mergeActFail, "acme/api#41 was closed without merging"},
		"draft":             {pending, with(func(r *github.PRStatus) { r.Draft = true }), mergeActFail, "acme/api#41 is a draft"},
		"conflict":          {pending, with(func(r *github.PRStatus) { r.Mergeable = "CONFLICTING" }), mergeActFail, "acme/api#41 has merge conflicts with its base"},
		"changes requested": {pending, with(func(r *github.PRStatus) { r.ReviewDecision = "CHANGES_REQUESTED" }), mergeActFail, "changes were requested on acme/api#41"},
		"unapproved":        {pending, with(func(r *github.PRStatus) { r.ReviewDecision = "REVIEW_REQUIRED" }), mergeActFail, "acme/api#41 needs an approving review"},
		"red":               {pending, row(apiPR, "OPEN", "red"), mergeActFail, "CI failed on acme/api#41"},
		"mergeability":      {pending, with(func(r *github.PRStatus) { r.Mergeable = "UNKNOWN" }), mergeActWait, "GitHub is checking whether it can merge"},
		"merge reported":    {asked, open(apiPR), mergeActWait, "merged; waiting for GitHub to report it"},
		"merge never shows": {stale, open(apiPR), mergeActFail, "GitHub has not reported acme/api#41 merged 10m0s after the merge"},
	} {
		act, _, detail := mergeVerdict(c.step, c.pr, now)
		if act != c.act || detail != c.detail {
			t.Errorf("%s: %v %q, want %v %q", name, act, detail, c.act, c.detail)
		}
	}
}

// The routes start, read, pause, retry and send a run, refusing what is not the ticket's.
func TestMergeRunRoutes(t *testing.T) {
	t.Parallel()
	failing := row(apiPR, "OPEN", "red")
	gh := newFakeGH(map[string][]github.PRStatus{webPR: rows(open(webPR)), apiPR: rows(failing, open(apiPR))})
	m := testRuns(t, t.TempDir(), gh)
	var sent []string
	m.send = func(_ context.Context, key, text string) error { sent = append(sent, key+": "+text); return nil }
	mux := http.NewServeMux()
	routeMergeRuns(mux, func() *mergeRuns { return m })
	call := func(method, target string, body any) (int, MergeRun, string) {
		rec := testkit.Call(t, mux, method, target, body)
		if rec.Code != http.StatusOK {
			return rec.Code, MergeRun{}, rec.Body.String()
		}
		return rec.Code, testkit.Decode[MergeRun](t, rec), rec.Body.String()
	}
	for _, body := range []map[string]any{
		{"key": mergeKy, "order": []string{"https://github.com/acme/other/pull/1"}},
		{"key": mergeKy, "order": []string{}},
		{"key": mergeKy, "order": []string{webPR, webPR}},
		{"key": mergeKy, "order": []string{webPR}, "method": "octopus"},
		{"key": mergeKy, "order": []string{webPR}, "tag": true},
		{"key": "../x", "order": []string{webPR}},
	} {
		if code, _, out := call("POST", "/api/tickets/merge", body); code != http.StatusBadRequest {
			t.Errorf("%v: %d %s", body, code, out)
		}
	}
	if code, _, _ := call("POST", "/api/tickets/merge", map[string]any{"key": "PROJ-99", "order": []string{webPR}}); code != http.StatusNotFound {
		t.Errorf("unknown ticket: %d", code)
	}
	if code, _, _ := call("GET", "/api/tickets/merge?key="+mergeKy, nil); code != http.StatusNotFound {
		t.Errorf("no run yet: %d", code)
	}
	if code, r, out := call("POST", "/api/tickets/merge", map[string]any{"key": mergeKy, "order": []string{strings.ToUpper(webPR[:8]) + webPR[8:], apiPR}}); code != http.StatusOK || r.Order[0] != webPR {
		t.Fatalf("start: %d %s", code, out)
	}
	until(t, "the run stops", settled(m))
	if code, r, _ := call("GET", "/api/tickets/merge?key="+mergeKy, nil); code != http.StatusOK || r.Failed == nil || r.Failed.URL != apiPR {
		t.Errorf("get: %d %+v", code, r)
	}
	rec := testkit.Call(t, mux, "GET", "/api/tickets/merge", nil)
	if all := testkit.Decode[map[string][]MergeRun](t, rec)["runs"]; len(all) != 1 || all[0].Key != mergeKy {
		t.Errorf("all runs: %s", rec.Body)
	}
	if code, _, _ := call("POST", "/api/tickets/merge/pause", map[string]any{"key": mergeKy}); code != http.StatusBadRequest {
		t.Errorf("pause without on: %d", code)
	}
	if code, r, _ := call("POST", "/api/tickets/merge/send", map[string]any{"key": mergeKy}); code != http.StatusOK || r.Failed.Sent == "" {
		t.Errorf("send: %d %+v", code, r)
	}
	if len(sent) != 1 || !strings.Contains(sent[0], "PROJ-12: The merge run of PROJ-12 stopped at "+apiPR+": CI failed on acme/api#41. Merged so far: acme/web#7.") {
		t.Errorf("sent %q", sent)
	}
	if a := m.asks(); len(a) != 1 || !strings.Contains(a[0].Detail, "Sent to the agent") {
		t.Errorf("ask after send: %+v", a)
	}
	if code, _, _ := call("POST", "/api/tickets/merge/retry", map[string]any{"key": mergeKy}); code != http.StatusOK {
		t.Errorf("retry: %d", code)
	}
	until(t, "the retried run ends", settled(m))
	if code, _, _ := call("POST", "/api/tickets/merge/retry", map[string]any{"key": mergeKy}); code != http.StatusConflict {
		t.Errorf("retry of a finished run: %d", code)
	}
	if code, _, _ := call("POST", "/api/tickets/merge/send", map[string]any{"key": mergeKy}); code != http.StatusConflict {
		t.Errorf("send without a failure: %d", code)
	}
}

// On a server, the runs start with the ticket routes, read PRs through their PR reads, refuse PRs the
// ledger does not record, and a failed run kept beside the ledger shows in GET /api/asks.
func TestMergeRunOnServer(t *testing.T) {
	t.Parallel()
	e, _ := github.NewGitHubWriteEnv(t)
	if mergeRunsOf(e.Srv) == nil {
		t.Fatal("no merge runs on the server")
	}
	// its reads of each PR land in the cache the board's rows read (prRead), so a merge shows there
	// before the ledger's next refresh
	if g, ok := mergeRunsOf(e.Srv).gh.(prsMergeGitHub); !ok || g.p != TicketOpsOf(e.Srv).PRState() {
		t.Errorf("the merge runs read GitHub through %T, not the ticket routes' PR reads", mergeRunsOf(e.Srv).gh)
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/merge", map[string]any{"key": "T-9", "order": []string{webPR}})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("a PR the ledger does not record: %d %s", rec.Code, rec.Body)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "T-9.merge"), `{"key": "T-9", "method": "squash", "order": ["https://github.com/example/worker/pull/9"], `+
		`"steps": [{"url": "https://github.com/example/worker/pull/9", "state": "failed", "detail": "CI failed on example/worker#9"}], `+
		`"failed": {"url": "https://github.com/example/worker/pull/9", "reason": "CI failed on example/worker#9", "at": "2026-12-10T09:00:00Z"}}`)
	rec = testkit.Call(t, e.Mux, "GET", "/api/asks", nil)
	got := testkit.Decode[map[string][]asks.Ask](t, rec)["asks"]
	i := slices.IndexFunc(got, func(a asks.Ask) bool { return a.ID == "merge:T-9" })
	if i < 0 || got[i].Title != "Merge stopped: CI failed on example/worker#9" || got[i].Since != "2026-12-10T09:00:00Z" {
		t.Errorf("asks: %s", rec.Body)
	}
}

// A merge goes through the GitHub write gate: refused while GitHub is off and for a repo Workbench
// does not write to, before gh runs; else gh pr merge N -R OWNER/NAME with the method's flag.
func TestMergeThroughWriteGate(t *testing.T) {
	t.Parallel()
	e, log := github.NewGitHubWriteEnv(t)
	g := prsMergeGitHub{p: github.PROpsOf(e.Srv), space: func(string) string { return "" }}
	ctx := context.Background()
	err := g.Merge(ctx, "T-9", "https://github.com/acme/website/pull/12", "squash")
	if err == nil || !strings.Contains(err.Error(), "acme/website is none of them") {
		t.Errorf("an unknown repo: %v", err)
	}
	if calls := testkit.StandInCalls(t, log); len(calls) != 0 {
		t.Errorf("gh ran for a refused merge: %v", calls)
	}
	_ = g.Merge(ctx, "T-9", "https://github.com/example/worker/pull/9", "rebase")
	calls := testkit.StandInCalls(t, log)
	if len(calls) != 1 || strings.Join(calls[0].Args, " ") != "pr merge 9 -R example/worker --rebase" {
		t.Errorf("gh calls: %v", calls)
	}
	e.Srv.Cfg.Tools = &config.ToolsFound{GH: false}
	if err := g.Merge(ctx, "T-9", "https://github.com/example/worker/pull/9", "squash"); err == nil || !strings.Contains(err.Error(), "GitHub is off") {
		t.Errorf("GitHub off: %v", err)
	}
	if calls := testkit.StandInCalls(t, log); len(calls) != 1 {
		t.Errorf("gh ran while GitHub was off: %v", calls)
	}
}

// A PR GitHub reports merged is read again: what Workbench kept of it goes, as after any write of its
// own, so that its next read, and the inbox's, say merged (C5).
func TestMergedForgetsThePR(t *testing.T) {
	t.Parallel()
	e, _ := github.NewGitHubWriteEnv(t)
	p := github.PROpsOf(e.Srv)
	const pr = "https://github.com/example/worker/pull/9"
	p.Statuses.Mu.Lock()
	p.Statuses.Kept[pr] = github.PRKept[github.PRStatus]{At: time.Now(), V: github.PRRowOf(pr)}
	p.Statuses.Mu.Unlock()
	prsMergeGitHub{p: p, space: func(string) string { return "" }}.Merged(pr)
	if row, _ := github.TicketEnvKept(e, pr); row {
		t.Error("the merged PR's row is still kept")
	}
}
