//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// inboxNow is when the fixtures' response was fetched: Sunday, October 18, 23:25 in New York.
var (
	inboxNow  = time.Date(2026, 10, 19, 3, 25, 0, 0, time.UTC)
	inboxZone = time.FixedZone("EDT", -4*60*60)
)

// inboxClock is a clock the tests move by hand.
type inboxClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *inboxClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *inboxClock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

// inboxFake answers gh calls from a map keyed by their argv, counting the calls. With a gate, each
// call waits for it (or for its context's end) first; called hears of each call as it starts.
type inboxFake struct {
	mu      sync.Mutex
	answers map[string]inboxAnswer
	calls   int
	gate    chan struct{}
	called  chan struct{}
}

type inboxAnswer struct {
	stdout, stderr string
	err            error
}

func (f *inboxFake) run(ctx context.Context, argv []string) ([]byte, []byte, error) {
	f.mu.Lock()
	f.calls++
	a, ok := f.answers[strings.Join(argv, "\x00")]
	gate, called := f.gate, f.called
	f.mu.Unlock()
	if called != nil {
		called <- struct{}{}
	}
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		}
	}
	if !ok {
		return nil, []byte("the fake knows no such call"), errors.New("exit status 1")
	}
	return []byte(a.stdout), []byte(a.stderr), a.err
}

func (f *inboxFake) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

// inboxEnv is an inbox fetching through a fake gh, on a clock of its own, with a ledger in tickets.
type inboxEnv struct {
	t       *testing.T
	ib      *inboxOps
	mux     *http.ServeMux
	clock   *inboxClock
	fake    *inboxFake
	tickets string
	orgs    []string
}

func inboxSetup(t *testing.T) *inboxEnv {
	t.Helper()
	tickets := t.TempDir()
	e := &inboxEnv{t: t, ib: inboxNewOps(serverWith(&config{Listen: "127.0.0.1:7878", TicketsDir: tickets})), mux: http.NewServeMux(),
		clock: &inboxClock{t: inboxNow}, fake: &inboxFake{answers: map[string]inboxAnswer{}}, tickets: tickets}
	e.ib.now, e.ib.loc, e.ib.run = e.clock.now, inboxZone, e.fake.run
	e.mux.HandleFunc("GET /api/inbox", e.ib.handleGet)
	t.Cleanup(func() { inboxWait(e.ib) })
	return e
}

// answer has the fake answer the call a fetch makes now.
func (e *inboxEnv) answer(a inboxAnswer) {
	lookback := e.clock.now().In(inboxZone).AddDate(0, 0, -inboxLookback).Format(inboxTimeShape)
	e.fake.mu.Lock()
	defer e.fake.mu.Unlock()
	e.fake.answers[strings.Join(inboxArgs(inboxSearches(e.orgs, lookback)), "\x00")] = a
}

func (e *inboxEnv) get(query string) inboxPayload {
	e.t.Helper()
	rec := call(e.t, e.mux, "GET", "/api/inbox"+query, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("GET /api/inbox%s: %d %s", query, rec.Code, rec.Body)
	}
	return decode[inboxPayload](e.t, rec)
}

// inboxWait waits for the fetch running, if one is.
func inboxWait(ib *inboxOps) {
	ib.mu.Lock()
	f := ib.running
	ib.mu.Unlock()
	if f != nil {
		<-f.done
	}
}

func inboxFixture(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "inbox", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func inboxURLs(rows []inboxRow) []string {
	var urls []string
	for _, r := range rows {
		urls = append(urls, strings.TrimPrefix(r.URL, "https://github.com/example/"))
	}
	return urls
}

func inboxRowAt(t *testing.T, rows []inboxRow, path string) inboxRow {
	t.Helper()
	for _, r := range rows {
		if r.URL == "https://github.com/example/"+path {
			return r
		}
	}
	t.Fatalf("no row %s in %v", path, inboxURLs(rows))
	return inboxRow{}
}

func inboxCheckReasons(t *testing.T, row inboxRow, want ...inboxReason) {
	t.Helper()
	if !reflect.DeepEqual(row.Reasons, orEmpty(want)) {
		t.Errorf("%s reasons:\n got %+v\nwant %+v", row.URL, row.Reasons, want)
	}
}

// A response shaped as a live one, its repos, numbers, keys and commits made up: your PR held up by a
// reviewer's thread and a conflict (a bot's comment never counts), three PRs whose author answered
// your threads, four with new commits since your review, and eight days of activity.
func TestInboxSortsTheLiveResponse(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	p := e.get("")
	if p.Login != "me" || len(p.Orgs) != 0 || p.FetchedAt != "2026-10-19T03:25:00Z" || p.Refreshing || p.Error != "" ||
		p.Lookback != "2026-10-10T23:25:00-04:00" {
		t.Errorf("header: login %q orgs %v fetched %q refreshing %v error %q lookback %q", p.Login, p.Orgs, p.FetchedAt, p.Refreshing, p.Error, p.Lookback)
	}
	if want := (inboxRate{Cost: 9, Remaining: 4957, ResetAt: "2026-10-19T04:01:43Z"}); p.Rate != want {
		t.Errorf("rate %+v, want %+v", p.Rate, want)
	}
	if len(p.Mine) != 1 {
		t.Fatalf("mine %v", inboxURLs(p.Mine))
	}
	m := p.Mine[0]
	inboxCheckReasons(t, m, inboxReason{Code: inboxWhyUnanswered, N: 1, Who: []string{"alice"}, At: "2026-10-15T19:19:55Z"}, inboxReason{Code: inboxWhyConflict})
	if m.Turn != inboxTurnYou || m.Since != "2026-10-15T19:19:55Z" || m.Checks != "green" || m.MergeState != "DIRTY" || m.ReviewDecision != "APPROVED" ||
		m.Ticket != "DEMO-1031" || m.OnBoard || m.TitleKey != "DEMO-1031" || m.MyReview != nil || m.Author != "me" || m.Additions != 414 {
		t.Errorf("api#16: %+v", m)
	}
	if len(p.Requested) != 0 {
		t.Errorf("requested %v", inboxURLs(p.Requested))
	}
	if got, want := inboxURLs(p.Replied), []string{"lib/pull/2", "api/pull/2", "api/pull/1"}; !slices.Equal(got, want) {
		t.Fatalf("replied %v, want %v", got, want)
	}
	lib := inboxRowAt(t, p.Replied, "lib/pull/2")
	inboxCheckReasons(t, lib, inboxReason{Code: inboxWhyReplied, N: 2, Who: []string{"bob", "carol"}, At: "2026-10-06T14:45:12Z"})
	if lib.Turn != inboxTurnYou || lib.Since != "2026-10-06T14:45:12Z" || lib.Ticket != "" || lib.TitleKey != "DEMO-1011" || lib.Checks != "" ||
		lib.MyReview == nil || *lib.MyReview != (inboxMyReview{State: "COMMENTED", At: "2026-10-06T13:30:26Z"}) {
		t.Errorf("lib#2: %+v", lib)
	}
	inboxCheckReasons(t, inboxRowAt(t, p.Replied, "api/pull/2"), inboxReason{Code: inboxWhyReplied, N: 1, Who: []string{"bob"}, At: "2026-10-15T12:09:06Z"})
	inboxCheckReasons(t, inboxRowAt(t, p.Replied, "api/pull/1"), inboxReason{Code: inboxWhyReplied, N: 3, Who: []string{"bob"}, At: "2026-09-24T18:05:42Z"})
	if got, want := inboxURLs(p.Quiet), []string{"lib/pull/1", "media/pull/1", "worker/pull/1", "gateway/pull/1"}; !slices.Equal(got, want) {
		t.Errorf("quiet %v, want %v", got, want)
	}
	for _, q := range p.Quiet {
		inboxCheckReasons(t, q, inboxReason{Code: inboxWhyNewCommits})
		if q.Turn != inboxTurnFYI || q.Since != q.UpdatedAt {
			t.Errorf("%s: turn %q since %q", q.URL, q.Turn, q.Since)
		}
	}
	kinds := map[string]int{}
	for i, ev := range p.Activity {
		kinds[ev.Kind]++
		if i > 0 && parseRFC3339(ev.At).After(parseRFC3339(p.Activity[i-1].At)) {
			t.Errorf("activity out of order at %d: %s after %s", i, ev.At, p.Activity[i-1].At)
		}
	}
	if len(p.Activity) != 32 || kinds[inboxReviewed] != 22 || kinds[inboxMerged] != 7 || kinds[inboxOpened] != 3 || kinds[inboxClosed] != 0 {
		t.Errorf("activity: %d events, %v", len(p.Activity), kinds)
	}
	if first, last := p.Activity[0], p.Activity[len(p.Activity)-1]; first.URL != "https://github.com/example/docs/pull/2" || first.State != "APPROVED" ||
		last.URL != "https://github.com/example/infra/pull/9" || last.Kind != inboxMerged || last.At != "2026-10-13T12:07:11Z" {
		t.Errorf("first %+v, last %+v", first, last)
	}
	if want := (inboxCounts{Requested: 0, Mine: 1, Reviewing: 7, Recent: 70}); p.Total != want || p.More != (inboxMore{}) {
		t.Errorf("total %+v more %+v", p.Total, p.More)
	}
}

// inboxLedgerFor writes the ledger the synthetic cases join with: your PR #50 recorded under DEMO-1,
// DEMO-2 without a PR, someone else's PR #1 tracked under DEMO-3, and PRs in the orgs acme and on
// another host, which names no org.
func inboxLedgerFor(t *testing.T, dir string) {
	t.Helper()
	for key, repos := range map[string]string{
		"DEMO-1": `{"app": {"pr": "https://github.com/example/app/pull/50"}}`,
		"DEMO-2": `{}`,
		"DEMO-3": `{"app": {"pr": "https://github.com/example/app/pull/1"}}`,
		"DEMO-5": `{"x": {"pr": "https://github.com/acme/x/pull/9"}}`,
		"DEMO-6": `{"y": {"pr": "https://ghe.corp.example/team/app/pull/3"}}`,
	} {
		writeFile(t, filepath.Join(dir, key+".json"), `{"key": "`+key+`", "status": "implementing", "repos": `+repos+`}`)
	}
}

// The cases the live response lacks: the kinds of review requests and their order, your PRs ready to
// merge, waiting, drafts, approved on an older commit or behind, and with changes requested; replies
// from a bot ignored, a teammate's counted; the joins with the ledger; activity at the lookback's
// edges.
func TestInboxSortsTheSyntheticCases(t *testing.T) {
	e := inboxSetup(t)
	inboxLedgerFor(t, e.tickets)
	e.orgs = []string{"example", "acme"}
	e.answer(inboxAnswer{stdout: inboxFixture(t, "synthetic.json")})
	p := e.get("")
	if !slices.Equal(p.Orgs, e.orgs) {
		t.Errorf("orgs %v", p.Orgs)
	}
	if got, want := inboxURLs(p.Requested), []string{"app/pull/2", "app/pull/3", "app/pull/4", "app/pull/5", "app/pull/8", "app/pull/1"}; !slices.Equal(got, want) {
		t.Fatalf("requested %v, want %v", got, want)
	}
	re := inboxRowAt(t, p.Requested, "app/pull/2")
	inboxCheckReasons(t, re, inboxReason{Code: inboxWhyRequested, Via: inboxViaDirect, At: "2026-10-18T08:00:00Z"}, inboxReason{Code: inboxWhyReRequested, At: "2026-10-18T08:00:00Z"})
	if re.Since != "2026-10-18T08:00:00Z" || re.Turn != inboxTurnYou || re.MyReview == nil || re.MyReview.OnHead {
		t.Errorf("re-requested: %+v", re)
	}
	inboxCheckReasons(t, inboxRowAt(t, p.Requested, "app/pull/3"), inboxReason{Code: inboxWhyRequested, Via: inboxViaTeam, At: "2026-10-16T12:00:00Z"})
	draft := inboxRowAt(t, p.Requested, "app/pull/4")
	inboxCheckReasons(t, draft, inboxReason{Code: inboxWhyRequested, Via: inboxViaCodeOwner, At: "2026-10-16T13:00:00Z"}, inboxReason{Code: inboxWhyDraft})
	if draft.Turn != inboxTurnFYI {
		t.Errorf("a draft's request: turn %q", draft.Turn)
	}
	if ready := inboxRowAt(t, p.Requested, "app/pull/5"); ready.Since != "2026-10-16T15:00:00Z" {
		t.Errorf("ready for review after the request: since %q", ready.Since)
	}
	if tracked := inboxRowAt(t, p.Requested, "app/pull/1"); tracked.Ticket != "DEMO-3" || !tracked.OnBoard {
		t.Errorf("another's PR the ledger records: ticket %q on board %v", tracked.Ticket, tracked.OnBoard)
	}

	if got, want := inboxURLs(p.Mine), []string{"app/pull/50", "app/pull/51", "app/pull/52", "app/pull/53", "app/pull/54"}; !slices.Equal(got, want) {
		t.Fatalf("mine %v, want %v", got, want)
	}
	ready := inboxRowAt(t, p.Mine, "app/pull/50")
	inboxCheckReasons(t, ready, inboxReason{Code: inboxWhyReady, At: "2026-10-17T11:00:00Z"})
	if ready.Turn != inboxTurnYou || ready.Since != "2026-10-17T11:00:00Z" || ready.Checks != "green" || ready.Ticket != "DEMO-1" || !ready.OnBoard {
		t.Errorf("ready to merge: %+v", ready)
	}
	waiting := inboxRowAt(t, p.Mine, "app/pull/51")
	inboxCheckReasons(t, waiting, inboxReason{Code: inboxWhyWaiting, Who: []string{"carol", "@example/web"}})
	if waiting.Turn != inboxTurnThem || waiting.Since != waiting.UpdatedAt || waiting.Checks != "running" || waiting.Ticket != "DEMO-2" || !waiting.OnBoard {
		t.Errorf("waiting on reviewers: %+v", waiting)
	}
	quietDraft := inboxRowAt(t, p.Mine, "app/pull/52")
	inboxCheckReasons(t, quietDraft, inboxReason{Code: inboxWhyWaiting}, inboxReason{Code: inboxWhyDraft})
	if quietDraft.Turn != inboxTurnFYI || quietDraft.Checks != "none" || quietDraft.Ticket != "nt-flaky-test" || quietDraft.OnBoard {
		t.Errorf("a draft with nothing for you: %+v", quietDraft)
	}
	stale := inboxRowAt(t, p.Mine, "app/pull/53")
	inboxCheckReasons(t, stale, inboxReason{Code: inboxWhyBehind}, inboxReason{Code: inboxWhyStaleApproval, Who: []string{"bob"}})
	if stale.Turn != inboxTurnYou || stale.Since != stale.UpdatedAt || stale.Ticket != "DEMO-4" || stale.TitleKey != "DEMO-4" || stale.OnBoard {
		t.Errorf("stale approval: %+v", stale)
	}
	changes := inboxRowAt(t, p.Mine, "app/pull/54")
	inboxCheckReasons(t, changes, inboxReason{Code: inboxWhyUnanswered, N: 1, Who: []string{"dave"}, At: "2026-10-16T09:30:00Z"},
		inboxReason{Code: inboxWhyChanges, Who: []string{"dave"}, At: "2026-10-16T09:00:00Z"},
		inboxReason{Code: inboxWhyComment, Who: []string{"dave"}, At: "2026-10-16T12:00:00Z"}, inboxReason{Code: inboxWhyChecksRed})
	if changes.Since != "2026-10-16T09:00:00Z" {
		t.Errorf("changes requested: since %q", changes.Since)
	}

	if got, want := inboxURLs(p.Replied), []string{"app/pull/60", "app/pull/62", "app/pull/64"}; !slices.Equal(got, want) {
		t.Fatalf("replied %v, want %v", got, want)
	}
	commented := inboxRowAt(t, p.Replied, "app/pull/60")
	inboxCheckReasons(t, commented, inboxReason{Code: inboxWhyCommented, Who: []string{"erin"}, At: "2026-10-16T08:00:00Z"})
	if commented.Ticket != "" || commented.TitleKey != "DEMO-9" || commented.OnBoard || commented.MyReview == nil || !commented.MyReview.OnHead {
		t.Errorf("another's PR keeps its title's key to itself: %+v", commented)
	}
	inboxCheckReasons(t, inboxRowAt(t, p.Replied, "app/pull/62"), inboxReason{Code: inboxWhyDismissed})
	inboxCheckReasons(t, inboxRowAt(t, p.Replied, "app/pull/64"), inboxReason{Code: inboxWhyReplied, N: 1, Who: []string{"carol", "bob"}, At: "2026-10-15T11:00:00Z"})
	if len(p.Quiet) != 0 {
		t.Errorf("quiet %v", inboxURLs(p.Quiet))
	}

	var activity []string
	for _, ev := range p.Activity {
		activity = append(activity, strings.TrimPrefix(ev.URL, "https://github.com/example/app/pull/")+" "+ev.Kind+" "+ev.At+" "+ev.State)
	}
	if want := []string{"70 opened 2026-10-17T10:00:00Z ", "71 merged 2026-10-16T10:00:00Z ", "74 reviewed 2026-10-13T10:00:00Z APPROVED",
		"72 closed 2026-10-12T10:00:00Z ", "72 opened 2026-10-12T09:00:00Z "}; !slices.Equal(activity, want) {
		t.Errorf("activity:\n got %q\nwant %q", activity, want)
	}
	search := inboxSearches(e.orgs, "2026-10-10T23:25:00-04:00")
	if want := (inboxMore{Mine: "https://github.com/pulls?q=" + url.QueryEscape(search.mine)}); p.More != want || p.Total.Mine != 12 {
		t.Errorf("more %+v total %+v", p.More, p.Total)
	}
}

// A PR of yours is approved by its review decision, or, in a repo that requires no review (no
// decision), by an approval: the row says so, whatever else it waits for.
func TestInboxRowSaysApproved(t *testing.T) {
	node := func(decision, reviews string) *inboxNode {
		n, err := decodeLoose[inboxNode]([]byte(`{"url": "https://github.com/example/app/pull/7", "number": 7, "state": "OPEN", "headRefOid": "abc",
			"reviewDecision": "` + decision + `", "mergeStateStatus": "UNSTABLE", "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}}}]},
			"latestReviews": {"nodes": [` + reviews + `]}}`))
		if err != nil {
			t.Fatal(err)
		}
		return &n
	}
	approval := `{"state": "APPROVED", "submittedAt": "2026-10-18T10:00:00Z", "author": {"login": "ada"}, "commit": {"oid": "abc"}}`
	for _, tc := range []struct {
		name, decision, reviews string
		want                    bool
	}{
		{"approved by the decision", "APPROVED", approval, true},
		{"no review required, one approval", "", approval, true},
		{"no review required, none yet", "", "", false},
		{"a review required", "REVIEW_REQUIRED", "", false},
	} {
		row := inboxMineRow(node(tc.decision, tc.reviews), "me")
		if row.Approved != tc.want || !slices.ContainsFunc(row.Reasons, func(r inboxReason) bool { return r.Code == inboxWhyChecksRed }) {
			t.Errorf("%s: approved %v, reasons %+v; want approved %v and its red checks", tc.name, row.Approved, row.Reasons, tc.want)
		}
	}
}

// The gh call is one read-only query whose searches GitHub can answer: no OR or brackets, sorted by
// update, the orgs and the lookback only ever as typed field values.
func TestInboxCallIsOneReadOnlyQuery(t *testing.T) {
	if strings.Contains(strings.ToLower(inboxQuery), "mutation") {
		t.Error("the query holds a mutation")
	}
	s := inboxSearches([]string{"example", "acme"}, "2026-10-10T23:25:00-04:00")
	want := []string{"gh", "api", "graphql", "-f", "query=" + inboxQuery,
		"-f", "requested=is:pr is:open archived:false review-requested:@me org:example org:acme sort:updated-desc",
		"-f", "mine=is:pr is:open archived:false author:@me org:example org:acme sort:updated-desc",
		"-f", "reviewing=is:pr is:open archived:false involves:@me -author:@me org:example org:acme sort:updated-desc",
		"-f", "recent=is:pr involves:@me org:example org:acme updated:>=2026-10-10T23:25:00-04:00 sort:updated-desc"}
	if got := inboxArgs(s); !slices.Equal(got, want) {
		t.Errorf("argv:\n got %q\nwant %q", got, want)
	}
	for _, q := range []string{s.requested, s.mine, s.reviewing, s.recent} {
		if strings.Contains(q, " OR ") || strings.ContainsAny(q, "()") {
			t.Errorf("search %q holds OR or brackets", q)
		}
	}
	if strings.Contains(inboxQuery, "org:") || strings.Contains(inboxQuery, "updated:") {
		t.Error("the query holds a search value")
	}
	if none := inboxSearches(nil, "x"); strings.Contains(none.mine, "org:") {
		t.Errorf("a ledger without PRs searches every org: %q", none.mine)
	}
}

func TestInboxKeepsAResultForItsTTL(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	if p := e.get(""); len(p.Mine) != 1 || e.fake.count() != 1 {
		t.Fatalf("first GET: %d mine, %d calls", len(p.Mine), e.fake.count())
	}
	e.clock.advance(inboxTTL - time.Second)
	if p := e.get(""); p.Refreshing || len(p.Mine) != 1 || e.fake.count() != 1 {
		t.Errorf("within the TTL: refreshing %v, %d calls", p.Refreshing, e.fake.count())
	}
}

// A stale result is answered at once while one fetch runs in the background, however many requests
// come meanwhile.
func TestInboxRefetchesAStaleResultInTheBackground(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.get("")
	e.clock.advance(inboxTTL)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "synthetic.json")})
	e.fake.gate, e.fake.called = make(chan struct{}), make(chan struct{}, 1)
	p := e.get("")
	if !p.Refreshing || len(p.Mine) != 1 || p.FetchedAt != "2026-10-19T03:25:00Z" {
		t.Errorf("a stale GET: refreshing %v, %d mine, fetched %s", p.Refreshing, len(p.Mine), p.FetchedAt)
	}
	<-e.fake.called
	if p := e.get(""); !p.Refreshing {
		t.Error("a GET while the fetch runs is not refreshing")
	}
	close(e.fake.gate)
	inboxWait(e.ib)
	p = e.get("")
	if p.Refreshing || len(p.Mine) != 5 || p.FetchedAt != "2026-10-19T03:30:00Z" || e.fake.count() != 2 {
		t.Errorf("after the fetch: refreshing %v, %d mine, fetched %s, %d calls", p.Refreshing, len(p.Mine), p.FetchedAt, e.fake.count())
	}
}

// Requests with nothing kept wait for the one fetch they share.
func TestInboxSharesOneFetch(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.fake.gate, e.fake.called = make(chan struct{}), make(chan struct{}, 3)
	results := make(chan inboxPayload, 3)
	for range 3 {
		go func() {
			rec := httptest.NewRecorder()
			e.mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/inbox", nil))
			var p inboxPayload
			_ = json.Unmarshal(rec.Body.Bytes(), &p)
			results <- p
		}()
	}
	<-e.fake.called
	close(e.fake.gate)
	for range 3 {
		if p := <-results; len(p.Mine) != 1 {
			t.Errorf("a request answered %d mine", len(p.Mine))
		}
	}
	if n := e.fake.count(); n != 1 {
		t.Errorf("%d gh calls, want 1", n)
	}
}

// ?fresh=1 fetches again at most once per inboxFreshGap, and joins a fetch running.
func TestInboxFreshFetchesAtMostEveryGap(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.get("")
	e.clock.advance(10 * time.Second)
	if p := e.get("?fresh=1"); e.fake.count() != 1 || p.Refreshing {
		t.Errorf("fresh 10s after a fetch: %d calls, refreshing %v", e.fake.count(), p.Refreshing)
	}
	e.clock.advance(11 * time.Second)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "synthetic.json")})
	if p := e.get("?fresh=1"); e.fake.count() != 2 || len(p.Mine) != 5 || p.FetchedAt != "2026-10-19T03:25:21Z" {
		t.Errorf("fresh 21s after: %d calls, %d mine, fetched %s", e.fake.count(), len(p.Mine), p.FetchedAt)
	}
	e.clock.advance(time.Minute)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.fake.gate, e.fake.called = make(chan struct{}), make(chan struct{}, 1)
	done := make(chan inboxPayload)
	go func() { done <- e.get("?fresh=1") }()
	<-e.fake.called
	go func() { done <- e.get("?fresh=1") }()
	close(e.fake.gate)
	for range 2 {
		if p := <-done; len(p.Mine) != 1 {
			t.Errorf("a fresh request joining the fetch got %d mine", len(p.Mine))
		}
	}
	if n := e.fake.count(); n != 3 {
		t.Errorf("%d calls, want 3", n)
	}
}

// A failure keeps the last good rows beside its error, and is tried again after inboxErrTTL.
func TestInboxKeepsTheRowsOfAFailedFetch(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.get("")
	e.clock.advance(inboxTTL)
	e.answer(inboxAnswer{stderr: "To get started with GitHub CLI, please run:  gh auth login", err: errors.New("exit status 4")})
	e.get("")
	inboxWait(e.ib)
	p := e.get("")
	if p.Error != "gh is not logged in to github.com, or its token expired: run gh auth login" || len(p.Mine) != 1 || p.FetchedAt != "2026-10-19T03:25:00Z" {
		t.Errorf("after a failure: error %q, %d mine, fetched %s", p.Error, len(p.Mine), p.FetchedAt)
	}
	e.clock.advance(inboxErrTTL - time.Second)
	e.get("")
	if n := e.fake.count(); n != 2 {
		t.Errorf("tried again too soon: %d calls", n)
	}
	e.clock.advance(time.Second)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "synthetic.json")})
	e.get("")
	inboxWait(e.ib)
	if p := e.get(""); p.Error != "" || len(p.Mine) != 5 || e.fake.count() != 3 {
		t.Errorf("after the retry: error %q, %d mine, %d calls", p.Error, len(p.Mine), e.fake.count())
	}
}

// Below inboxRateFloor points left, nothing fetches until GitHub's budget resets.
func TestInboxWaitsForGitHubsBudget(t *testing.T) {
	e := inboxSetup(t)
	low := strings.Replace(inboxFixture(t, "synthetic.json"), `"remaining": 4900`, `"remaining": 120`, 1)
	e.answer(inboxAnswer{stdout: low})
	if p := e.get(""); !p.Rate.Low || p.Rate.Remaining != 120 {
		t.Fatalf("rate %+v", p.Rate)
	}
	e.clock.advance(inboxTTL + time.Minute)
	if p := e.get("?fresh=1"); !p.Rate.Low || p.Refreshing || e.fake.count() != 1 {
		t.Errorf("with the budget low: rate %+v, refreshing %v, %d calls", p.Rate, p.Refreshing, e.fake.count())
	}
	e.clock.advance(time.Hour)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	if p := e.get("?fresh=1"); p.Rate.Low || len(p.Mine) != 1 || e.fake.count() != 2 {
		t.Errorf("after the reset: rate %+v, %d mine, %d calls", p.Rate, len(p.Mine), e.fake.count())
	}
}

// A request with nothing kept waits for the fetch at most inboxFirstWait, then answers the empty
// payload, refreshing.
func TestInboxFirstRequestWaitsAtMostAWhile(t *testing.T) {
	e := inboxSetup(t)
	e.ib.firstWait = 20 * time.Millisecond
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.fake.gate = make(chan struct{})
	p := e.get("")
	if !p.Refreshing || p.FetchedAt != "" || p.Mine == nil || len(p.Mine) != 0 || p.Activity == nil || p.Orgs == nil {
		t.Errorf("the empty payload: %+v", p)
	}
	close(e.fake.gate)
}

func TestInboxTimesGHOut(t *testing.T) {
	e := inboxSetup(t)
	e.ib.timeout = 20 * time.Millisecond
	e.fake.gate = make(chan struct{})
	defer close(e.fake.gate)
	if p := e.get(""); p.Error != "gh timed out after 20ms" || p.Refreshing {
		t.Errorf("error %q, refreshing %v", p.Error, p.Refreshing)
	}
}

// The result is written to inbox.json after each successful fetch and read on first use.
func TestInboxKeepsItsResultOnDisk(t *testing.T) {
	e := inboxSetup(t)
	cache := filepath.Join(t.TempDir(), "workbench", inboxCacheName)
	e.ib.cachePath = cache
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	want := e.get("")
	data, err := os.ReadFile(cache)
	if err != nil {
		t.Fatal(err)
	}
	var kept inboxPayload
	if err := json.Unmarshal(data, &kept); err != nil || !reflect.DeepEqual(kept, want) {
		t.Fatalf("inbox.json differs from the answer: %v", err)
	}
	if matches, _ := filepath.Glob(cache + ".*.tmp"); len(matches) > 0 {
		t.Errorf("temporary files left: %v", matches)
	}

	restarted := inboxSetup(t)
	restarted.ib.cachePath = cache
	restarted.clock.advance(time.Minute)
	if p := restarted.get(""); !reflect.DeepEqual(p, want) || restarted.fake.count() != 0 {
		t.Errorf("after a restart: %d calls, the answer differs: %v", restarted.fake.count(), !reflect.DeepEqual(p, want))
	}
	stale := inboxSetup(t)
	stale.ib.cachePath = cache
	stale.clock.advance(inboxTTL)
	stale.fake.gate = make(chan struct{})
	if p := stale.get(""); !p.Refreshing || len(p.Mine) != 1 {
		t.Errorf("a stale cache: refreshing %v, %d mine", p.Refreshing, len(p.Mine))
	}
	close(stale.fake.gate)
}

// gh runs in one of the ticket routes' PR slots, so that the drawer and the inbox never run more
// than prWorkers gh calls together.
func TestInboxRunsGHInTheTicketRoutesSlots(t *testing.T) {
	s := serverWith(&config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-inbox-" + randomHex(4), TicketsDir: t.TempDir()})
	mux := http.NewServeMux()
	s.routes(mux, http.NotFoundHandler())
	v, ok := inboxBySrv.Load(s)
	if !ok {
		t.Fatal("no inbox")
	}
	ib := v.(*inboxOps)
	clock := &inboxClock{t: inboxNow}
	fake := &inboxFake{answers: map[string]inboxAnswer{}, called: make(chan struct{}, 1)}
	ib.now, ib.loc, ib.run, ib.freshWait = clock.now, inboxZone, fake.run, 20*time.Millisecond
	t.Cleanup(func() { inboxWait(ib) })
	slots := ticketExtrasOf(s).(*ticketOps).prs.slots
	for range cap(slots) {
		slots <- struct{}{}
	}
	if p := decode[inboxPayload](t, call(t, mux, "GET", "/api/inbox?fresh=1", nil)); !p.Refreshing || fake.count() != 0 {
		t.Fatalf("with every slot taken: refreshing %v, %d calls", p.Refreshing, fake.count())
	}
	<-slots
	<-fake.called
	inboxWait(ib)
	if n := fake.count(); n != 1 {
		t.Errorf("%d calls once a slot was free", n)
	}
	for range cap(slots) - 1 {
		<-slots
	}
}

func TestInboxRouteNeedsTerminals(t *testing.T) {
	for listen, want := range map[string]bool{"127.0.0.1:7878": true, "0.0.0.0:7878": false} {
		s := serverWith(&config{Listen: listen, TmuxSocket: "cbt-inbox-" + randomHex(4), TicketsDir: t.TempDir()})
		mux := http.NewServeMux()
		s.routes(mux, http.NotFoundHandler())
		_, pattern := mux.Handler(httptest.NewRequest("GET", "/api/inbox", nil))
		if _, ok := inboxBySrv.Load(s); ok != want || (pattern == "GET /api/inbox") != want {
			t.Errorf("listen %s: inbox %v, pattern %q", listen, ok, pattern)
		}
	}
}

// While GitHub is off the inbox answers the empty payload, fresh or not, and runs no gh; on again,
// it fetches.
func TestInboxWithoutGitHub(t *testing.T) {
	e := inboxSetup(t)
	e.answer(inboxAnswer{stdout: inboxFixture(t, "response.json")})
	e.ib.s.cfg.tools = &toolsFound{twg: true}
	for _, query := range []string{"", "?fresh=1"} {
		if p := e.get(query); !reflect.DeepEqual(p, inboxEmpty()) || e.fake.count() != 0 {
			t.Errorf("GET /api/inbox%s: %+v, %d gh calls", query, p, e.fake.count())
		}
	}
	e.ib.s.cfg.tools.gh = true
	if p := e.get(""); len(p.Mine) != 1 || e.fake.count() != 1 {
		t.Errorf("with GitHub on again: %d mine, %d gh calls", len(p.Mine), e.fake.count())
	}
}
